import crypto from 'node:crypto';
import type { AuditEvent } from '../types.js';

/**
 * Bounded in-memory security audit log (never stores secrets, keys, or tokens).
 */
export class AuditLogService {
  private entries: AuditEvent[] = [];
  private maxEntries = 200;

  record(input: { action: string; ip?: string; target?: string; detail?: string }): AuditEvent {
    const evt: AuditEvent = {
      id: crypto.randomUUID(),
      action: input.action,
      ip: input.ip || 'unknown',
      target: input.target,
      detail: input.detail,
      timestamp: new Date().toISOString(),
    };
    this.entries.unshift(evt);
    if (this.entries.length > this.maxEntries) {
      this.entries.length = this.maxEntries;
    }
    return evt;
  }

  list(limit = 50): AuditEvent[] {
    return this.entries.slice(0, Math.min(200, Math.max(1, limit)));
  }
}
