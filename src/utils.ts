import crypto from 'node:crypto';
import type { InstanceSettings } from './types.js';

/**
 * Convert Green-API chatId (`919876543210@c.us`, `120363...@g.us`, `123@lid`, `status@broadcast`)
 * into Baileys JID (`919876543210@s.whatsapp.net`, `120363...@g.us`, etc.).
 */
export function chatIdToJid(chatId: string): string {
  const trimmed = chatId.trim();
  if (!trimmed) throw new Error('chatId is required');
  if (trimmed === 'status@broadcast') return trimmed;
  if (trimmed.endsWith('@c.us')) {
    return `${trimmed.slice(0, -5).replace(/\D/g, '')}@s.whatsapp.net`;
  }
  if (trimmed.endsWith('@s.whatsapp.net') || trimmed.endsWith('@g.us') || trimmed.endsWith('@lid')) {
    return trimmed;
  }
  // Bare phone number
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) throw new Error(`Invalid chatId: ${chatId}`);
  return `${digits}@s.whatsapp.net`;
}

/**
 * Convert Baileys JID into Green-API chatId (`@c.us`, `@g.us`, `@lid`).
 */
export function jidToChatId(jid: string | null | undefined): string {
  if (!jid) return '';
  // Strip device suffix first (e.g. 919876543210:12@s.whatsapp.net -> 919876543210@s.whatsapp.net)
  let clean = jid;
  const colonIdx = clean.indexOf(':');
  const atIdx = clean.indexOf('@');
  if (colonIdx !== -1 && atIdx > colonIdx) {
    clean = `${clean.slice(0, colonIdx)}${clean.slice(atIdx)}`;
  }
  if (clean.endsWith('@s.whatsapp.net')) {
    return `${clean.slice(0, -15)}@c.us`;
  }
  return clean;
}

export function normalizePhoneDigits(phone: string | number): string {
  return String(phone).replace(/\D/g, '');
}

export function generateMessageId(): string {
  return `3EB0${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
}

export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * Basic SSRF guard for user-supplied webhook/media URLs.
 * Allows http/https only; in production blocks loopback/link-local metadata IPs.
 */
export function assertSafeHttpUrl(rawUrl: string, allowLocal = false): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only http/https URLs are allowed');
  }
  if (!allowLocal) {
    const host = url.hostname.toLowerCase();
    const blocked =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '169.254.169.254' ||
      host.endsWith('.internal') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host);
    if (blocked) {
      throw new Error(`Blocked internal URL host: ${host}`);
    }
  }
  return url;
}

export function normalizeChatIdList(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out = new Set<string>();
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    try {
      out.add(jidToChatId(chatIdToJid(trimmed)));
    } catch {
      // skip invalid entry
    }
  }
  return [...out];
}

export function mergeSettings(
  current: InstanceSettings,
  patch: Partial<InstanceSettings>
): InstanceSettings {
  const next: InstanceSettings = {
    ...current,
    automationAllowlist: [...(current.automationAllowlist || [])],
    automationBlocklist: [...(current.automationBlocklist || [])],
    pausedChats: [...(current.pausedChats || [])],
  };
  if (typeof patch.webhookUrl === 'string') next.webhookUrl = patch.webhookUrl.trim();
  if (typeof patch.webhookUrlToken === 'string') next.webhookUrlToken = patch.webhookUrlToken;
  if (typeof patch.delaySendMessagesMilliseconds === 'number' && Number.isFinite(patch.delaySendMessagesMilliseconds)) {
    next.delaySendMessagesMilliseconds = Math.max(500, Math.min(60000, Math.round(patch.delaySendMessagesMilliseconds)));
  }
  const yesNoKeys: (keyof InstanceSettings)[] = [
    'markIncomingMessagesReaded',
    'incomingWebhook',
    'outgoingWebhook',
    'outgoingMessageWebhook',
    'outgoingAPIMessageWebhook',
    'stateWebhook',
    'editedMessageWebhook',
    'deletedMessageWebhook',
    'incomingCallWebhook',
    'ignoreGroups',
  ];
  for (const key of yesNoKeys) {
    const val = patch[key];
    if (val === 'yes' || val === 'no') {
      (next[key] as 'yes' | 'no') = val;
    }
  }
  if (
    patch.automationMode === 'all' ||
    patch.automationMode === 'allowlist' ||
    patch.automationMode === 'blocklist'
  ) {
    next.automationMode = patch.automationMode;
  }
  if (patch.automationAllowlist !== undefined) {
    next.automationAllowlist = normalizeChatIdList(patch.automationAllowlist);
  }
  if (patch.automationBlocklist !== undefined) {
    next.automationBlocklist = normalizeChatIdList(patch.automationBlocklist);
  }
  if (patch.pausedChats !== undefined) {
    next.pausedChats = normalizeChatIdList(patch.pausedChats);
  }
  return next;
}

const AUTOMATION_FILTERED_EVENTS = new Set([
  'incomingMessageReceived',
  'editedMessageReceived',
  'deletedMessageReceived',
  'incomingCall',
]);

/**
 * Decides whether an inbound WhatsApp event should fire n8n webhooks & polling notifications.
 * Order: ignoreGroups -> pausedChats -> allowlist/blocklist mode.
 */
export function evaluateAutomationFilter(
  settings: InstanceSettings,
  chatId: string | undefined,
  webhookType: string
): { allowed: boolean; reason?: string } {
  if (!AUTOMATION_FILTERED_EVENTS.has(webhookType)) {
    return { allowed: true };
  }
  if (!chatId || chatId === 'status@broadcast') {
    return { allowed: true };
  }
  const norm = (() => {
    try {
      return jidToChatId(chatIdToJid(chatId));
    } catch {
      return chatId;
    }
  })();

  if (settings.ignoreGroups === 'yes' && norm.endsWith('@g.us')) {
    return { allowed: false, reason: 'groups_ignored' };
  }
  const paused = settings.pausedChats || [];
  if (paused.includes(norm)) {
    return { allowed: false, reason: 'chat_paused' };
  }
  const mode = settings.automationMode || 'all';
  if (mode === 'allowlist') {
    const allow = settings.automationAllowlist || [];
    if (!allow.includes(norm)) {
      return { allowed: false, reason: 'not_in_allowlist' };
    }
  } else if (mode === 'blocklist') {
    const block = settings.automationBlocklist || [];
    if (block.includes(norm)) {
      return { allowed: false, reason: 'in_blocklist' };
    }
  }
  return { allowed: true };
}

export function guessMimeType(filename: string, fallback = 'application/octet-stream'): string {
  const ext = filename.toLowerCase().split('.').pop() || '';
  const map: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    mp4: 'video/mp4',
    mov: 'video/quicktime',
    webm: 'video/webm',
    mp3: 'audio/mpeg',
    ogg: 'audio/ogg',
    opus: 'audio/ogg; codecs=opus',
    wav: 'audio/wav',
    m4a: 'audio/mp4',
    pdf: 'application/pdf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    txt: 'text/plain',
    csv: 'text/csv',
    json: 'application/json',
    zip: 'application/zip',
  };
  return map[ext] || fallback;
}
