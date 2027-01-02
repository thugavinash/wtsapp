import { Boom } from '@hapi/boom';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  extractMessageContent,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  proto,
  type AnyMessageContent,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { MessageBurstDebouncer, type FlushedBurst } from '../services/burstDebounce.js';
import type { WebhookService } from '../services/webhooks.js';
import type { DataStore } from '../store/types.js';
import type { InstanceState, OutgoingQueueJob, WaInstanceRecord } from '../types.js';
import { assertSafeHttpUrlResolved, chatIdToJid, evaluateAutomationFilter, guessMimeType, jidToChatId, mergeSettings, nowSec } from '../utils.js';
import { useEncryptedDbAuthState } from './authState.js';

interface ManagedSession {
  sock: WASocket | null;
  qrRaw: string | null;
  qrDataUrl: string | null;
  qrUpdatedAt: number | null;
  lastError: string | null;
  reconnectTimer: NodeJS.Timeout | null;
  reconnectAttempts: number;
  closingIntentionally: boolean;
  wsReady: boolean;
  qrListeners: Set<(payload: { type: string; message: string }) => void>;
}

const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
};

export function buildMediaUrl(inst: WaInstanceRecord, storageKey: string): string {
  const safeKey = storageKey.split('/').map(encodeURIComponent).join('/');
  return `${config.publicBaseUrl}/waInstance${inst.id}/media/${encodeURIComponent(inst.apiToken)}/${safeKey}`;
}

export function extractLocalMediaKeyFromUrl(inst: WaInstanceRecord, rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    const prefix = `/waInstance${inst.id}/media/`;
    if (!u.pathname.startsWith(prefix)) return null;
    const rest = u.pathname.slice(prefix.length);
    const slashIdx = rest.indexOf('/');
    if (slashIdx === -1) return null;
    return rest
      .slice(slashIdx + 1)
      .split('/')
      .map(decodeURIComponent)
      .join('/');
  } catch {
    return null;
  }
}

function extractMessageInfo(rawMsg: Record<string, unknown> | undefined | null): {
  typeMessage: string;
  text: string;
  mediaNode?: Record<string, unknown>;
  mimeType?: string;
  fileName?: string;
  caption?: string;
  locationData?: { nameLocation: string; address: string; latitude: number; longitude: number };
  contactData?: { displayName: string; vcard: string };
  pollData?: { name: string; options: Array<{ optionName: string }>; multipleAnswers: boolean };
  quotedMessage?: { stanzaId?: string; participant?: string };
} {
  if (!rawMsg) return { typeMessage: 'unknown', text: '' };
  // Unwrap ephemeralMessage, viewOnceMessage(V2), documentWithCaptionMessage, etc.
  const unwrapped = extractMessageContent(rawMsg as Parameters<typeof extractMessageContent>[0]);
  const msg = (unwrapped as Record<string, unknown> | undefined) || rawMsg;

  if (typeof msg.conversation === 'string') {
    return { typeMessage: 'textMessage', text: msg.conversation };
  }
  const ext = msg.extendedTextMessage as { text?: string; contextInfo?: { stanzaId?: string; participant?: string } } | undefined;
  if (ext?.text) {
    return {
      typeMessage: 'extendedTextMessage',
      text: ext.text,
      quotedMessage: ext.contextInfo?.stanzaId
        ? { stanzaId: ext.contextInfo.stanzaId, participant: jidToChatId(ext.contextInfo.participant) }
        : undefined,
    };
  }
  const img = msg.imageMessage as Record<string, unknown> | undefined;
  if (img) {
    const cap = typeof img.caption === 'string' ? img.caption : '';
    return {
      typeMessage: 'imageMessage',
      text: cap || '[image]',
      caption: cap,
      mediaNode: img,
      mimeType: String(img.mimetype || 'image/jpeg').split(';')[0],
      fileName: `image.${MIME_EXT[String(img.mimetype || 'image/jpeg').split(';')[0]] || 'jpg'}`,
    };
  }
  const vid = msg.videoMessage as Record<string, unknown> | undefined;
  if (vid) {
    const cap = typeof vid.caption === 'string' ? vid.caption : '';
    return {
      typeMessage: 'videoMessage',
      text: cap || '[video]',
      caption: cap,
      mediaNode: vid,
      mimeType: String(vid.mimetype || 'video/mp4').split(';')[0],
      fileName: `video.${MIME_EXT[String(vid.mimetype || 'video/mp4').split(';')[0]] || 'mp4'}`,
    };
  }
  const doc = msg.documentMessage as Record<string, unknown> | undefined;
  if (doc) {
    const cap = typeof doc.caption === 'string' ? doc.caption : '';
    const fn = String(doc.fileName || 'document');
    return {
      typeMessage: 'documentMessage',
      text: cap || fn,
      caption: cap,
      mediaNode: doc,
      mimeType: String(doc.mimetype || guessMimeType(fn)).split(';')[0],
      fileName: fn,
    };
  }
  const aud = msg.audioMessage as Record<string, unknown> | undefined;
  if (aud) {
    const mime = String(aud.mimetype || 'audio/ogg').split(';')[0];
    return {
      typeMessage: 'audioMessage',
      text: '[audio]',
      mediaNode: aud,
      mimeType: mime,
      fileName: `audio.${MIME_EXT[mime] || 'ogg'}`,
    };
  }
  const stk = msg.stickerMessage as Record<string, unknown> | undefined;
  if (stk) {
    return {
      typeMessage: 'stickerMessage',
      text: '[sticker]',
      mediaNode: stk,
      mimeType: String(stk.mimetype || 'image/webp').split(';')[0],
      fileName: 'sticker.webp',
    };
  }
  const loc = msg.locationMessage as Record<string, unknown> | undefined;
  if (loc) {
    const nameLocation = String(loc.name || '');
    const address = String(loc.address || '');
    return {
      typeMessage: 'locationMessage',
      text: nameLocation || address || '[location]',
      locationData: {
        nameLocation,
        address,
        latitude: Number(loc.degreesLatitude || 0),
        longitude: Number(loc.degreesLongitude || 0),
      },
    };
  }
  const cnt = msg.contactMessage as Record<string, unknown> | undefined;
  if (cnt) {
    return {
      typeMessage: 'contactMessage',
      text: String(cnt.displayName || '[contact]'),
      contactData: {
        displayName: String(cnt.displayName || ''),
        vcard: String(cnt.vcard || ''),
      },
    };
  }
  const poll = (msg.pollCreationMessage || msg.pollCreationMessageV3) as Record<string, unknown> | undefined;
  if (poll) {
    const opts = Array.isArray(poll.options)
      ? poll.options.map((o) => ({ optionName: String((o as { optionName?: string }).optionName || '') }))
      : [];
    return {
      typeMessage: 'pollMessage',
      text: String(poll.name || '[poll]'),
      pollData: {
        name: String(poll.name || ''),
        options: opts,
        multipleAnswers: Number(poll.selectableOptionsCount || 1) > 1,
      },
    };
  }
  if (msg.protocolMessage) return { typeMessage: 'protocolMessage', text: '' };
  return { typeMessage: Object.keys(msg)[0] || 'unknown', text: '' };
}

export class BaileysManager {
  private store: DataStore;
  private webhooks: WebhookService;
  private sessions = new Map<number, ManagedSession>();
  private startingInFlight = new Map<number, Promise<void>>();
  private cachedWaVersion: [number, number, number] | null = null;
  private cachedWaVersionAt = 0;
  private sentByApiIds = new Map<string, number>();
  private seenNotifyIds = new Map<string, number>();
  private reconcileTimers = new Map<number, NodeJS.Timeout>();
  private burstDebouncer: MessageBurstDebouncer;

  constructor(store: DataStore, webhooks: WebhookService) {
    this.store = store;
    this.webhooks = webhooks;
    this.burstDebouncer = new MessageBurstDebouncer(
      (burst) => this.dispatchFlushedBurst(burst),
      {
        debounceMs: 4000,
        maxWaitMs: 12_000,
        onPending: (evt) => {
          this.webhooks.emitLive({
            type: 'burst',
            instanceId: evt.instanceId,
            tag: 'IN',
            summary: `Buffering ${evt.count} rapid msg${evt.count > 1 ? 's' : ''}`,
            meta: `${Math.ceil(evt.waitMs / 1000)}s`,
            payload: { chatId: evt.chatId, count: evt.count, waitMs: evt.waitMs, expiresAt: evt.expiresAt },
          });
        },
        onClear: ({ instanceId, chatId }) => {
          this.webhooks.emitLive({
            type: 'burst',
            instanceId,
            tag: 'SYS',
            summary: 'Burst cleared',
            payload: { chatId, cleared: true },
          });
        },
      }
    );
  }

  private async dispatchFlushedBurst(burst: FlushedBurst): Promise<void> {
    const latest = await this.store.getInstance(burst.instanceId);
    if (!latest) return;
    const messageData: Record<string, unknown> = {
      typeMessage: 'textMessage',
      textMessageData: { textMessage: burst.combinedText },
    };
    if (burst.texts.length > 1) {
      messageData.batchedCount = burst.texts.length;
      messageData.batchedMessages = burst.texts;
    }
    if (burst.quotedMessage) {
      messageData.quotedMessage = burst.quotedMessage;
    }
    const aiNote = latest.settings.contactNotes?.[burst.chatId];
    await this.webhooks.dispatch(latest, 'incomingMessageReceived', {
      idMessage: burst.idMessage,
      senderData: {
        ...burst.senderData,
        ...(aiNote ? { aiNote } : {}),
      },
      messageData,
    });
  }

  private getOrCreateSession(instanceId: number): ManagedSession {
    let s = this.sessions.get(instanceId);
    if (!s) {
      s = {
        sock: null,
        qrRaw: null,
        qrDataUrl: null,
        qrUpdatedAt: null,
        lastError: null,
        reconnectTimer: null,
        reconnectAttempts: 0,
        closingIntentionally: false,
        wsReady: false,
        qrListeners: new Set(),
      };
      this.sessions.set(instanceId, s);
    }
    return s;
  }

  private notifyQrListeners(instanceId: number, payload: { type: string; message: string }): void {
    const s = this.sessions.get(instanceId);
    if (!s) return;
    for (const fn of s.qrListeners) {
      try {
        fn(payload);
      } catch {
        // ignore listener errors
      }
    }
  }

  subscribeQr(instanceId: number, listener: (payload: { type: string; message: string }) => void): () => void {
    const s = this.getOrCreateSession(instanceId);
    s.qrListeners.add(listener);
    if (s.qrDataUrl) {
      listener({ type: 'qrCode', message: s.qrDataUrl });
    }
    return () => {
      s.qrListeners.delete(listener);
    };
  }

  getQrSnapshot(instanceId: number): {
    qrDataUrl: string | null;
    qrRaw: string | null;
    updatedAt: number | null;
    expiresAt: number | null;
    lastError: string | null;
    connecting: boolean;
  } {
    const s = this.sessions.get(instanceId);
    return {
      qrDataUrl: s?.qrDataUrl ?? null,
      qrRaw: s?.qrRaw ?? null,
      updatedAt: s?.qrUpdatedAt ?? null,
      expiresAt: s?.qrUpdatedAt ? s.qrUpdatedAt + 45_000 : null,
      lastError: s?.lastError ?? null,
      connecting: Boolean(s?.sock || this.startingInFlight.has(instanceId)),
    };
  }

  async resolveWaVersion(): Promise<[number, number, number] | undefined> {
    if (this.cachedWaVersion && Date.now() - this.cachedWaVersionAt < 6 * 3600_000) {
      return this.cachedWaVersion;
    }
    try {
      const { version, isLatest } = await fetchLatestWaWebVersion();
      if (isLatest && Array.isArray(version)) {
        this.cachedWaVersion = version;
        this.cachedWaVersionAt = Date.now();
        return version;
      }
    } catch {
      // fall through to Baileys default fetch
    }
    try {
      const { version } = await fetchLatestBaileysVersion();
      this.cachedWaVersion = version;
      this.cachedWaVersionAt = Date.now();
      return version;
    } catch {
      return undefined;
    }
  }

  private async setState(
    instanceId: number,
    state: InstanceState,
    extra?: { phoneNumber?: string | null; wid?: string | null; lastConnectedAt?: string | null; reason?: string | null }
  ): Promise<WaInstanceRecord | null> {
    const prev = await this.store.getInstance(instanceId);
    const updated = await this.store.updateInstanceState(instanceId, {
      state,
      phoneNumber: extra?.phoneNumber,
      wid: extra?.wid,
      lastConnectedAt: extra?.lastConnectedAt,
    });
    if (updated) {
      if (!prev || prev.state !== state) {
        await this.store.recordStateChange(instanceId, state, extra?.reason ?? null).catch(() => {});
      }
      this.webhooks.emitLive({
        type: 'state',
        instanceId,
        tag: 'SYS',
        summary: `Instance #${instanceId} → ${state}`,
        meta: updated.phoneNumber || undefined,
      });
      void this.webhooks.dispatch(updated, 'stateInstanceChanged', {
        stateInstance: state,
      });
    }
    return updated;
  }

  async bootAuthorizedInstances(): Promise<void> {
    const list = await this.store.listInstances();
    for (const inst of list) {
      const hasCreds = await this.store.getAuthKey(inst.id, 'creds');
      if (hasCreds && inst.state !== 'blocked') {
        logger.info({ instanceId: inst.id, name: inst.name }, 'Restoring WhatsApp session from encrypted store');
        void this.startInstance(inst.id);
      }
    }
  }

  private markApiSent(id: string): void {
    const now = Date.now();
    this.sentByApiIds.set(id, now);
    if (this.sentByApiIds.size > 200) {
      for (const [k, ts] of this.sentByApiIds) {
        if (now - ts > 60_000) this.sentByApiIds.delete(k);
      }
    }
  }

  private consumeApiSent(id: string): boolean {
    const ts = this.sentByApiIds.get(id);
    if (!ts) return false;
    this.sentByApiIds.delete(id);
    return Date.now() - ts <= 60_000;
  }

  private markSeenNotify(instanceId: number, msgId: string): boolean {
    if (!msgId) return true;
    const now = Date.now();
    const ttl = 10 * 60 * 1000;
    const key = `${instanceId}::${msgId}`;
    const prev = this.seenNotifyIds.get(key);
    if (prev && now - prev < ttl) return false;
    this.seenNotifyIds.set(key, now);
    if (this.seenNotifyIds.size > 1500) {
      for (const [k, ts] of this.seenNotifyIds) {
        if (now - ts >= ttl) this.seenNotifyIds.delete(k);
      }
    }
    return true;
  }

  async startInstance(instanceId: number, force = false): Promise<void> {
    const inFlight = this.startingInFlight.get(instanceId);
    if (inFlight && !force) return inFlight;

    const existing = this.sessions.get(instanceId);
    if (existing?.sock && !force) return;

    const task = this._startInstanceInner(instanceId).finally(() => {
      this.startingInFlight.delete(instanceId);
    });
    this.startingInFlight.set(instanceId, task);
    return task;
  }

  private async resolveCanonicalChatId(
    sock: WASocket,
    rawJid: string | null | undefined,
    altJid?: string | null
  ): Promise<string> {
    if (!rawJid) return '';
    if (
      rawJid === 'status@broadcast' ||
      rawJid.endsWith('@g.us') ||
      rawJid.endsWith('@newsletter')
    ) {
      return jidToChatId(rawJid);
    }
    if (rawJid.endsWith('@lid')) {
      if (altJid && !altJid.endsWith('@lid')) return jidToChatId(altJid);
      try {
        const pn = await sock.signalRepository?.lidMapping?.getPNForLID?.(rawJid);
        if (pn) return jidToChatId(pn);
      } catch {
        // fall back to LID when phone number mapping isn't available
      }
    }
    return jidToChatId(rawJid);
  }

  private scheduleReconcile(instanceId: number, sock: WASocket, delayMs = 2000): void {
    const existing = this.reconcileTimers.get(instanceId);
    if (existing) clearTimeout(existing);
    this.reconcileTimers.set(
      instanceId,
      setTimeout(() => {
        this.reconcileTimers.delete(instanceId);
        void this.reconcileLidAliases(instanceId, sock);
      }, delayMs)
    );
  }

  private async reconcileLidAliases(instanceId: number, sock: WASocket): Promise<void> {
    try {
      const [contacts, recent] = await Promise.all([
        this.store.listContacts(instanceId),
        this.store.listRecentMessages(instanceId, undefined, undefined, 2000),
      ]);
      const knownLidToPn = new Map<string, string>();
      const lidIds = new Set<string>();

      for (const c of contacts) {
        if (c.chatId.endsWith('@lid')) lidIds.add(c.chatId);
        if (c.lid) {
          const normLid = jidToChatId(c.lid);
          if (normLid.endsWith('@lid')) {
            lidIds.add(normLid);
            if (c.chatId.endsWith('@c.us')) knownLidToPn.set(normLid, c.chatId);
          }
        }
      }
      for (const m of recent) {
        if (m.chatId.endsWith('@lid')) lidIds.add(m.chatId);
      }

      // Batch resolve ALL unknown @lid IDs via Baileys v7 getPNsForLIDs() in ONE call
      const unresolved = [...lidIds].filter((lid) => !knownLidToPn.has(lid));
      if (unresolved.length > 0) {
        const lidMap = sock.signalRepository?.lidMapping;
        if (lidMap?.getPNsForLIDs) {
          const pairs = (await lidMap.getPNsForLIDs(unresolved).catch(() => null)) || [];
          for (const pair of pairs) {
            if (pair?.lid && pair?.pn) {
              const l = jidToChatId(pair.lid);
              const p = jidToChatId(pair.pn);
              if (l.endsWith('@lid') && p.endsWith('@c.us')) knownLidToPn.set(l, p);
            }
          }
        } else if (lidMap?.getPNForLID) {
          for (const lid of unresolved) {
            const resolved = await lidMap.getPNForLID(lid).catch(() => null);
            if (resolved && !resolved.endsWith('@lid')) {
              const p = jidToChatId(resolved);
              if (p.endsWith('@c.us')) knownLidToPn.set(lid, p);
            }
          }
        }
      }

      // Only merge pairs that actually still have unmerged @lid rows/messages or missing lid link
      const existingContactById = new Map(contacts.map((c) => [c.chatId, c]));
      const lidMessageChats = new Set(recent.filter((m) => m.chatId.endsWith('@lid')).map((m) => m.chatId));
      let merged = 0;
      for (const [lid, pn] of knownLidToPn.entries()) {
        if (!lid || !pn || lid === pn) continue;
        const hasOldContact = existingContactById.has(lid);
        const hasOldMsg = lidMessageChats.has(lid);
        const pnContact = existingContactById.get(pn);
        const needsLink = !pnContact || pnContact.lid !== lid;
        if (!hasOldContact && !hasOldMsg && !needsLink) continue;
        merged += await this.store.mergeChatAlias(instanceId, lid, pn).catch(() => 0);
      }
      if (merged > 0) {
        logger.info({ instanceId, merged, pairs: knownLidToPn.size }, 'Consolidated duplicate @lid chat rows into real phone numbers');
        this.webhooks.emitLive({
          type: 'message',
          instanceId,
          tag: 'SYS',
          summary: `Merged ${merged} duplicate @lid records`,
        });
      }
    } catch (err) {
      logger.debug({ instanceId, err }, 'LID alias reconciliation skipped');
    }
  }

  private async _startInstanceInner(instanceId: number): Promise<void> {
    const inst = await this.store.getInstance(instanceId);
    if (!inst) throw new Error(`Instance ${instanceId} not found`);

    const session = this.getOrCreateSession(instanceId);
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = null;
    }
    session.closingIntentionally = false;

    if (session.sock) {
      try {
        for (const evName of [
          'connection.update',
          'creds.update',
          'lid-mapping.update',
          'contacts.upsert',
          'contacts.update',
          'chats.upsert',
          'messaging-history.set',
          'messages.upsert',
          'messages.update',
          'call',
        ] as const) {
          session.sock.ev.removeAllListeners(evName);
        }
        session.sock.end(undefined);
      } catch {
        // ignore
      }
      session.sock = null;
    }
    session.wsReady = false;

    await this.setState(instanceId, 'starting', { reason: 'socket_init' });

    const { state, saveCreds } = await useEncryptedDbAuthState(this.store, instanceId);
    const version = await this.resolveWaVersion();
    const sockLogger = logger.child({ instanceId, scope: 'baileys' });
    sockLogger.level = 'error';

    const sock = makeWASocket({
      version,
      logger: sockLogger,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, sockLogger),
      },
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => true,
      connectTimeoutMs: 30_000,
      qrTimeout: 45_000,
    });

    session.sock = sock;

    sock.ev.on('creds.update', (update) => {
      if (update && typeof update === 'object') {
        Object.assign(state.creds, update);
      }
      void saveCreds().catch((err) => logger.error({ instanceId, err }, 'Failed saving creds'));
    });

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        try {
          const dataUrl = await QRCode.toDataURL(qr, {
            width: 480,
            margin: 4,
            errorCorrectionLevel: 'M',
          });
          session.wsReady = true;
          session.qrRaw = qr;
          session.qrDataUrl = dataUrl;
          session.qrUpdatedAt = Date.now();
          session.lastError = null;
          await this.setState(instanceId, 'notAuthorized', { reason: 'qr_generated' });
          this.notifyQrListeners(instanceId, { type: 'qrCode', message: dataUrl });
        } catch (err) {
          logger.error({ instanceId, err }, 'Failed generating QR image');
        }
      }

      if (connection === 'open') {
        session.wsReady = true;
        session.qrRaw = null;
        session.qrDataUrl = null;
        session.qrUpdatedAt = null;
        session.lastError = null;
        session.reconnectAttempts = 0;
        const userJid = sock.user?.id || '';
        const wid = jidToChatId(userJid);
        const phone = wid.split('@')[0] || null;
        await this.setState(instanceId, 'authorized', {
          wid: wid || null,
          phoneNumber: phone,
          lastConnectedAt: new Date().toISOString(),
          reason: 'connected',
        });
        void this.reconcileLidAliases(instanceId, sock);
        this.notifyQrListeners(instanceId, { type: 'alreadyLogged', message: 'authorized' });
      }

      if (connection === 'close') {
        session.sock = null;
        session.wsReady = false;
        // Clear stale QR so users never scan an expired code from a closed socket
        session.qrRaw = null;
        session.qrDataUrl = null;
        session.qrUpdatedAt = null;
        if (session.closingIntentionally) return;

        const errObj = lastDisconnect?.error as (Boom & { message?: string }) | undefined;
        const code = errObj?.output?.statusCode;
        const errMsg = errObj?.message || 'Connection closed';
        const isLoggedOut = code === DisconnectReason.loggedOut;
        const isForbidden = code === DisconnectReason.forbidden;
        const isRestartRequired = code === DisconnectReason.restartRequired;
        const isBadSession = code === DisconnectReason.badSession;

        if (isLoggedOut) {
          session.lastError = 'Logged out from WhatsApp — scan a fresh QR code.';
          await this.store.clearAuthKeys(instanceId);
          const updated = await this.setState(instanceId, 'notAuthorized', { phoneNumber: null, wid: null, reason: 'logged_out' });
          if (updated) void this.webhooks.sendDisconnectAlert(updated, 'notAuthorized', 'logged_out');
          this.notifyQrListeners(instanceId, { type: 'loggedOut', message: 'loggedOut' });
          return;
        }
        if (isForbidden) {
          session.lastError = 'WhatsApp rejected this session (403 forbidden).';
          const updated = await this.setState(instanceId, 'blocked', { reason: 'forbidden_ban' });
          if (updated) void this.webhooks.sendDisconnectAlert(updated, 'blocked', 'forbidden_403');
          return;
        }

        if (isRestartRequired) {
          // Expected immediately after QR scan / pairing code finish — reconnect immediately!
          session.reconnectAttempts = 0;
          session.lastError = null;
          logger.info({ instanceId, code }, 'WhatsApp requested restart after pairing — reconnecting immediately');
          session.reconnectTimer = setTimeout(() => {
            void this.startInstance(instanceId, true).catch((err) =>
              logger.error({ instanceId, err }, 'Post-pair restart failed')
            );
          }, 250);
          return;
        }

        if (isBadSession && !state.creds.account) {
          session.lastError = 'Previous pairing attempt failed (500) — generating a fresh QR code.';
          await this.store.clearAuthKeys(instanceId);
          session.reconnectAttempts = 0;
          logger.warn({ instanceId, code, errMsg }, 'Bad unpaired session — cleared creds and restarting');
          session.reconnectTimer = setTimeout(() => {
            void this.startInstance(instanceId, true).catch((err) =>
              logger.error({ instanceId, err }, 'Fresh session restart failed')
            );
          }, 800);
          return;
        }

        session.reconnectAttempts += 1;
        session.lastError = code ? `Disconnected (${code}: ${errMsg}) — reconnecting...` : `${errMsg} — reconnecting...`;
        const waitMs = Math.min(30_000, 1500 * Math.pow(1.6, Math.min(session.reconnectAttempts, 6)));
        logger.warn({ instanceId, code, errMsg, waitMs }, 'WhatsApp socket closed — scheduling reconnect');
        session.reconnectTimer = setTimeout(() => {
          void this.startInstance(instanceId).catch((err) =>
            logger.error({ instanceId, err }, 'Reconnect attempt failed')
          );
        }, waitMs);
      }
    });

    sock.ev.on('lid-mapping.update', async ({ lid, pn }) => {
      if (!lid || !pn) return;
      try {
        const lidChat = jidToChatId(lid);
        const pnChat = jidToChatId(pn);
        await this.store.upsertContacts([
          {
            instanceId,
            chatId: pnChat,
            name: null,
            lid: lidChat,
            isGroup: false,
            updatedAt: new Date().toISOString(),
          },
        ]);
        if (lidChat.endsWith('@lid') && pnChat.endsWith('@c.us')) {
          await this.store.mergeChatAlias(instanceId, lidChat, pnChat).catch(() => {});
        }
      } catch {
        // ignore mapping persist errors
      }
    });

    sock.ev.on('contacts.upsert', async (contacts) => {
      try {
        const now = new Date().toISOString();
        const mapped = [];
        for (const c of contacts) {
          if (!c.id || c.id === 'status@broadcast' || c.id.endsWith('@broadcast')) continue;
          const rec = c as unknown as {
            name?: string;
            notify?: string;
            verifiedName?: string;
            lid?: string;
            phoneNumber?: string;
          };
          const rawId = c.id.endsWith('@lid') && rec.phoneNumber ? rec.phoneNumber : c.id;
          const chatId = await this.resolveCanonicalChatId(sock, rawId);
          if (!chatId || chatId === 'status@broadcast' || chatId.endsWith('@broadcast')) continue;
          const lid = rec.lid ? jidToChatId(rec.lid) : c.id.endsWith('@lid') ? jidToChatId(c.id) : null;
          const cleanName = rec.name || rec.verifiedName || rec.notify || null;
          if (!cleanName && !lid) continue;
          mapped.push({
            instanceId,
            chatId,
            name: cleanName,
            lid,
            isGroup: chatId.endsWith('@g.us'),
            updatedAt: now,
          });
        }
        if (mapped.length > 0) {
          await this.store.upsertContacts(mapped);
          if (mapped.some((m) => Boolean(m.lid))) {
            this.scheduleReconcile(instanceId, sock, 1500);
          }
        }
      } catch (err) {
        logger.warn({ instanceId, err }, 'contacts.upsert sync failed');
      }
    });

    sock.ev.on('contacts.update', async (updates) => {
      try {
        const now = new Date().toISOString();
        const mapped = [];
        for (const u of updates) {
          if (!u.id || u.id === 'status@broadcast' || u.id.endsWith('@broadcast')) continue;
          const rec = u as unknown as {
            name?: string;
            notify?: string;
            verifiedName?: string;
            lid?: string;
            phoneNumber?: string;
          };
          const rawId = u.id.endsWith('@lid') && rec.phoneNumber ? rec.phoneNumber : u.id;
          const chatId = await this.resolveCanonicalChatId(sock, rawId);
          if (!chatId || chatId === 'status@broadcast' || chatId.endsWith('@broadcast')) continue;

          // Baileys emits { id, name: undefined, notify: undefined } when a contact is deleted on phone
          if (
            'name' in u &&
            u.name === undefined &&
            'notify' in u &&
            u.notify === undefined &&
            !rec.lid &&
            !rec.verifiedName
          ) {
            await this.store.deleteContact(instanceId, chatId).catch(() => {});
            continue;
          }

          const lid = rec.lid ? jidToChatId(rec.lid) : u.id.endsWith('@lid') ? jidToChatId(u.id) : null;
          // Prefer real saved name / verified business name; don't create brand-new stranger rows from pushName-only updates
          const realName = rec.name || rec.verifiedName || null;
          if (!realName && !lid) {
            if (rec.notify) {
              const existing = await this.store.getContact(instanceId, chatId).catch(() => null);
              if (existing && !existing.name) {
                mapped.push({
                  ...existing,
                  name: rec.notify,
                  updatedAt: now,
                });
              }
            }
            continue;
          }
          mapped.push({
            instanceId,
            chatId,
            name: realName,
            lid,
            isGroup: chatId.endsWith('@g.us'),
            updatedAt: now,
          });
        }
        if (mapped.length > 0) {
          await this.store.upsertContacts(mapped);
          if (mapped.some((m) => Boolean(m.lid))) {
            this.scheduleReconcile(instanceId, sock, 1500);
          }
        }
      } catch (err) {
        logger.warn({ instanceId, err }, 'contacts.update sync failed');
      }
    });

    // Sync WhatsApp chats list when phone shares chat metadata
    sock.ev.on('chats.upsert', async (chats) => {
      try {
        const now = new Date().toISOString();
        const rows = [];
        for (const c of chats.filter((x) => Boolean(x.id) && x.id !== 'status@broadcast' && !x.id!.endsWith('@broadcast')).slice(0, 1000)) {
          const rawChatId = c.id!;
          const chatId = await this.resolveCanonicalChatId(sock, rawChatId);
          if (!chatId || chatId === 'status@broadcast' || chatId.endsWith('@broadcast')) continue;
          const lid = rawChatId.endsWith('@lid') ? jidToChatId(rawChatId) : null;
          rows.push({
            instanceId,
            chatId,
            name: c.name || null,
            lid,
            isGroup: chatId.endsWith('@g.us'),
            updatedAt: now,
          });
        }
        if (rows.length > 0) {
          await this.store.upsertContacts(rows);
          this.scheduleReconcile(instanceId, sock, 1500);
          this.webhooks.emitLive({
            type: 'message',
            instanceId,
            tag: 'SYS',
            summary: `Synced ${rows.length} chats from WhatsApp`,
          });
        }
      } catch (err) {
        logger.debug({ instanceId, err }, 'Chat metadata sync skipped');
      }
    });

    // Sync initial recent chats, contacts & messages immediately after QR scan
    // (No media downloads during history sync to stay lightweight on Render Free 512 MB RAM)
    sock.ev.on('messaging-history.set', async ({ chats, contacts, messages, syncType }) => {
      try {
        const now = new Date().toISOString();
        const isPushNameSync = syncType === proto.HistorySync.HistorySyncType.PUSH_NAME;
        // PUSH_NAME history dumps random old strangers/group members' nicknames — NEVER insert those as Contacts!
        if (isPushNameSync) {
          logger.debug({ instanceId, count: (contacts || []).length }, 'Skipped PUSH_NAME stranger history batch');
          return;
        }
        const contactBatch = new Map<string, { instanceId: number; chatId: string; name: string | null; lid: string | null; isGroup: boolean; updatedAt: string }>();

        for (const c of (contacts || []).slice(0, 2500)) {
          if (!c.id || c.id === 'status@broadcast' || c.id.endsWith('@broadcast')) continue;
          const rec = c as unknown as {
            name?: string;
            notify?: string;
            verifiedName?: string;
            lid?: string;
            phoneNumber?: string;
          };
          const rawId = c.id.endsWith('@lid') && rec.phoneNumber ? rec.phoneNumber : c.id;
          const chatId = await this.resolveCanonicalChatId(sock, rawId);
          if (!chatId || chatId === 'status@broadcast' || chatId.endsWith('@broadcast')) continue;
          const lid = rec.lid ? jidToChatId(rec.lid) : c.id.endsWith('@lid') ? jidToChatId(c.id) : null;
          const prev = contactBatch.get(chatId);
          contactBatch.set(chatId, {
            instanceId,
            chatId,
            name: rec.name || rec.verifiedName || rec.notify || prev?.name || null,
            lid: lid || prev?.lid || null,
            isGroup: chatId.endsWith('@g.us'),
            updatedAt: now,
          });
        }

        for (const ch of (chats || []).slice(0, 1000)) {
          if (!ch.id || ch.id === 'status@broadcast' || ch.id.endsWith('@broadcast')) continue;
          const chatId = await this.resolveCanonicalChatId(sock, ch.id);
          if (!chatId || chatId === 'status@broadcast' || chatId.endsWith('@broadcast')) continue;
          const lid = ch.id.endsWith('@lid') ? jidToChatId(ch.id) : null;
          const prev = contactBatch.get(chatId);
          contactBatch.set(chatId, {
            instanceId,
            chatId,
            name: ch.name || prev?.name || null,
            lid: lid || prev?.lid || null,
            isGroup: chatId.endsWith('@g.us'),
            updatedAt: now,
          });
        }

        const recentMsgs = [...(messages || [])]
          .filter((m) => Boolean(m.message && m.key?.remoteJid && m.key?.id))
          .sort((a, b) => Number(b.messageTimestamp || 0) - Number(a.messageTimestamp || 0))
          .slice(0, 800);

        const msgBatch: Array<{
          instanceId: number;
          messageId: string;
          chatId: string;
          direction: 'incoming' | 'outgoing';
          senderJid: string | null;
          senderName: string | null;
          messageType: string;
          textContent: string;
          mediaMime: string | null;
          mediaName: string | null;
          status: 'sent' | 'received';
          rawPayload: Record<string, unknown>;
          timestampSec: number;
        }> = [];

        for (const m of recentMsgs) {
          const msgId = m.key.id || '';
          const rawRemoteJid = m.key.remoteJid || '';
          const altJid = (m.key as { remoteJidAlt?: string }).remoteJidAlt;
          const chatId = await this.resolveCanonicalChatId(sock, rawRemoteJid, altJid);
          if (!msgId || !chatId || chatId === 'status@broadcast') continue;
          const discoveredLid = rawRemoteJid.endsWith('@lid')
            ? jidToChatId(rawRemoteJid)
            : altJid?.endsWith('@lid')
              ? jidToChatId(altJid)
              : null;
          if (discoveredLid && chatId.endsWith('@c.us')) {
            const prev = contactBatch.get(chatId);
            contactBatch.set(chatId, {
              instanceId,
              chatId,
              name: prev?.name || (!m.key.fromMe ? m.pushName || null : null),
              lid: discoveredLid,
              isGroup: false,
              updatedAt: now,
            });
          }
          const info = extractMessageInfo(m.message as Record<string, unknown>);
          if (info.typeMessage === 'protocolMessage' || (info.typeMessage === 'unknown' && !info.text)) continue;
          const fromMe = Boolean(m.key.fromMe);
          const tsRaw = Number(m.messageTimestamp || nowSec());
          const tsSec = Number.isFinite(tsRaw) ? tsRaw : nowSec();
          msgBatch.push({
            instanceId,
            messageId: msgId,
            chatId,
            direction: fromMe ? 'outgoing' : 'incoming',
            senderJid: await this.resolveCanonicalChatId(sock, m.key.participant || m.key.remoteJid, altJid),
            senderName: fromMe ? null : m.pushName || contactBatch.get(chatId)?.name || null,
            messageType: info.typeMessage,
            textContent: info.text,
            mediaMime: info.mimeType || null,
            mediaName: info.fileName || null,
            status: fromMe ? 'sent' : 'received',
            rawPayload: { key: m.key, timestampSec: tsSec },
            timestampSec: tsSec,
          });
        }

        if (contactBatch.size > 0) {
          await this.store.upsertContacts([...contactBatch.values()]);
        }

        if (msgBatch.length > 0) {
          await this.store.upsertMessages(msgBatch);
        }
        const savedCount = msgBatch.length;
        this.scheduleReconcile(instanceId, sock, 1000);

        logger.info(
          { instanceId, chats: contactBatch.size, messages: savedCount },
          'Initial WhatsApp history synced'
        );
        this.webhooks.emitLive({
          type: 'message',
          instanceId,
          tag: 'SYS',
          summary: `Synced ${contactBatch.size} chats & ${savedCount} messages`,
          meta: 'history',
        });
      } catch (err) {
        logger.warn({ instanceId, err }, 'History sync chunk failed');
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify' && type !== 'append') return;
      // Ignore stale/replaced sockets so reconnecting never double-dispatches messages
      if (this.sessions.get(instanceId)?.sock !== sock) return;
      const current = await this.store.getInstance(instanceId);
      if (!current) return;

      for (const m of messages) {
        if (!m.message || !m.key?.remoteJid) continue;
        const msgId = m.key.id || '';
        // Skip duplicate notify events for the exact same WhatsApp message ID
        if (type === 'notify' && msgId && !this.markSeenNotify(instanceId, msgId)) {
          continue;
        }
        const altJid = (m.key as { remoteJidAlt?: string }).remoteJidAlt;
        const chatId = await this.resolveCanonicalChatId(sock, m.key.remoteJid, altJid);
        // Permanently persist newly discovered @lid <-> @c.us mapping from live messages (both directions)
        const liveLid = m.key.remoteJid.endsWith('@lid')
          ? jidToChatId(m.key.remoteJid)
          : altJid?.endsWith('@lid')
            ? jidToChatId(altJid)
            : null;
        if (liveLid && chatId.endsWith('@c.us')) {
          await this.store.upsertContacts([
            {
              instanceId,
              chatId,
              name: !m.key.fromMe ? m.pushName || null : null,
              lid: liveLid,
              isGroup: false,
              updatedAt: new Date().toISOString(),
            },
          ]).catch(() => {});
          await this.store.mergeChatAlias(instanceId, liveLid, chatId).catch(() => {});
        }
        const senderJid = await this.resolveCanonicalChatId(
          sock,
          m.key.participant || m.key.remoteJid,
          (m.key as { participantAlt?: string }).participantAlt || altJid
        );
        const fromMe = Boolean(m.key.fromMe);
        const info = extractMessageInfo(m.message as Record<string, unknown>);

        if (info.typeMessage === 'protocolMessage') {
          const protoMsg = (m.message as { protocolMessage?: Record<string, unknown> }).protocolMessage;
          const protoType = protoMsg?.type;
          const targetKey = protoMsg?.key as { id?: string } | undefined;
          if (targetKey?.id && protoType === 0) {
            await this.store.updateMessageStatus(instanceId, targetKey.id, 'deleted');
            await this.webhooks.dispatch(current, 'deletedMessageReceived', {
              chatId,
              idMessage: targetKey.id,
            });
          } else if (targetKey?.id && protoMsg?.editedMessage) {
            const edited = extractMessageInfo(protoMsg.editedMessage as Record<string, unknown>);
            await this.store.updateMessageStatus(instanceId, targetKey.id, 'edited', edited.text);
            await this.webhooks.dispatch(current, 'editedMessageReceived', {
              chatId,
              idMessage: targetKey.id,
              textMessage: edited.text,
            });
          }
          continue;
        }

        // Download & persist incoming/appended media so n8n can download it via `downloadUrl`
        let storedMediaKey: string | null = null;
        let downloadUrl: string | null = null;
        if (info.mediaNode && type === 'notify') {
          try {
            const buf = (await downloadMediaMessage(
              m as WAMessage,
              'buffer',
              {},
              { logger: sockLogger, reuploadRequest: sock.updateMediaMessage }
            )) as Buffer;
            const fileName = info.fileName || `media-${msgId}`;
            storedMediaKey = `${instanceId}/in/${Date.now()}-${msgId}-${fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
            await this.store.uploadMedia(storedMediaKey, buf, info.mimeType || 'application/octet-stream');
            downloadUrl = buildMediaUrl(current, storedMediaKey);
          } catch (err) {
            logger.warn({ instanceId, msgId, err }, 'Failed downloading incoming media');
          }
        }

        const tsRaw = Number(m.messageTimestamp || nowSec());
        const tsSec = Number.isFinite(tsRaw) ? tsRaw : nowSec();
        const isApiEcho = fromMe && this.consumeApiSent(msgId);

        await this.store.upsertMessage({
          instanceId,
          messageId: msgId,
          chatId,
          direction: fromMe ? 'outgoing' : 'incoming',
          senderJid,
          senderName: fromMe ? null : m.pushName || null,
          messageType: info.typeMessage,
          textContent: info.text,
          mediaUrl: storedMediaKey,
          mediaMime: info.mimeType || null,
          mediaName: info.fileName || null,
          status: fromMe ? 'sent' : 'received',
          rawPayload: { key: m.key, timestampSec: tsSec },
          timestampSec: tsSec,
        });

        if (type !== 'notify') continue;

        // Build full Green-API compatible `messageData`
        const messageData: Record<string, unknown> = { typeMessage: info.typeMessage };
        if (info.typeMessage === 'textMessage') {
          messageData.textMessageData = { textMessage: info.text };
        } else if (info.typeMessage === 'extendedTextMessage') {
          messageData.extendedTextMessageData = { text: info.text };
        } else if (info.mediaNode) {
          messageData.fileMessageData = {
            downloadUrl: downloadUrl || '',
            caption: info.caption || '',
            fileName: info.fileName || '',
            mimeType: info.mimeType || 'application/octet-stream',
          };
        } else if (info.locationData) {
          messageData.locationMessageData = info.locationData;
        } else if (info.contactData) {
          messageData.contactMessageData = info.contactData;
        } else if (info.pollData) {
          messageData.pollMessageData = info.pollData;
        } else {
          messageData.textMessageData = { textMessage: info.text };
        }
        if (info.quotedMessage) {
          messageData.quotedMessage = info.quotedMessage;
        }

        // Auto-pause AI for this chat when the owner replies manually from their phone
        if (
          fromMe &&
          !isApiEcho &&
          type === 'notify' &&
          chatId !== 'status@broadcast' &&
          !chatId.endsWith('@newsletter')
        ) {
          // Owner jumped in personally -> cancel any pending incoming burst so stale AI reply never fires
          this.burstDebouncer.cancelChat(instanceId, chatId);
          if (current.settings.autoPauseOnManualReply === 'yes') {
            const mins = current.settings.autoPauseDurationMinutes || 30;
            const until = Date.now() + mins * 60_000;
            const next = mergeSettings(current.settings, {
              pausedUntil: { ...(current.settings.pausedUntil || {}), [chatId]: until },
            });
            await this.store.updateInstanceSettings(instanceId, next).catch(() => {});
            current.settings = next;
            this.webhooks.emitLive({
              type: 'state',
              instanceId,
              tag: 'SYS',
              summary: `Auto-paused AI for ${mins}m (manual reply)`,
              meta: chatId,
            });
          }
        }

        const webhookType = fromMe
          ? isApiEcho
            ? 'outgoingAPIMessageReceived'
            : 'outgoingMessageReceived'
          : 'incomingMessageReceived';

        const isIncomingText =
          !fromMe &&
          (info.typeMessage === 'textMessage' || info.typeMessage === 'extendedTextMessage') &&
          Boolean(info.text.trim());

        const burstAllowed =
          isIncomingText &&
          !chatId.endsWith('@newsletter') &&
          chatId !== 'status@broadcast' &&
          evaluateAutomationFilter(current.settings, chatId, 'incomingMessageReceived').allowed;

        if (burstAllowed) {
          this.burstDebouncer.enqueue(instanceId, {
            idMessage: msgId,
            text: info.text.trim(),
            senderData: {
              chatId,
              sender: senderJid,
              senderName: m.pushName || '',
              chatName: m.pushName || chatId.split('@')[0],
            },
            quotedMessage: info.quotedMessage,
          });
        } else {
          // Flush any pending text burst first to preserve message ordering before media/other events
          if (!fromMe) {
            this.burstDebouncer.flushChat(instanceId, chatId);
          }
          const aiNote = current.settings.contactNotes?.[chatId];
          await this.webhooks.dispatch(current, webhookType, {
            idMessage: msgId,
            senderData: {
              chatId,
              sender: senderJid,
              senderName: m.pushName || '',
              chatName: m.pushName || chatId.split('@')[0],
              ...(aiNote ? { aiNote } : {}),
            },
            messageData,
          });
        }

        if (!fromMe && current.settings.markIncomingMessagesReaded === 'yes' && m.key.remoteJid) {
          void sock.readMessages([m.key]).catch(() => {});
        }
      }
    });

    sock.ev.on('messages.update', async (updates) => {
      const current = await this.store.getInstance(instanceId);
      if (!current) return;
      for (const u of updates) {
        const msgId = u.key?.id;
        const st = u.update?.status;
        if (!msgId || st == null) continue;
        const map: Record<number, { db: 'sent' | 'delivered' | 'read'; wh: string }> = {
          2: { db: 'sent', wh: 'sent' },
          3: { db: 'delivered', wh: 'delivered' },
          4: { db: 'read', wh: 'read' },
          5: { db: 'read', wh: 'read' },
        };
        const mapped = map[st];
        if (!mapped) continue;
        const chatId = jidToChatId(u.key.remoteJid);
        await this.store.updateMessageStatus(instanceId, msgId, mapped.db);

        // Track status (story) view statistics
        if (chatId === 'status@broadcast' && (mapped.db === 'delivered' || mapped.db === 'read')) {
          const viewer = jidToChatId(u.key.participant || chatId);
          await this.store.upsertStatusStat({
            instanceId,
            messageId: msgId,
            viewerChatId: viewer,
            status: mapped.db,
            timestampSec: nowSec(),
          });
        }

        await this.webhooks.dispatch(current, 'outgoingMessageStatus', {
          chatId,
          idMessage: msgId,
          status: mapped.wh,
        });
      }
    });

    sock.ev.on('call', async (calls) => {
      const current = await this.store.getInstance(instanceId);
      if (!current) return;
      for (const c of calls) {
        const chatId = jidToChatId(c.from);
        await this.store.upsertCall({
          instanceId,
          callId: c.id,
          chatId,
          direction: 'incoming',
          status: c.status,
          isVideo: Boolean(c.isVideo),
          timestampSec: nowSec(),
        });
        if (c.status === 'offer') {
          await this.webhooks.dispatch(current, 'incomingCall', {
            from: chatId,
            idMessage: c.id,
            status: c.status,
            isVideo: Boolean(c.isVideo),
          });
        }
      }
    });
  }

  async requestPairingCode(instanceId: number, phoneNumber: string): Promise<string> {
    const cleanPhone = phoneNumber.replace(/\D/g, '');
    if (!cleanPhone) throw new Error('Valid phoneNumber is required');

    const session = this.getOrCreateSession(instanceId);
    if (!session.sock) {
      await this.startInstance(instanceId);
    }
    // Wait until WhatsApp handshake completes and QR/ws is actually ready (up to 12s)
    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline) {
      if (session.sock && session.wsReady) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    const active = session.sock;
    if (!active) throw new Error('Socket not ready yet — retry in a few seconds');
    return await active.requestPairingCode(cleanPhone);
  }

  async rebootInstance(instanceId: number, resetAuth = false): Promise<void> {
    await this.stopSocket(instanceId);
    const s = this.getOrCreateSession(instanceId);
    s.qrRaw = null;
    s.qrDataUrl = null;
    s.qrUpdatedAt = null;
    s.lastError = null;
    s.reconnectAttempts = 0;
    if (resetAuth) {
      await this.store.clearAuthKeys(instanceId);
    }
    await this.startInstance(instanceId, true);
  }

  async logoutInstance(instanceId: number): Promise<void> {
    const s = this.sessions.get(instanceId);
    if (s) {
      s.closingIntentionally = true;
      if (s.reconnectTimer) {
        clearTimeout(s.reconnectTimer);
        s.reconnectTimer = null;
      }
      if (s.sock) {
        try {
          await s.sock.logout();
        } catch {
          try { s.sock.end(undefined); } catch { /* ignore */ }
        }
        s.sock = null;
      }
      s.qrRaw = null;
      s.qrDataUrl = null;
    }
    await this.store.clearAuthKeys(instanceId);
    await this.setState(instanceId, 'notAuthorized', { phoneNumber: null, wid: null, reason: 'manual_logout' });
  }

  async stopSocket(instanceId: number): Promise<void> {
    this.burstDebouncer.clearInstance(instanceId);
    const rt = this.reconcileTimers.get(instanceId);
    if (rt) {
      clearTimeout(rt);
      this.reconcileTimers.delete(instanceId);
    }
    const s = this.sessions.get(instanceId);
    if (!s) return;
    s.closingIntentionally = true;
    if (s.reconnectTimer) {
      clearTimeout(s.reconnectTimer);
      s.reconnectTimer = null;
    }
    if (s.sock) {
      try { s.sock.end(undefined); } catch { /* ignore */ }
      s.sock = null;
    }
  }

  async shutdownAll(): Promise<void> {
    for (const id of this.sessions.keys()) {
      await this.stopSocket(id);
    }
  }

  requireSocket(instanceId: number): WASocket {
    const sock = this.sessions.get(instanceId)?.sock;
    if (!sock || !sock.user?.id) {
      throw new Error(`Instance ${instanceId} is not linked to WhatsApp yet — scan QR first`);
    }
    return sock;
  }

  async fetchMediaBuffer(inst: WaInstanceRecord, rawUrl: string): Promise<{ buffer: Buffer; mime: string }> {
    // Allow reusing URLs returned by our own `uploadFile` / `downloadFile` without SSRF self-blocking
    const localKey = extractLocalMediaKeyFromUrl(inst, rawUrl);
    if (localKey) {
      const stored = await this.store.downloadMedia(localKey);
      if (!stored) throw new Error('Referenced uploaded media file was not found in storage');
      return { buffer: stored.buffer, mime: stored.mimeType };
    }
    const safe = await assertSafeHttpUrlResolved(rawUrl, false);
    const res = await fetch(safe.toString());
    if (!res.ok) throw new Error(`Failed downloading file URL (HTTP ${res.status})`);
    const mime = res.headers.get('content-type')?.split(';')[0] || 'application/octet-stream';
    const arr = await res.arrayBuffer();
    return { buffer: Buffer.from(arr), mime };
  }

  private buildMediaContent(buffer: Buffer, mime: string, fileName: string, caption?: string): AnyMessageContent {
    if (mime.startsWith('image/')) return { image: buffer, caption, mimetype: mime };
    if (mime.startsWith('video/')) return { video: buffer, caption, mimetype: mime };
    if (mime.startsWith('audio/')) return { audio: buffer, mimetype: mime, ptt: mime.includes('ogg') };
    return { document: buffer, mimetype: mime, fileName, caption };
  }

  async executeOutgoingJob(job: OutgoingQueueJob): Promise<string> {
    const sock = this.requireSocket(job.instanceId);
    const inst = await this.store.getInstance(job.instanceId);
    if (!inst) throw new Error(`Instance ${job.instanceId} missing`);
    const jid = chatIdToJid(job.chatId);
    const p = job.payload;
    let sentId = job.messageId;

    this.markApiSent(sentId);

    let result: { key?: { id?: string | null } } | undefined;
    switch (job.jobType) {
      case 'sendMessage': {
        const quoted = p.quotedMessageId
          ? { key: { remoteJid: jid, id: String(p.quotedMessageId), fromMe: false }, message: {} }
          : undefined;
        result = await sock.sendMessage(
          jid,
          { text: String(p.message || '') },
          quoted ? { quoted, messageId: sentId } : { messageId: sentId }
        );
        break;
      }
      case 'sendFileByUrl': {
        const fileName = String(p.fileName || 'file');
        const { buffer, mime } = await this.fetchMediaBuffer(inst, String(p.urlFile));
        const finalMime = mime === 'application/octet-stream' ? guessMimeType(fileName, mime) : mime;
        result = await sock.sendMessage(
          jid,
          this.buildMediaContent(buffer, finalMime, fileName, p.caption ? String(p.caption) : undefined),
          { messageId: sentId }
        );
        break;
      }
      case 'sendFileByUpload': {
        const storageKey = String(p.storageKey || '');
        const stored = await this.store.downloadMedia(storageKey);
        if (!stored) throw new Error('Uploaded media file no longer exists in storage');
        result = await sock.sendMessage(
          jid,
          this.buildMediaContent(
            stored.buffer,
            String(p.mimeType || stored.mimeType),
            String(p.fileName || 'upload'),
            p.caption ? String(p.caption) : undefined
          ),
          { messageId: sentId }
        );
        break;
      }
      case 'sendLocation': {
        result = await sock.sendMessage(
          jid,
          {
            location: {
              degreesLatitude: Number(p.latitude),
              degreesLongitude: Number(p.longitude),
              name: p.nameLocation ? String(p.nameLocation) : undefined,
              address: p.address ? String(p.address) : undefined,
            },
          },
          { messageId: sentId }
        );
        break;
      }
      case 'sendContact': {
        const contact = (p.contact || {}) as Record<string, unknown>;
        const phone = String(contact.phoneContact || '').replace(/\D/g, '');
        const fullName = [contact.firstName, contact.middleName, contact.lastName].filter(Boolean).join(' ') || phone;
        const vcard = [
          'BEGIN:VCARD',
          'VERSION:3.0',
          `FN:${fullName}`,
          contact.company ? `ORG:${String(contact.company)};` : '',
          `TEL;type=CELL;type=VOICE;waid=${phone}:+${phone}`,
          'END:VCARD',
        ].filter(Boolean).join('\n');
        result = await sock.sendMessage(
          jid,
          { contacts: { displayName: fullName, contacts: [{ vcard }] } },
          { messageId: sentId }
        );
        break;
      }
      case 'sendPoll': {
        const options = Array.isArray(p.options)
          ? p.options.map((o) => (typeof o === 'string' ? o : String((o as { optionName?: string }).optionName || '')))
          : [];
        result = await sock.sendMessage(
          jid,
          {
            poll: {
              name: String(p.message || ''),
              values: options.filter(Boolean),
              selectableCount: p.multipleAnswers ? options.length : 1,
            },
          },
          { messageId: sentId }
        );
        break;
      }
      case 'forwardMessages': {
        const ids = Array.isArray(p.messages) ? p.messages.map(String) : [];
        for (const id of ids) {
          const orig = await this.store.getMessage(job.instanceId, id);
          if (!orig) throw new Error(`Message ${id} not found in journal`);
          if (orig.mediaUrl) {
            const media = await this.store.downloadMedia(orig.mediaUrl);
            if (media) {
              result = await sock.sendMessage(
                jid,
                this.buildMediaContent(
                  media.buffer,
                  orig.mediaMime || media.mimeType,
                  orig.mediaName || 'forwarded',
                  orig.textContent && !orig.textContent.startsWith('[') ? orig.textContent : undefined
                )
              );
              continue;
            }
          }
          if (orig.textContent) {
            result = await sock.sendMessage(jid, { text: orig.textContent });
          } else {
            throw new Error(`Message ${id} has no forwardable text or cached media`);
          }
        }
        break;
      }
      case 'sendTextStatus': {
        result = await sock.sendMessage(
          'status@broadcast',
          { text: String(p.message || '') },
          {
            backgroundColor: String(p.backgroundColor || '#1f7a5c'),
            font: Number(p.font || 1),
          } as Parameters<WASocket['sendMessage']>[2]
        );
        break;
      }
      case 'sendMediaStatus': {
        const { buffer, mime } = await this.fetchMediaBuffer(inst, String(p.urlFile));
        result = await sock.sendMessage(
          'status@broadcast',
          this.buildMediaContent(buffer, mime, String(p.fileName || 'status'), p.caption ? String(p.caption) : undefined)
        );
        break;
      }
      default:
        throw new Error(`Unsupported job type: ${String(job.jobType)}`);
    }

    if (result?.key?.id && result.key.id !== sentId) {
      sentId = result.key.id;
      this.markApiSent(sentId);
    }
    // Keep sentId in sentByApiIds with 60s TTL so Baileys' async messages.upsert echo
    // is accurately tagged as outgoingAPIMessageReceived instead of outgoingMessageReceived.
    return sentId;
  }

  // ---- Immediate Service, Profile, Chat, Media & Group Methods ----
  async downloadFileUrlForMessage(inst: WaInstanceRecord, chatId: string, idMessage: string): Promise<string> {
    const msg = await this.store.getMessage(inst.id, idMessage);
    if (!msg) throw new Error(`Message ${idMessage} not found in journal`);
    if (msg.chatId !== jidToChatId(chatIdToJid(chatId))) {
      throw new Error(`Message ${idMessage} does not belong to chat ${chatId}`);
    }
    if (!msg.mediaUrl) throw new Error(`Message ${idMessage} has no downloadable media stored`);
    return buildMediaUrl(inst, msg.mediaUrl);
  }

  async checkWhatsapp(instanceId: number, phoneNumber: string | number): Promise<boolean> {
    const sock = this.requireSocket(instanceId);
    const digits = String(phoneNumber).replace(/\D/g, '');
    const results = await sock.onWhatsApp(`${digits}@s.whatsapp.net`);
    return Boolean(results?.[0]?.exists);
  }

  async editMessage(instanceId: number, chatId: string, idMessage: string, message: string): Promise<void> {
    const sock = this.requireSocket(instanceId);
    const jid = chatIdToJid(chatId);
    await sock.sendMessage(jid, { text: message, edit: { remoteJid: jid, fromMe: true, id: idMessage } });
    await this.store.updateMessageStatus(instanceId, idMessage, 'edited', message);
  }

  async deleteMessage(
    instanceId: number,
    chatId: string,
    idMessage: string,
    onlySenderDelete = false
  ): Promise<void> {
    const sock = this.requireSocket(instanceId);
    const jid = chatIdToJid(chatId);
    const stored = await this.store.getMessage(instanceId, idMessage);
    const fromMe = stored ? stored.direction === 'outgoing' : true;

    if (onlySenderDelete) {
      await sock.chatModify(
        {
          deleteForMe: {
            deleteMedia: true,
            key: { remoteJid: jid, fromMe, id: idMessage },
            timestamp: stored?.timestampSec || nowSec(),
          },
        },
        jid
      );
    } else {
      await sock.sendMessage(jid, { delete: { remoteJid: jid, fromMe: true, id: idMessage } });
    }
    await this.store.updateMessageStatus(instanceId, idMessage, 'deleted');
  }

  async readChat(instanceId: number, chatId: string): Promise<void> {
    const sock = this.requireSocket(instanceId);
    const history = await this.store.getChatHistory(instanceId, chatId, 20);
    const keys = history
      .filter((m) => m.direction === 'incoming')
      .map((m) => ({ remoteJid: chatIdToJid(chatId), id: m.messageId, fromMe: false }));
    if (keys.length > 0) await sock.readMessages(keys);
  }

  async sendReaction(instanceId: number, chatId: string, idMessage: string, emoji: string): Promise<void> {
    const sock = this.requireSocket(instanceId);
    const jid = chatIdToJid(chatId);
    const stored = await this.store.getMessage(instanceId, idMessage);
    const fromMe = stored ? stored.direction === 'outgoing' : false;
    await sock.sendMessage(jid, {
      react: { text: emoji, key: { remoteJid: jid, fromMe, id: idMessage } },
    });
  }

  async setPresence(
    instanceId: number,
    chatId: string,
    presence: 'composing' | 'recording' | 'paused' | 'available' | 'unavailable'
  ): Promise<void> {
    const sock = this.requireSocket(instanceId);
    await sock.sendPresenceUpdate(presence, chatId ? chatIdToJid(chatId) : undefined);
  }

  async archiveChat(instanceId: number, chatId: string, archive: boolean): Promise<void> {
    const sock = this.requireSocket(instanceId);
    const jid = chatIdToJid(chatId);
    const history = await this.store.getChatHistory(instanceId, chatId, 1);
    const lastMessages = history[0]
      ? [{ key: { remoteJid: jid, id: history[0].messageId, fromMe: history[0].direction === 'outgoing' }, messageTimestamp: history[0].timestampSec }]
      : [];
    await sock.chatModify({ archive, lastMessages }, jid);
  }

  async pinChat(instanceId: number, chatId: string, pin: boolean): Promise<void> {
    const sock = this.requireSocket(instanceId);
    await sock.chatModify({ pin }, chatIdToJid(chatId));
  }

  async getAvatar(instanceId: number, chatId: string): Promise<string> {
    const sock = this.requireSocket(instanceId);
    return (await sock.profilePictureUrl(chatIdToJid(chatId), 'image').catch(() => '')) || '';
  }

  async setProfilePicture(instanceId: number, buffer: Buffer): Promise<void> {
    const sock = this.requireSocket(instanceId);
    const myJid = sock.user?.id;
    if (!myJid) throw new Error('Own JID unavailable');
    await sock.updateProfilePicture(myJid, buffer);
  }

  async setProfileName(instanceId: number, name: string): Promise<void> {
    const sock = this.requireSocket(instanceId);
    await sock.updateProfileName(name);
  }

  async setProfileStatus(instanceId: number, status: string): Promise<void> {
    const sock = this.requireSocket(instanceId);
    await sock.updateProfileStatus(status);
  }

  async setGroupPicture(instanceId: number, groupId: string, buffer: Buffer): Promise<void> {
    const sock = this.requireSocket(instanceId);
    await sock.updateProfilePicture(chatIdToJid(groupId), buffer);
  }

  async createGroup(instanceId: number, groupName: string, chatIds: string[]) {
    const sock = this.requireSocket(instanceId);
    const meta = await sock.groupCreate(groupName, chatIds.map((c) => chatIdToJid(c)));
    const code = await sock.groupInviteCode(meta.id).catch(() => '');
    return {
      created: true,
      chatId: jidToChatId(meta.id),
      groupInviteLink: code ? `https://chat.whatsapp.com/${code}` : '',
    };
  }

  async getGroupData(instanceId: number, groupId: string) {
    const sock = this.requireSocket(instanceId);
    const meta = await sock.groupMetadata(chatIdToJid(groupId));
    return {
      groupId: jidToChatId(meta.id),
      owner: meta.owner ? jidToChatId(meta.owner) : '',
      subject: meta.subject,
      description: meta.desc || '',
      creation: meta.creation,
      size: meta.participants.length,
      announce: Boolean(meta.announce),
      restrict: Boolean(meta.restrict),
      participants: meta.participants.map((p) => ({
        id: jidToChatId(p.id),
        isAdmin: p.admin === 'admin' || p.admin === 'superadmin',
        isSuperAdmin: p.admin === 'superadmin',
      })),
    };
  }

  async updateGroupName(instanceId: number, groupId: string, groupName: string): Promise<void> {
    const sock = this.requireSocket(instanceId);
    await sock.groupUpdateSubject(chatIdToJid(groupId), groupName);
  }

  async setGroupDescription(instanceId: number, groupId: string, description: string): Promise<void> {
    const sock = this.requireSocket(instanceId);
    await sock.groupUpdateDescription(chatIdToJid(groupId), description);
  }

  async updateGroupSettings(
    instanceId: number,
    groupId: string,
    opts: { sendMessage?: 'all' | 'admins'; editGroupInfo?: 'all' | 'admins' }
  ): Promise<void> {
    const sock = this.requireSocket(instanceId);
    const jid = chatIdToJid(groupId);
    if (opts.sendMessage) {
      await sock.groupSettingUpdate(jid, opts.sendMessage === 'admins' ? 'announcement' : 'not_announcement');
    }
    if (opts.editGroupInfo) {
      await sock.groupSettingUpdate(jid, opts.editGroupInfo === 'admins' ? 'locked' : 'unlocked');
    }
  }

  async getGroupInviteLink(instanceId: number, groupId: string): Promise<string> {
    const sock = this.requireSocket(instanceId);
    const code = await sock.groupInviteCode(chatIdToJid(groupId));
    return code ? `https://chat.whatsapp.com/${code}` : '';
  }

  async revokeGroupInviteLink(instanceId: number, groupId: string): Promise<string> {
    const sock = this.requireSocket(instanceId);
    const code = await sock.groupRevokeInvite(chatIdToJid(groupId));
    return code ? `https://chat.whatsapp.com/${code}` : '';
  }

  async groupParticipantAction(
    instanceId: number,
    groupId: string,
    participantChatId: string,
    action: 'add' | 'remove' | 'promote' | 'demote'
  ): Promise<void> {
    const sock = this.requireSocket(instanceId);
    await sock.groupParticipantsUpdate(chatIdToJid(groupId), [chatIdToJid(participantChatId)], action);
  }

  async leaveGroup(instanceId: number, groupId: string): Promise<void> {
    const sock = this.requireSocket(instanceId);
    await sock.groupLeave(chatIdToJid(groupId));
  }
}
