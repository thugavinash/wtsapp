import { Router, type Request, type Response, type NextFunction } from 'express';
import { config } from '../config.js';
import { generateToken, safeEqual } from '../crypto.js';
import type { BaileysManager } from '../baileys/manager.js';
import type { AuditLogService } from '../services/audit.js';
import type { OutgoingQueueService } from '../services/queue.js';
import { BruteForceGuard } from '../services/rateLimit.js';
import { computeNextDailyRun, type SchedulerService } from '../services/scheduler.js';
import type { WebhookService } from '../services/webhooks.js';
import type { DataStore } from '../store/types.js';
import { DEFAULT_INSTANCE_SETTINGS, type LiveEvent } from '../types.js';
import {
  assertSafeHttpUrl,
  chatIdToJid,
  createSessionCookieValue,
  jidToChatId,
  mergeSettings,
  normalizePhoneDigits,
  parseCookies,
  verifySessionCookieValue,
} from '../utils.js';

const SESSION_COOKIE = 'pingbox_session';
const loginGuard = new BruteForceGuard(5, 5 * 60_000, 5 * 60_000);

function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function safeDecodeParam(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function parsePositiveInt(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function requireValidId(req: Request, res: Response, raw = req.params.id): number | null {
  const id = parsePositiveInt(raw);
  if (id === null) {
    res.status(400).json({ error: 'Invalid numeric ID' });
    return null;
  }
  return id;
}

function isAuthorizedRequest(req: Request): boolean {
  if (!config.adminApiKey) return !config.isProd;

  // 1) HttpOnly signed session cookie (preferred for browser & SSE)
  const cookies = parseCookies(req.headers.cookie);
  if (verifySessionCookieValue(config.adminApiKey, cookies[SESSION_COOKIE])) {
    return true;
  }

  // 2) Explicit header token (for CLI / automation / tests)
  const headerKey =
    (req.headers['x-admin-key'] as string | undefined) ||
    req.headers.authorization?.replace(/^Bearer\s+/i, '') ||
    // Allow query key only outside production (prevents prod proxy/access-log leaks)
    (!config.isProd && typeof req.query.key === 'string' ? req.query.key : '');

  return Boolean(headerKey && safeEqual(config.adminApiKey, headerKey.trim()));
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const secure = config.isProd || req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${7 * 24 * 3600}`,
  ];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res: Response): void {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
}

function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  if (!config.adminApiKey && config.isProd) {
    res.status(503).json({ error: 'ADMIN_API_KEY must be set in production' });
    return;
  }
  if (!isAuthorizedRequest(req)) {
    res.status(401).json({ error: 'Unauthorized — please sign in' });
    return;
  }
  next();
}

export function createAdminRouter(deps: {
  store: DataStore;
  baileys: BaileysManager;
  webhooks: WebhookService;
  queue: OutgoingQueueService;
  scheduler?: SchedulerService;
  audit: AuditLogService;
}): Router {
  const { store, baileys, webhooks, queue, scheduler, audit } = deps;
  const router = Router();

  // Public auth status check so UI knows whether to show login prompt
  router.get('/auth/status', (req, res) => {
    res.json({
      requiresKey: Boolean(config.adminApiKey),
      authenticated: isAuthorizedRequest(req),
      storageMode: store.mode,
      publicBaseUrl: config.publicBaseUrl,
    });
  });

  // Cookie login endpoint with IP brute-force protection
  router.post('/auth/login', (req, res) => {
    const ip = getClientIp(req);
    if (!config.adminApiKey) {
      res.json({ ok: true, requiresKey: false });
      return;
    }
    const check = loginGuard.check(ip);
    if (check.blocked) {
      audit.record({ action: 'login_locked', ip, detail: `retry in ${check.retryAfterSec}s` });
      res.status(429).json({
        error: `Too many failed attempts. Try again in ${check.retryAfterSec}s.`,
      });
      return;
    }
    const key = String(req.body?.key || '').trim();
    if (!key || !safeEqual(config.adminApiKey, key)) {
      const fail = loginGuard.recordFailure(ip);
      audit.record({
        action: fail.locked ? 'login_locked' : 'login_fail',
        ip,
        detail: fail.locked ? `locked ${fail.retryAfterSec}s` : 'invalid key',
      });
      res.status(fail.locked ? 429 : 401).json({
        error: fail.locked
          ? `Account locked for ${fail.retryAfterSec}s after repeated failures.`
          : 'Invalid admin key',
      });
      return;
    }
    loginGuard.reset(ip);
    setSessionCookie(req, res, createSessionCookieValue(config.adminApiKey));
    audit.record({ action: 'login_ok', ip });
    res.json({ ok: true });
  });

  router.post('/auth/logout', (req, res) => {
    clearSessionCookie(res);
    audit.record({ action: 'logout', ip: getClientIp(req) });
    res.json({ ok: true });
  });

  // Protect all remaining dashboard endpoints
  router.use(requireAdminAuth);

  router.get('/audit', (req, res) => {
    const raw = Number(req.query.limit || 50);
    const limit = Number.isFinite(raw) ? Math.min(200, Math.max(1, Math.round(raw))) : 50;
    res.json(audit.list(limit));
  });

  router.get('/overview', async (_req, res) => {
    const [instances, stats, recentDeliveries, scheduledJobs] = await Promise.all([
      store.listInstances(),
      store.getStats(),
      store.listWebhookDeliveries(undefined, 20),
      store.listScheduledJobs().catch(() => []),
    ]);
    const mem = process.memoryUsage();
    res.json({
      storageMode: store.mode,
      publicBaseUrl: config.publicBaseUrl,
      geminiConfigured: Boolean(config.geminiApiKey),
      schedulerCount: scheduledJobs.filter((j) => j.enabled).length,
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
      audit.record({
        action: 'instance_created',
        ip: getClientIp(req),
        target: `#${created.id}`,
        detail: created.name,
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
      const id = requireValidId(req, res);
      if (id === null) return;
      const inst = await store.getInstance(id);
      if (!inst) {
        res.status(404).json({ error: 'Instance not found' });
        return;
      }
      const patch = (req.body || {}) as Record<string, unknown>;
      if (typeof patch.webhookUrl === 'string' && patch.webhookUrl.trim()) {
        assertSafeHttpUrl(patch.webhookUrl.trim(), !config.isProd);
      }
      if (typeof patch.disconnectAlertUrl === 'string' && patch.disconnectAlertUrl.trim()) {
        assertSafeHttpUrl(patch.disconnectAlertUrl.trim(), !config.isProd);
      }
      const next = mergeSettings(inst.settings, patch);
      const updated = await store.updateInstanceSettings(id, next);
      audit.record({ action: 'settings_updated', ip: getClientIp(req), target: `#${id}` });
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
    const id = requireValidId(req, res);
    if (id === null) return;
    const inst = await store.getInstance(id);
    if (!inst) {
      res.status(404).json({ error: 'Instance not found' });
      return;
    }
    if (inst.state === 'authorized') {
      res.json({ type: 'alreadyLogged', state: inst.state, qrDataUrl: null });
      return;
    }
    const snap = baileys.getQrSnapshot(id);
    if (!snap.qrDataUrl && !snap.connecting && !config.isTest && req.query.start !== '0') {
      void baileys.startInstance(id);
    }
    res.json({
      type: snap.qrDataUrl ? 'qrCode' : 'loading',
      state: inst.state,
      qrDataUrl: snap.qrDataUrl,
      updatedAt: snap.updatedAt,
      expiresAt: snap.expiresAt,
      lastError: snap.lastError,
      connecting: snap.connecting,
    });
  });

  router.post('/instances/:id/rotate-token', async (req, res) => {
    try {
      const id = requireValidId(req, res);
      if (id === null) return;
      const inst = await store.getInstance(id);
      if (!inst) {
        res.status(404).json({ error: 'Instance not found' });
        return;
      }
      const newToken = generateToken('pb_live_');
      const updated = await store.updateInstanceToken(id, newToken);
      audit.record({ action: 'token_rotated', ip: getClientIp(req), target: `#${id}` });
      webhooks.emitLive({
        type: 'state',
        instanceId: id,
        tag: 'SYS',
        summary: `Rotated API token for #${id}`,
      });
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Rotate failed' });
    }
  });

  router.post('/instances/:id/pair', async (req, res) => {
    try {
      const id = requireValidId(req, res);
      if (id === null) return;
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
    const id = requireValidId(req, res);
    if (id === null) return;
    const resetAuth = req.query.reset === '1' || req.body?.reset === true;
    if (!config.isTest) void baileys.rebootInstance(id, resetAuth);
    res.json({ isReboot: true, resetAuth });
  });

  router.post('/instances/:id/logout', async (req, res) => {
    const id = requireValidId(req, res);
    if (id === null) return;
    await baileys.logoutInstance(id);
    res.json({ isLogout: true });
  });

  router.delete('/instances/:id', async (req, res) => {
    const id = requireValidId(req, res);
    if (id === null) return;
    await baileys.stopSocket(id);
    await Promise.all([
      store.clearOutgoingQueue(id),
      store.clearNotifications(id),
      store.cancelPendingWebhookRetries(id),
    ]);
    const ok = await store.softDeleteInstance(id);
    if (ok) {
      audit.record({ action: 'instance_deleted', ip: getClientIp(req), target: `#${id}` });
    }
    res.json({ deleted: ok });
  });

  router.post('/instances/:id/test-webhook', async (req, res) => {
    try {
      const id = requireValidId(req, res);
      if (id === null) return;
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

  const avatarCache = new Map<string, { url: string; expiresAt: number }>();

  // ---- Inbox / Chats ----
  router.get('/instances/:id/chats', async (req, res) => {
    const id = requireValidId(req, res);
    if (id === null) return;
    const summaries = await store.listChatSummaries(id, 3000);
    res.json(summaries);
  });

  router.get('/instances/:id/chats/:chatId/messages', async (req, res) => {
    const id = requireValidId(req, res);
    if (id === null) return;
    const decoded = safeDecodeParam(String(req.params.chatId));
    if (!decoded) {
      res.status(400).json({ error: 'Invalid chatId encoding' });
      return;
    }
    try {
      const chatId = jidToChatId(chatIdToJid(decoded));
      const history = await store.getChatHistory(id, chatId, 120);
      res.json(history.reverse());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid chatId' });
    }
  });

  router.get('/instances/:id/avatar', async (req, res) => {
    try {
      const id = requireValidId(req, res);
      if (id === null) return;
      const rawChat = String(req.query.chatId || '').trim();
      if (!rawChat) {
        res.json({ urlAvatar: '' });
        return;
      }
      const chatId = jidToChatId(chatIdToJid(rawChat));
      const key = `${id}::${chatId}`;
      const cached = avatarCache.get(key);
      if (cached && cached.expiresAt > Date.now()) {
        res.json({ urlAvatar: cached.url });
        return;
      }
      const urlAvatar = await baileys.getAvatar(id, chatId).catch(() => '');
      const now = Date.now();
      if (avatarCache.size > 500) {
        for (const [k, v] of avatarCache) {
          if (v.expiresAt <= now) avatarCache.delete(k);
        }
        if (avatarCache.size > 1000) avatarCache.clear();
      }
      avatarCache.set(key, { url: urlAvatar, expiresAt: now + 10 * 60_000 });
      res.json({ urlAvatar });
    } catch {
      res.json({ urlAvatar: '' });
    }
  });

  router.get('/instances/:id/media', async (req, res) => {
    try {
      const id = requireValidId(req, res);
      if (id === null) return;
      const key = String(req.query.key || '').trim();
      if (!key || key.includes('..') || !key.startsWith(`${id}/`)) {
        res.status(403).json({ error: 'Forbidden media path' });
        return;
      }
      const file = await store.downloadMedia(key);
      if (!file) {
        res.status(404).json({ error: 'Media not found' });
        return;
      }
      res.setHeader('Content-Type', file.mimeType);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(file.buffer);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Media error' });
    }
  });

  router.post('/instances/:id/chats/:chatId/read', async (req, res) => {
    try {
      const id = requireValidId(req, res);
      if (id === null) return;
      const decoded = safeDecodeParam(String(req.params.chatId));
      if (!decoded) {
        res.json({ ok: false });
        return;
      }
      const chatId = jidToChatId(chatIdToJid(decoded));
      await baileys.readChat(id, chatId).catch(() => {});
      res.json({ ok: true });
    } catch {
      res.json({ ok: false });
    }
  });

  router.post('/instances/:id/send', async (req, res) => {
    try {
      const id = requireValidId(req, res);
      if (id === null) return;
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
      const id = requireValidId(req, res);
      if (id === null) return;
      const inst = await store.getInstance(id);
      if (!inst) {
        res.status(404).json({ error: 'Instance not found' });
        return;
      }
      const decoded = safeDecodeParam(String(req.params.chatId));
      if (!decoded) {
        res.status(400).json({ error: 'Invalid chatId encoding' });
        return;
      }
      const norm = jidToChatId(chatIdToJid(decoded));
      const action = String(req.body?.action || '');
      const paused = new Set(inst.settings.pausedChats || []);
      const pausedUntil = { ...(inst.settings.pausedUntil || {}) };
      const allow = new Set(inst.settings.automationAllowlist || []);
      const block = new Set(inst.settings.automationBlocklist || []);

      switch (action) {
        case 'pause':
          paused.add(norm);
          break;
        case 'resume':
          paused.delete(norm);
          delete pausedUntil[norm];
          break;
        case 'allow':
          allow.add(norm);
          paused.delete(norm);
          delete pausedUntil[norm];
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
        pausedUntil,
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

  // Per-chat AI note + pin/unpin favorite chat
  router.post('/instances/:id/chats/:chatId/meta', async (req, res) => {
    try {
      const id = requireValidId(req, res);
      if (id === null) return;
      const inst = await store.getInstance(id);
      if (!inst) {
        res.status(404).json({ error: 'Instance not found' });
        return;
      }
      const decoded = safeDecodeParam(String(req.params.chatId));
      if (!decoded) {
        res.status(400).json({ error: 'Invalid chatId encoding' });
        return;
      }
      const norm = jidToChatId(chatIdToJid(decoded));
      const patch: Record<string, unknown> = {};
      if (typeof req.body?.pinned === 'boolean') {
        const pins = new Set(inst.settings.pinnedChats || []);
        if (req.body.pinned) pins.add(norm);
        else pins.delete(norm);
        patch.pinnedChats = [...pins];
      }
      if (req.body?.aiNote !== undefined) {
        const notes = { ...(inst.settings.contactNotes || {}) };
        const clean = String(req.body.aiNote || '').trim().slice(0, 500);
        if (clean) notes[norm] = clean;
        else delete notes[norm];
        patch.contactNotes = notes;
      }
      const next = mergeSettings(inst.settings, patch);
      const updated = await store.updateInstanceSettings(id, next);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Update failed' });
    }
  });

  // ---- Built-in Scheduler (AI News Digest & Scheduled Messages) ----
  router.get('/scheduler', async (req, res) => {
    let instanceId: number | undefined;
    if (req.query.instanceId !== undefined && req.query.instanceId !== '') {
      const parsed = parsePositiveInt(req.query.instanceId);
      if (parsed === null) {
        res.status(400).json({ error: 'Invalid instanceId' });
        return;
      }
      instanceId = parsed;
    }
    const jobs = await store.listScheduledJobs(instanceId);
    res.json(jobs);
  });

  router.post('/scheduler', async (req, res) => {
    try {
      const instanceId = parsePositiveInt(req.body?.instanceId);
      if (instanceId === null) {
        res.status(400).json({ error: 'Valid instanceId is required' });
        return;
      }
      const inst = await store.getInstance(instanceId);
      if (!inst) {
        res.status(404).json({ error: 'Instance not found' });
        return;
      }
      const jobKind = req.body?.jobKind === 'ai_digest' ? 'ai_digest' : 'message';
      const scheduleType = req.body?.scheduleType === 'once' ? 'once' : 'daily';
      const title = String(req.body?.title || (jobKind === 'ai_digest' ? 'Daily AI News Digest' : 'Scheduled Message')).trim();
      const rawChat = String(req.body?.chatId || '').trim();
      if (!rawChat) {
        res.status(400).json({ error: 'Target chatId/phone is required' });
        return;
      }
      const chatId = jidToChatId(chatIdToJid(rawChat));
      const timezone = String(req.body?.timezone || 'Asia/Kolkata').trim();
      try {
        Intl.DateTimeFormat('en-US', { timeZone: timezone });
      } catch {
        res.status(400).json({ error: `Invalid timezone: ${timezone}` });
        return;
      }
      const payload = (req.body?.payload && typeof req.body.payload === 'object' ? req.body.payload : {}) as Record<string, unknown>;
      if (jobKind === 'message' && !String(payload.message || '').trim()) {
        res.status(400).json({ error: 'Message text is required for scheduled message jobs' });
        return;
      }
      let cronTimes: string[] = [];
      let runAt: string | null = null;
      let nextRunAt: string;
      if (scheduleType === 'once') {
        const rawRunAt = req.body?.runAt ? String(req.body.runAt).trim() : '';
        const parsedMs = rawRunAt ? Date.parse(rawRunAt) : NaN;
        if (!rawRunAt || Number.isNaN(parsedMs)) {
          res.status(400).json({ error: 'Valid runAt date/time is required for one-time jobs' });
          return;
        }
        runAt = new Date(parsedMs).toISOString();
        nextRunAt = runAt;
      } else {
        const rawTimes = Array.isArray(req.body?.cronTimes)
          ? req.body.cronTimes.map((t: unknown) => String(t).trim()).filter((t: string) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(t))
          : ['07:30', '19:30'];
        if (rawTimes.length === 0) {
          res.status(400).json({ error: 'Provide at least one valid HH:MM time for daily schedule' });
          return;
        }
        cronTimes = rawTimes;
        nextRunAt = computeNextDailyRun(cronTimes, timezone);
      }
      const created = await store.createScheduledJob({
        instanceId,
        jobKind,
        title,
        chatId,
        payload,
        scheduleType,
        runAt,
        cronTimes,
        timezone,
        enabled: req.body?.enabled !== false,
        nextRunAt,
      });
      scheduler?.markDirty();
      audit.record({ action: 'scheduler_created', ip: getClientIp(req), target: `#${created.id}`, detail: created.title });
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed creating scheduled job' });
    }
  });

  router.patch('/scheduler/:id', async (req, res) => {
    try {
      const id = requireValidId(req, res);
      if (id === null) return;
      const existing = await store.getScheduledJob(id);
      if (!existing) {
        res.status(404).json({ error: 'Scheduled job not found' });
        return;
      }
      const patch: Record<string, unknown> = {};
      if (typeof req.body?.title === 'string') patch.title = req.body.title.trim();
      if (typeof req.body?.chatId === 'string' && req.body.chatId.trim()) {
        patch.chatId = jidToChatId(chatIdToJid(req.body.chatId.trim()));
      }
      if (req.body?.payload && typeof req.body.payload === 'object') patch.payload = req.body.payload;
      if (typeof req.body?.enabled === 'boolean') patch.enabled = req.body.enabled;
      const nextTz =
        typeof req.body?.timezone === 'string' && req.body.timezone.trim()
          ? req.body.timezone.trim()
          : existing.timezone;
      try {
        Intl.DateTimeFormat('en-US', { timeZone: nextTz });
      } catch {
        res.status(400).json({ error: `Invalid timezone: ${nextTz}` });
        return;
      }
      if (req.body?.timezone !== undefined) patch.timezone = nextTz;
      const nextType =
        req.body?.scheduleType === 'once' || req.body?.scheduleType === 'daily'
          ? req.body.scheduleType
          : existing.scheduleType;
      patch.scheduleType = nextType;
      if (nextType === 'once' && req.body?.runAt !== undefined) {
        const parsedMs = Date.parse(String(req.body.runAt));
        if (Number.isNaN(parsedMs)) {
          res.status(400).json({ error: 'Invalid runAt date/time' });
          return;
        }
        const iso = new Date(parsedMs).toISOString();
        patch.runAt = iso;
        patch.nextRunAt = iso;
      } else if (nextType === 'daily' && Array.isArray(req.body?.cronTimes)) {
        const times = req.body.cronTimes
          .map((t: unknown) => String(t).trim())
          .filter((t: string) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(t));
        if (times.length === 0) {
          res.status(400).json({ error: 'Provide at least one valid HH:MM time' });
          return;
        }
        patch.cronTimes = times;
        patch.nextRunAt = computeNextDailyRun(times, nextTz);
      }
      const updated = await store.updateScheduledJob(id, patch);
      scheduler?.markDirty();
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Update failed' });
    }
  });

  router.delete('/scheduler/:id', async (req, res) => {
    const id = requireValidId(req, res);
    if (id === null) return;
    const ok = await store.deleteScheduledJob(id);
    res.json({ deleted: ok });
  });

  router.post('/scheduler/:id/run', async (req, res) => {
    try {
      const id = requireValidId(req, res);
      if (id === null) return;
      if (!scheduler) {
        res.status(503).json({ error: 'Scheduler service not initialized' });
        return;
      }
      const result = await scheduler.runNow(id);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Run failed' });
    }
  });

  // ---- Maintenance / 1-click DB Cleanup ----
  router.post('/system/purge', async (req, res) => {
    try {
      const days = req.body?.olderThanDays !== undefined ? Number(req.body.olderThanDays) : 3;
      const result = await store.purgeOldLogs(Number.isFinite(days) ? days : 3);
      audit.record({
        action: 'db_purged',
        ip: getClientIp(req),
        detail: `notes=${result.notifications} wh=${result.deliveries} media=${result.media}`,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Purge failed' });
    }
  });

  // ---- Logs & Queues ----
  router.get('/webhooks/deliveries', async (req, res) => {
    let instanceId: number | undefined;
    if (req.query.instanceId !== undefined && req.query.instanceId !== '') {
      const parsed = parsePositiveInt(req.query.instanceId);
      if (parsed === null) {
        res.status(400).json({ error: 'Invalid instanceId' });
        return;
      }
      instanceId = parsed;
    }
    const rawLimit = Number(req.query.limit || 100);
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.round(rawLimit))) : 100;
    const rows = await store.listWebhookDeliveries(instanceId, limit);
    res.json(rows);
  });

  router.post('/webhooks/deliveries/:id/retry', async (req, res) => {
    const id = requireValidId(req, res);
    if (id === null) return;
    const result = await webhooks.attemptDelivery(id);
    res.json(result);
  });

  router.get('/instances/:id/queue', async (req, res) => {
    const id = requireValidId(req, res);
    if (id === null) return;
    const jobs = await store.listPendingQueue(id, 100);
    res.json(jobs);
  });

  router.delete('/instances/:id/queue', async (req, res) => {
    const id = requireValidId(req, res);
    if (id === null) return;
    const cleared = await store.clearOutgoingQueue(id);
    res.json({ cleared });
  });

  return router;
}
