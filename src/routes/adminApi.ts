import { Router, type Request, type Response, type NextFunction } from 'express';
import { config } from '../config.js';
import { generateToken, safeEqual } from '../crypto.js';
import type { BaileysManager } from '../baileys/manager.js';
import type { OutgoingQueueService } from '../services/queue.js';
import type { WebhookService } from '../services/webhooks.js';
import type { DataStore } from '../store/types.js';
import { DEFAULT_INSTANCE_SETTINGS, type LiveEvent } from '../types.js';
import { assertSafeHttpUrl, chatIdToJid, jidToChatId, mergeSettings, normalizePhoneDigits } from '../utils.js';

function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  // If ADMIN_API_KEY is unset in non-production, allow seamless local dev dashboard access.
  if (!config.adminApiKey) {
    if (config.isProd) {
      res.status(503).json({ error: 'ADMIN_API_KEY must be set in production' });
      return;
    }
    next();
    return;
  }

  const headerKey =
    (req.headers['x-admin-key'] as string | undefined) ||
    req.headers.authorization?.replace(/^Bearer\s+/i, '') ||
    (typeof req.query.key === 'string' ? req.query.key : '');

  if (!headerKey || !safeEqual(config.adminApiKey, headerKey.trim())) {
    res.status(401).json({ error: 'Unauthorized — valid X-Admin-Key required' });
    return;
  }
  next();
}

export function createAdminRouter(deps: {
  store: DataStore;
  baileys: BaileysManager;
  webhooks: WebhookService;
  queue: OutgoingQueueService;
}): Router {
  const { store, baileys, webhooks, queue } = deps;
  const router = Router();

  // Public auth status check so UI knows whether to show unlock prompt
  router.get('/auth/status', (_req, res) => {
    res.json({
      requiresKey: Boolean(config.adminApiKey),
      storageMode: store.mode,
      publicBaseUrl: config.publicBaseUrl,
    });
  });

  // Protect all remaining dashboard endpoints
  router.use(requireAdminAuth);

  router.get('/overview', async (_req, res) => {
    const [instances, stats, recentDeliveries] = await Promise.all([
      store.listInstances(),
      store.getStats(),
      store.listWebhookDeliveries(undefined, 20),
    ]);
    const mem = process.memoryUsage();
    res.json({
      storageMode: store.mode,
      publicBaseUrl: config.publicBaseUrl,
      uptimeSec: Math.floor(process.uptime()),
      memoryMb: {
        rss: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
        limit: 512,
      },
      rateLimitRps: config.rateLimitRps,
      instances: instances.map((i) => ({
        ...i,
        hasQr: Boolean(baileys.getQrSnapshot(i.id).qrDataUrl),
      })),
      stats,
      recentEvents: webhooks.getRecentLiveEvents(25),
      recentDeliveries,
    });
  });

  // Real-time Server-Sent Events stream for Deck & Live Wire Ticker
  router.get('/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const send = (evt: LiveEvent) => {
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    };

    // Send connected marker + recent buffer
    send({
      id: 'init',
      type: 'state',
      tag: 'SYS',
      summary: `Live wire connected (${store.mode})`,
      timestamp: new Date().toISOString(),
    });

    const onLive = (evt: LiveEvent) => send(evt);
    webhooks.events.on('live', onLive);

    const heartbeat = setInterval(() => {
      res.write(': ping\n\n');
    }, 25_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      webhooks.events.off('live', onLive);
    });
  });

  // ---- Instances CRUD ----
  router.get('/instances', async (_req, res) => {
    const instances = await store.listInstances();
    res.json(
      instances.map((i) => ({
        ...i,
        qrDataUrl: baileys.getQrSnapshot(i.id).qrDataUrl,
      }))
    );
  });

  router.post('/instances', async (req, res) => {
    try {
      const name = String(req.body?.name || '').trim() || 'WhatsApp Line';
      const webhookUrl = typeof req.body?.webhookUrl === 'string' ? req.body.webhookUrl.trim() : '';
      if (webhookUrl) assertSafeHttpUrl(webhookUrl, !config.isProd);
      const delay = Number(req.body?.delaySendMessagesMilliseconds || 3000);
      const settings = mergeSettings(DEFAULT_INSTANCE_SETTINGS, {
        webhookUrl,
        delaySendMessagesMilliseconds: delay,
      });
      const created = await store.createInstance({
        name,
        apiToken: generateToken('pb_live_'),
        settings,
      });
      webhooks.emitLive({
        type: 'state',
        instanceId: created.id,
        tag: 'SYS',
        summary: `Created line ${created.name} (#${created.id})`,
      });
      if (!config.isTest) {
        void baileys.startInstance(created.id);
      }
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Create failed' });
    }
  });

  router.patch('/instances/:id/settings', async (req, res) => {
    try {
      const id = Number(req.params.id);
      const inst = await store.getInstance(id);
      if (!inst) {
        res.status(404).json({ error: 'Instance not found' });
        return;
      }
      const patch = (req.body || {}) as Record<string, unknown>;
      if (typeof patch.webhookUrl === 'string' && patch.webhookUrl.trim()) {
        assertSafeHttpUrl(patch.webhookUrl.trim(), !config.isProd);
      }
      const next = mergeSettings(inst.settings, patch);
      const updated = await store.updateInstanceSettings(id, next);
      webhooks.emitLive({
        type: 'state',
        instanceId: id,
        tag: 'SYS',
        summary: `Updated flow settings for #${id}`,
        meta: `${next.delaySendMessagesMilliseconds}ms`,
      });
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Update failed' });
    }
  });

  router.get('/instances/:id/qr', async (req, res) => {
    const id = Number(req.params.id);
    const inst = await store.getInstance(id);
    if (!inst) {
      res.status(404).json({ error: 'Instance not found' });
      return;
    }
    if (inst.state === 'authorized') {
      res.json({ type: 'alreadyLogged', state: inst.state, qrDataUrl: null });
      return;
    }
    let snap = baileys.getQrSnapshot(id);
    if (!snap.qrDataUrl && !config.isTest && req.query.start !== '0') {
      void baileys.startInstance(id);
    }
    res.json({
      type: snap.qrDataUrl ? 'qrCode' : 'loading',
      state: inst.state,
      qrDataUrl: snap.qrDataUrl,
      updatedAt: snap.updatedAt,
    });
  });

  router.post('/instances/:id/pair', async (req, res) => {
    try {
      const id = Number(req.params.id);
      const phone = normalizePhoneDigits(String(req.body?.phoneNumber || ''));
      if (!phone) {
        res.status(400).json({ error: 'phoneNumber is required' });
        return;
      }
      const code = await baileys.requestPairingCode(id, phone);
      res.json({ status: true, code });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Pairing failed' });
    }
  });

  router.post('/instances/:id/reboot', async (req, res) => {
    const id = Number(req.params.id);
    if (!config.isTest) void baileys.rebootInstance(id);
    res.json({ isReboot: true });
  });

  router.post('/instances/:id/logout', async (req, res) => {
    const id = Number(req.params.id);
    await baileys.logoutInstance(id);
    res.json({ isLogout: true });
  });

  router.delete('/instances/:id', async (req, res) => {
    const id = Number(req.params.id);
    await baileys.stopSocket(id);
    await Promise.all([
      store.clearOutgoingQueue(id),
      store.clearNotifications(id),
    ]);
    const ok = await store.softDeleteInstance(id);
    res.json({ deleted: ok });
  });

  router.post('/instances/:id/test-webhook', async (req, res) => {
    try {
      const id = Number(req.params.id);
      const inst = await store.getInstance(id);
      if (!inst) {
        res.status(404).json({ error: 'Instance not found' });
        return;
      }
      const result = await webhooks.sendTestPing(
        inst,
        typeof req.body?.webhookUrl === 'string' ? req.body.webhookUrl : undefined,
        typeof req.body?.webhookUrlToken === 'string' ? req.body.webhookUrlToken : undefined
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Ping failed' });
    }
  });

  // ---- Inbox / Chats ----
  router.get('/instances/:id/chats', async (req, res) => {
    const id = Number(req.params.id);
    const summaries = await store.listChatSummaries(id, 50);
    res.json(summaries);
  });

  router.get('/instances/:id/chats/:chatId/messages', async (req, res) => {
    const id = Number(req.params.id);
    const chatId = jidToChatId(chatIdToJid(decodeURIComponent(String(req.params.chatId))));
    const history = await store.getChatHistory(id, chatId, 80);
    res.json(history.reverse());
  });

  router.post('/instances/:id/send', async (req, res) => {
    try {
      const id = Number(req.params.id);
      const chatId = String(req.body?.chatId || '').trim();
      const message = String(req.body?.message || '').trim();
      if (!chatId || !message) {
        res.status(400).json({ error: 'chatId and message are required' });
        return;
      }
      const norm = jidToChatId(chatIdToJid(chatId));
      const result = await queue.enqueue(id, 'sendMessage', norm, { chatId: norm, message }, message);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Send failed' });
    }
  });

  // 1-click per-chat AI/n8n automation control (pause, resume, allow, block)
  router.post('/instances/:id/chats/:chatId/automation', async (req, res) => {
    try {
      const id = Number(req.params.id);
      const inst = await store.getInstance(id);
      if (!inst) {
        res.status(404).json({ error: 'Instance not found' });
        return;
      }
      const norm = jidToChatId(chatIdToJid(decodeURIComponent(String(req.params.chatId))));
      const action = String(req.body?.action || '');
      const paused = new Set(inst.settings.pausedChats || []);
      const allow = new Set(inst.settings.automationAllowlist || []);
      const block = new Set(inst.settings.automationBlocklist || []);

      switch (action) {
        case 'pause':
          paused.add(norm);
          break;
        case 'resume':
          paused.delete(norm);
          break;
        case 'allow':
          allow.add(norm);
          paused.delete(norm);
          block.delete(norm);
          break;
        case 'removeAllow':
          allow.delete(norm);
          break;
        case 'block':
          block.add(norm);
          allow.delete(norm);
          break;
        case 'removeBlock':
          block.delete(norm);
          break;
        default:
          res.status(400).json({ error: 'Invalid action (pause|resume|allow|removeAllow|block|removeBlock)' });
          return;
      }

      const next = mergeSettings(inst.settings, {
        pausedChats: [...paused],
        automationAllowlist: [...allow],
        automationBlocklist: [...block],
      });
      const updated = await store.updateInstanceSettings(id, next);
      webhooks.emitLive({
        type: 'state',
        instanceId: id,
        tag: 'SYS',
        summary: `Automation ${action} → ${norm}`,
      });
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Update failed' });
    }
  });

  // ---- Logs & Queues ----
  router.get('/webhooks/deliveries', async (req, res) => {
    const instanceId = req.query.instanceId ? Number(req.query.instanceId) : undefined;
    const rows = await store.listWebhookDeliveries(instanceId, 100);
    res.json(rows);
  });

  router.post('/webhooks/deliveries/:id/retry', async (req, res) => {
    const result = await webhooks.attemptDelivery(Number(req.params.id));
    res.json(result);
  });

  router.get('/instances/:id/queue', async (req, res) => {
    const id = Number(req.params.id);
    const jobs = await store.listPendingQueue(id, 100);
    res.json(jobs);
  });

  router.delete('/instances/:id/queue', async (req, res) => {
    const id = Number(req.params.id);
    const cleared = await store.clearOutgoingQueue(id);
    res.json({ cleared });
  });

  return router;
}
