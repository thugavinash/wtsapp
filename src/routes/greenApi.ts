import type { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config.js';
import { safeEqual } from '../crypto.js';
import { buildMediaUrl, extractLocalMediaKeyFromUrl, type BaileysManager } from '../baileys/manager.js';
import type { OutgoingQueueService } from '../services/queue.js';
import type { RateLimiter } from '../services/rateLimit.js';
import type { DataStore } from '../store/types.js';
import { assertSafeHttpUrl, chatIdToJid, guessMimeType, jidToChatId, mergeSettings, normalizePhoneDigits } from '../utils.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 },
});

// Matches:
//   /waInstance{id}/{method}/{token}
//   /waInstance{id}/deleteNotification/{token}/{receiptId}
//   /waInstance{id}/media/{token}/{nested/storage/key}
const GREEN_API_RE = /^\/waInstance(\d+)\/([a-zA-Z]+)\/([^/]+)(?:\/(.+))?\/?$/;

const SendMessageSchema = z.object({
  chatId: z.string().min(3),
  message: z.string().min(1),
  quotedMessageId: z.string().optional(),
});

const SendFileByUrlSchema = z.object({
  chatId: z.string().min(3),
  urlFile: z.string().url(),
  fileName: z.string().min(1),
  caption: z.string().optional(),
});

const SendLocationSchema = z.object({
  chatId: z.string().min(3),
  nameLocation: z.string().optional(),
  address: z.string().optional(),
  latitude: z.number(),
  longitude: z.number(),
});

const SendContactSchema = z.object({
  chatId: z.string().min(3),
  contact: z.object({
    phoneContact: z.union([z.string(), z.number()]),
    firstName: z.string().optional(),
    middleName: z.string().optional(),
    lastName: z.string().optional(),
    company: z.string().optional(),
  }),
});

const SendPollSchema = z.object({
  chatId: z.string().min(3),
  message: z.string().min(1),
  options: z.array(z.union([z.string().min(1), z.object({ optionName: z.string().min(1) })])).min(2).max(12),
  multipleAnswers: z.boolean().optional(),
});

const ForwardSchema = z.object({
  chatId: z.string().min(3),
  chatIdFrom: z.string().min(3).optional(),
  messages: z.array(z.string().min(1)).min(1),
});

export interface GreenApiDeps {
  store: DataStore;
  baileys: BaileysManager;
  queue: OutgoingQueueService;
  limiter: RateLimiter;
}

async function parseMultipartOrRaw(req: Request, res: Response): Promise<{
  buffer: Buffer;
  fileName: string;
  mimeType: string;
  fields: Record<string, string>;
} | null> {
  const ct = (req.headers['content-type'] || '').toLowerCase();
  if (ct.includes('multipart/form-data')) {
    await new Promise<void>((resolve, reject) => {
      upload.single('file')(req, res, (err) => (err ? reject(err) : resolve()));
    });
    if (!req.file) return null;
    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries((req.body || {}) as Record<string, unknown>)) {
      fields[k] = String(v ?? '');
    }
    const fn = fields.fileName || req.file.originalname || 'upload.bin';
    return {
      buffer: req.file.buffer,
      fileName: fn,
      mimeType: req.file.mimetype || guessMimeType(fn),
      fields,
    };
  }
  return null;
}

export function createGreenApiMiddleware(deps: GreenApiDeps) {
  const { store, baileys, queue, limiter } = deps;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const match = GREEN_API_RE.exec(req.path);
    if (!match) {
      next();
      return;
    }

    const instanceId = Number(match[1]);
    const methodName = match[2];
    let token: string;
    let extraParam: string | undefined;
    try {
      token = decodeURIComponent(match[3]);
      extraParam = match[4] ? match[4].split('/').map(decodeURIComponent).join('/') : undefined;
    } catch {
      res.status(400).json({ error: 'Malformed URL encoding' });
      return;
    }

    const inst = await store.getInstance(instanceId);
    if (!inst || !safeEqual(inst.apiToken, token)) {
      res.status(401).json({ error: 'Invalid idInstance or apiTokenInstance' });
      return;
    }

    const rl = limiter.consume(`inst:${instanceId}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(rl.retryAfterMs / 1000)));
      res.status(429).json({
        statusCode: 429,
        message: 'Too Many Requests — exceeded per-instance RPS limit',
      });
      return;
    }

    try {
      const httpMethod = req.method.toUpperCase();

      switch (methodName) {
        // ==================== TOKEN-PROTECTED MEDIA FETCH ====================
        case 'media': {
          if (!extraParam) {
            res.status(400).json({ error: 'Media key required' });
            return;
          }
          // Strict path-traversal & cross-instance isolation check
          if (extraParam.includes('..') || !extraParam.startsWith(`${instanceId}/`)) {
            res.status(403).json({ error: 'Forbidden media path' });
            return;
          }
          const file = await store.downloadMedia(extraParam);
          if (!file) {
            res.status(404).json({ error: 'Media file not found' });
            return;
          }
          res.setHeader('Content-Type', file.mimeType);
          res.setHeader('Cache-Control', 'private, max-age=3600');
          res.send(file.buffer);
          return;
        }

        // ==================== ACCOUNT & PROFILE ====================
        case 'getStateInstance': {
          res.json({ stateInstance: inst.state });
          return;
        }
        case 'getStateInstanceHistory': {
          const limit = Math.min(200, Math.max(1, Number(req.query.limit || req.body?.limit || 50)));
          const history = await store.listStateHistory(instanceId, limit);
          res.json(history);
          return;
        }
        case 'getSettings': {
          res.json(inst.settings);
          return;
        }
        case 'setSettings': {
          if (httpMethod !== 'POST') {
            res.status(405).json({ error: 'Method Not Allowed' });
            return;
          }
          const body = (req.body || {}) as Record<string, unknown>;
          if (typeof body.webhookUrl === 'string' && body.webhookUrl.trim()) {
            assertSafeHttpUrl(body.webhookUrl.trim(), !config.isProd);
          }
          if (typeof body.disconnectAlertUrl === 'string' && body.disconnectAlertUrl.trim()) {
            assertSafeHttpUrl(body.disconnectAlertUrl.trim(), !config.isProd);
          }
          const updatedSettings = mergeSettings(inst.settings, body);
          await store.updateInstanceSettings(instanceId, updatedSettings);
          res.json({ saveSettings: true });
          return;
        }
        case 'qr': {
          if (inst.state === 'authorized') {
            res.json({ type: 'alreadyLogged', message: 'Instance is already authorized' });
            return;
          }
          let snap = baileys.getQrSnapshot(instanceId);
          if (!snap.qrDataUrl && !config.isTest) {
            void baileys.startInstance(instanceId);
            await new Promise((r) => setTimeout(r, 800));
            snap = baileys.getQrSnapshot(instanceId);
          }
          if (!snap.qrDataUrl) {
            res.json({ type: 'loading', message: 'QR code is being generated — poll again in 1-2 seconds' });
            return;
          }
          res.json({ type: 'qrCode', message: snap.qrDataUrl });
          return;
        }
        case 'getAuthorizationCode': {
          const digits = normalizePhoneDigits(String(req.body?.phoneNumber || req.query.phoneNumber || ''));
          if (!digits) {
            res.status(400).json({ error: 'phoneNumber is required' });
            return;
          }
          const code = await baileys.requestPairingCode(instanceId, digits);
          res.json({ status: true, code });
          return;
        }
        case 'reboot': {
          if (!config.isTest) void baileys.rebootInstance(instanceId);
          res.json({ isReboot: true });
          return;
        }
        case 'logout': {
          await baileys.logoutInstance(instanceId);
          res.json({ isLogout: true });
          return;
        }
        case 'getWaSettings': {
          res.json({
            avatar: '',
            phone: inst.phoneNumber || '',
            stateInstance: inst.state,
            deviceId: `pingbox-${inst.id}`,
          });
          return;
        }
        case 'getWaVersion': {
          const version = await baileys.resolveWaVersion();
          res.json({ version: version ? version.join('.') : 'unknown' });
          return;
        }
        case 'setProfilePicture': {
          const mp = await parseMultipartOrRaw(req, res);
          let buf: Buffer;
          if (mp) {
            buf = mp.buffer;
          } else if (typeof req.body?.urlFile === 'string' && req.body.urlFile.trim()) {
            buf = (await baileys.fetchMediaBuffer(inst, req.body.urlFile.trim())).buffer;
          } else {
            res.status(400).json({ error: 'Provide multipart "file" or JSON "urlFile"' });
            return;
          }
          await baileys.setProfilePicture(instanceId, buf);
          res.json({ setProfilePicture: true, reason: '' });
          return;
        }
        case 'setProfileName': {
          const name = String(req.body?.name || '').trim();
          if (!name) {
            res.status(400).json({ error: 'name is required' });
            return;
          }
          await baileys.setProfileName(instanceId, name);
          res.json({ setProfileName: true });
          return;
        }
        case 'setProfileStatus': {
          const status = String(req.body?.status || '');
          await baileys.setProfileStatus(instanceId, status);
          res.json({ setProfileStatus: true });
          return;
        }

        // ==================== FILES (UPLOAD & DOWNLOAD) ====================
        case 'uploadFile': {
          const mp = await parseMultipartOrRaw(req, res);
          let buf: Buffer;
          let fileName: string;
          let mimeType: string;
          if (mp) {
            buf = mp.buffer;
            fileName = mp.fileName;
            mimeType = mp.mimeType;
          } else if (typeof req.body?.base64 === 'string' && req.body.base64.trim()) {
            fileName = String(req.body.fileName || 'upload.bin');
            mimeType = String(req.body.mimeType || guessMimeType(fileName));
            buf = Buffer.from(req.body.base64.replace(/^data:[^;]+;base64,/, ''), 'base64');
          } else {
            res.status(400).json({ error: 'Provide multipart "file" or JSON { base64, fileName }' });
            return;
          }
          const cleanName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
          const storageKey = `${instanceId}/uploads/${Date.now()}-${cleanName}`;
          await store.uploadMedia(storageKey, buf, mimeType);
          const urlFile = buildMediaUrl(inst, storageKey);
          res.json({ urlFile });
          return;
        }
        case 'downloadFile': {
          const chatId = String(req.body?.chatId || '');
          const idMessage = String(req.body?.idMessage || '');
          if (!chatId || !idMessage) {
            res.status(400).json({ error: 'chatId and idMessage are required' });
            return;
          }
          const downloadUrl = await baileys.downloadFileUrlForMessage(inst, chatId, idMessage);
          res.json({ downloadUrl });
          return;
        }

        // ==================== SENDING ====================
        case 'sendMessage': {
          const p = SendMessageSchema.safeParse(req.body);
          if (!p.success) {
            res.status(400).json({ error: 'Invalid payload', details: p.error.flatten().fieldErrors });
            return;
          }
          const normalizedChatId = jidToChatId(chatIdToJid(p.data.chatId));
          const { idMessage } = await queue.enqueue(instanceId, 'sendMessage', normalizedChatId, p.data, p.data.message);
          res.json({ idMessage });
          return;
        }
        case 'sendFileByUrl': {
          const p = SendFileByUrlSchema.safeParse(req.body);
          if (!p.success) {
            res.status(400).json({ error: 'Invalid payload', details: p.error.flatten().fieldErrors });
            return;
          }
          // Allow self-hosted uploadFile URLs without blocking localhost in dev
          if (!extractLocalMediaKeyFromUrl(inst, p.data.urlFile)) {
            assertSafeHttpUrl(p.data.urlFile, false);
          }
          const normalizedChatId = jidToChatId(chatIdToJid(p.data.chatId));
          const { idMessage } = await queue.enqueue(
            instanceId,
            'sendFileByUrl',
            normalizedChatId,
            p.data,
            p.data.caption || `[file] ${p.data.fileName}`
          );
          res.json({ idMessage });
          return;
        }
        case 'sendFileByUpload': {
          const mp = await parseMultipartOrRaw(req, res);
          if (!mp || !mp.fields.chatId) {
            res.status(400).json({ error: 'multipart fields "file" and "chatId" are required' });
            return;
          }
          const cleanName = mp.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
          const storageKey = `${instanceId}/out/${Date.now()}-${cleanName}`;
          await store.uploadMedia(storageKey, mp.buffer, mp.mimeType);
          const normalizedChatId = jidToChatId(chatIdToJid(mp.fields.chatId));
          const { idMessage } = await queue.enqueue(
            instanceId,
            'sendFileByUpload',
            normalizedChatId,
            {
              storageKey,
              fileName: mp.fileName,
              mimeType: mp.mimeType,
              caption: mp.fields.caption || undefined,
            },
            mp.fields.caption || `[file] ${mp.fileName}`
          );
          res.json({ idMessage });
          return;
        }
        case 'sendLocation': {
          const p = SendLocationSchema.safeParse(req.body);
          if (!p.success) {
            res.status(400).json({ error: 'Invalid payload', details: p.error.flatten().fieldErrors });
            return;
          }
          const normalizedChatId = jidToChatId(chatIdToJid(p.data.chatId));
          const { idMessage } = await queue.enqueue(
            instanceId,
            'sendLocation',
            normalizedChatId,
            p.data,
            p.data.nameLocation || `[location ${p.data.latitude},${p.data.longitude}]`
          );
          res.json({ idMessage });
          return;
        }
        case 'sendContact': {
          const p = SendContactSchema.safeParse(req.body);
          if (!p.success) {
            res.status(400).json({ error: 'Invalid payload', details: p.error.flatten().fieldErrors });
            return;
          }
          const normalizedChatId = jidToChatId(chatIdToJid(p.data.chatId));
          const { idMessage } = await queue.enqueue(
            instanceId,
            'sendContact',
            normalizedChatId,
            p.data,
            `[contact] ${p.data.contact.firstName || p.data.contact.phoneContact}`
          );
          res.json({ idMessage });
          return;
        }
        case 'sendPoll': {
          const p = SendPollSchema.safeParse(req.body);
          if (!p.success) {
            res.status(400).json({ error: 'Invalid payload', details: p.error.flatten().fieldErrors });
            return;
          }
          const normalizedChatId = jidToChatId(chatIdToJid(p.data.chatId));
          const { idMessage } = await queue.enqueue(instanceId, 'sendPoll', normalizedChatId, p.data, `[poll] ${p.data.message}`);
          res.json({ idMessage });
          return;
        }
        case 'forwardMessages': {
          const p = ForwardSchema.safeParse(req.body);
          if (!p.success) {
            res.status(400).json({ error: 'Invalid payload', details: p.error.flatten().fieldErrors });
            return;
          }
          const normalizedChatId = jidToChatId(chatIdToJid(p.data.chatId));
          const { idMessage } = await queue.enqueue(
            instanceId,
            'forwardMessages',
            normalizedChatId,
            p.data,
            `[forwarded ${p.data.messages.length} msg]`
          );
          res.json({ messages: [idMessage] });
          return;
        }
        case 'sendInteractiveButtons':
        case 'sendInteractiveButtonsReply': {
          res.status(501).json({
            error: 'Legacy interactive buttonsMessage is rejected (HTTP 400) by WhatsApp Web / Baileys v7.',
            alternatives: ['sendPoll', 'sendMessage (numbered menu)'],
          });
          return;
        }

        // ==================== RECEIVING (POLLING FIFO) ====================
        case 'receiveNotification': {
          const note = await store.popNotificationPeek(instanceId);
          res.json(note ? { receiptId: note.receiptId, body: note.body } : null);
          return;
        }
        case 'deleteNotification': {
          const receiptId = Number(extraParam || req.query.receiptId || req.body?.receiptId);
          if (!Number.isFinite(receiptId) || receiptId <= 0) {
            res.status(400).json({ error: 'Valid receiptId is required' });
            return;
          }
          const deleted = await store.deleteNotification(instanceId, receiptId);
          res.json({ result: deleted });
          return;
        }

        // ==================== JOURNALS (MESSAGES, CALLS, STATUSES) ====================
        case 'getChatHistory': {
          const chatId = String(req.body?.chatId || '');
          const count = Number(req.body?.count || 50);
          if (!chatId) {
            res.status(400).json({ error: 'chatId is required' });
            return;
          }
          const rows = await store.getChatHistory(instanceId, jidToChatId(chatIdToJid(chatId)), count);
          res.json(
            rows.map((m) => ({
              type: m.direction,
              idMessage: m.messageId,
              timestamp: m.timestampSec,
              typeMessage: m.messageType,
              chatId: m.chatId,
              textMessage: m.textContent || '',
              downloadUrl: m.mediaUrl ? buildMediaUrl(inst, m.mediaUrl) : '',
              statusMessage: m.status,
              senderName: m.senderName || '',
            }))
          );
          return;
        }
        case 'lastIncomingMessages': {
          const minutes = req.query.minutes ? Number(req.query.minutes) : 1440;
          const rows = await store.listRecentMessages(instanceId, 'incoming', minutes, 100);
          res.json(
            rows.map((m) => ({
              type: 'incoming',
              idMessage: m.messageId,
              timestamp: m.timestampSec,
              chatId: m.chatId,
              typeMessage: m.messageType,
              textMessage: m.textContent || '',
              downloadUrl: m.mediaUrl ? buildMediaUrl(inst, m.mediaUrl) : '',
              senderName: m.senderName || '',
            }))
          );
          return;
        }
        case 'lastOutgoingMessages': {
          const minutes = req.query.minutes ? Number(req.query.minutes) : 1440;
          const rows = await store.listRecentMessages(instanceId, 'outgoing', minutes, 100);
          res.json(
            rows.map((m) => ({
              type: 'outgoing',
              idMessage: m.messageId,
              timestamp: m.timestampSec,
              chatId: m.chatId,
              typeMessage: m.messageType,
              textMessage: m.textContent || '',
              downloadUrl: m.mediaUrl ? buildMediaUrl(inst, m.mediaUrl) : '',
              statusMessage: m.status,
            }))
          );
          return;
        }
        case 'getMessage': {
          const idMessage = String(req.body?.idMessage || '');
          if (!idMessage) {
            res.status(400).json({ error: 'idMessage is required' });
            return;
          }
          const m = await store.getMessage(instanceId, idMessage);
          if (!m) {
            res.status(404).json({ error: 'Message not found' });
            return;
          }
          res.json({
            type: m.direction,
            idMessage: m.messageId,
            timestamp: m.timestampSec,
            chatId: m.chatId,
            typeMessage: m.messageType,
            textMessage: m.textContent || '',
            downloadUrl: m.mediaUrl ? buildMediaUrl(inst, m.mediaUrl) : '',
            statusMessage: m.status,
          });
          return;
        }
        case 'lastIncomingCalls': {
          const minutes = req.query.minutes ? Number(req.query.minutes) : 1440;
          res.json(await store.listCalls(instanceId, 'incoming', minutes, 100));
          return;
        }
        case 'lastOutgoingCalls': {
          const minutes = req.query.minutes ? Number(req.query.minutes) : 1440;
          res.json(await store.listCalls(instanceId, 'outgoing', minutes, 100));
          return;
        }
        case 'getCallsHistory': {
          const minutes = Number(req.body?.minutes || req.query.minutes || 1440);
          res.json(await store.listCalls(instanceId, undefined, minutes, 100));
          return;
        }

        // ==================== SERVICE, CHAT & CONTACTS ====================
        case 'checkWhatsapp': {
          const phoneNumber = req.body?.phoneNumber;
          if (!phoneNumber) {
            res.status(400).json({ error: 'phoneNumber is required' });
            return;
          }
          res.json({ existsWhatsapp: await baileys.checkWhatsapp(instanceId, phoneNumber) });
          return;
        }
        case 'getContacts': {
          const contacts = await store.listContacts(instanceId);
          res.json(
            contacts.map((c) => ({
              id: c.chatId,
              name: c.name || c.chatId.split('@')[0],
              type: c.isGroup ? 'group' : 'user',
            }))
          );
          return;
        }
        case 'getContactInfo': {
          const chatId = String(req.body?.chatId || '');
          if (!chatId) {
            res.status(400).json({ error: 'chatId is required' });
            return;
          }
          const norm = jidToChatId(chatIdToJid(chatId));
          const c = await store.getContact(instanceId, norm);
          res.json({ chatId: norm, name: c?.name || norm.split('@')[0], isGroup: norm.endsWith('@g.us'), lid: c?.lid || '' });
          return;
        }
        case 'getAvatar': {
          const chatId = String(req.body?.chatId || '');
          if (!chatId) {
            res.status(400).json({ error: 'chatId is required' });
            return;
          }
          const urlAvatar = await baileys.getAvatar(instanceId, chatId);
          res.json({ urlAvatar, existsWhatsapp: Boolean(urlAvatar), available: Boolean(urlAvatar) });
          return;
        }
        case 'editMessage': {
          const { chatId, idMessage, message } = req.body || {};
          if (!chatId || !idMessage || !message) {
            res.status(400).json({ error: 'chatId, idMessage, and message are required' });
            return;
          }
          await baileys.editMessage(instanceId, String(chatId), String(idMessage), String(message));
          res.json({ idMessage: String(idMessage) });
          return;
        }
        case 'deleteMessage': {
          const { chatId, idMessage, onlySenderDelete } = req.body || {};
          if (!chatId || !idMessage) {
            res.status(400).json({ error: 'chatId and idMessage are required' });
            return;
          }
          await baileys.deleteMessage(instanceId, String(chatId), String(idMessage), Boolean(onlySenderDelete));
          res.json({ deleted: true, onlySenderDelete: Boolean(onlySenderDelete) });
          return;
        }
        case 'readChat': {
          const chatId = String(req.body?.chatId || '');
          if (!chatId) {
            res.status(400).json({ error: 'chatId is required' });
            return;
          }
          await baileys.readChat(instanceId, chatId);
          res.json({ setRead: true });
          return;
        }
        case 'sendReaction': {
          const { chatId, idMessage, emoji } = req.body || {};
          if (!chatId || !idMessage || typeof emoji !== 'string') {
            res.status(400).json({ error: 'chatId, idMessage, and emoji (string) are required' });
            return;
          }
          await baileys.sendReaction(instanceId, String(chatId), String(idMessage), emoji);
          res.json({ reacted: true });
          return;
        }
        case 'setPresence': {
          const chatId = String(req.body?.chatId || '');
          const presence = String(req.body?.presence || 'composing') as
            | 'composing'
            | 'recording'
            | 'paused'
            | 'available'
            | 'unavailable';
          if (!['composing', 'recording', 'paused', 'available', 'unavailable'].includes(presence)) {
            res.status(400).json({ error: 'Invalid presence value' });
            return;
          }
          await baileys.setPresence(instanceId, chatId, presence);
          res.json({ setPresence: true });
          return;
        }
        case 'archiveChat': {
          const chatId = String(req.body?.chatId || '');
          if (!chatId) {
            res.status(400).json({ error: 'chatId is required' });
            return;
          }
          await baileys.archiveChat(instanceId, chatId, true);
          res.json({ archiveChat: true });
          return;
        }
        case 'unarchiveChat': {
          const chatId = String(req.body?.chatId || '');
          if (!chatId) {
            res.status(400).json({ error: 'chatId is required' });
            return;
          }
          await baileys.archiveChat(instanceId, chatId, false);
          res.json({ unarchiveChat: true });
          return;
        }
        case 'pinChat': {
          const chatId = String(req.body?.chatId || '');
          if (!chatId) {
            res.status(400).json({ error: 'chatId is required' });
            return;
          }
          await baileys.pinChat(instanceId, chatId, true);
          res.json({ pinChat: true });
          return;
        }
        case 'unpinChat': {
          const chatId = String(req.body?.chatId || '');
          if (!chatId) {
            res.status(400).json({ error: 'chatId is required' });
            return;
          }
          await baileys.pinChat(instanceId, chatId, false);
          res.json({ unpinChat: true });
          return;
        }

        // ==================== GROUPS ====================
        case 'createGroup': {
          const { groupName, chatIds } = req.body || {};
          if (!groupName || !Array.isArray(chatIds) || chatIds.length === 0) {
            res.status(400).json({ error: 'groupName and non-empty chatIds[] are required' });
            return;
          }
          res.json(await baileys.createGroup(instanceId, String(groupName), chatIds.map(String)));
          return;
        }
        case 'getGroupData': {
          const groupId = String(req.body?.groupId || req.body?.chatId || '');
          if (!groupId) {
            res.status(400).json({ error: 'groupId is required' });
            return;
          }
          res.json(await baileys.getGroupData(instanceId, groupId));
          return;
        }
        case 'updateGroupName': {
          const { groupId, groupName } = req.body || {};
          if (!groupId || !groupName) {
            res.status(400).json({ error: 'groupId and groupName are required' });
            return;
          }
          await baileys.updateGroupName(instanceId, String(groupId), String(groupName));
          res.json({ updateGroupName: true });
          return;
        }
        case 'setGroupDescription': {
          const { groupId, description } = req.body || {};
          if (!groupId || typeof description !== 'string') {
            res.status(400).json({ error: 'groupId and description are required' });
            return;
          }
          await baileys.setGroupDescription(instanceId, String(groupId), description);
          res.json({ setGroupDescription: true });
          return;
        }
        case 'updateGroupSettings': {
          const { groupId, sendMessage, editGroupInfo } = req.body || {};
          if (!groupId) {
            res.status(400).json({ error: 'groupId is required' });
            return;
          }
          await baileys.updateGroupSettings(instanceId, String(groupId), {
            sendMessage: sendMessage === 'admins' || sendMessage === 'all' ? sendMessage : undefined,
            editGroupInfo: editGroupInfo === 'admins' || editGroupInfo === 'all' ? editGroupInfo : undefined,
          });
          res.json({ updateGroupSettings: true });
          return;
        }
        case 'setGroupPicture': {
          const mp = await parseMultipartOrRaw(req, res);
          const groupId = mp ? mp.fields.groupId : String(req.body?.groupId || '');
          if (!groupId) {
            res.status(400).json({ error: 'groupId is required' });
            return;
          }
          let buf: Buffer;
          if (mp) {
            buf = mp.buffer;
          } else if (typeof req.body?.urlFile === 'string' && req.body.urlFile.trim()) {
            buf = (await baileys.fetchMediaBuffer(inst, req.body.urlFile.trim())).buffer;
          } else {
            res.status(400).json({ error: 'Provide multipart "file" or JSON "urlFile"' });
            return;
          }
          await baileys.setGroupPicture(instanceId, groupId, buf);
          res.json({ setGroupPicture: true });
          return;
        }
        case 'getGroupInviteLink': {
          const groupId = String(req.body?.groupId || req.query.groupId || '');
          if (!groupId) {
            res.status(400).json({ error: 'groupId is required' });
            return;
          }
          res.json({ groupInviteLink: await baileys.getGroupInviteLink(instanceId, groupId) });
          return;
        }
        case 'revokeGroupInviteLink': {
          const groupId = String(req.body?.groupId || '');
          if (!groupId) {
            res.status(400).json({ error: 'groupId is required' });
            return;
          }
          res.json({ groupInviteLink: await baileys.revokeGroupInviteLink(instanceId, groupId) });
          return;
        }
        case 'addGroupParticipant': {
          const { groupId, participantChatId } = req.body || {};
          if (!groupId || !participantChatId) {
            res.status(400).json({ error: 'groupId and participantChatId are required' });
            return;
          }
          await baileys.groupParticipantAction(instanceId, String(groupId), String(participantChatId), 'add');
          res.json({ addParticipant: true });
          return;
        }
        case 'removeGroupParticipant': {
          const { groupId, participantChatId } = req.body || {};
          if (!groupId || !participantChatId) {
            res.status(400).json({ error: 'groupId and participantChatId are required' });
            return;
          }
          await baileys.groupParticipantAction(instanceId, String(groupId), String(participantChatId), 'remove');
          res.json({ removeParticipant: true });
          return;
        }
        case 'setGroupAdmin': {
          const { groupId, participantChatId } = req.body || {};
          if (!groupId || !participantChatId) {
            res.status(400).json({ error: 'groupId and participantChatId are required' });
            return;
          }
          await baileys.groupParticipantAction(instanceId, String(groupId), String(participantChatId), 'promote');
          res.json({ setGroupAdmin: true });
          return;
        }
        case 'removeAdmin': {
          const { groupId, participantChatId } = req.body || {};
          if (!groupId || !participantChatId) {
            res.status(400).json({ error: 'groupId and participantChatId are required' });
            return;
          }
          await baileys.groupParticipantAction(instanceId, String(groupId), String(participantChatId), 'demote');
          res.json({ removeAdmin: true });
          return;
        }
        case 'leaveGroup': {
          const groupId = String(req.body?.groupId || '');
          if (!groupId) {
            res.status(400).json({ error: 'groupId is required' });
            return;
          }
          await baileys.leaveGroup(instanceId, groupId);
          res.json({ leaveGroup: true });
          return;
        }

        // ==================== QUEUES ====================
        case 'getMessagesCount': {
          const jobs = await store.listPendingQueue(instanceId, 500);
          res.json({ messagesCount: jobs.length });
          return;
        }
        case 'showMessagesQueue': {
          const jobs = await store.listPendingQueue(instanceId, 100);
          res.json(
            jobs.map((j) => ({
              id: j.id,
              messageID: j.messageId,
              type: j.jobType,
              chatId: j.chatId,
              scheduledAt: j.scheduledAt,
              status: j.status,
            }))
          );
          return;
        }
        case 'clearMessagesQueue': {
          const cleared = await store.clearOutgoingQueue(instanceId);
          res.json({ isCleared: true, clearedCount: cleared });
          return;
        }
        case 'getWebhooksCount': {
          const count = await store.countNotifications(instanceId);
          res.json({ webhooksCount: count });
          return;
        }
        case 'clearIncomingQueue': {
          const cleared = await store.clearNotifications(instanceId);
          res.json({ isCleared: true, clearedCount: cleared });
          return;
        }

        // ==================== STATUSES (STORIES) ====================
        case 'sendTextStatus': {
          const message = String(req.body?.message || '');
          if (!message) {
            res.status(400).json({ error: 'message is required' });
            return;
          }
          const { idMessage } = await queue.enqueue(instanceId, 'sendTextStatus', 'status@broadcast', req.body || {}, `[status] ${message}`);
          res.json({ idMessage });
          return;
        }
        case 'sendMediaStatus': {
          const urlFile = String(req.body?.urlFile || '');
          if (!urlFile) {
            res.status(400).json({ error: 'urlFile is required' });
            return;
          }
          if (!extractLocalMediaKeyFromUrl(inst, urlFile)) {
            assertSafeHttpUrl(urlFile, false);
          }
          const { idMessage } = await queue.enqueue(
            instanceId,
            'sendMediaStatus',
            'status@broadcast',
            req.body || {},
            `[status media] ${req.body?.caption || urlFile}`
          );
          res.json({ idMessage });
          return;
        }
        case 'deleteStatus': {
          const idMessage = String(req.body?.idMessage || '');
          if (!idMessage) {
            res.status(400).json({ error: 'idMessage is required' });
            return;
          }
          await baileys.deleteMessage(instanceId, 'status@broadcast', idMessage, false);
          res.json({ deleted: true });
          return;
        }
        case 'getIncomingStatuses': {
          const minutes = Number(req.query.minutes || req.body?.minutes || 1440);
          res.json(await store.listStatuses(instanceId, 'incoming', minutes, 100));
          return;
        }
        case 'getOutgoingStatuses': {
          const minutes = Number(req.query.minutes || req.body?.minutes || 1440);
          res.json(await store.listStatuses(instanceId, 'outgoing', minutes, 100));
          return;
        }
        case 'getStatusStatistic': {
          const idMessage = String(req.query.idMessage || req.body?.idMessage || '');
          if (!idMessage) {
            res.status(400).json({ error: 'idMessage is required' });
            return;
          }
          const stats = await store.listStatusStats(instanceId, idMessage);
          res.json({
            idMessage,
            totalDelivered: stats.filter((s) => s.status === 'delivered' || s.status === 'read').length,
            totalRead: stats.filter((s) => s.status === 'read').length,
            details: stats,
          });
          return;
        }

        default: {
          res.status(404).json({ error: `Unknown Green-API method: ${methodName}` });
          return;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Internal server error';
      const status = msg.includes('not authorized') || msg.includes('not ready') ? 409 : 400;
      res.status(status).json({ error: msg });
    }
  };
}
