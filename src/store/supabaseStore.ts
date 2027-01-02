import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { config } from '../config.js';
import { logger } from '../logger.js';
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

function mapInstance(row: Record<string, unknown>): WaInstanceRecord {
  return {
    id: Number(row.id),
    name: String(row.name),
    apiToken: String(row.api_token),
    phoneNumber: (row.phone_number as string | null) ?? null,
    wid: (row.wid as string | null) ?? null,
    state: row.state as InstanceState,
    settings: { ...DEFAULT_INSTANCE_SETTINGS, ...((row.settings as Partial<InstanceSettings>) || {}) },
    deleted: Boolean(row.deleted),
    lastConnectedAt: (row.last_connected_at as string | null) ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapMessage(row: Record<string, unknown>): WaMessageRecord {
  return {
    id: Number(row.id),
    instanceId: Number(row.instance_id),
    messageId: String(row.message_id),
    chatId: String(row.chat_id),
    direction: row.direction as 'incoming' | 'outgoing',
    senderJid: (row.sender_jid as string | null) ?? null,
    senderName: (row.sender_name as string | null) ?? null,
    messageType: String(row.message_type),
    textContent: (row.text_content as string | null) ?? null,
    mediaUrl: (row.media_url as string | null) ?? null,
    mediaMime: (row.media_mime as string | null) ?? null,
    mediaName: (row.media_name as string | null) ?? null,
    status: row.status as MessageStatus,
    rawPayload: (row.raw_payload as Record<string, unknown> | null) ?? null,
    timestampSec: Number(row.timestamp_sec),
    createdAt: String(row.created_at),
  };
}

function mapQueue(row: Record<string, unknown>): OutgoingQueueJob {
  return {
    id: Number(row.id),
    instanceId: Number(row.instance_id),
    jobType: row.job_type as QueueJobType,
    chatId: String(row.chat_id),
    payload: (row.payload as Record<string, unknown>) || {},
    messageId: String(row.message_id),
    status: row.status as QueueJobStatus,
    attempts: Number(row.attempts),
    lastError: (row.last_error as string | null) ?? null,
    scheduledAt: String(row.scheduled_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapWebhook(row: Record<string, unknown>): WebhookDeliveryRecord {
  return {
    id: Number(row.id),
    instanceId: Number(row.instance_id),
    webhookType: String(row.webhook_type),
    targetUrl: String(row.target_url),
    payload: (row.payload as Record<string, unknown>) || {},
    status: row.status as WebhookDeliveryStatus,
    responseCode: row.response_code == null ? null : Number(row.response_code),
    latencyMs: row.latency_ms == null ? null : Number(row.latency_ms),
    attempts: Number(row.attempts),
    lastError: (row.last_error as string | null) ?? null,
    nextRetryAt: String(row.next_retry_at),
    expiresAt: String(row.expires_at),
    createdAt: String(row.created_at),
    deliveredAt: (row.delivered_at as string | null) ?? null,
  };
}

export class SupabaseStore implements DataStore {
  readonly mode = 'supabase' as const;
  private client: SupabaseClient;
  private bucket: string;

  constructor() {
    this.client = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    this.bucket = config.supabaseMediaBucket;
  }

  async init(): Promise<void> {
    const { error } = await this.client.from('wa_instances').select('id').limit(1);
    if (error) {
      throw new Error(
        `Supabase connection failed (${error.message}). Did you run supabase/schema.sql in Supabase SQL Editor?`
      );
    }
    logger.info({ bucket: this.bucket }, 'Connected to Supabase Postgres & Storage');
  }

  async listInstances(includeDeleted = false): Promise<WaInstanceRecord[]> {
    let q = this.client.from('wa_instances').select('*').order('id', { ascending: true });
    if (!includeDeleted) q = q.eq('deleted', false);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return (data || []).map(mapInstance);
  }

  async getInstance(id: number): Promise<WaInstanceRecord | null> {
    const { data, error } = await this.client
      .from('wa_instances')
      .select('*')
      .eq('id', id)
      .eq('deleted', false)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? mapInstance(data) : null;
  }

  async createInstance(input: {
    name: string;
    apiToken: string;
    settings?: Partial<InstanceSettings>;
  }): Promise<WaInstanceRecord> {
    const { data, error } = await this.client
      .from('wa_instances')
      .insert({
        name: input.name,
        api_token: input.apiToken,
        state: 'notAuthorized',
        settings: { ...DEFAULT_INSTANCE_SETTINGS, ...(input.settings || {}) },
      })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return mapInstance(data);
  }

  async updateInstanceState(
    id: number,
    patch: { state: InstanceState; phoneNumber?: string | null; wid?: string | null; lastConnectedAt?: string | null }
  ): Promise<WaInstanceRecord | null> {
    const update: Record<string, unknown> = { state: patch.state };
    if (patch.phoneNumber !== undefined) update.phone_number = patch.phoneNumber;
    if (patch.wid !== undefined) update.wid = patch.wid;
    if (patch.lastConnectedAt !== undefined) update.last_connected_at = patch.lastConnectedAt;

    const { data, error } = await this.client
      .from('wa_instances')
      .update(update)
      .eq('id', id)
      .eq('deleted', false)
      .select('*')
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? mapInstance(data) : null;
  }

  async updateInstanceSettings(id: number, settings: InstanceSettings): Promise<WaInstanceRecord | null> {
    const { data, error } = await this.client
      .from('wa_instances')
      .update({ settings })
      .eq('id', id)
      .eq('deleted', false)
      .select('*')
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? mapInstance(data) : null;
  }

  async updateInstanceToken(id: number, apiToken: string): Promise<WaInstanceRecord | null> {
    const { data, error } = await this.client
      .from('wa_instances')
      .update({ api_token: apiToken })
      .eq('id', id)
      .eq('deleted', false)
      .select('*')
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? mapInstance(data) : null;
  }

  async softDeleteInstance(id: number): Promise<boolean> {
    const { data, error } = await this.client
      .from('wa_instances')
      .update({ deleted: true, state: 'notAuthorized' })
      .eq('id', id)
      .eq('deleted', false)
      .select('id')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (data) await this.clearAuthKeys(id);
    return Boolean(data);
  }

  // ---- Auth Keys ----
  async getAuthKey(instanceId: number, keyId: string): Promise<string | null> {
    const { data, error } = await this.client
      .from('wa_auth_keys')
      .select('cipher_data')
      .eq('instance_id', instanceId)
      .eq('key_id', keyId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? String(data.cipher_data) : null;
  }

  async getAuthKeys(instanceId: number, keyIds: string[]): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    if (keyIds.length === 0) return out;
    const unique = [...new Set(keyIds)];
    for (let i = 0; i < unique.length; i += 200) {
      const { data, error } = await this.client
        .from('wa_auth_keys')
        .select('key_id, cipher_data')
        .eq('instance_id', instanceId)
        .in('key_id', unique.slice(i, i + 200));
      if (error) throw new Error(error.message);
      for (const r of data || []) {
        out[String(r.key_id)] = String(r.cipher_data);
      }
    }
    return out;
  }

  async setAuthKeys(instanceId: number, entries: Record<string, string | null>): Promise<void> {
    const upserts: Array<{ instance_id: number; key_id: string; cipher_data: string; updated_at: string }> = [];
    const deletes: string[] = [];
    const now = new Date().toISOString();
    for (const [k, v] of Object.entries(entries)) {
      if (v === null) deletes.push(k);
      else upserts.push({ instance_id: instanceId, key_id: k, cipher_data: v, updated_at: now });
    }
    if (upserts.length > 0) {
      const { error } = await this.client
        .from('wa_auth_keys')
        .upsert(upserts, { onConflict: 'instance_id,key_id' });
      if (error) throw new Error(error.message);
    }
    if (deletes.length > 0) {
      const { error } = await this.client
        .from('wa_auth_keys')
        .delete()
        .eq('instance_id', instanceId)
        .in('key_id', deletes);
      if (error) throw new Error(error.message);
    }
  }

  async clearAuthKeys(instanceId: number): Promise<void> {
    const { error } = await this.client.from('wa_auth_keys').delete().eq('instance_id', instanceId);
    if (error) throw new Error(error.message);
  }

  // ---- Messages ----
  async upsertMessage(msg: Omit<WaMessageRecord, 'id' | 'createdAt'>): Promise<WaMessageRecord> {
    const { data, error } = await this.client
      .from('wa_messages')
      .upsert(
        {
          instance_id: msg.instanceId,
          message_id: msg.messageId,
          chat_id: msg.chatId,
          direction: msg.direction,
          sender_jid: msg.senderJid ?? null,
          sender_name: msg.senderName ?? null,
          message_type: msg.messageType,
          text_content: msg.textContent ?? null,
          media_url: msg.mediaUrl ?? null,
          media_mime: msg.mediaMime ?? null,
          media_name: msg.mediaName ?? null,
          status: msg.status,
          raw_payload: msg.rawPayload ?? null,
          timestamp_sec: msg.timestampSec,
        },
        { onConflict: 'instance_id,message_id' }
      )
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return mapMessage(data);
  }

  async upsertMessages(msgs: Array<Omit<WaMessageRecord, 'id' | 'createdAt'>>): Promise<void> {
    if (msgs.length === 0) return;
    const dedup = new Map<string, Omit<WaMessageRecord, 'id' | 'createdAt'>>();
    for (const m of msgs) {
      dedup.set(`${m.instanceId}::${m.messageId}`, m);
    }
    const unique = [...dedup.values()];
    for (let i = 0; i < unique.length; i += 50) {
      const chunk = unique.slice(i, i + 50).map((msg) => ({
        instance_id: msg.instanceId,
        message_id: msg.messageId,
        chat_id: msg.chatId,
        direction: msg.direction,
        sender_jid: msg.senderJid ?? null,
        sender_name: msg.senderName ?? null,
        message_type: msg.messageType,
        text_content: msg.textContent ?? null,
        media_url: msg.mediaUrl ?? null,
        media_mime: msg.mediaMime ?? null,
        media_name: msg.mediaName ?? null,
        status: msg.status,
        raw_payload: msg.rawPayload ?? null,
        timestamp_sec: msg.timestampSec,
      }));
      const { error } = await this.client
        .from('wa_messages')
        .upsert(chunk, { onConflict: 'instance_id,message_id' });
      if (error) throw new Error(error.message);
    }
  }

  async updateMessageStatus(
    instanceId: number,
    messageId: string,
    status: MessageStatus,
    textContent?: string,
    newMessageId?: string
  ): Promise<void> {
    const update: Record<string, unknown> = { status };
    if (textContent !== undefined) update.text_content = textContent;
    if (newMessageId && newMessageId !== messageId) update.message_id = newMessageId;
    const { error } = await this.client
      .from('wa_messages')
      .update(update)
      .eq('instance_id', instanceId)
      .eq('message_id', messageId);
    if (error) throw new Error(error.message);
  }

  async getMessage(instanceId: number, messageId: string): Promise<WaMessageRecord | null> {
    const { data, error } = await this.client
      .from('wa_messages')
      .select('*')
      .eq('instance_id', instanceId)
      .eq('message_id', messageId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? mapMessage(data) : null;
  }

  async getChatHistory(instanceId: number, chatId: string, count = 50): Promise<WaMessageRecord[]> {
    const contacts = await this.listContacts(instanceId);
    const aliases = new Set<string>([chatId]);
    for (const c of contacts) {
      const cLid = c.lid ? jidToChatId(c.lid) : '';
      if (c.chatId === chatId && cLid) aliases.add(cLid);
      if (cLid && cLid === chatId && c.chatId) aliases.add(c.chatId);
    }
    const { data, error } = await this.client
      .from('wa_messages')
      .select('*')
      .eq('instance_id', instanceId)
      .in('chat_id', [...aliases])
      .order('timestamp_sec', { ascending: false })
      .limit(Math.min(200, Math.max(1, count)));
    if (error) throw new Error(error.message);
    return (data || []).map(mapMessage);
  }

  async listRecentMessages(
    instanceId: number,
    direction?: 'incoming' | 'outgoing',
    minutes?: number,
    limit = 100
  ): Promise<WaMessageRecord[]> {
    let q = this.client
      .from('wa_messages')
      .select('*')
      .eq('instance_id', instanceId)
      .order('timestamp_sec', { ascending: false })
      .limit(limit);
    if (direction) q = q.eq('direction', direction);
    if (minutes) q = q.gte('created_at', new Date(Date.now() - minutes * 60_000).toISOString());
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return (data || []).map(mapMessage);
  }

  async countOutgoingSentToday(instanceId: number): Promise<number> {
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const startOfTodaySec = Math.floor(startOfDay.getTime() / 1000);
    const { count, error } = await this.client
      .from('wa_messages')
      .select('id', { count: 'exact', head: true })
      .eq('instance_id', instanceId)
      .eq('direction', 'outgoing')
      .neq('status', 'failed')
      .gte('timestamp_sec', startOfTodaySec);
    if (error) throw new Error(error.message);
    return count || 0;
  }

  async listChatSummaries(instanceId: number, limit = 3000) {
    const recent = await this.listRecentMessages(instanceId, undefined, undefined, 1000);
    const contacts = await this.listContacts(instanceId);
    const contactMap = new Map(contacts.map((c) => [c.chatId, c]));
    const contactByLid = new Map<string, WaContactRecord>();
    const lidToPn = new Map<string, string>();
    for (const c of contacts) {
      if (c.lid) {
        const lidNorm = jidToChatId(c.lid);
        contactByLid.set(lidNorm, c);
        if (c.chatId.endsWith('@c.us')) lidToPn.set(lidNorm, c.chatId);
      }
    }
    const canonicalize = (id: string) => (id.endsWith('@lid') ? lidToPn.get(id) || id : id);
    const resolveName = (chatId: string, fallback?: string | null) => {
      const byChat = contactMap.get(chatId);
      if (byChat?.name) return byChat.name;
      if (byChat?.lid) {
        const oldLidContact = contactMap.get(jidToChatId(byChat.lid));
        if (oldLidContact?.name) return oldLidContact.name;
      }
      const byLid = contactByLid.get(chatId);
      if (byLid?.name) return byLid.name;
      if (fallback) return fallback;
      // Show mapped real phone number instead of opaque @lid if contact mapping exists
      if (chatId.endsWith('@lid') && byLid?.chatId && byLid.chatId.endsWith('@c.us')) {
        return `+${byLid.chatId.split('@')[0]}`;
      }
      return chatId.endsWith('@c.us') ? `+${chatId.split('@')[0]}` : chatId.split('@')[0];
    };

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
    for (const m of recent) {
      if (m.chatId === 'status@broadcast' || m.chatId.endsWith('@broadcast')) continue;
      const cid = canonicalize(m.chatId);
      const incomingName = !cid.endsWith('@g.us') && m.direction === 'incoming' ? m.senderName : null;
      const existing = map.get(cid);
      if (!existing) {
        map.set(cid, {
          chatId: cid,
          name: '',
          isGroup: cid.endsWith('@g.us'),
          lastMessage: m.textContent || `[${m.messageType}]`,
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
          existing.lastMessage = m.textContent || `[${m.messageType}]`;
          existing.lastDirection = m.direction;
        }
      }
    }
    for (const entry of map.values()) {
      entry.name = resolveName(entry.chatId, entry.fallbackName);
      delete entry.fallbackName;
    }
    // Append synced contacts with 0 messages LAST (timestamp 0), skipping mapped or unnamed @lid noise
    for (const c of contacts) {
      if (c.chatId === 'status@broadcast' || c.chatId.endsWith('@broadcast')) continue;
      const cid = canonicalize(c.chatId);
      if (map.has(cid)) continue;
      const resolvedName = resolveName(cid, c.name);
      // Skip opaque unmapped 0-message @lid rows with no known name (mystery digits clutter)
      if (cid.endsWith('@lid') && !c.name && !contactMap.get(cid)?.name && !contactByLid.get(cid)?.name) {
        continue;
      }
      map.set(cid, {
        chatId: cid,
        name: resolvedName,
        isGroup: c.isGroup,
        lastMessage: 'Contact · tap to start chat',
        lastDirection: 'incoming',
        lastTimestampSec: 0,
        messageCount: 0,
      });
    }
    const newsletterPrefixes = new Set<string>();
    for (const c of contacts) {
      if (c.chatId.endsWith('@newsletter')) newsletterPrefixes.add(c.chatId.split('@')[0]);
    }
    for (const m of recent) {
      if (m.chatId.endsWith('@newsletter')) newsletterPrefixes.add(m.chatId.split('@')[0]);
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
        // For 0-message contacts: show saved A-Z names BEFORE raw unsaved phone numbers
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
    if (contacts.length === 0) return;
    const instanceId = contacts[0].instanceId;
    // Fetch ONLY existing rows matching the incoming batch chat_ids (avoids scanning 2,000+ rows per live msg)
    const uniqueIds = [...new Set(contacts.map((c) => c.chatId))];
    const prevMap = new Map<string, { name: string | null; lid: string | null; isGroup: boolean }>();
    for (let i = 0; i < uniqueIds.length; i += 200) {
      const { data, error } = await this.client
        .from('wa_contacts')
        .select('chat_id, name, lid, is_group')
        .eq('instance_id', instanceId)
        .in('chat_id', uniqueIds.slice(i, i + 200));
      if (error) throw new Error(error.message);
      for (const r of data || []) {
        prevMap.set(String(r.chat_id), {
          name: (r.name as string | null) ?? null,
          lid: (r.lid as string | null) ?? null,
          isGroup: Boolean(r.is_group),
        });
      }
    }
    // Deduplicate within the batch so Postgres ON CONFLICT never throws
    // "command cannot affect row a second time" and drops all contacts!
    const merged = new Map<
      string,
      { instance_id: number; chat_id: string; name: string | null; lid: string | null; is_group: boolean; updated_at: string }
    >();
    for (const c of contacts) {
      const prev = prevMap.get(c.chatId);
      const cur = merged.get(c.chatId);
      merged.set(c.chatId, {
        instance_id: c.instanceId,
        chat_id: c.chatId,
        name: c.name || cur?.name || prev?.name || null,
        lid: c.lid || cur?.lid || prev?.lid || null,
        is_group: c.isGroup || Boolean(cur?.is_group) || Boolean(prev?.isGroup),
        updated_at: c.updatedAt,
      });
    }
    const rows = [...merged.values()];
    for (let i = 0; i < rows.length; i += 200) {
      const { error } = await this.client
        .from('wa_contacts')
        .upsert(rows.slice(i, i + 200), { onConflict: 'instance_id,chat_id' });
      if (error) throw new Error(error.message);
    }
  }

  async listContacts(instanceId: number): Promise<WaContactRecord[]> {
    // Paginate in 1,000-row chunks so Supabase PostgREST default max-rows never truncates contacts
    const pageSize = 1000;
    const all: WaContactRecord[] = [];
    for (let from = 0; from < 10_000; from += pageSize) {
      const { data, error } = await this.client
        .from('wa_contacts')
        .select('*')
        .eq('instance_id', instanceId)
        .order('chat_id', { ascending: true })
        .range(from, from + pageSize - 1);
      if (error) throw new Error(error.message);
      const batch = data || [];
      for (const r of batch) {
        all.push({
          instanceId: Number(r.instance_id),
          chatId: String(r.chat_id),
          name: (r.name as string | null) ?? null,
          lid: (r.lid as string | null) ?? null,
          isGroup: Boolean(r.is_group),
          updatedAt: String(r.updated_at),
        });
      }
      if (batch.length < pageSize) break;
    }
    return all;
  }

  async getContact(instanceId: number, chatId: string): Promise<WaContactRecord | null> {
    const { data, error } = await this.client
      .from('wa_contacts')
      .select('*')
      .eq('instance_id', instanceId)
      .eq('chat_id', chatId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    return {
      instanceId: Number(data.instance_id),
      chatId: String(data.chat_id),
      name: (data.name as string | null) ?? null,
      lid: (data.lid as string | null) ?? null,
      isGroup: Boolean(data.is_group),
      updatedAt: String(data.updated_at),
    };
  }

  async deleteContact(instanceId: number, chatId: string): Promise<void> {
    const { error } = await this.client
      .from('wa_contacts')
      .delete()
      .eq('instance_id', instanceId)
      .eq('chat_id', chatId);
    if (error) throw new Error(error.message);
  }

  async mergeChatAlias(instanceId: number, fromLid: string, toPn: string): Promise<number> {
    if (!fromLid || !toPn || fromLid === toPn) return 0;
    const { data: msgRows, error: msgErr } = await this.client
      .from('wa_messages')
      .update({ chat_id: toPn })
      .eq('instance_id', instanceId)
      .eq('chat_id', fromLid)
      .select('id');
    if (msgErr) throw new Error(msgErr.message);

    const [oldC, newC] = await Promise.all([
      this.getContact(instanceId, fromLid),
      this.getContact(instanceId, toPn),
    ]);
    if (oldC || !newC || newC.lid !== fromLid) {
      const { error: upsertErr } = await this.client.from('wa_contacts').upsert(
        {
          instance_id: instanceId,
          chat_id: toPn,
          name: newC?.name || oldC?.name || null,
          lid: fromLid,
          is_group: false,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'instance_id,chat_id' }
      );
      if (upsertErr) throw new Error(upsertErr.message);
    }
    if (oldC) {
      await this.client
        .from('wa_contacts')
        .delete()
        .eq('instance_id', instanceId)
        .eq('chat_id', fromLid);
    }
    return (msgRows || []).length + (oldC ? 1 : 0);
  }

  // ---- Calls Journal ----
  async upsertCall(call: Omit<WaCallRecord, 'id' | 'createdAt'>): Promise<WaCallRecord> {
    const { data, error } = await this.client
      .from('wa_calls')
      .upsert(
        {
          instance_id: call.instanceId,
          call_id: call.callId,
          chat_id: call.chatId,
          direction: call.direction,
          status: call.status,
          is_video: call.isVideo,
          timestamp_sec: call.timestampSec,
        },
        { onConflict: 'instance_id,call_id' }
      )
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return {
      id: Number(data.id),
      instanceId: Number(data.instance_id),
      callId: String(data.call_id),
      chatId: String(data.chat_id),
      direction: data.direction as 'incoming' | 'outgoing',
      status: String(data.status),
      isVideo: Boolean(data.is_video),
      timestampSec: Number(data.timestamp_sec),
      createdAt: String(data.created_at),
    };
  }

  async listCalls(
    instanceId: number,
    direction?: 'incoming' | 'outgoing',
    minutes?: number,
    limit = 100
  ): Promise<WaCallRecord[]> {
    let q = this.client
      .from('wa_calls')
      .select('*')
      .eq('instance_id', instanceId)
      .order('timestamp_sec', { ascending: false })
      .limit(limit);
    if (direction) q = q.eq('direction', direction);
    if (minutes) q = q.gte('created_at', new Date(Date.now() - minutes * 60_000).toISOString());
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return (data || []).map((r) => ({
      id: Number(r.id),
      instanceId: Number(r.instance_id),
      callId: String(r.call_id),
      chatId: String(r.chat_id),
      direction: r.direction as 'incoming' | 'outgoing',
      status: String(r.status),
      isVideo: Boolean(r.is_video),
      timestampSec: Number(r.timestamp_sec),
      createdAt: String(r.created_at),
    }));
  }

  // ---- State History ----
  async recordStateChange(instanceId: number, state: InstanceState, reason?: string | null): Promise<void> {
    const { error } = await this.client.from('wa_state_history').insert({
      instance_id: instanceId,
      state,
      reason: reason ?? null,
    });
    if (error) throw new Error(error.message);
  }

  async listStateHistory(instanceId: number, limit = 100): Promise<WaStateHistoryRecord[]> {
    const { data, error } = await this.client
      .from('wa_state_history')
      .select('*')
      .eq('instance_id', instanceId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw new Error(error.message);
    return (data || []).map((r) => ({
      id: Number(r.id),
      instanceId: Number(r.instance_id),
      state: r.state as InstanceState,
      reason: (r.reason as string | null) ?? null,
      createdAt: String(r.created_at),
    }));
  }

  // ---- Statuses (Stories) ----
  async listStatuses(
    instanceId: number,
    direction: 'incoming' | 'outgoing',
    minutes?: number,
    limit = 100
  ): Promise<WaMessageRecord[]> {
    let q = this.client
      .from('wa_messages')
      .select('*')
      .eq('instance_id', instanceId)
      .eq('chat_id', 'status@broadcast')
      .eq('direction', direction)
      .order('timestamp_sec', { ascending: false })
      .limit(limit);
    if (minutes) q = q.gte('created_at', new Date(Date.now() - minutes * 60_000).toISOString());
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return (data || []).map(mapMessage);
  }

  async upsertStatusStat(stat: WaStatusStatRecord): Promise<void> {
    const { error } = await this.client.from('wa_status_stats').upsert(
      {
        instance_id: stat.instanceId,
        message_id: stat.messageId,
        viewer_chat_id: stat.viewerChatId,
        status: stat.status,
        timestamp_sec: stat.timestampSec,
      },
      { onConflict: 'instance_id,message_id,viewer_chat_id' }
    );
    if (error) throw new Error(error.message);
  }

  async listStatusStats(instanceId: number, messageId: string): Promise<WaStatusStatRecord[]> {
    const { data, error } = await this.client
      .from('wa_status_stats')
      .select('*')
      .eq('instance_id', instanceId)
      .eq('message_id', messageId);
    if (error) throw new Error(error.message);
    return (data || []).map((r) => ({
      instanceId: Number(r.instance_id),
      messageId: String(r.message_id),
      viewerChatId: String(r.viewer_chat_id),
      status: r.status as 'delivered' | 'read',
      timestampSec: Number(r.timestamp_sec),
    }));
  }

  // ---- Outgoing Queue ----
  async enqueueOutgoing(input: {
    instanceId: number;
    jobType: QueueJobType;
    chatId: string;
    payload: Record<string, unknown>;
    messageId: string;
    scheduledAt: string;
  }): Promise<OutgoingQueueJob> {
    const { data, error } = await this.client
      .from('wa_outgoing_queue')
      .insert({
        instance_id: input.instanceId,
        job_type: input.jobType,
        chat_id: input.chatId,
        payload: input.payload,
        message_id: input.messageId,
        scheduled_at: input.scheduledAt,
      })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return mapQueue(data);
  }

  async listPendingQueue(instanceId: number, limit = 100): Promise<OutgoingQueueJob[]> {
    const { data, error } = await this.client
      .from('wa_outgoing_queue')
      .select('*')
      .eq('instance_id', instanceId)
      .eq('status', 'pending')
      .order('scheduled_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(limit);
    if (error) throw new Error(error.message);
    return (data || []).map(mapQueue);
  }

  async listDueQueueJobs(limit = 20): Promise<OutgoingQueueJob[]> {
    const { data, error } = await this.client
      .from('wa_outgoing_queue')
      .select('*')
      .eq('status', 'pending')
      .lte('scheduled_at', new Date().toISOString())
      .order('scheduled_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(limit);
    if (error) throw new Error(error.message);
    return (data || []).map(mapQueue);
  }

  async getLastScheduledAt(instanceId: number): Promise<Date | null> {
    const { data, error } = await this.client
      .from('wa_outgoing_queue')
      .select('scheduled_at')
      .eq('instance_id', instanceId)
      .in('status', ['pending', 'processing'])
      .order('scheduled_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data?.scheduled_at ? new Date(String(data.scheduled_at)) : null;
  }

  async updateQueueJob(
    id: number,
    patch: { status: QueueJobStatus; attempts?: number; lastError?: string | null; scheduledAt?: string }
  ): Promise<void> {
    const update: Record<string, unknown> = { status: patch.status };
    if (patch.attempts !== undefined) update.attempts = patch.attempts;
    if (patch.lastError !== undefined) update.last_error = patch.lastError;
    if (patch.scheduledAt !== undefined) update.scheduled_at = patch.scheduledAt;
    const { error } = await this.client.from('wa_outgoing_queue').update(update).eq('id', id);
    if (error) throw new Error(error.message);
  }

  async clearOutgoingQueue(instanceId: number): Promise<number> {
    const { data, error } = await this.client
      .from('wa_outgoing_queue')
      .update({ status: 'cancelled' })
      .eq('instance_id', instanceId)
      .eq('status', 'pending')
      .select('id');
    if (error) throw new Error(error.message);
    return (data || []).length;
  }

  async resetStuckQueueJobs(): Promise<number> {
    const { data, error } = await this.client
      .from('wa_outgoing_queue')
      .update({ status: 'pending', last_error: 'Recovered after server restart' })
      .eq('status', 'processing')
      .select('id');
    if (error) throw new Error(error.message);
    return (data || []).length;
  }

  // ---- Notifications ----
  async pushNotification(
    instanceId: number,
    webhookType: string,
    body: Record<string, unknown>
  ): Promise<IncomingNotification> {
    const { data, error } = await this.client
      .from('wa_notifications')
      .insert({ instance_id: instanceId, webhook_type: webhookType, body })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return {
      receiptId: Number(data.receipt_id),
      instanceId: Number(data.instance_id),
      webhookType: String(data.webhook_type),
      body: (data.body as Record<string, unknown>) || {},
      createdAt: String(data.created_at),
    };
  }

  async popNotificationPeek(instanceId: number): Promise<IncomingNotification | null> {
    const { data, error } = await this.client
      .from('wa_notifications')
      .select('*')
      .eq('instance_id', instanceId)
      .order('receipt_id', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    return {
      receiptId: Number(data.receipt_id),
      instanceId: Number(data.instance_id),
      webhookType: String(data.webhook_type),
      body: (data.body as Record<string, unknown>) || {},
      createdAt: String(data.created_at),
    };
  }

  async deleteNotification(instanceId: number, receiptId: number): Promise<boolean> {
    const { data, error } = await this.client
      .from('wa_notifications')
      .delete()
      .eq('instance_id', instanceId)
      .eq('receipt_id', receiptId)
      .select('receipt_id')
      .maybeSingle();
    if (error) throw new Error(error.message);
    return Boolean(data);
  }

  async countNotifications(instanceId: number): Promise<number> {
    const { count, error } = await this.client
      .from('wa_notifications')
      .select('receipt_id', { count: 'exact', head: true })
      .eq('instance_id', instanceId);
    if (error) throw new Error(error.message);
    return count || 0;
  }

  async clearNotifications(instanceId: number): Promise<number> {
    const { data, error } = await this.client
      .from('wa_notifications')
      .delete()
      .eq('instance_id', instanceId)
      .select('receipt_id');
    if (error) throw new Error(error.message);
    return (data || []).length;
  }

  // ---- Webhook Deliveries ----
  async createWebhookDelivery(input: {
    instanceId: number;
    webhookType: string;
    targetUrl: string;
    payload: Record<string, unknown>;
    expiresAt: string;
  }): Promise<WebhookDeliveryRecord> {
    const { data, error } = await this.client
      .from('wa_webhook_deliveries')
      .insert({
        instance_id: input.instanceId,
        webhook_type: input.webhookType,
        target_url: input.targetUrl,
        payload: input.payload,
        expires_at: input.expiresAt,
      })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return mapWebhook(data);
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
    const update: Record<string, unknown> = { status: patch.status };
    if (patch.responseCode !== undefined) update.response_code = patch.responseCode;
    if (patch.latencyMs !== undefined) update.latency_ms = patch.latencyMs;
    if (patch.attempts !== undefined) update.attempts = patch.attempts;
    if (patch.lastError !== undefined) update.last_error = patch.lastError;
    if (patch.nextRetryAt !== undefined) update.next_retry_at = patch.nextRetryAt;
    if (patch.deliveredAt !== undefined) update.delivered_at = patch.deliveredAt;
    const { error } = await this.client.from('wa_webhook_deliveries').update(update).eq('id', id);
    if (error) throw new Error(error.message);
  }

  async getWebhookDelivery(id: number): Promise<WebhookDeliveryRecord | null> {
    const { data, error } = await this.client
      .from('wa_webhook_deliveries')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? mapWebhook(data) : null;
  }

  async listWebhookDeliveries(instanceId?: number, limit = 100): Promise<WebhookDeliveryRecord[]> {
    let q = this.client
      .from('wa_webhook_deliveries')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (instanceId) q = q.eq('instance_id', instanceId);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return (data || []).map(mapWebhook);
  }

  async listDueWebhookRetries(limit = 20): Promise<WebhookDeliveryRecord[]> {
    const { data, error } = await this.client
      .from('wa_webhook_deliveries')
      .select('*')
      .in('status', ['pending', 'retrying'])
      .lte('next_retry_at', new Date().toISOString())
      .order('next_retry_at', { ascending: true })
      .limit(limit);
    if (error) throw new Error(error.message);
    return (data || []).map(mapWebhook);
  }

  async cancelPendingWebhookRetries(instanceId: number): Promise<number> {
    const { data, error } = await this.client
      .from('wa_webhook_deliveries')
      .update({ status: 'failed', last_error: 'Instance deleted' })
      .eq('instance_id', instanceId)
      .in('status', ['pending', 'retrying'])
      .select('id');
    if (error) throw new Error(error.message);
    return (data || []).length;
  }

  // ---- Scheduled Jobs ----
  async listScheduledJobs(instanceId?: number): Promise<ScheduledJobRecord[]> {
    let q = this.client.from('wa_scheduled_jobs').select('*').order('next_run_at', { ascending: true });
    if (instanceId) q = q.eq('instance_id', instanceId);
    const { data, error } = await q;
    if (error) return [];
    return (data || []).map((r) => ({
      id: Number(r.id),
      instanceId: Number(r.instance_id),
      jobKind: r.job_kind as 'message' | 'ai_digest',
      title: String(r.title),
      chatId: String(r.chat_id),
      payload: (r.payload as Record<string, unknown>) || {},
      scheduleType: r.schedule_type as 'once' | 'daily',
      runAt: (r.run_at as string | null) ?? null,
      cronTimes: Array.isArray(r.cron_times) ? r.cron_times.map(String) : [],
      timezone: String(r.timezone || 'Asia/Kolkata'),
      enabled: Boolean(r.enabled),
      lastRunAt: (r.last_run_at as string | null) ?? null,
      lastStatus: (r.last_status as string | null) ?? null,
      nextRunAt: String(r.next_run_at),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  async getScheduledJob(id: number): Promise<ScheduledJobRecord | null> {
    const { data, error } = await this.client.from('wa_scheduled_jobs').select('*').eq('id', id).maybeSingle();
    if (error || !data) return null;
    return {
      id: Number(data.id),
      instanceId: Number(data.instance_id),
      jobKind: data.job_kind as 'message' | 'ai_digest',
      title: String(data.title),
      chatId: String(data.chat_id),
      payload: (data.payload as Record<string, unknown>) || {},
      scheduleType: data.schedule_type as 'once' | 'daily',
      runAt: (data.run_at as string | null) ?? null,
      cronTimes: Array.isArray(data.cron_times) ? data.cron_times.map(String) : [],
      timezone: String(data.timezone || 'Asia/Kolkata'),
      enabled: Boolean(data.enabled),
      lastRunAt: (data.last_run_at as string | null) ?? null,
      lastStatus: (data.last_status as string | null) ?? null,
      nextRunAt: String(data.next_run_at),
      createdAt: String(data.created_at),
      updatedAt: String(data.updated_at),
    };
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
    const { data, error } = await this.client
      .from('wa_scheduled_jobs')
      .insert({
        instance_id: input.instanceId,
        job_kind: input.jobKind,
        title: input.title,
        chat_id: input.chatId,
        payload: input.payload,
        schedule_type: input.scheduleType,
        run_at: input.runAt ?? null,
        cron_times: input.cronTimes,
        timezone: input.timezone,
        enabled: input.enabled,
        next_run_at: input.nextRunAt,
      })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return {
      id: Number(data.id),
      instanceId: Number(data.instance_id),
      jobKind: data.job_kind as 'message' | 'ai_digest',
      title: String(data.title),
      chatId: String(data.chat_id),
      payload: (data.payload as Record<string, unknown>) || {},
      scheduleType: data.schedule_type as 'once' | 'daily',
      runAt: (data.run_at as string | null) ?? null,
      cronTimes: Array.isArray(data.cron_times) ? data.cron_times.map(String) : [],
      timezone: String(data.timezone || 'Asia/Kolkata'),
      enabled: Boolean(data.enabled),
      lastRunAt: (data.last_run_at as string | null) ?? null,
      lastStatus: (data.last_status as string | null) ?? null,
      nextRunAt: String(data.next_run_at),
      createdAt: String(data.created_at),
      updatedAt: String(data.updated_at),
    };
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
    const update: Record<string, unknown> = {};
    if (patch.title !== undefined) update.title = patch.title;
    if (patch.chatId !== undefined) update.chat_id = patch.chatId;
    if (patch.payload !== undefined) update.payload = patch.payload;
    if (patch.scheduleType !== undefined) update.schedule_type = patch.scheduleType;
    if (patch.runAt !== undefined) update.run_at = patch.runAt;
    if (patch.cronTimes !== undefined) update.cron_times = patch.cronTimes;
    if (patch.timezone !== undefined) update.timezone = patch.timezone;
    if (patch.enabled !== undefined) update.enabled = patch.enabled;
    if (patch.lastRunAt !== undefined) update.last_run_at = patch.lastRunAt;
    if (patch.lastStatus !== undefined) update.last_status = patch.lastStatus;
    if (patch.nextRunAt !== undefined) update.next_run_at = patch.nextRunAt;
    const { data, error } = await this.client
      .from('wa_scheduled_jobs')
      .update(update)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error || !data) return null;
    return {
      id: Number(data.id),
      instanceId: Number(data.instance_id),
      jobKind: data.job_kind as 'message' | 'ai_digest',
      title: String(data.title),
      chatId: String(data.chat_id),
      payload: (data.payload as Record<string, unknown>) || {},
      scheduleType: data.schedule_type as 'once' | 'daily',
      runAt: (data.run_at as string | null) ?? null,
      cronTimes: Array.isArray(data.cron_times) ? data.cron_times.map(String) : [],
      timezone: String(data.timezone || 'Asia/Kolkata'),
      enabled: Boolean(data.enabled),
      lastRunAt: (data.last_run_at as string | null) ?? null,
      lastStatus: (data.last_status as string | null) ?? null,
      nextRunAt: String(data.next_run_at),
      createdAt: String(data.created_at),
      updatedAt: String(data.updated_at),
    };
  }

  async deleteScheduledJob(id: number): Promise<boolean> {
    const { data, error } = await this.client.from('wa_scheduled_jobs').delete().eq('id', id).select('id').maybeSingle();
    if (error) return false;
    return Boolean(data);
  }

  async listDueScheduledJobs(limit = 10): Promise<ScheduledJobRecord[]> {
    const { data, error } = await this.client
      .from('wa_scheduled_jobs')
      .select('*')
      .eq('enabled', true)
      .lte('next_run_at', new Date().toISOString())
      .order('next_run_at', { ascending: true })
      .limit(limit);
    if (error) return [];
    return (data || []).map((r) => ({
      id: Number(r.id),
      instanceId: Number(r.instance_id),
      jobKind: r.job_kind as 'message' | 'ai_digest',
      title: String(r.title),
      chatId: String(r.chat_id),
      payload: (r.payload as Record<string, unknown>) || {},
      scheduleType: r.schedule_type as 'once' | 'daily',
      runAt: (r.run_at as string | null) ?? null,
      cronTimes: Array.isArray(r.cron_times) ? r.cron_times.map(String) : [],
      timezone: String(r.timezone || 'Asia/Kolkata'),
      enabled: Boolean(r.enabled),
      lastRunAt: (r.last_run_at as string | null) ?? null,
      lastStatus: (r.last_status as string | null) ?? null,
      nextRunAt: String(r.next_run_at),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  async purgeOldLogs(olderThanDays = 3): Promise<{ notifications: number; deliveries: number; media: number }> {
    const cutoff = new Date(Date.now() - Math.max(0, olderThanDays) * 86_400_000).toISOString();
    const [{ data: n }, { data: d }] = await Promise.all([
      this.client.from('wa_notifications').delete().lt('created_at', cutoff).select('receipt_id'),
      this.client
        .from('wa_webhook_deliveries')
        .delete()
        .in('status', ['delivered', 'failed'])
        .lt('created_at', cutoff)
        .select('id'),
    ]);
    return { notifications: (n || []).length, deliveries: (d || []).length, media: 0 };
  }

  // ---- Stats ----
  async getStats() {
    const sevenDaysAgo = new Date(Date.now() - 6 * 86_400_000);
    sevenDaysAgo.setUTCHours(0, 0, 0, 0);
    const sevenDaysAgoSec = Math.floor(sevenDaysAgo.getTime() / 1000);

    const [activeInsts, { data: msgs }, { data: whs }, { count: pendingCount }, { count: totalMsgs }, { count: totalContacts }, { count: totalNotes }, { count: totalWhs }] =
      await Promise.all([
        this.listInstances(false),
        this.client
          .from('wa_messages')
          .select('instance_id, direction, timestamp_sec')
          .gte('timestamp_sec', sevenDaysAgoSec)
          .order('timestamp_sec', { ascending: false })
          .limit(5000),
        this.client
          .from('wa_webhook_deliveries')
          .select('instance_id, status, latency_ms, created_at')
          .gte('created_at', sevenDaysAgo.toISOString())
          .order('created_at', { ascending: false })
          .limit(2000),
        this.client
          .from('wa_outgoing_queue')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'pending'),
        this.client.from('wa_messages').select('id', { count: 'exact', head: true }),
        this.client.from('wa_contacts').select('chat_id', { count: 'exact', head: true }),
        this.client.from('wa_notifications').select('receipt_id', { count: 'exact', head: true }),
        this.client.from('wa_webhook_deliveries').select('id', { count: 'exact', head: true }),
      ]);

    const istOffsetMs = (5 * 60 + 30) * 60_000;
    const toIstDateKey = (ms: number) => new Date(ms + istOffsetMs).toISOString().slice(0, 10);
    const todayIstKey = toIstDateKey(Date.now());
    const activeIds = new Set(activeInsts.map((i) => i.id));
    const days: Array<{ day: string; key: string; out: number; inc: number }> = [];
    for (let i = 6; i >= 0; i--) {
      const shifted = new Date(Date.now() + istOffsetMs - i * 86_400_000);
      days.push({
        day: shifted.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }),
        key: shifted.toISOString().slice(0, 10),
        out: 0,
        inc: 0,
      });
    }
    const dayMap = new Map(days.map((d) => [d.key, d]));
    const hourlyHeatmap = new Array<number>(24).fill(0);
    let outToday = 0;
    let incToday = 0;
    for (const m of msgs || []) {
      if (!activeIds.has(Number(m.instance_id))) continue;
      const tsSec = Number(m.timestamp_sec || 0);
      const tsMs = tsSec * 1000;
      const istDate = new Date(tsMs + istOffsetMs);
      if (m.direction === 'incoming') {
        hourlyHeatmap[istDate.getUTCHours()]++;
      }
      const dayKey = toIstDateKey(tsMs);
      if (dayKey === todayIstKey) {
        if (m.direction === 'outgoing') outToday++;
        else incToday++;
      }
      const b = dayMap.get(dayKey);
      if (b) {
        if (m.direction === 'outgoing') b.out++;
        else b.inc++;
      }
    }

    const activeWhs = (whs || []).filter((w) => activeIds.has(Number(w.instance_id)));
    const delivered = activeWhs.filter((w) => w.status === 'delivered');
    const totalWh = activeWhs.length;
    const avgLatency =
      delivered.length > 0
        ? Math.round(delivered.reduce((s, w) => s + Number(w.latency_ms || 0), 0) / delivered.length)
        : 0;
    const successRate = totalWh > 0 ? Math.round((delivered.length / totalWh) * 1000) / 10 : 100;
    const dbApproxMb = Math.round(((totalMsgs || 0) * 0.002 + 2.5) * 100) / 100;
    const latencySeries = activeWhs
      .slice(0, 24)
      .reverse()
      .map((w) => ({
        ts: String(w.created_at),
        ms: Number(w.latency_ms || 0),
        ok: w.status === 'delivered',
      }));

    return {
      totalMessagesToday: outToday + incToday,
      outgoingToday: outToday,
      incomingToday: incToday,
      webhookSuccessRate: successRate,
      avgWebhookLatencyMs: avgLatency,
      pendingQueueCount: pendingCount || 0,
      dbApproxMb,
      traffic7d: days.map(({ day, out, inc }) => ({ day, out, inc })),
      hourlyHeatmap,
      latencySeries,
      tableCounts: {
        messages: totalMsgs || 0,
        contacts: totalContacts || 0,
        notifications: totalNotes || 0,
        deliveries: totalWhs || 0,
        media: 0,
      },
    };
  }

  // ---- Media Storage ----
  async uploadMedia(key: string, buffer: Buffer, mimeType: string): Promise<MediaUploadResult> {
    const { error } = await this.client.storage
      .from(this.bucket)
      .upload(key, buffer, { contentType: mimeType, upsert: true });
    if (error) throw new Error(`Storage upload failed: ${error.message}`);
    return { path: key, mimeType, size: buffer.length };
  }

  async downloadMedia(key: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
    const { data, error } = await this.client.storage.from(this.bucket).download(key);
    if (error || !data) return null;
    const arr = await data.arrayBuffer();
    return { buffer: Buffer.from(arr), mimeType: data.type || 'application/octet-stream' };
  }

  async deleteMedia(key: string): Promise<void> {
    await this.client.storage.from(this.bucket).remove([key]).catch(() => {});
  }
}
