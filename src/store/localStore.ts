import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { DEFAULT_INSTANCE_SETTINGS } from '../types.js';
import type {
  IncomingNotification,
  InstanceSettings,
  InstanceState,
  MessageStatus,
  OutgoingQueueJob,
  QueueJobStatus,
  QueueJobType,
  ScheduledJobRecord,
  WaCallRecord,
  WaContactRecord,
  WaInstanceRecord,
  WaMessageRecord,
  WaStateHistoryRecord,
  WaStatusStatRecord,
  WebhookDeliveryRecord,
  WebhookDeliveryStatus,
} from '../types.js';
import type { DataStore, MediaUploadResult } from './types.js';
import { jidToChatId } from '../utils.js';

interface LocalDbShape {
  seq: {
    instance: number;
    message: number;
    queue: number;
    notification: number;
    webhook: number;
    call: number;
    stateHistory: number;
    scheduled: number;
  };
  instances: WaInstanceRecord[];
  authKeys: Record<string, string>; // `${instanceId}::${keyId}` -> ciphertext
  messages: WaMessageRecord[];
  contacts: Record<string, WaContactRecord>; // `${instanceId}::${chatId}`
  calls: WaCallRecord[];
  stateHistory: WaStateHistoryRecord[];
  statusStats: Record<string, WaStatusStatRecord>; // `${instanceId}::${messageId}::${viewerChatId}`
  outgoingQueue: OutgoingQueueJob[];
  notifications: IncomingNotification[];
  webhookDeliveries: WebhookDeliveryRecord[];
  scheduledJobs: ScheduledJobRecord[];
  mediaMeta: Record<string, string>; // key -> mimeType
}

const emptyDb = (): LocalDbShape => ({
  seq: { instance: 1101, message: 1, queue: 1, notification: 1, webhook: 1, call: 1, stateHistory: 1, scheduled: 1 },
  instances: [],
  authKeys: {},
  messages: [],
  contacts: {},
  calls: [],
  stateHistory: [],
  statusStats: {},
  outgoingQueue: [],
  notifications: [],
  webhookDeliveries: [],
  scheduledJobs: [],
  mediaMeta: {},
});

export class LocalStore implements DataStore {
  readonly mode = 'local' as const;
  private dir: string;
  private dbPath: string;
  private mediaDir: string;
  private db: LocalDbShape = emptyDb();
  private persistTimer: NodeJS.Timeout | null = null;
  private writing = false;
  private dirty = false;

  constructor(dataDir?: string) {
    this.dir = path.resolve(dataDir || config.localDataDir);
    this.dbPath = path.join(this.dir, 'pingbox-db.json');
    this.mediaDir = path.join(this.dir, 'media');
  }

  async init(): Promise<void> {
    await fs.mkdir(this.mediaDir, { recursive: true });
    try {
      const raw = await fs.readFile(this.dbPath, 'utf8');
      this.db = { ...emptyDb(), ...(JSON.parse(raw) as Partial<LocalDbShape>) };
    } catch {
      this.db = emptyDb();
      await this.flush();
    }
  }

  private scheduleSave(): void {
    this.dirty = true;
    if (this.persistTimer || config.isTest) {
      if (config.isTest) {
        void this.flush();
      }
      return;
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.flush();
    }, 150);
  }

  private async flush(): Promise<void> {
    if (this.writing) return;
    this.writing = true;
    try {
      while (this.dirty) {
        this.dirty = false;
        await fs.mkdir(this.dir, { recursive: true });
        const tmp = `${this.dbPath}.tmp`;
        await fs.writeFile(tmp, JSON.stringify(this.db, null, 2), 'utf8');
        await fs.rename(tmp, this.dbPath);
      }
    } catch {
      // ignore transient rename race in tests
    } finally {
      this.writing = false;
    }
  }

  // ---- Instances ----
  async listInstances(includeDeleted = false): Promise<WaInstanceRecord[]> {
    return this.db.instances
      .filter((i) => includeDeleted || !i.deleted)
      .map((i) => ({ ...i, settings: { ...DEFAULT_INSTANCE_SETTINGS, ...i.settings } }))
      .sort((a, b) => a.id - b.id);
  }

  async getInstance(id: number): Promise<WaInstanceRecord | null> {
    const found = this.db.instances.find((i) => i.id === id && !i.deleted);
    return found ? { ...found, settings: { ...DEFAULT_INSTANCE_SETTINGS, ...found.settings } } : null;
  }

  async createInstance(input: {
    name: string;
    apiToken: string;
    settings?: Partial<InstanceSettings>;
  }): Promise<WaInstanceRecord> {
    const now = new Date().toISOString();
    const record: WaInstanceRecord = {
      id: this.db.seq.instance++,
      name: input.name,
      apiToken: input.apiToken,
      phoneNumber: null,
      wid: null,
      state: 'notAuthorized',
      settings: { ...DEFAULT_INSTANCE_SETTINGS, ...(input.settings || {}) },
      deleted: false,
      lastConnectedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.db.instances.push(record);
    this.scheduleSave();
    return { ...record, settings: { ...record.settings } };
  }

  async updateInstanceState(
    id: number,
    patch: { state: InstanceState; phoneNumber?: string | null; wid?: string | null; lastConnectedAt?: string | null }
  ): Promise<WaInstanceRecord | null> {
    const found = this.db.instances.find((i) => i.id === id && !i.deleted);
    if (!found) return null;
    found.state = patch.state;
    if (patch.phoneNumber !== undefined) found.phoneNumber = patch.phoneNumber;
    if (patch.wid !== undefined) found.wid = patch.wid;
    if (patch.lastConnectedAt !== undefined) found.lastConnectedAt = patch.lastConnectedAt;
    found.updatedAt = new Date().toISOString();
    this.scheduleSave();
    return { ...found, settings: { ...DEFAULT_INSTANCE_SETTINGS, ...found.settings } };
  }

  async updateInstanceSettings(id: number, settings: InstanceSettings): Promise<WaInstanceRecord | null> {
    const found = this.db.instances.find((i) => i.id === id && !i.deleted);
    if (!found) return null;
    found.settings = { ...settings };
    found.updatedAt = new Date().toISOString();
    this.scheduleSave();
    return { ...found, settings: { ...DEFAULT_INSTANCE_SETTINGS, ...found.settings } };
  }

  async updateInstanceToken(id: number, apiToken: string): Promise<WaInstanceRecord | null> {
    const found = this.db.instances.find((i) => i.id === id && !i.deleted);
    if (!found) return null;
    found.apiToken = apiToken;
    found.updatedAt = new Date().toISOString();
    this.scheduleSave();
    return { ...found, settings: { ...DEFAULT_INSTANCE_SETTINGS, ...found.settings } };
  }

  async softDeleteInstance(id: number): Promise<boolean> {
    const found = this.db.instances.find((i) => i.id === id && !i.deleted);
    if (!found) return false;
    found.deleted = true;
    found.state = 'notAuthorized';
    found.updatedAt = new Date().toISOString();
    this.db.scheduledJobs = (this.db.scheduledJobs || []).filter((j) => j.instanceId !== id);
    await this.clearAuthKeys(id);
    this.scheduleSave();
    return true;
  }

  // ---- Auth Keys ----
  async getAuthKey(instanceId: number, keyId: string): Promise<string | null> {
    return this.db.authKeys[`${instanceId}::${keyId}`] ?? null;
  }

  async getAuthKeys(instanceId: number, keyIds: string[]): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const k of keyIds) {
      const val = this.db.authKeys[`${instanceId}::${k}`];
      if (val !== undefined) out[k] = val;
    }
    return out;
  }

  async setAuthKeys(instanceId: number, entries: Record<string, string | null>): Promise<void> {
    for (const [k, v] of Object.entries(entries)) {
      const ck = `${instanceId}::${k}`;
      if (v === null) delete this.db.authKeys[ck];
      else this.db.authKeys[ck] = v;
    }
    this.scheduleSave();
  }

  async clearAuthKeys(instanceId: number): Promise<void> {
    const prefix = `${instanceId}::`;
    for (const k of Object.keys(this.db.authKeys)) {
      if (k.startsWith(prefix)) delete this.db.authKeys[k];
    }
    this.scheduleSave();
  }

  // ---- Messages ----
  async upsertMessage(msg: Omit<WaMessageRecord, 'id' | 'createdAt'>): Promise<WaMessageRecord> {
    const existing = this.db.messages.find(
      (m) => m.instanceId === msg.instanceId && m.messageId === msg.messageId
    );
    if (existing) {
      Object.assign(existing, msg);
      this.scheduleSave();
      return { ...existing };
    }
    const created: WaMessageRecord = {
      ...msg,
      id: this.db.seq.message++,
      createdAt: new Date().toISOString(),
    };
    this.db.messages.push(created);
    if (this.db.messages.length > 5000) {
      this.db.messages = this.db.messages.slice(-4000);
    }
    this.scheduleSave();
    return { ...created };
  }

  async upsertMessages(msgs: Array<Omit<WaMessageRecord, 'id' | 'createdAt'>>): Promise<void> {
    if (msgs.length === 0) return;
    const now = new Date().toISOString();
    const index = new Map<string, WaMessageRecord>();
    for (const existing of this.db.messages) {
      index.set(`${existing.instanceId}::${existing.messageId}`, existing);
    }
    for (const msg of msgs) {
      const key = `${msg.instanceId}::${msg.messageId}`;
      const existing = index.get(key);
      if (existing) {
        Object.assign(existing, msg);
      } else {
        const created: WaMessageRecord = {
          ...msg,
          id: this.db.seq.message++,
          createdAt: now,
        };
        this.db.messages.push(created);
        index.set(key, created);
      }
    }
    if (this.db.messages.length > 5000) {
      this.db.messages = this.db.messages.slice(-4000);
    }
    this.scheduleSave();
  }

  async updateMessageStatus(
    instanceId: number,
    messageId: string,
    status: MessageStatus,
    textContent?: string,
    newMessageId?: string
  ): Promise<void> {
    const found = this.db.messages.find(
      (m) => m.instanceId === instanceId && m.messageId === messageId
    );
    if (!found) return;
    found.status = status;
    if (textContent !== undefined) found.textContent = textContent;
    if (newMessageId && newMessageId !== messageId) found.messageId = newMessageId;
    this.scheduleSave();
  }

  async getMessage(instanceId: number, messageId: string): Promise<WaMessageRecord | null> {
    const found = this.db.messages.find(
      (m) => m.instanceId === instanceId && m.messageId === messageId
    );
    return found ? { ...found } : null;
  }

  async getChatHistory(instanceId: number, chatId: string, count = 50): Promise<WaMessageRecord[]> {
    const aliases = new Set<string>([chatId]);
    const prefix = `${instanceId}::`;
    for (const [k, c] of Object.entries(this.db.contacts)) {
      if (!k.startsWith(prefix)) continue;
      const cLid = c.lid ? jidToChatId(c.lid) : '';
      if (c.chatId === chatId && cLid) aliases.add(cLid);
      if (cLid && cLid === chatId && c.chatId) aliases.add(c.chatId);
    }
    return this.db.messages
      .filter((m) => m.instanceId === instanceId && aliases.has(m.chatId))
      .sort((a, b) => b.timestampSec - a.timestampSec)
      .slice(0, Math.min(200, Math.max(1, count)))
      .map((m) => ({ ...m }));
  }

  async listRecentMessages(
    instanceId: number,
    direction?: 'incoming' | 'outgoing',
    minutes?: number,
    limit = 100
  ): Promise<WaMessageRecord[]> {
    const cutoff = minutes ? Date.now() - minutes * 60_000 : 0;
    return this.db.messages
      .filter((m) => {
        if (m.instanceId !== instanceId) return false;
        if (direction && m.direction !== direction) return false;
        if (cutoff && Date.parse(m.createdAt) < cutoff) return false;
        return true;
      })
      .sort((a, b) => b.timestampSec - a.timestampSec)
      .slice(0, limit)
      .map((m) => ({ ...m }));
  }

  async countOutgoingSentToday(instanceId: number): Promise<number> {
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const todaySec = Math.floor(startOfDay.getTime() / 1000);
    return this.db.messages.filter(
      (m) =>
        m.instanceId === instanceId &&
        m.direction === 'outgoing' &&
        m.status !== 'failed' &&
        (m.timestampSec ? m.timestampSec : Math.floor(Date.parse(m.createdAt) / 1000)) >= todaySec
    ).length;
  }

  async listChatSummaries(instanceId: number, limit = 3000) {
    const map = new Map<
      string,
      {
        chatId: string;
        name: string;
        isGroup: boolean;
        lastMessage: string;
        lastDirection: 'incoming' | 'outgoing';
        lastTimestampSec: number;
        messageCount: number;
        fallbackName?: string | null;
      }
    >();
    const prefix = `${instanceId}::`;
    const contactByChat = new Map<string, WaContactRecord>();
    const contactByLid = new Map<string, WaContactRecord>();
    const lidToPn = new Map<string, string>();
    for (const [k, c] of Object.entries(this.db.contacts)) {
      if (!k.startsWith(prefix)) continue;
      contactByChat.set(c.chatId, c);
      if (c.lid) {
        const lidNorm = jidToChatId(c.lid);
        contactByLid.set(lidNorm, c);
        if (c.chatId.endsWith('@c.us')) lidToPn.set(lidNorm, c.chatId);
      }
    }
    const canonicalize = (id: string) => (id.endsWith('@lid') ? lidToPn.get(id) || id : id);
    const resolveName = (chatId: string, fallback?: string | null) => {
      const byChat = contactByChat.get(chatId);
      if (byChat?.name) return byChat.name;
      if (byChat?.lid) {
        const oldLidContact = contactByChat.get(jidToChatId(byChat.lid));
        if (oldLidContact?.name) return oldLidContact.name;
      }
      const byLid = contactByLid.get(chatId);
      if (byLid?.name) return byLid.name;
      if (fallback) return fallback;
      if (chatId.endsWith('@lid') && byLid?.chatId && byLid.chatId.endsWith('@c.us')) {
        return `+${byLid.chatId.split('@')[0]}`;
      }
      return chatId.endsWith('@c.us') ? `+${chatId.split('@')[0]}` : chatId.split('@')[0];
    };

    for (const m of this.db.messages) {
      if (m.instanceId !== instanceId || m.chatId === 'status@broadcast' || m.chatId.endsWith('@broadcast')) continue;
      const cid = canonicalize(m.chatId);
      const incomingName = !cid.endsWith('@g.us') && m.direction === 'incoming' ? m.senderName : null;
      const existing = map.get(cid);
      const preview = m.textContent || `[${m.messageType}]`;
      if (!existing) {
        map.set(cid, {
          chatId: cid,
          name: '',
          isGroup: cid.endsWith('@g.us'),
          lastMessage: preview,
          lastDirection: m.direction,
          lastTimestampSec: m.timestampSec,
          messageCount: 1,
          fallbackName: incomingName,
        });
      } else {
        existing.messageCount++;
        if (incomingName && !existing.fallbackName) existing.fallbackName = incomingName;
        if (m.timestampSec >= existing.lastTimestampSec) {
          existing.lastTimestampSec = m.timestampSec;
          existing.lastMessage = preview;
          existing.lastDirection = m.direction;
        }
      }
    }
    for (const entry of map.values()) {
      entry.name = resolveName(entry.chatId, entry.fallbackName);
      delete entry.fallbackName;
    }
    // Append synced contacts with 0 messages LAST (timestamp 0), skipping mapped or unnamed @lid noise
    for (const c of contactByChat.values()) {
      if (c.chatId === 'status@broadcast' || c.chatId.endsWith('@broadcast')) continue;
      const cid = canonicalize(c.chatId);
      if (map.has(cid)) continue;
      if (cid.endsWith('@lid') && !c.name && !contactByChat.get(cid)?.name && !contactByLid.get(cid)?.name) {
        continue;
      }
      map.set(cid, {
        chatId: cid,
        name: resolveName(cid, c.name),
        isGroup: c.isGroup,
        lastMessage: 'Contact · tap to start chat',
        lastDirection: 'incoming',
        lastTimestampSec: 0,
        messageCount: 0,
      });
    }
    const newsletterPrefixes = new Set<string>();
    for (const c of contactByChat.values()) {
      if (c.chatId.endsWith('@newsletter')) newsletterPrefixes.add(c.chatId.split('@')[0]);
    }
    for (const m of this.db.messages) {
      if (m.instanceId === instanceId && m.chatId.endsWith('@newsletter')) {
        newsletterPrefixes.add(m.chatId.split('@')[0]);
      }
    }
    const isBrokenNewsletterPhone = (id: string) =>
      id.endsWith('@c.us') && newsletterPrefixes.has(id.split('@')[0]);
    const isPhoneOnlyName = (name: string) => /^[+\d\s()-]+$/.test(name.trim());

    return [...map.values()]
      .filter((item) => !isBrokenNewsletterPhone(item.chatId))
      .sort((a, b) => {
        const aHas = a.messageCount > 0 ? 1 : 0;
        const bHas = b.messageCount > 0 ? 1 : 0;
        if (aHas !== bHas) return bHas - aHas;
        if (a.lastTimestampSec !== b.lastTimestampSec) return b.lastTimestampSec - a.lastTimestampSec;
        if (aHas === 0) {
          const aPhone = isPhoneOnlyName(a.name) ? 1 : 0;
          const bPhone = isPhoneOnlyName(b.name) ? 1 : 0;
          if (aPhone !== bPhone) return aPhone - bPhone;
        }
        return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      })
      .slice(0, limit);
  }

  // ---- Contacts ----
  async upsertContacts(contacts: WaContactRecord[]): Promise<void> {
    for (const c of contacts) {
      const key = `${c.instanceId}::${c.chatId}`;
      const prev = this.db.contacts[key];
      this.db.contacts[key] = {
        ...prev,
        ...c,
        name: c.name || prev?.name || null,
        lid: c.lid || prev?.lid || null,
      };
    }
    this.scheduleSave();
  }

  async listContacts(instanceId: number): Promise<WaContactRecord[]> {
    const prefix = `${instanceId}::`;
    return Object.entries(this.db.contacts)
      .filter(([k]) => k.startsWith(prefix))
      .map(([, v]) => ({ ...v }));
  }

  async getContact(instanceId: number, chatId: string): Promise<WaContactRecord | null> {
    return this.db.contacts[`${instanceId}::${chatId}`] ?? null;
  }

  async deleteContact(instanceId: number, chatId: string): Promise<void> {
    const key = `${instanceId}::${chatId}`;
    if (this.db.contacts[key]) {
      delete this.db.contacts[key];
      this.scheduleSave();
    }
  }

  async mergeChatAlias(instanceId: number, fromLid: string, toPn: string): Promise<number> {
    if (!fromLid || !toPn || fromLid === toPn) return 0;
    let updated = 0;
    for (const m of this.db.messages) {
      if (m.instanceId === instanceId && m.chatId === fromLid) {
        m.chatId = toPn;
        updated++;
      }
    }
    // Preserve any contact name stored on the old @lid row before removing the duplicate contact entry
    const oldKey = `${instanceId}::${fromLid}`;
    const newKey = `${instanceId}::${toPn}`;
    const oldC = this.db.contacts[oldKey];
    const newC = this.db.contacts[newKey];
    if (oldC || !newC || newC.lid !== fromLid) {
      this.db.contacts[newKey] = {
        instanceId,
        chatId: toPn,
        name: newC?.name || oldC?.name || null,
        lid: fromLid,
        isGroup: false,
        updatedAt: new Date().toISOString(),
      };
    }
    if (oldC) {
      delete this.db.contacts[oldKey];
      updated++;
    }
    if (updated > 0) this.scheduleSave();
    return updated;
  }

  // ---- Calls Journal ----
  async upsertCall(call: Omit<WaCallRecord, 'id' | 'createdAt'>): Promise<WaCallRecord> {
    if (!this.db.calls) this.db.calls = [];
    const existing = this.db.calls.find(
      (c) => c.instanceId === call.instanceId && c.callId === call.callId
    );
    if (existing) {
      Object.assign(existing, call);
      this.scheduleSave();
      return { ...existing };
    }
    const created: WaCallRecord = {
      ...call,
      id: (this.db.seq.call = (this.db.seq.call || 1) + 1) - 1,
      createdAt: new Date().toISOString(),
    };
    this.db.calls.push(created);
    if (this.db.calls.length > 2000) this.db.calls = this.db.calls.slice(-1500);
    this.scheduleSave();
    return { ...created };
  }

  async listCalls(
    instanceId: number,
    direction?: 'incoming' | 'outgoing',
    minutes?: number,
    limit = 100
  ): Promise<WaCallRecord[]> {
    const cutoff = minutes ? Date.now() - minutes * 60_000 : 0;
    return (this.db.calls || [])
      .filter((c) => {
        if (c.instanceId !== instanceId) return false;
        if (direction && c.direction !== direction) return false;
        if (cutoff && Date.parse(c.createdAt) < cutoff) return false;
        return true;
      })
      .sort((a, b) => b.timestampSec - a.timestampSec)
      .slice(0, limit)
      .map((c) => ({ ...c }));
  }

  // ---- State History ----
  async recordStateChange(instanceId: number, state: InstanceState, reason?: string | null): Promise<void> {
    if (!this.db.stateHistory) this.db.stateHistory = [];
    this.db.stateHistory.push({
      id: (this.db.seq.stateHistory = (this.db.seq.stateHistory || 1) + 1) - 1,
      instanceId,
      state,
      reason: reason ?? null,
      createdAt: new Date().toISOString(),
    });
    if (this.db.stateHistory.length > 2000) this.db.stateHistory = this.db.stateHistory.slice(-1500);
    this.scheduleSave();
  }

  async listStateHistory(instanceId: number, limit = 100): Promise<WaStateHistoryRecord[]> {
    return (this.db.stateHistory || [])
      .filter((s) => s.instanceId === instanceId)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, limit)
      .map((s) => ({ ...s }));
  }

  // ---- Statuses (Stories) ----
  async listStatuses(
    instanceId: number,
    direction: 'incoming' | 'outgoing',
    minutes?: number,
    limit = 100
  ): Promise<WaMessageRecord[]> {
    const cutoff = minutes ? Date.now() - minutes * 60_000 : 0;
    return this.db.messages
      .filter((m) => {
        if (m.instanceId !== instanceId) return false;
        if (m.chatId !== 'status@broadcast') return false;
        if (m.direction !== direction) return false;
        if (cutoff && Date.parse(m.createdAt) < cutoff) return false;
        return true;
      })
      .sort((a, b) => b.timestampSec - a.timestampSec)
      .slice(0, limit)
      .map((m) => ({ ...m }));
  }

  async upsertStatusStat(stat: WaStatusStatRecord): Promise<void> {
    if (!this.db.statusStats) this.db.statusStats = {};
    this.db.statusStats[`${stat.instanceId}::${stat.messageId}::${stat.viewerChatId}`] = { ...stat };
    this.scheduleSave();
  }

  async listStatusStats(instanceId: number, messageId: string): Promise<WaStatusStatRecord[]> {
    const prefix = `${instanceId}::${messageId}::`;
    return Object.entries(this.db.statusStats || {})
      .filter(([k]) => k.startsWith(prefix))
      .map(([, v]) => ({ ...v }));
  }

  // ---- Outgoing FIFO Queue ----
  async enqueueOutgoing(input: {
    instanceId: number;
    jobType: QueueJobType;
    chatId: string;
    payload: Record<string, unknown>;
    messageId: string;
    scheduledAt: string;
  }): Promise<OutgoingQueueJob> {
    const now = new Date().toISOString();
    const job: OutgoingQueueJob = {
      id: this.db.seq.queue++,
      instanceId: input.instanceId,
      jobType: input.jobType,
      chatId: input.chatId,
      payload: input.payload,
      messageId: input.messageId,
      status: 'pending',
      attempts: 0,
      lastError: null,
      scheduledAt: input.scheduledAt,
      createdAt: now,
      updatedAt: now,
    };
    this.db.outgoingQueue.push(job);
    this.scheduleSave();
    return { ...job };
  }

  async listPendingQueue(instanceId: number, limit = 100): Promise<OutgoingQueueJob[]> {
    return this.db.outgoingQueue
      .filter((j) => j.instanceId === instanceId && j.status === 'pending')
      .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt) || a.id - b.id)
      .slice(0, limit)
      .map((j) => ({ ...j }));
  }

  async listDueQueueJobs(limit = 20): Promise<OutgoingQueueJob[]> {
    const now = Date.now();
    return this.db.outgoingQueue
      .filter((j) => j.status === 'pending' && Date.parse(j.scheduledAt) <= now)
      .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt) || a.id - b.id)
      .slice(0, limit)
      .map((j) => ({ ...j }));
  }

  async getLastScheduledAt(instanceId: number): Promise<Date | null> {
    let latest = 0;
    for (const j of this.db.outgoingQueue) {
      if (j.instanceId === instanceId && (j.status === 'pending' || j.status === 'processing')) {
        const ts = Date.parse(j.scheduledAt);
        if (ts > latest) latest = ts;
      }
    }
    return latest > 0 ? new Date(latest) : null;
  }

  async updateQueueJob(
    id: number,
    patch: { status: QueueJobStatus; attempts?: number; lastError?: string | null; scheduledAt?: string }
  ): Promise<void> {
    const found = this.db.outgoingQueue.find((j) => j.id === id);
    if (!found) return;
    found.status = patch.status;
    if (patch.attempts !== undefined) found.attempts = patch.attempts;
    if (patch.lastError !== undefined) found.lastError = patch.lastError;
    if (patch.scheduledAt !== undefined) found.scheduledAt = patch.scheduledAt;
    found.updatedAt = new Date().toISOString();
    this.scheduleSave();
  }

  async clearOutgoingQueue(instanceId: number): Promise<number> {
    let count = 0;
    for (const j of this.db.outgoingQueue) {
      if (j.instanceId === instanceId && j.status === 'pending') {
        j.status = 'cancelled';
        j.updatedAt = new Date().toISOString();
        count++;
      }
    }
    this.scheduleSave();
    return count;
  }

  async resetStuckQueueJobs(): Promise<number> {
    let count = 0;
    for (const j of this.db.outgoingQueue) {
      if (j.status === 'processing') {
        j.status = 'pending';
        j.lastError = 'Recovered after server restart';
        j.updatedAt = new Date().toISOString();
        count++;
      }
    }
    if (count > 0) this.scheduleSave();
    return count;
  }

  // ---- Incoming Notifications ----
  async pushNotification(
    instanceId: number,
    webhookType: string,
    body: Record<string, unknown>
  ): Promise<IncomingNotification> {
    const note: IncomingNotification = {
      receiptId: this.db.seq.notification++,
      instanceId,
      webhookType,
      body,
      createdAt: new Date().toISOString(),
    };
    this.db.notifications.push(note);
    if (this.db.notifications.length > 5000) {
      this.db.notifications = this.db.notifications.slice(-4000);
    }
    this.scheduleSave();
    return { ...note };
  }

  async popNotificationPeek(instanceId: number): Promise<IncomingNotification | null> {
    const found = this.db.notifications
      .filter((n) => n.instanceId === instanceId)
      .sort((a, b) => a.receiptId - b.receiptId)[0];
    return found ? { ...found } : null;
  }

  async deleteNotification(instanceId: number, receiptId: number): Promise<boolean> {
    const idx = this.db.notifications.findIndex(
      (n) => n.instanceId === instanceId && n.receiptId === receiptId
    );
    if (idx === -1) return false;
    this.db.notifications.splice(idx, 1);
    this.scheduleSave();
    return true;
  }

  async countNotifications(instanceId: number): Promise<number> {
    return this.db.notifications.filter((n) => n.instanceId === instanceId).length;
  }

  async clearNotifications(instanceId: number): Promise<number> {
    const before = this.db.notifications.length;
    this.db.notifications = this.db.notifications.filter((n) => n.instanceId !== instanceId);
    this.scheduleSave();
    return before - this.db.notifications.length;
  }

  // ---- Webhook Deliveries ----
  async createWebhookDelivery(input: {
    instanceId: number;
    webhookType: string;
    targetUrl: string;
    payload: Record<string, unknown>;
    expiresAt: string;
  }): Promise<WebhookDeliveryRecord> {
    const now = new Date().toISOString();
    const rec: WebhookDeliveryRecord = {
      id: this.db.seq.webhook++,
      instanceId: input.instanceId,
      webhookType: input.webhookType,
      targetUrl: input.targetUrl,
      payload: input.payload,
      status: 'pending',
      attempts: 0,
      nextRetryAt: now,
      expiresAt: input.expiresAt,
      createdAt: now,
    };
    this.db.webhookDeliveries.push(rec);
    if (this.db.webhookDeliveries.length > 2000) {
      this.db.webhookDeliveries = this.db.webhookDeliveries.slice(-1500);
    }
    this.scheduleSave();
    return { ...rec };
  }

  async updateWebhookDelivery(
    id: number,
    patch: {
      status: WebhookDeliveryStatus;
      responseCode?: number | null;
      latencyMs?: number | null;
      attempts?: number;
      lastError?: string | null;
      nextRetryAt?: string;
      deliveredAt?: string | null;
    }
  ): Promise<void> {
    const found = this.db.webhookDeliveries.find((d) => d.id === id);
    if (!found) return;
    Object.assign(found, patch);
    this.scheduleSave();
  }

  async getWebhookDelivery(id: number): Promise<WebhookDeliveryRecord | null> {
    const found = this.db.webhookDeliveries.find((d) => d.id === id);
    return found ? { ...found } : null;
  }

  async listWebhookDeliveries(instanceId?: number, limit = 100): Promise<WebhookDeliveryRecord[]> {
    return this.db.webhookDeliveries
      .filter((d) => (instanceId ? d.instanceId === instanceId : true))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, limit)
      .map((d) => ({ ...d }));
  }

  async listDueWebhookRetries(limit = 20): Promise<WebhookDeliveryRecord[]> {
    const now = Date.now();
    return this.db.webhookDeliveries
      .filter((d) => (d.status === 'pending' || d.status === 'retrying') && Date.parse(d.nextRetryAt) <= now)
      .sort((a, b) => Date.parse(a.nextRetryAt) - Date.parse(b.nextRetryAt))
      .slice(0, limit)
      .map((d) => ({ ...d }));
  }

  async cancelPendingWebhookRetries(instanceId: number): Promise<number> {
    let count = 0;
    for (const d of this.db.webhookDeliveries) {
      if (d.instanceId === instanceId && (d.status === 'pending' || d.status === 'retrying')) {
        d.status = 'failed';
        d.lastError = 'Instance deleted';
        count++;
      }
    }
    if (count > 0) this.scheduleSave();
    return count;
  }

  // ---- Scheduled Jobs ----
  async listScheduledJobs(instanceId?: number): Promise<ScheduledJobRecord[]> {
    const jobs = this.db.scheduledJobs || [];
    return jobs
      .filter((j) => (instanceId ? j.instanceId === instanceId : true))
      .sort((a, b) => Date.parse(a.nextRunAt) - Date.parse(b.nextRunAt))
      .map((j) => ({ ...j }));
  }

  async getScheduledJob(id: number): Promise<ScheduledJobRecord | null> {
    const found = (this.db.scheduledJobs || []).find((j) => j.id === id);
    return found ? { ...found } : null;
  }

  async createScheduledJob(input: {
    instanceId: number;
    jobKind: 'message' | 'ai_digest';
    title: string;
    chatId: string;
    payload: Record<string, unknown>;
    scheduleType: 'once' | 'daily';
    runAt?: string | null;
    cronTimes: string[];
    timezone: string;
    enabled: boolean;
    nextRunAt: string;
  }): Promise<ScheduledJobRecord> {
    const now = new Date().toISOString();
    if (!this.db.scheduledJobs) this.db.scheduledJobs = [];
    if (!this.db.seq.scheduled) this.db.seq.scheduled = 1;
    const job: ScheduledJobRecord = {
      id: this.db.seq.scheduled++,
      ...input,
      runAt: input.runAt ?? null,
      lastRunAt: null,
      lastStatus: null,
      createdAt: now,
      updatedAt: now,
    };
    this.db.scheduledJobs.push(job);
    this.scheduleSave();
    return { ...job };
  }

  async updateScheduledJob(
    id: number,
    patch: Partial<{
      title: string;
      chatId: string;
      payload: Record<string, unknown>;
      scheduleType: 'once' | 'daily';
      runAt: string | null;
      cronTimes: string[];
      timezone: string;
      enabled: boolean;
      lastRunAt: string | null;
      lastStatus: string | null;
      nextRunAt: string;
    }>
  ): Promise<ScheduledJobRecord | null> {
    const found = (this.db.scheduledJobs || []).find((j) => j.id === id);
    if (!found) return null;
    Object.assign(found, patch, { updatedAt: new Date().toISOString() });
    this.scheduleSave();
    return { ...found };
  }

  async deleteScheduledJob(id: number): Promise<boolean> {
    const jobs = this.db.scheduledJobs || [];
    const idx = jobs.findIndex((j) => j.id === id);
    if (idx === -1) return false;
    jobs.splice(idx, 1);
    this.scheduleSave();
    return true;
  }

  async listDueScheduledJobs(limit = 10): Promise<ScheduledJobRecord[]> {
    const now = Date.now();
    return (this.db.scheduledJobs || [])
      .filter((j) => j.enabled && Date.parse(j.nextRunAt) <= now)
      .sort((a, b) => Date.parse(a.nextRunAt) - Date.parse(b.nextRunAt))
      .slice(0, limit)
      .map((j) => ({ ...j }));
  }

  // ---- Maintenance ----
  async purgeOldLogs(olderThanDays = 3): Promise<{ notifications: number; deliveries: number; media: number }> {
    const cutoff = Date.now() - Math.max(0, olderThanDays) * 86_400_000;
    const beforeN = this.db.notifications.length;
    this.db.notifications = this.db.notifications.filter((n) => Date.parse(n.createdAt) >= cutoff);
    const beforeD = this.db.webhookDeliveries.length;
    this.db.webhookDeliveries = this.db.webhookDeliveries.filter(
      (d) => !(d.status === 'delivered' || d.status === 'failed') || Date.parse(d.createdAt) >= cutoff
    );
    this.scheduleSave();
    return {
      notifications: beforeN - this.db.notifications.length,
      deliveries: beforeD - this.db.webhookDeliveries.length,
      media: 0,
    };
  }

  // ---- Stats ----
  async getStats() {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const todayMs = startOfDay.getTime();
    let outToday = 0;
    let incToday = 0;
    const hourlyHeatmap = new Array<number>(24).fill(0);

    const days: Array<{ day: string; key: string; out: number; inc: number }> = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = d.toISOString().slice(0, 10);
      const day = d.toLocaleDateString('en-US', { weekday: 'short' });
      days.push({ day, key, out: 0, inc: 0 });
    }
    const dayMap = new Map(days.map((d) => [d.key, d]));

    const activeIds = new Set(this.db.instances.filter((i) => !i.deleted).map((i) => i.id));

    for (const m of this.db.messages) {
      if (!activeIds.has(m.instanceId)) continue;
      // Use the actual WhatsApp message timestamp so old synced history isn't counted as "today"
      const tsMs = (m.timestampSec ? m.timestampSec * 1000 : Date.parse(m.createdAt));
      const dObj = new Date(tsMs);
      if (m.direction === 'incoming') {
        const istHour = (dObj.getUTCHours() + 5 + Math.floor((dObj.getUTCMinutes() + 30) / 60)) % 24;
        hourlyHeatmap[istHour]++;
      }
      if (tsMs >= todayMs) {
        if (m.direction === 'outgoing') outToday++;
        else incToday++;
      }
      const bucket = dayMap.get(dObj.toISOString().slice(0, 10));
      if (bucket) {
        if (m.direction === 'outgoing') bucket.out++;
        else bucket.inc++;
      }
    }

    const activeDeliveries = this.db.webhookDeliveries.filter((w) => activeIds.has(w.instanceId));
    const delivered = activeDeliveries.filter((w) => w.status === 'delivered');
    const totalWh = activeDeliveries.length;
    const avgLatency =
      delivered.length > 0
        ? Math.round(delivered.reduce((s, w) => s + (w.latencyMs || 0), 0) / delivered.length)
        : 0;
    const successRate = totalWh > 0 ? Math.round((delivered.length / totalWh) * 1000) / 10 : 100;
    const approxBytes = Buffer.byteLength(JSON.stringify(this.db), 'utf8');
    const latencySeries = [...activeDeliveries]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, 24)
      .reverse()
      .map((w) => ({
        ts: w.createdAt,
        ms: w.latencyMs || 0,
        ok: w.status === 'delivered',
      }));

    return {
      totalMessagesToday: outToday + incToday,
      outgoingToday: outToday,
      incomingToday: incToday,
      webhookSuccessRate: successRate,
      avgWebhookLatencyMs: avgLatency,
      pendingQueueCount: this.db.outgoingQueue.filter(
        (j) => activeIds.has(j.instanceId) && j.status === 'pending'
      ).length,
      dbApproxMb: Math.round((approxBytes / (1024 * 1024)) * 100) / 100,
      traffic7d: days.map(({ day, out, inc }) => ({ day, out, inc })),
      hourlyHeatmap,
      latencySeries,
      tableCounts: {
        messages: this.db.messages.length,
        contacts: Object.keys(this.db.contacts).length,
        notifications: this.db.notifications.length,
        deliveries: this.db.webhookDeliveries.length,
        media: Object.keys(this.db.mediaMeta).length,
      },
    };
  }

  // ---- Media ----
  private safeMediaFile(key: string): string {
    const clean = key.replace(/[^a-zA-Z0-9._/-]/g, '_').replace(/\.\./g, '_');
    return path.join(this.mediaDir, clean);
  }

  async uploadMedia(key: string, buffer: Buffer, mimeType: string): Promise<MediaUploadResult> {
    const filePath = this.safeMediaFile(key);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, buffer);
    this.db.mediaMeta[key] = mimeType;
    this.scheduleSave();
    return { path: key, mimeType, size: buffer.length };
  }

  async downloadMedia(key: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
    const filePath = this.safeMediaFile(key);
    try {
      const buffer = await fs.readFile(filePath);
      return { buffer, mimeType: this.db.mediaMeta[key] || 'application/octet-stream' };
    } catch {
      return null;
    }
  }

  async deleteMedia(key: string): Promise<void> {
    const filePath = this.safeMediaFile(key);
    await fs.unlink(filePath).catch(() => {});
    delete this.db.mediaMeta[key];
    this.scheduleSave();
  }
}
