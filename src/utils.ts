import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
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
  if (
    trimmed.endsWith('@s.whatsapp.net') ||
    trimmed.endsWith('@g.us') ||
    trimmed.endsWith('@lid') ||
    trimmed.endsWith('@newsletter') ||
    trimmed.endsWith('@broadcast')
  ) {
    return trimmed;
  }
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) throw new Error(`Invalid chatId: ${chatId}`);
  return `${digits}@s.whatsapp.net`;
}

/**
 * Convert Baileys JID into Green-API chatId (`@c.us`, `@g.us`, `@lid`).
 */
export function jidToChatId(jid: string | null | undefined): string {
  if (!jid) return '';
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
 * Returns true if an IPv4 or IPv6 address belongs to loopback, private, link-local,
 * carrier-grade NAT, or multicast ranges (SSRF guard).
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  if (!ip) return true;

  // Handle IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1)
  if (ip.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(ip.slice(7));
  }

  const ver = net.isIP(ip);
  if (ver === 4) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (ver === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
    if (ip.startsWith('ff')) return true;
    return false;
  }
  return false;
}

/**
 * Synchronous SSRF guard for user-supplied webhook/media URLs.
 * Always blocks cloud metadata IP 169.254.169.254; in production blocks loopback/private/internal hosts.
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
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === '169.254.169.254' || host === 'metadata.google.internal') {
    throw new Error(`Blocked cloud metadata URL host: ${host}`);
  }
  if (!allowLocal) {
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.internal') ||
      host.endsWith('.local') ||
      (net.isIP(host) !== 0 && isPrivateOrReservedIp(host))
    ) {
      throw new Error(`Blocked internal URL host: ${host}`);
    }
  }
  return url;
}

/**
 * Async DNS-resolving SSRF guard — closes DNS-rebinding bypasses (e.g. nip.io -> 127.0.0.1).
 */
export async function assertSafeHttpUrlResolved(rawUrl: string, allowLocal = false): Promise<URL> {
  const url = assertSafeHttpUrl(rawUrl, allowLocal);
  if (allowLocal) return url;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) !== 0) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error(`Blocked internal IP address: ${host}`);
    }
    return url;
  }
  const records = await dns.lookup(host, { all: true, verbatim: true });
  for (const r of records) {
    if (isPrivateOrReservedIp(r.address)) {
      throw new Error(`Blocked URL resolving to internal IP: ${host} -> ${r.address}`);
    }
  }
  return url;
}

/**
 * Compute HMAC-SHA256 webhook signature header (`sha256=<hex>`).
 */
export function signWebhookPayload(secret: string, timestampSec: number, rawBody: string): string {
  const mac = crypto
    .createHmac('sha256', secret)
    .update(`${timestampSec}.${rawBody}`)
    .digest('hex');
  return `sha256=${mac}`;
}

/**
 * Create & verify stateless HMAC-signed admin session cookies (no DB table needed).
 */
export function createSessionCookieValue(secret: string, ttlSec = 7 * 24 * 3600): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const nonce = crypto.randomBytes(8).toString('hex');
  const data = `${exp}.${nonce}`;
  const sig = crypto.createHmac('sha256', secret).update(data).digest('hex');
  return `${data}.${sig}`;
}

export function verifySessionCookieValue(secret: string, value: string | undefined): boolean {
  if (!secret || !value) return false;
  const parts = value.split('.');
  if (parts.length !== 3) return false;
  const [expStr, nonce, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${expStr}.${nonce}`).digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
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

function normalizeTimeHHMM(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!m) return fallback;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallback;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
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
    pausedUntil: { ...(current.pausedUntil || {}) },
    contactNotes: { ...(current.contactNotes || {}) },
    pinnedChats: [...(current.pinnedChats || [])],
    quickReplies: Array.isArray(current.quickReplies) ? current.quickReplies.map((q) => ({ ...q })) : [],
  };
  if (typeof patch.webhookUrl === 'string') next.webhookUrl = patch.webhookUrl.trim();
  if (typeof patch.webhookUrlToken === 'string') next.webhookUrlToken = patch.webhookUrlToken;
  if (typeof patch.disconnectAlertUrl === 'string') next.disconnectAlertUrl = patch.disconnectAlertUrl.trim();
  if (typeof patch.delaySendMessagesMilliseconds === 'number' && Number.isFinite(patch.delaySendMessagesMilliseconds)) {
    next.delaySendMessagesMilliseconds = Math.max(500, Math.min(60000, Math.round(patch.delaySendMessagesMilliseconds)));
  }
  if (typeof patch.autoPauseDurationMinutes === 'number' && Number.isFinite(patch.autoPauseDurationMinutes)) {
    next.autoPauseDurationMinutes = Math.max(1, Math.min(1440, Math.round(patch.autoPauseDurationMinutes)));
  }
  if (typeof patch.dailyMessageLimit === 'number' && Number.isFinite(patch.dailyMessageLimit)) {
    next.dailyMessageLimit = Math.max(0, Math.min(10000, Math.round(patch.dailyMessageLimit)));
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
    'autoPauseOnManualReply',
    'quietHoursEnabled',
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
  if (patch.pausedUntil && typeof patch.pausedUntil === 'object') {
    const now = Date.now();
    const cleaned: Record<string, number> = {};
    for (const [k, v] of Object.entries(patch.pausedUntil)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > now) {
        try {
          cleaned[jidToChatId(chatIdToJid(k))] = v;
        } catch {
          // ignore malformed key
        }
      }
    }
    next.pausedUntil = cleaned;
  }
  if (patch.quietHoursStart !== undefined) {
    next.quietHoursStart = normalizeTimeHHMM(patch.quietHoursStart, current.quietHoursStart || '22:00');
  }
  if (patch.quietHoursEnd !== undefined) {
    next.quietHoursEnd = normalizeTimeHHMM(patch.quietHoursEnd, current.quietHoursEnd || '08:00');
  }
  if (typeof patch.quietHoursTz === 'string' && patch.quietHoursTz.trim()) {
    try {
      Intl.DateTimeFormat('en-US', { timeZone: patch.quietHoursTz.trim() });
      next.quietHoursTz = patch.quietHoursTz.trim();
    } catch {
      // keep existing valid timezone
    }
  }
  if (patch.contactNotes && typeof patch.contactNotes === 'object') {
    const cleaned: Record<string, string> = {};
    for (const [k, v] of Object.entries(patch.contactNotes)) {
      if (typeof v !== 'string') continue;
      const note = v.trim().slice(0, 500);
      if (!note) continue;
      try {
        cleaned[jidToChatId(chatIdToJid(k))] = note;
      } catch {
        // ignore invalid chat key
      }
    }
    next.contactNotes = cleaned;
  }
  if (patch.pinnedChats !== undefined) {
    next.pinnedChats = normalizeChatIdList(patch.pinnedChats);
  }
  if (Array.isArray(patch.quickReplies)) {
    const seen = new Set<string>();
    const list: Array<{ id: string; shortcut: string; text: string }> = [];
    for (const item of patch.quickReplies.slice(0, 50)) {
      if (!item || typeof item !== 'object') continue;
      const rawShortcut = String(item.shortcut || '').trim().toLowerCase().replace(/\s+/g, '');
      const shortcut = rawShortcut ? (rawShortcut.startsWith('/') ? rawShortcut : `/${rawShortcut}`).slice(0, 24) : '';
      const text = String(item.text || '').trim().slice(0, 2000);
      if (!shortcut || !text || seen.has(shortcut)) continue;
      seen.add(shortcut);
      list.push({
        id: String(item.id || `qr_${crypto.randomBytes(4).toString('hex')}`),
        shortcut,
        text,
      });
    }
    next.quickReplies = list;
  }
  return next;
}

/**
 * Returns true if `now` falls inside configured quiet hours (supports overnight ranges like 22:00 -> 08:00).
 */
export function isWithinQuietHours(settings: InstanceSettings, nowDate = new Date()): boolean {
  if (settings.quietHoursEnabled !== 'yes') return false;
  const tz = settings.quietHoursTz || 'Asia/Kolkata';
  let curMin: number;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(nowDate);
    const h = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
    const m = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    curMin = h * 60 + m;
  } catch {
    curMin = nowDate.getUTCHours() * 60 + nowDate.getUTCMinutes();
  }
  const parseMin = (t: string, fb: number) => {
    const [hh, mm] = (t || '').split(':').map(Number);
    return Number.isFinite(hh) && Number.isFinite(mm) ? hh * 60 + mm : fb;
  };
  const startMin = parseMin(settings.quietHoursStart, 22 * 60);
  const endMin = parseMin(settings.quietHoursEnd, 8 * 60);
  if (startMin === endMin) return false;
  return startMin < endMin
    ? curMin >= startMin && curMin < endMin
    : curMin >= startMin || curMin < endMin;
}

const AUTOMATION_FILTERED_EVENTS = new Set([
  'incomingMessageReceived',
  'editedMessageReceived',
  'deletedMessageReceived',
  'incomingCall',
]);

/**
 * Decides whether an inbound WhatsApp event should fire n8n webhooks & polling notifications.
 * Order: quietHours -> ignoreGroups -> pausedChats -> autoPause(pausedUntil) -> allowlist/blocklist mode.
 */
export function evaluateAutomationFilter(
  settings: InstanceSettings,
  chatId: string | undefined,
  webhookType: string,
  nowMs = Date.now()
): { allowed: boolean; reason?: string } {
  if (!AUTOMATION_FILTERED_EVENTS.has(webhookType)) {
    return { allowed: true };
  }
  if (!chatId || chatId === 'status@broadcast') {
    return { allowed: true };
  }
  if (chatId.endsWith('@newsletter')) {
    return { allowed: false, reason: 'newsletter_ignored' };
  }
  if (chatId.endsWith('@broadcast')) {
    return { allowed: false, reason: 'broadcast_ignored' };
  }
  if (isWithinQuietHours(settings, new Date(nowMs))) {
    return { allowed: false, reason: 'quiet_hours' };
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
  const until = settings.pausedUntil?.[norm];
  if (typeof until === 'number' && until > nowMs) {
    return { allowed: false, reason: 'auto_paused_manual_reply' };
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
