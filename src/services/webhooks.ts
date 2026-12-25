import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { config } from '../config.js';
import { logger } from '../logger.js';
import type { DataStore } from '../store/types.js';
import type { InstanceSettings, LiveEvent, WaInstanceRecord } from '../types.js';
import { assertSafeHttpUrlResolved, evaluateAutomationFilter, signWebhookPayload } from '../utils.js';

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export class WebhookService {
  readonly events = new EventEmitter();
  private store: DataStore;
  private retryTimer: NodeJS.Timeout | null = null;
  private processingRetries = false;
  private recentEvents: LiveEvent[] = [];

  constructor(store: DataStore) {
    this.store = store;
    this.events.setMaxListeners(100);
  }

  start(): void {
    if (this.retryTimer || config.isTest) return;
    this.retryTimer = setInterval(() => {
      void this.processDueRetries();
    }, 15_000);
  }

  stop(): void {
    if (this.retryTimer) {
      clearInterval(this.retryTimer);
      this.retryTimer = null;
    }
  }

  getRecentLiveEvents(limit = 40): LiveEvent[] {
    return this.recentEvents.slice(0, limit);
  }

  emitLive(evt: Omit<LiveEvent, 'id' | 'timestamp'>): LiveEvent {
    const full: LiveEvent = {
      ...evt,
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
    };
    this.recentEvents.unshift(full);
    if (this.recentEvents.length > 80) {
      this.recentEvents.length = 80;
    }
    this.events.emit('live', full);
    return full;
  }

  private isEventEnabled(settings: InstanceSettings, webhookType: string): boolean {
    switch (webhookType) {
      case 'incomingMessageReceived':
        return settings.incomingWebhook === 'yes';
      case 'outgoingMessageReceived':
        return settings.outgoingMessageWebhook === 'yes';
      case 'outgoingAPIMessageReceived':
        return settings.outgoingAPIMessageWebhook === 'yes';
      case 'outgoingMessageStatus':
        return settings.outgoingWebhook === 'yes';
      case 'stateInstanceChanged':
        return settings.stateWebhook === 'yes';
      case 'editedMessageReceived':
        return settings.editedMessageWebhook === 'yes';
      case 'deletedMessageReceived':
        return settings.deletedMessageWebhook === 'yes';
      case 'incomingCall':
        return settings.incomingCallWebhook === 'yes';
      default:
        return true;
    }
  }

  /**
   * Queues event into BOTH:
   * 1) FIFO Polling queue (`wa_notifications` -> receiveNotification / deleteNotification)
   * 2) Push Webhook delivery queue (`wa_webhook_deliveries` -> immediate POST + 60s retries for 24h)
   */
  async dispatch(
    instance: WaInstanceRecord,
    webhookType: string,
    payload: Record<string, unknown>
  ): Promise<void> {
    if (!this.isEventEnabled(instance.settings, webhookType)) {
      return;
    }

    // Apply per-instance automation mode, ignoreGroups & per-chat pause controls
    const senderData = payload.senderData as { chatId?: string } | undefined;
    const chatId =
      senderData?.chatId ||
      (typeof payload.chatId === 'string' ? payload.chatId : undefined) ||
      (typeof payload.from === 'string' ? payload.from : undefined);
    const gate = evaluateAutomationFilter(instance.settings, chatId, webhookType);
    if (!gate.allowed) {
      this.emitLive({
        type: 'webhook',
        instanceId: instance.id,
        tag: 'SYS',
        summary: `Skipped ${webhookType} for ${chatId || 'unknown'}`,
        meta: gate.reason,
      });
      return;
    }

    const fullPayload: Record<string, unknown> = {
      typeWebhook: webhookType,
      instanceData: {
        idInstance: instance.id,
        wid: instance.wid || '',
        typeInstance: 'whatsapp',
      },
      timestamp: Math.floor(Date.now() / 1000),
      ...payload,
    };

    // Always push to polling queue so n8n Schedule trigger works too
    await this.store.pushNotification(instance.id, webhookType, fullPayload);

    this.emitLive({
      type: 'webhook',
      instanceId: instance.id,
      tag: webhookType === 'incomingMessageReceived' ? 'IN' : webhookType.startsWith('outgoing') ? 'OUT' : 'WH',
      summary: `${webhookType} (#${instance.id})`,
      meta: instance.settings.webhookUrl ? 'pushing' : 'queued (poll)',
      payload: fullPayload,
    });

    const targetUrl = instance.settings.webhookUrl.trim();
    if (!targetUrl) return;

    const delivery = await this.store.createWebhookDelivery({
      instanceId: instance.id,
      webhookType,
      targetUrl,
      payload: fullPayload,
      expiresAt: new Date(Date.now() + TWENTY_FOUR_HOURS_MS).toISOString(),
    });

    // Fire-and-forget immediate attempt (retries handled by timer)
    void this.attemptDelivery(delivery.id, instance.settings.webhookUrlToken);
  }

  async attemptDelivery(deliveryId: number, tokenOverride?: string): Promise<{
    ok: boolean;
    statusCode: number | null;
    latencyMs: number;
    error?: string;
  }> {
    const rec = await this.store.getWebhookDelivery(deliveryId);
    if (!rec) return { ok: false, statusCode: null, latencyMs: 0, error: 'Delivery record missing' };

    const instance = await this.store.getInstance(rec.instanceId);
    const authToken = tokenOverride ?? instance?.settings.webhookUrlToken ?? '';
    const start = Date.now();
    const attempts = rec.attempts + 1;

    try {
      const safeUrl = await assertSafeHttpUrlResolved(rec.targetUrl, !config.isProd);
      const rawBody = JSON.stringify(rec.payload);
      const tsSec = Math.floor(Date.now() / 1000);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'User-Agent': 'PINGBOX-Webhook/1.0',
        'X-Pingbox-Timestamp': String(tsSec),
      };
      if (authToken) {
        headers.Authorization = authToken;
        headers['X-Pingbox-Token'] = authToken;
        headers['X-Pingbox-Signature'] = signWebhookPayload(authToken, tsSec, rawBody);
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), config.webhookTimeoutMs);
      let res: Response;
      try {
        res = await fetch(safeUrl.toString(), {
          method: 'POST',
          headers,
          body: rawBody,
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }

      const latencyMs = Date.now() - start;
      if (res.ok) {
        await this.store.updateWebhookDelivery(rec.id, {
          status: 'delivered',
          responseCode: res.status,
          latencyMs,
          attempts,
          lastError: null,
          deliveredAt: new Date().toISOString(),
        });
        this.emitLive({
          type: 'webhook',
          instanceId: rec.instanceId,
          tag: 'WH',
          summary: `POST ${rec.webhookType} → ${res.status}`,
          meta: `${latencyMs}ms`,
        });
        return { ok: true, statusCode: res.status, latencyMs };
      }

      const errMsg = `HTTP ${res.status}`;
      const expired = Date.now() >= Date.parse(rec.expiresAt);
      await this.store.updateWebhookDelivery(rec.id, {
        status: expired ? 'failed' : 'retrying',
        responseCode: res.status,
        latencyMs,
        attempts,
        lastError: errMsg,
        nextRetryAt: new Date(Date.now() + config.webhookRetryIntervalMs).toISOString(),
      });
      this.emitLive({
        type: 'webhook',
        instanceId: rec.instanceId,
        tag: 'WH',
        summary: `POST ${rec.webhookType} → ${res.status} (${expired ? 'failed' : 'retry 60s'})`,
        meta: `${latencyMs}ms`,
      });
      return { ok: false, statusCode: res.status, latencyMs, error: errMsg };
    } catch (err) {
      const latencyMs = Date.now() - start;
      const errMsg = err instanceof Error ? err.message : 'Network error';
      const expired = Date.now() >= Date.parse(rec.expiresAt);
      await this.store.updateWebhookDelivery(rec.id, {
        status: expired ? 'failed' : 'retrying',
        responseCode: null,
        latencyMs,
        attempts,
        lastError: errMsg,
        nextRetryAt: new Date(Date.now() + config.webhookRetryIntervalMs).toISOString(),
      });
      logger.warn({ deliveryId: rec.id, err: errMsg }, 'Webhook delivery failed');
      return { ok: false, statusCode: null, latencyMs, error: errMsg };
    }
  }

  async sendTestPing(instance: WaInstanceRecord, overrideUrl?: string, overrideToken?: string) {
    const targetUrl = (overrideUrl ?? instance.settings.webhookUrl).trim();
    if (!targetUrl) {
      throw new Error('webhookUrl is required');
    }
    const safeUrl = await assertSafeHttpUrlResolved(targetUrl, !config.isProd);
    const token = overrideToken ?? instance.settings.webhookUrlToken;
    const tsSec = Math.floor(Date.now() / 1000);
    const payload = {
      typeWebhook: 'ping',
      instanceData: {
        idInstance: instance.id,
        wid: instance.wid || '',
        typeInstance: 'whatsapp',
      },
      timestamp: tsSec,
      message: 'PINGBOX test signal for n8n verification',
    };
    const rawBody = JSON.stringify(payload);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'PINGBOX-Webhook/1.0',
      'X-Pingbox-Timestamp': String(tsSec),
    };
    if (token) {
      headers.Authorization = token;
      headers['X-Pingbox-Token'] = token;
      headers['X-Pingbox-Signature'] = signWebhookPayload(token, tsSec, rawBody);
    }

    const start = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), config.webhookTimeoutMs);
    try {
      const res = await fetch(safeUrl.toString(), {
        method: 'POST',
        headers,
        body: rawBody,
        signal: controller.signal,
      });
      const latencyMs = Date.now() - start;
      const bodyText = await res.text().catch(() => '');
      this.emitLive({
        type: 'webhook',
        instanceId: instance.id,
        tag: 'WH',
        summary: `TEST ping → ${res.status}`,
        meta: `${latencyMs}ms`,
      });
      return {
        delivered: res.ok,
        statusCode: res.status,
        latencyMs,
        target: safeUrl.toString(),
        responsePreview: bodyText.slice(0, 300),
        payload,
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  async sendDisconnectAlert(instance: WaInstanceRecord, state: string, reason: string): Promise<void> {
    const targetUrl = (instance.settings.disconnectAlertUrl || '').trim();
    if (!targetUrl) return;
    try {
      const safeUrl = await assertSafeHttpUrlResolved(targetUrl, !config.isProd);
      const tsSec = Math.floor(Date.now() / 1000);
      const payload = {
        typeWebhook: 'disconnectAlert',
        instanceData: {
          idInstance: instance.id,
          name: instance.name,
          wid: instance.wid || '',
        },
        state,
        reason,
        text: `PINGBOX Alert: "${instance.name}" (#${instance.id}) disconnected (${state}: ${reason})`,
        timestamp: tsSec,
      };
      const rawBody = JSON.stringify(payload);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'User-Agent': 'PINGBOX-Webhook/1.0',
        'X-Pingbox-Timestamp': String(tsSec),
      };
      if (instance.settings.webhookUrlToken) {
        headers['X-Pingbox-Signature'] = signWebhookPayload(instance.settings.webhookUrlToken, tsSec, rawBody);
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), config.webhookTimeoutMs);
      try {
        await fetch(safeUrl.toString(), { method: 'POST', headers, body: rawBody, signal: controller.signal });
      } finally {
        clearTimeout(timeout);
      }
    } catch (err) {
      logger.warn({ instanceId: instance.id, err }, 'Disconnect alert delivery failed');
    }
  }

  async processDueRetries(): Promise<void> {
    if (this.processingRetries) return;
    this.processingRetries = true;
    try {
      const due = await this.store.listDueWebhookRetries(15);
      for (const rec of due) {
        await this.attemptDelivery(rec.id);
      }
    } catch (err) {
      logger.error({ err }, 'Error processing webhook retries');
    } finally {
      this.processingRetries = false;
    }
  }
}
