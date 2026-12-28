import { config } from '../config.js';
import { logger } from '../logger.js';
import type { BaileysManager } from '../baileys/manager.js';
import type { DataStore } from '../store/types.js';
import type { QueueJobType } from '../types.js';
import { generateMessageId, nowSec } from '../utils.js';
import type { WebhookService } from './webhooks.js';

/**
 * Per-instance anti-ban FIFO outgoing message queue.
 * Spaces consecutive sends by `delaySendMessagesMilliseconds` (min 500ms).
 */
export class OutgoingQueueService {
  private store: DataStore;
  private baileys: BaileysManager;
  private webhooks: WebhookService;
  private timer: NodeJS.Timeout | null = null;
  private wakeTimer: NodeJS.Timeout | null = null;
  private draining = false;

  constructor(store: DataStore, baileys: BaileysManager, webhooks: WebhookService) {
    this.store = store;
    this.baileys = baileys;
    this.webhooks = webhooks;
  }

  private scheduleWake(delayMs: number): void {
    if (config.isTest) return;
    const clamped = Math.max(25, Math.min(delayMs, 60_000));
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = null;
      void this.drain();
    }, clamped);
  }

  start(): void {
    if (this.timer || config.isTest) return;
    // Recover any queue jobs orphaned in 'processing' if Render restarted mid-send, then drain once
    void this.store.resetStuckQueueJobs().then((n) => {
      if (n > 0) logger.info({ recovered: n }, 'Recovered stuck processing queue jobs');
      void this.drain();
    }).catch(() => {});
    // Idle safety poll every 5 min — real sends & retries wake precisely in 0-25ms via scheduleWake()
    this.timer = setInterval(() => {
      void this.drain();
    }, 300_000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
    }
  }

  async enqueue(
    instanceId: number,
    jobType: QueueJobType,
    chatId: string,
    payload: Record<string, unknown>,
    previewText: string
  ): Promise<{ idMessage: string; scheduledAt: string }> {
    const inst = await this.store.getInstance(instanceId);
    if (!inst) throw new Error(`Instance ${instanceId} not found`);

    // Enforce optional daily outgoing cap to reduce ban risk
    const dailyLimit = inst.settings.dailyMessageLimit || 0;
    if (dailyLimit > 0) {
      const sentToday = await this.store.countOutgoingSentToday(instanceId);
      if (sentToday >= dailyLimit) {
        throw new Error(`Daily outgoing limit reached (${sentToday}/${dailyLimit}). Raise it in n8n Automation.`);
      }
    }

    const delayMs = Math.max(500, inst.settings.delaySendMessagesMilliseconds || 3000);
    const lastScheduled = await this.store.getLastScheduledAt(instanceId);
    const now = Date.now();
    const nextTs = lastScheduled ? Math.max(now, lastScheduled.getTime() + delayMs) : now;
    const scheduledAt = new Date(nextTs).toISOString();
    const messageId = generateMessageId();

    await this.store.enqueueOutgoing({
      instanceId,
      jobType,
      chatId,
      payload,
      messageId,
      scheduledAt,
    });

    await this.store.upsertMessage({
      instanceId,
      messageId,
      chatId,
      direction: 'outgoing',
      senderJid: inst.wid || null,
      senderName: inst.name,
      messageType: jobType,
      textContent: previewText,
      mediaName: payload.fileName ? String(payload.fileName) : null,
      status: 'queued',
      rawPayload: payload,
      timestampSec: nowSec(),
    });

    this.webhooks.emitLive({
      type: 'queue',
      instanceId,
      tag: 'QUEUE',
      summary: `Queued ${jobType} → ${chatId}`,
      meta: `delay ${delayMs}ms`,
    });

    // Wake drain precisely when this job is due (0-25ms latency without 500ms idle polling!)
    if (!config.isTest) {
      this.scheduleWake(Math.max(0, nextTs - now) + 25);
    }

    return { idMessage: messageId, scheduledAt };
  }

  async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      const due = await this.store.listDueQueueJobs(10);
      let nextWakeMs: number | null = due.length >= 10 ? 500 : null;
      for (const job of due) {
        await this.store.updateQueueJob(job.id, { status: 'processing', attempts: job.attempts + 1 });
        try {
          const finalId = await this.baileys.executeOutgoingJob(job);
          await this.store.updateQueueJob(job.id, { status: 'sent', lastError: null });
          await this.store.updateMessageStatus(
            job.instanceId,
            job.messageId,
            'sent',
            undefined,
            finalId && finalId !== job.messageId ? finalId : undefined
          );
          this.webhooks.emitLive({
            type: 'message',
            instanceId: job.instanceId,
            tag: 'OUT',
            summary: `Sent ${job.jobType} → ${job.chatId}`,
            meta: finalId.slice(0, 10),
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Send failed';
          const nextAttempts = job.attempts + 1;
          const exhausted = nextAttempts >= 3;
          // Exponential retry backoff (5s, 15s) so transient reconnects don't burn all retries in 1.5s
          const backoffMs = nextAttempts === 1 ? 5_000 : 15_000;
          await this.store.updateQueueJob(job.id, {
            status: exhausted ? 'failed' : 'pending',
            attempts: nextAttempts,
            lastError: msg,
            scheduledAt: exhausted ? undefined : new Date(Date.now() + backoffMs).toISOString(),
          });
          if (!exhausted) {
            nextWakeMs = nextWakeMs === null ? backoffMs + 200 : Math.min(nextWakeMs, backoffMs + 200);
          }
          if (exhausted) {
            await this.store.updateMessageStatus(job.instanceId, job.messageId, 'failed');
          }
          logger.warn({ jobId: job.id, instanceId: job.instanceId, attempts: nextAttempts, err: msg }, 'Queue job failed');
        }
      }
      if (nextWakeMs !== null) {
        this.scheduleWake(nextWakeMs);
      }
    } finally {
      this.draining = false;
    }
  }
}
