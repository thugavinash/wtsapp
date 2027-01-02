import pg from 'pg';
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
import { jidToChatId } from '../utils.js';
import type { DataStore, MediaUploadResult } from './types.js';

const { Pool } = pg;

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
    lastConnectedAt: row.last_connected_at ? new Date(String(row.last_connected_at)).toISOString() : null,
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString(),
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
    createdAt: new Date(String(row.created_at)).toISOString(),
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
    scheduledAt: new Date(String(row.scheduled_at)).toISOString(),
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString(),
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
    nextRetryAt: new Date(String(row.next_retry_at)).toISOString(),
    expiresAt: new Date(String(row.expires_at)).toISOString(),
    createdAt: new Date(String(row.created_at)).toISOString(),
    deliveredAt: row.delivered_at ? new Date(String(row.delivered_at)).toISOString() : null,
  };
}

function mapScheduledJob(row: Record<string, unknown>): ScheduledJobRecord {
  return {
    id: Number(row.id),
    instanceId: Number(row.instance_id),
    jobKind: row.job_kind as 'message' | 'ai_digest',
    title: String(row.title),
    chatId: String(row.chat_id),
    payload: (row.payload as Record<string, unknown>) || {},
    scheduleType: row.schedule_type as 'once' | 'daily',
    runAt: row.run_at ? new Date(String(row.run_at)).toISOString() : null,
    cronTimes: Array.isArray(row.cron_times) ? row.cron_times.map(String) : [],
    timezone: String(row.timezone || 'Asia/Kolkata'),
    enabled: Boolean(row.enabled),
    lastRunAt: row.last_run_at ? new Date(String(row.last_run_at)).toISOString() : null,
    lastStatus: (row.last_status as string | null) ?? null,
    nextRunAt: new Date(String(row.next_run_at)).toISOString(),
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString(),
  };
}

function shouldUseSsl(connectionString: string): boolean {
  try {
    const u = new URL(connectionString);
    const host = u.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return false;
    return true;
  } catch {
    return true;
  }
}

const BOOTSTRAP_SQL = `
create extension if not exists pgcrypto;

create table if not exists public.wa_instances (
  id                bigint primary key generated by default as identity (start with 1101),
  name              text not null,
  api_token         text not null unique,
  phone_number      text,
  wid               text,
  state             text not null default 'notAuthorized'
                    check (state in ('starting', 'notAuthorized', 'authorized', 'suspended', 'blocked')),
  settings          jsonb not null default '{}'::jsonb,
  deleted           boolean not null default false,
  last_connected_at timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists wa_instances_active_idx on public.wa_instances (id) where deleted = false;

create table if not exists public.wa_auth_keys (
  instance_id bigint not null references public.wa_instances(id) on delete cascade,
  key_id      text not null,
  cipher_data text not null,
  updated_at  timestamptz not null default now(),
  primary key (instance_id, key_id)
);

create table if not exists public.wa_messages (
  id            bigint primary key generated by default as identity,
  instance_id   bigint not null references public.wa_instances(id) on delete cascade,
  message_id    text not null,
  chat_id       text not null,
  direction     text not null check (direction in ('incoming', 'outgoing')),
  sender_jid    text,
  sender_name   text,
  message_type  text not null default 'textMessage',
  text_content  text,
  media_url     text,
  media_mime    text,
  media_name    text,
  status        text not null default 'received'
                check (status in ('queued', 'sent', 'delivered', 'read', 'failed', 'received', 'edited', 'deleted')),
  raw_payload   jsonb,
  timestamp_sec bigint not null default (extract(epoch from now())::bigint),
  created_at    timestamptz not null default now(),
  unique (instance_id, message_id)
);
create index if not exists wa_messages_chat_history_idx on public.wa_messages (instance_id, chat_id, timestamp_sec desc);
create index if not exists wa_messages_recent_dir_idx on public.wa_messages (instance_id, direction, created_at desc);
create index if not exists wa_messages_ts_idx on public.wa_messages (instance_id, timestamp_sec desc);

create table if not exists public.wa_contacts (
  instance_id bigint not null references public.wa_instances(id) on delete cascade,
  chat_id     text not null,
  name        text,
  lid         text,
  is_group    boolean not null default false,
  updated_at  timestamptz not null default now(),
  primary key (instance_id, chat_id)
);

create table if not exists public.wa_outgoing_queue (
  id           bigint primary key generated by default as identity,
  instance_id  bigint not null references public.wa_instances(id) on delete cascade,
  job_type     text not null,
  chat_id      text not null,
  payload      jsonb not null,
  message_id   text not null,
  status       text not null default 'pending'
               check (status in ('pending', 'processing', 'sent', 'failed', 'cancelled')),
  attempts     integer not null default 0,
  last_error   text,
  scheduled_at timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists wa_outgoing_queue_pending_idx
  on public.wa_outgoing_queue (instance_id, scheduled_at asc, id asc)
  where status = 'pending';

create table if not exists public.wa_notifications (
  receipt_id   bigint primary key generated by default as identity,
  instance_id  bigint not null references public.wa_instances(id) on delete cascade,
  webhook_type text not null,
  body         jsonb not null,
  created_at   timestamptz not null default now()
);
create index if not exists wa_notifications_fifo_idx on public.wa_notifications (instance_id, receipt_id asc);

create table if not exists public.wa_webhook_deliveries (
  id            bigint primary key generated by default as identity,
  instance_id   bigint not null references public.wa_instances(id) on delete cascade,
  webhook_type  text not null,
  target_url    text not null,
  payload       jsonb not null,
  status        text not null default 'pending'
                check (status in ('pending', 'delivered', 'retrying', 'failed')),
  response_code integer,
  latency_ms    integer,
  attempts      integer not null default 0,
  last_error    text,
  next_retry_at timestamptz not null default now(),
  expires_at    timestamptz not null default (now() + interval '24 hours'),
  created_at    timestamptz not null default now(),
  delivered_at  timestamptz
);
create index if not exists wa_webhook_retry_idx
  on public.wa_webhook_deliveries (next_retry_at asc)
  where status in ('pending', 'retrying');
create index if not exists wa_webhook_recent_idx on public.wa_webhook_deliveries (instance_id, created_at desc);

create table if not exists public.wa_calls (
  id            bigint primary key generated by default as identity,
  instance_id   bigint not null references public.wa_instances(id) on delete cascade,
  call_id       text not null,
  chat_id       text not null,
  direction     text not null check (direction in ('incoming', 'outgoing')),
  status        text not null default 'offer',
  is_video      boolean not null default false,
  timestamp_sec bigint not null default (extract(epoch from now())::bigint),
  created_at    timestamptz not null default now(),
  unique (instance_id, call_id)
);
create index if not exists wa_calls_recent_idx on public.wa_calls (instance_id, direction, timestamp_sec desc);

create table if not exists public.wa_state_history (
  id          bigint primary key generated by default as identity,
  instance_id bigint not null references public.wa_instances(id) on delete cascade,
  state       text not null check (state in ('starting', 'notAuthorized', 'authorized', 'suspended', 'blocked')),
  reason      text,
  created_at  timestamptz not null default now()
);
create index if not exists wa_state_history_recent_idx on public.wa_state_history (instance_id, created_at desc);

create table if not exists public.wa_status_stats (
  instance_id    bigint not null references public.wa_instances(id) on delete cascade,
  message_id     text not null,
  viewer_chat_id text not null,
  status         text not null check (status in ('delivered', 'read')),
  timestamp_sec  bigint not null default (extract(epoch from now())::bigint),
  primary key (instance_id, message_id, viewer_chat_id)
);

create table if not exists public.wa_media (
  key        text primary key,
  mime_type  text not null default 'application/octet-stream',
  size_bytes integer not null default 0,
  data       bytea not null,
  created_at timestamptz not null default now()
);

create table if not exists public.wa_scheduled_jobs (
  id            bigint primary key generated by default as identity,
  instance_id   bigint not null references public.wa_instances(id) on delete cascade,
  job_kind      text not null check (job_kind in ('message', 'ai_digest')),
  title         text not null,
  chat_id       text not null,
  payload       jsonb not null default '{}'::jsonb,
  schedule_type text not null check (schedule_type in ('once', 'daily')),
  run_at        timestamptz,
  cron_times    jsonb not null default '[]'::jsonb,
  timezone      text not null default 'Asia/Kolkata',
  enabled       boolean not null default true,
  last_run_at   timestamptz,
  last_status   text,
  next_run_at   timestamptz not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists wa_scheduled_jobs_due_idx
  on public.wa_scheduled_jobs (next_run_at asc)
  where enabled = true;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_wa_instances_updated_at on public.wa_instances;
create trigger trg_wa_instances_updated_at
  before update on public.wa_instances
  for each row execute function public.set_updated_at();

drop trigger if exists trg_wa_outgoing_queue_updated_at on public.wa_outgoing_queue;
create trigger trg_wa_outgoing_queue_updated_at
  before update on public.wa_outgoing_queue
  for each row execute function public.set_updated_at();

drop trigger if exists trg_wa_scheduled_jobs_updated_at on public.wa_scheduled_jobs;
create trigger trg_wa_scheduled_jobs_updated_at
  before update on public.wa_scheduled_jobs
  for each row execute function public.set_updated_at();
`;

/**
 * Direct Postgres driver backed by DATABASE_URL (Supabase Session Pooler, Neon, Aiven, or self-hosted).
 * Bypasses Supabase REST API Gateway entirely so API Gateway Log Ingestion stays near zero!
 * Stores media in Postgres `wa_media` (bytea) so zero SUPABASE_SERVICE_ROLE_KEY is required.
 */
export class PostgresStore implements DataStore {
  readonly mode = 'postgres' as const;
  private pool: pg.Pool;

  constructor(connectionString?: string) {
    const url = connectionString || config.databaseUrl;
    this.pool = new Pool({
      connectionString: url,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
      ssl: shouldUseSsl(url) ? { rejectUnauthorized: false } : false,
    });
    this.pool.on('error', (err) => {
      logger.warn({ err: err.message }, 'Postgres pool idle client error');
    });
  }

  async init(): Promise<void> {
    await this.pool.query(BOOTSTRAP_SQL);
    // Apply RLS silently if Supabase anon/authenticated roles exist (harmless on standard Postgres)
    await this.pool
      .query(`
        do $$
        declare t text;
        begin
          foreach t in array array[
            'wa_instances','wa_auth_keys','wa_messages','wa_contacts',
            'wa_outgoing_queue','wa_notifications','wa_webhook_deliveries',
            'wa_calls','wa_state_history','wa_status_stats','wa_media','wa_scheduled_jobs'
          ] loop
            execute format('alter table public.%I enable row level security', t);
            if exists (select 1 from pg_roles where rolname = 'anon') then
              execute format('revoke all on public.%I from anon', t);
            end if;
            if exists (select 1 from pg_roles where rolname = 'authenticated') then
              execute format('revoke all on public.%I from authenticated', t);
            end if;
          end loop;
        end $$;
      `)
      .catch(() => {});
    logger.info('Connected directly to Postgres via DATABASE_URL (API Gateway bypassed)');
  }

  async listInstances(includeDeleted = false): Promise<WaInstanceRecord[]> {
    const res = await this.pool.query(
      includeDeleted
        ? 'select * from public.wa_instances order by id asc'
        : 'select * from public.wa_instances where deleted = false order by id asc'
    );
    return res.rows.map(mapInstance);
  }

  async getInstance(id: number): Promise<WaInstanceRecord | null> {
    const res = await this.pool.query(
      'select * from public.wa_instances where id = $1 and deleted = false limit 1',
      [id]
    );
    return res.rows[0] ? mapInstance(res.rows[0]) : null;
  }

  async createInstance(input: {
    name: string;
    apiToken: string;
    settings?: Partial<InstanceSettings>;
  }): Promise<WaInstanceRecord> {
    const settings = { ...DEFAULT_INSTANCE_SETTINGS, ...(input.settings || {}) };
    const res = await this.pool.query(
      `insert into public.wa_instances (name, api_token, state, settings)
       values ($1, $2, 'notAuthorized', $3::jsonb)
       returning *`,
      [input.name, input.apiToken, JSON.stringify(settings)]
    );
    return mapInstance(res.rows[0]);
  }

  async updateInstanceState(
    id: number,
    patch: { state: InstanceState; phoneNumber?: string | null; wid?: string | null; lastConnectedAt?: string | null }
  ): Promise<WaInstanceRecord | null> {
    const sets: string[] = ['state = $1'];
    const vals: unknown[] = [patch.state];
    let idx = 2;
    if (patch.phoneNumber !== undefined) {
      sets.push(`phone_number = $${idx++}`);
      vals.push(patch.phoneNumber);
    }
    if (patch.wid !== undefined) {
      sets.push(`wid = $${idx++}`);
      vals.push(patch.wid);
    }
    if (patch.lastConnectedAt !== undefined) {
      sets.push(`last_connected_at = $${idx++}`);
      vals.push(patch.lastConnectedAt);
    }
    vals.push(id);
    const res = await this.pool.query(
      `update public.wa_instances set ${sets.join(', ')} where id = $${idx} and deleted = false returning *`,
      vals
    );
    return res.rows[0] ? mapInstance(res.rows[0]) : null;
  }

  async updateInstanceSettings(id: number, settings: InstanceSettings): Promise<WaInstanceRecord | null> {
    const res = await this.pool.query(
      `update public.wa_instances set settings = $1::jsonb where id = $2 and deleted = false returning *`,
      [JSON.stringify(settings), id]
    );
    return res.rows[0] ? mapInstance(res.rows[0]) : null;
  }

  async updateInstanceToken(id: number, apiToken: string): Promise<WaInstanceRecord | null> {
    const res = await this.pool.query(
      `update public.wa_instances set api_token = $1 where id = $2 and deleted = false returning *`,
      [apiToken, id]
    );
    return res.rows[0] ? mapInstance(res.rows[0]) : null;
  }

  async softDeleteInstance(id: number): Promise<boolean> {
    const res = await this.pool.query(
      `update public.wa_instances set deleted = true, state = 'notAuthorized'
       where id = $1 and deleted = false returning id`,
      [id]
    );
    if (res.rowCount && res.rowCount > 0) {
      await this.clearAuthKeys(id);
      return true;
    }
    return false;
  }

  // ---- Auth Keys ----
  async getAuthKey(instanceId: number, keyId: string): Promise<string | null> {
    const res = await this.pool.query(
      'select cipher_data from public.wa_auth_keys where instance_id = $1 and key_id = $2 limit 1',
      [instanceId, keyId]
    );
    return res.rows[0] ? String(res.rows[0].cipher_data) : null;
  }

  async getAuthKeys(instanceId: number, keyIds: string[]): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    if (keyIds.length === 0) return out;
    const unique = [...new Set(keyIds)];
    for (let i = 0; i < unique.length; i += 400) {
      const slice = unique.slice(i, i + 400);
      const res = await this.pool.query(
        'select key_id, cipher_data from public.wa_auth_keys where instance_id = $1 and key_id = any($2::text[])',
        [instanceId, slice]
      );
      for (const r of res.rows) {
        out[String(r.key_id)] = String(r.cipher_data);
      }
    }
    return out;
  }

  async setAuthKeys(instanceId: number, entries: Record<string, string | null>): Promise<void> {
    const upserts: Array<[string, string]> = [];
    const deletes: string[] = [];
    for (const [k, v] of Object.entries(entries)) {
      if (v === null) deletes.push(k);
      else upserts.push([k, v]);
    }
    if (upserts.length > 0) {
      const keyIds = upserts.map((u) => u[0]);
      const ciphers = upserts.map((u) => u[1]);
      await this.pool.query(
        `insert into public.wa_auth_keys (instance_id, key_id, cipher_data, updated_at)
         select $1, u.k, u.v, now()
         from unnest($2::text[], $3::text[]) as u(k, v)
         on conflict (instance_id, key_id)
         do update set cipher_data = excluded.cipher_data, updated_at = now()`,
        [instanceId, keyIds, ciphers]
      );
    }
    if (deletes.length > 0) {
      await this.pool.query(
        'delete from public.wa_auth_keys where instance_id = $1 and key_id = any($2::text[])',
        [instanceId, deletes]
      );
    }
  }

  async clearAuthKeys(instanceId: number): Promise<void> {
    await this.pool.query('delete from public.wa_auth_keys where instance_id = $1', [instanceId]);
  }

  // ---- Messages ----
  async upsertMessage(msg: Omit<WaMessageRecord, 'id' | 'createdAt'>): Promise<WaMessageRecord> {
    const res = await this.pool.query(
      `insert into public.wa_messages (
         instance_id, message_id, chat_id, direction, sender_jid, sender_name,
         message_type, text_content, media_url, media_mime, media_name, status, raw_payload, timestamp_sec
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14)
       on conflict (instance_id, message_id) do update set
         chat_id = excluded.chat_id,
         direction = excluded.direction,
         sender_jid = excluded.sender_jid,
         sender_name = excluded.sender_name,
         message_type = excluded.message_type,
         text_content = excluded.text_content,
         media_url = coalesce(excluded.media_url, public.wa_messages.media_url),
         media_mime = coalesce(excluded.media_mime, public.wa_messages.media_mime),
         media_name = coalesce(excluded.media_name, public.wa_messages.media_name),
         status = excluded.status,
         raw_payload = excluded.raw_payload,
         timestamp_sec = excluded.timestamp_sec
       returning *`,
      [
        msg.instanceId,
        msg.messageId,
        msg.chatId,
        msg.direction,
        msg.senderJid ?? null,
        msg.senderName ?? null,
        msg.messageType,
        msg.textContent ?? null,
        msg.mediaUrl ?? null,
        msg.mediaMime ?? null,
        msg.mediaName ?? null,
        msg.status,
        msg.rawPayload ? JSON.stringify(msg.rawPayload) : null,
        msg.timestampSec,
      ]
    );
    return mapMessage(res.rows[0]);
  }

  async upsertMessages(msgs: Array<Omit<WaMessageRecord, 'id' | 'createdAt'>>): Promise<void> {
    if (msgs.length === 0) return;
    const dedup = new Map<string, Omit<WaMessageRecord, 'id' | 'createdAt'>>();
    for (const m of msgs) dedup.set(`${m.instanceId}::${m.messageId}`, m);
    const unique = [...dedup.values()];
    for (let i = 0; i < unique.length; i += 100) {
      const chunk = unique.slice(i, i + 100);
      const cols = 14;
      const placeholders = chunk
        .map((_, rIdx) => {
          const base = rIdx * cols;
          return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10},$${base + 11},$${base + 12},$${base + 13}::jsonb,$${base + 14})`;
        })
        .join(',');
      const values: unknown[] = [];
      for (const m of chunk) {
        values.push(
          m.instanceId,
          m.messageId,
          m.chatId,
          m.direction,
          m.senderJid ?? null,
          m.senderName ?? null,
          m.messageType,
          m.textContent ?? null,
          m.mediaUrl ?? null,
          m.mediaMime ?? null,
          m.mediaName ?? null,
          m.status,
          m.rawPayload ? JSON.stringify(m.rawPayload) : null,
          m.timestampSec
        );
      }
      await this.pool.query(
        `insert into public.wa_messages (
           instance_id, message_id, chat_id, direction, sender_jid, sender_name,
           message_type, text_content, media_url, media_mime, media_name, status, raw_payload, timestamp_sec
         ) values ${placeholders}
         on conflict (instance_id, message_id) do update set
           chat_id = excluded.chat_id,
           direction = excluded.direction,
           sender_name = excluded.sender_name,
           text_content = excluded.text_content,
           status = excluded.status,
           timestamp_sec = excluded.timestamp_sec`,
        values
      );
    }
  }

  async updateMessageStatus(
    instanceId: number,
    messageId: string,
    status: MessageStatus,
    textContent?: string,
    newMessageId?: string
  ): Promise<void> {
    const sets: string[] = ['status = $1'];
    const vals: unknown[] = [status];
    let idx = 2;
    if (textContent !== undefined) {
      sets.push(`text_content = $${idx++}`);
      vals.push(textContent);
    }
    if (newMessageId && newMessageId !== messageId) {
      sets.push(`message_id = $${idx++}`);
      vals.push(newMessageId);
    }
    vals.push(instanceId, messageId);
    await this.pool.query(
      `update public.wa_messages set ${sets.join(', ')} where instance_id = $${idx} and message_id = $${idx + 1}`,
      vals
    );
  }

  async getMessage(instanceId: number, messageId: string): Promise<WaMessageRecord | null> {
    const res = await this.pool.query(
      'select * from public.wa_messages where instance_id = $1 and message_id = $2 limit 1',
      [instanceId, messageId]
    );
    return res.rows[0] ? mapMessage(res.rows[0]) : null;
  }

  async getChatHistory(instanceId: number, chatId: string, count = 50): Promise<WaMessageRecord[]> {
    const contactRes = await this.pool.query(
      'select chat_id, lid from public.wa_contacts where instance_id = $1 and (chat_id = $2 or lid = $2)',
      [instanceId, chatId]
    );
    const aliases = new Set<string>([chatId]);
    for (const r of contactRes.rows) {
      if (r.chat_id) aliases.add(String(r.chat_id));
      if (r.lid) aliases.add(jidToChatId(String(r.lid)));
    }
    const res = await this.pool.query(
      `select * from public.wa_messages
       where instance_id = $1 and chat_id = any($2::text[])
       order by timestamp_sec desc
       limit $3`,
      [instanceId, [...aliases], Math.min(200, Math.max(1, count))]
    );
    return res.rows.map(mapMessage);
  }

  async listRecentMessages(
    instanceId: number,
    direction?: 'incoming' | 'outgoing',
    minutes?: number,
    limit = 100
  ): Promise<WaMessageRecord[]> {
    const clauses: string[] = ['instance_id = $1'];
    const vals: unknown[] = [instanceId];
    let idx = 2;
    if (direction) {
      clauses.push(`direction = $${idx++}`);
      vals.push(direction);
    }
    if (minutes) {
      clauses.push(`created_at >= $${idx++}`);
      vals.push(new Date(Date.now() - minutes * 60_000).toISOString());
    }
    vals.push(limit);
    const res = await this.pool.query(
      `select * from public.wa_messages where ${clauses.join(' and ')} order by timestamp_sec desc limit $${idx}`,
      vals
    );
    return res.rows.map(mapMessage);
  }

  async countOutgoingSentToday(instanceId: number): Promise<number> {
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const startSec = Math.floor(startOfDay.getTime() / 1000);
    const res = await this.pool.query(
      `select count(*)::int as cnt from public.wa_messages
       where instance_id = $1 and direction = 'outgoing' and status <> 'failed' and timestamp_sec >= $2`,
      [instanceId, startSec]
    );
    return Number(res.rows[0]?.cnt || 0);
  }

  async listChatSummaries(instanceId: number, limit = 3000) {
    // Only fetch lightweight columns (no raw_payload!) for snappy sidebar loads
    const [msgRes, contacts] = await Promise.all([
      this.pool.query(
        `select chat_id, direction, sender_name, message_type, text_content, timestamp_sec
         from public.wa_messages
         where instance_id = $1
         order by timestamp_sec desc
         limit 1200`,
        [instanceId]
      ),
      this.listContacts(instanceId),
    ]);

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
        const oldLid = contactMap.get(jidToChatId(byChat.lid));
        if (oldLid?.name) return oldLid.name;
      }
      const byLid = contactByLid.get(chatId);
      if (byLid?.name) return byLid.name;
      if (fallback) return fallback;
      if (chatId.endsWith('@lid') && byLid?.chatId?.endsWith('@c.us')) return `+${byLid.chatId.split('@')[0]}`;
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
    const newsletterPrefixes = new Set<string>();
    for (const c of contacts) {
      if (c.chatId.endsWith('@newsletter')) newsletterPrefixes.add(c.chatId.split('@')[0]);
    }
    for (const r of msgRes.rows) {
      const rawChat = String(r.chat_id);
      if (rawChat.endsWith('@newsletter')) newsletterPrefixes.add(rawChat.split('@')[0]);
      if (rawChat === 'status@broadcast' || rawChat.endsWith('@broadcast')) continue;
      const cid = canonicalize(rawChat);
      const direction = r.direction as 'incoming' | 'outgoing';
      const tsSec = Number(r.timestamp_sec);
      const text = (r.text_content as string | null) || `[${String(r.message_type)}]`;
      const incName = !cid.endsWith('@g.us') && direction === 'incoming' ? ((r.sender_name as string | null) ?? null) : null;
      const existing = map.get(cid);
      if (!existing) {
        map.set(cid, {
          chatId: cid,
          name: '',
          isGroup: cid.endsWith('@g.us'),
          lastMessage: text,
          lastDirection: direction,
          lastTimestampSec: tsSec,
          messageCount: 1,
          fallbackName: incName,
        });
      } else {
        existing.messageCount++;
        if (incName && !existing.fallbackName) existing.fallbackName = incName;
        if (tsSec >= existing.lastTimestampSec) {
          existing.lastTimestampSec = tsSec;
          existing.lastMessage = text;
          existing.lastDirection = direction;
        }
      }
    }
    for (const entry of map.values()) {
      entry.name = resolveName(entry.chatId, entry.fallbackName);
      delete entry.fallbackName;
    }
    for (const c of contacts) {
      if (c.chatId === 'status@broadcast' || c.chatId.endsWith('@broadcast')) continue;
      const cid = canonicalize(c.chatId);
      if (map.has(cid)) continue;
      if (cid.endsWith('@lid') && !c.name && !contactMap.get(cid)?.name && !contactByLid.get(cid)?.name) continue;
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
    if (contacts.length === 0) return;
    const instanceId = contacts[0].instanceId;
    const uniqueIds = [...new Set(contacts.map((c) => c.chatId))];
    const prevMap = new Map<string, { name: string | null; lid: string | null; isGroup: boolean }>();
    for (let i = 0; i < uniqueIds.length; i += 400) {
      const res = await this.pool.query(
        'select chat_id, name, lid, is_group from public.wa_contacts where instance_id = $1 and chat_id = any($2::text[])',
        [instanceId, uniqueIds.slice(i, i + 400)]
      );
      for (const r of res.rows) {
        prevMap.set(String(r.chat_id), {
          name: (r.name as string | null) ?? null,
          lid: (r.lid as string | null) ?? null,
          isGroup: Boolean(r.is_group),
        });
      }
    }
    const merged = new Map<
      string,
      { instanceId: number; chatId: string; name: string | null; lid: string | null; isGroup: boolean; updatedAt: string }
    >();
    for (const c of contacts) {
      const prev = prevMap.get(c.chatId);
      const cur = merged.get(c.chatId);
      merged.set(c.chatId, {
        instanceId: c.instanceId,
        chatId: c.chatId,
        name: c.name || cur?.name || prev?.name || null,
        lid: c.lid || cur?.lid || prev?.lid || null,
        isGroup: c.isGroup || Boolean(cur?.isGroup) || Boolean(prev?.isGroup),
        updatedAt: c.updatedAt,
      });
    }
    const rows = [...merged.values()];
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200);
      const cols = 6;
      const placeholders = chunk
        .map((_, rIdx) => {
          const b = rIdx * cols;
          return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6})`;
        })
        .join(',');
      const values: unknown[] = [];
      for (const r of chunk) values.push(r.instanceId, r.chatId, r.name, r.lid, r.isGroup, r.updatedAt);
      await this.pool.query(
        `insert into public.wa_contacts (instance_id, chat_id, name, lid, is_group, updated_at)
         values ${placeholders}
         on conflict (instance_id, chat_id) do update set
           name = excluded.name,
           lid = excluded.lid,
           is_group = excluded.is_group,
           updated_at = excluded.updated_at`,
        values
      );
    }
  }

  async listContacts(instanceId: number): Promise<WaContactRecord[]> {
    const res = await this.pool.query(
      'select * from public.wa_contacts where instance_id = $1 order by chat_id asc',
      [instanceId]
    );
    return res.rows.map((r) => ({
      instanceId: Number(r.instance_id),
      chatId: String(r.chat_id),
      name: (r.name as string | null) ?? null,
      lid: (r.lid as string | null) ?? null,
      isGroup: Boolean(r.is_group),
      updatedAt: new Date(String(r.updated_at)).toISOString(),
    }));
  }

  async getContact(instanceId: number, chatId: string): Promise<WaContactRecord | null> {
    const res = await this.pool.query(
      'select * from public.wa_contacts where instance_id = $1 and chat_id = $2 limit 1',
      [instanceId, chatId]
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      instanceId: Number(r.instance_id),
      chatId: String(r.chat_id),
      name: (r.name as string | null) ?? null,
      lid: (r.lid as string | null) ?? null,
      isGroup: Boolean(r.is_group),
      updatedAt: new Date(String(r.updated_at)).toISOString(),
    };
  }

  async deleteContact(instanceId: number, chatId: string): Promise<void> {
    await this.pool.query('delete from public.wa_contacts where instance_id = $1 and chat_id = $2', [
      instanceId,
      chatId,
    ]);
  }

  async mergeChatAlias(instanceId: number, fromLid: string, toPn: string): Promise<number> {
    if (!fromLid || !toPn || fromLid === toPn) return 0;
    const msgRes = await this.pool.query(
      'update public.wa_messages set chat_id = $1 where instance_id = $2 and chat_id = $3',
      [toPn, instanceId, fromLid]
    );
    const [oldC, newC] = await Promise.all([
      this.getContact(instanceId, fromLid),
      this.getContact(instanceId, toPn),
    ]);
    if (oldC || !newC || newC.lid !== fromLid) {
      await this.pool.query(
        `insert into public.wa_contacts (instance_id, chat_id, name, lid, is_group, updated_at)
         values ($1, $2, $3, $4, false, now())
         on conflict (instance_id, chat_id) do update set
           name = coalesce(public.wa_contacts.name, excluded.name),
           lid = excluded.lid,
           updated_at = now()`,
        [instanceId, toPn, newC?.name || oldC?.name || null, fromLid]
      );
    }
    if (oldC) {
      await this.deleteContact(instanceId, fromLid);
    }
    return (msgRes.rowCount || 0) + (oldC ? 1 : 0);
  }

  // ---- Calls ----
  async upsertCall(call: Omit<WaCallRecord, 'id' | 'createdAt'>): Promise<WaCallRecord> {
    const res = await this.pool.query(
      `insert into public.wa_calls (instance_id, call_id, chat_id, direction, status, is_video, timestamp_sec)
       values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (instance_id, call_id) do update set status = excluded.status, timestamp_sec = excluded.timestamp_sec
       returning *`,
      [call.instanceId, call.callId, call.chatId, call.direction, call.status, call.isVideo, call.timestampSec]
    );
    const r = res.rows[0];
    return {
      id: Number(r.id),
      instanceId: Number(r.instance_id),
      callId: String(r.call_id),
      chatId: String(r.chat_id),
      direction: r.direction as 'incoming' | 'outgoing',
      status: String(r.status),
      isVideo: Boolean(r.is_video),
      timestampSec: Number(r.timestamp_sec),
      createdAt: new Date(String(r.created_at)).toISOString(),
    };
  }

  async listCalls(
    instanceId: number,
    direction?: 'incoming' | 'outgoing',
    minutes?: number,
    limit = 100
  ): Promise<WaCallRecord[]> {
    const clauses: string[] = ['instance_id = $1'];
    const vals: unknown[] = [instanceId];
    let idx = 2;
    if (direction) {
      clauses.push(`direction = $${idx++}`);
      vals.push(direction);
    }
    if (minutes) {
      clauses.push(`created_at >= $${idx++}`);
      vals.push(new Date(Date.now() - minutes * 60_000).toISOString());
    }
    vals.push(limit);
    const res = await this.pool.query(
      `select * from public.wa_calls where ${clauses.join(' and ')} order by timestamp_sec desc limit $${idx}`,
      vals
    );
    return res.rows.map((r) => ({
      id: Number(r.id),
      instanceId: Number(r.instance_id),
      callId: String(r.call_id),
      chatId: String(r.chat_id),
      direction: r.direction as 'incoming' | 'outgoing',
      status: String(r.status),
      isVideo: Boolean(r.is_video),
      timestampSec: Number(r.timestamp_sec),
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  // ---- State History ----
  async recordStateChange(instanceId: number, state: InstanceState, reason?: string | null): Promise<void> {
    await this.pool.query(
      'insert into public.wa_state_history (instance_id, state, reason) values ($1, $2, $3)',
      [instanceId, state, reason ?? null]
    );
  }

  async listStateHistory(instanceId: number, limit = 100): Promise<WaStateHistoryRecord[]> {
    const res = await this.pool.query(
      'select * from public.wa_state_history where instance_id = $1 order by created_at desc limit $2',
      [instanceId, limit]
    );
    return res.rows.map((r) => ({
      id: Number(r.id),
      instanceId: Number(r.instance_id),
      state: r.state as InstanceState,
      reason: (r.reason as string | null) ?? null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  // ---- Statuses ----
  async listStatuses(
    instanceId: number,
    direction: 'incoming' | 'outgoing',
    minutes?: number,
    limit = 100
  ): Promise<WaMessageRecord[]> {
    const clauses: string[] = ['instance_id = $1', `chat_id = 'status@broadcast'`, 'direction = $2'];
    const vals: unknown[] = [instanceId, direction];
    let idx = 3;
    if (minutes) {
      clauses.push(`created_at >= $${idx++}`);
      vals.push(new Date(Date.now() - minutes * 60_000).toISOString());
    }
    vals.push(limit);
    const res = await this.pool.query(
      `select * from public.wa_messages where ${clauses.join(' and ')} order by timestamp_sec desc limit $${idx}`,
      vals
    );
    return res.rows.map(mapMessage);
  }

  async upsertStatusStat(stat: WaStatusStatRecord): Promise<void> {
    await this.pool.query(
      `insert into public.wa_status_stats (instance_id, message_id, viewer_chat_id, status, timestamp_sec)
       values ($1,$2,$3,$4,$5)
       on conflict (instance_id, message_id, viewer_chat_id) do update set
         status = excluded.status, timestamp_sec = excluded.timestamp_sec`,
      [stat.instanceId, stat.messageId, stat.viewerChatId, stat.status, stat.timestampSec]
    );
  }

  async listStatusStats(instanceId: number, messageId: string): Promise<WaStatusStatRecord[]> {
    const res = await this.pool.query(
      'select * from public.wa_status_stats where instance_id = $1 and message_id = $2',
      [instanceId, messageId]
    );
    return res.rows.map((r) => ({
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
    const res = await this.pool.query(
      `insert into public.wa_outgoing_queue (instance_id, job_type, chat_id, payload, message_id, scheduled_at)
       values ($1,$2,$3,$4::jsonb,$5,$6) returning *`,
      [input.instanceId, input.jobType, input.chatId, JSON.stringify(input.payload), input.messageId, input.scheduledAt]
    );
    return mapQueue(res.rows[0]);
  }

  async listPendingQueue(instanceId: number, limit = 100): Promise<OutgoingQueueJob[]> {
    const res = await this.pool.query(
      `select * from public.wa_outgoing_queue
       where instance_id = $1 and status = 'pending'
       order by scheduled_at asc, id asc limit $2`,
      [instanceId, limit]
    );
    return res.rows.map(mapQueue);
  }

  async listDueQueueJobs(limit = 20): Promise<OutgoingQueueJob[]> {
    const res = await this.pool.query(
      `select * from public.wa_outgoing_queue
       where status = 'pending' and scheduled_at <= now()
       order by scheduled_at asc, id asc limit $1`,
      [limit]
    );
    return res.rows.map(mapQueue);
  }

  async getLastScheduledAt(instanceId: number): Promise<Date | null> {
    const res = await this.pool.query(
      `select scheduled_at from public.wa_outgoing_queue
       where instance_id = $1 and status in ('pending', 'processing')
       order by scheduled_at desc limit 1`,
      [instanceId]
    );
    return res.rows[0]?.scheduled_at ? new Date(String(res.rows[0].scheduled_at)) : null;
  }

  async updateQueueJob(
    id: number,
    patch: { status: QueueJobStatus; attempts?: number; lastError?: string | null; scheduledAt?: string }
  ): Promise<void> {
    const sets: string[] = ['status = $1'];
    const vals: unknown[] = [patch.status];
    let idx = 2;
    if (patch.attempts !== undefined) {
      sets.push(`attempts = $${idx++}`);
      vals.push(patch.attempts);
    }
    if (patch.lastError !== undefined) {
      sets.push(`last_error = $${idx++}`);
      vals.push(patch.lastError);
    }
    if (patch.scheduledAt !== undefined) {
      sets.push(`scheduled_at = $${idx++}`);
      vals.push(patch.scheduledAt);
    }
    vals.push(id);
    await this.pool.query(`update public.wa_outgoing_queue set ${sets.join(', ')} where id = $${idx}`, vals);
  }

  async clearOutgoingQueue(instanceId: number): Promise<number> {
    const res = await this.pool.query(
      `update public.wa_outgoing_queue set status = 'cancelled' where instance_id = $1 and status = 'pending'`,
      [instanceId]
    );
    return res.rowCount || 0;
  }

  async resetStuckQueueJobs(): Promise<number> {
    const res = await this.pool.query(
      `update public.wa_outgoing_queue set status = 'pending', last_error = 'Recovered after server restart' where status = 'processing'`
    );
    return res.rowCount || 0;
  }

  // ---- Notifications ----
  async pushNotification(
    instanceId: number,
    webhookType: string,
    body: Record<string, unknown>
  ): Promise<IncomingNotification> {
    const res = await this.pool.query(
      'insert into public.wa_notifications (instance_id, webhook_type, body) values ($1,$2,$3::jsonb) returning *',
      [instanceId, webhookType, JSON.stringify(body)]
    );
    const r = res.rows[0];
    return {
      receiptId: Number(r.receipt_id),
      instanceId: Number(r.instance_id),
      webhookType: String(r.webhook_type),
      body: (r.body as Record<string, unknown>) || {},
      createdAt: new Date(String(r.created_at)).toISOString(),
    };
  }

  async popNotificationPeek(instanceId: number): Promise<IncomingNotification | null> {
    const res = await this.pool.query(
      'select * from public.wa_notifications where instance_id = $1 order by receipt_id asc limit 1',
      [instanceId]
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      receiptId: Number(r.receipt_id),
      instanceId: Number(r.instance_id),
      webhookType: String(r.webhook_type),
      body: (r.body as Record<string, unknown>) || {},
      createdAt: new Date(String(r.created_at)).toISOString(),
    };
  }

  async deleteNotification(instanceId: number, receiptId: number): Promise<boolean> {
    const res = await this.pool.query(
      'delete from public.wa_notifications where instance_id = $1 and receipt_id = $2',
      [instanceId, receiptId]
    );
    return (res.rowCount || 0) > 0;
  }

  async countNotifications(instanceId: number): Promise<number> {
    const res = await this.pool.query(
      'select count(*)::int as cnt from public.wa_notifications where instance_id = $1',
      [instanceId]
    );
    return Number(res.rows[0]?.cnt || 0);
  }

  async clearNotifications(instanceId: number): Promise<number> {
    const res = await this.pool.query('delete from public.wa_notifications where instance_id = $1', [instanceId]);
    return res.rowCount || 0;
  }

  // ---- Webhook Deliveries ----
  async createWebhookDelivery(input: {
    instanceId: number;
    webhookType: string;
    targetUrl: string;
    payload: Record<string, unknown>;
    expiresAt: string;
  }): Promise<WebhookDeliveryRecord> {
    const res = await this.pool.query(
      `insert into public.wa_webhook_deliveries (instance_id, webhook_type, target_url, payload, expires_at)
       values ($1,$2,$3,$4::jsonb,$5) returning *`,
      [input.instanceId, input.webhookType, input.targetUrl, JSON.stringify(input.payload), input.expiresAt]
    );
    return mapWebhook(res.rows[0]);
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
    const sets: string[] = ['status = $1'];
    const vals: unknown[] = [patch.status];
    let idx = 2;
    if (patch.responseCode !== undefined) {
      sets.push(`response_code = $${idx++}`);
      vals.push(patch.responseCode);
    }
    if (patch.latencyMs !== undefined) {
      sets.push(`latency_ms = $${idx++}`);
      vals.push(patch.latencyMs);
    }
    if (patch.attempts !== undefined) {
      sets.push(`attempts = $${idx++}`);
      vals.push(patch.attempts);
    }
    if (patch.lastError !== undefined) {
      sets.push(`last_error = $${idx++}`);
      vals.push(patch.lastError);
    }
    if (patch.nextRetryAt !== undefined) {
      sets.push(`next_retry_at = $${idx++}`);
      vals.push(patch.nextRetryAt);
    }
    if (patch.deliveredAt !== undefined) {
      sets.push(`delivered_at = $${idx++}`);
      vals.push(patch.deliveredAt);
    }
    vals.push(id);
    await this.pool.query(`update public.wa_webhook_deliveries set ${sets.join(', ')} where id = $${idx}`, vals);
  }

  async getWebhookDelivery(id: number): Promise<WebhookDeliveryRecord | null> {
    const res = await this.pool.query('select * from public.wa_webhook_deliveries where id = $1 limit 1', [id]);
    return res.rows[0] ? mapWebhook(res.rows[0]) : null;
  }

  async listWebhookDeliveries(instanceId?: number, limit = 100): Promise<WebhookDeliveryRecord[]> {
    const res = instanceId
      ? await this.pool.query(
          'select * from public.wa_webhook_deliveries where instance_id = $1 order by created_at desc limit $2',
          [instanceId, limit]
        )
      : await this.pool.query('select * from public.wa_webhook_deliveries order by created_at desc limit $1', [limit]);
    return res.rows.map(mapWebhook);
  }

  async listDueWebhookRetries(limit = 20): Promise<WebhookDeliveryRecord[]> {
    const res = await this.pool.query(
      `select * from public.wa_webhook_deliveries
       where status in ('pending', 'retrying') and next_retry_at <= now()
       order by next_retry_at asc limit $1`,
      [limit]
    );
    return res.rows.map(mapWebhook);
  }

  async cancelPendingWebhookRetries(instanceId: number): Promise<number> {
    const res = await this.pool.query(
      `update public.wa_webhook_deliveries set status = 'failed', last_error = 'Instance deleted'
       where instance_id = $1 and status in ('pending', 'retrying')`,
      [instanceId]
    );
    return res.rowCount || 0;
  }

  // ---- Scheduled Jobs ----
  async listScheduledJobs(instanceId?: number): Promise<ScheduledJobRecord[]> {
    const res = instanceId
      ? await this.pool.query('select * from public.wa_scheduled_jobs where instance_id = $1 order by next_run_at asc', [
          instanceId,
        ])
      : await this.pool.query('select * from public.wa_scheduled_jobs order by next_run_at asc');
    return res.rows.map(mapScheduledJob);
  }

  async getScheduledJob(id: number): Promise<ScheduledJobRecord | null> {
    const res = await this.pool.query('select * from public.wa_scheduled_jobs where id = $1 limit 1', [id]);
    return res.rows[0] ? mapScheduledJob(res.rows[0]) : null;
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
    const res = await this.pool.query(
      `insert into public.wa_scheduled_jobs (
         instance_id, job_kind, title, chat_id, payload, schedule_type, run_at, cron_times, timezone, enabled, next_run_at
       ) values ($1,$2,$3,$4,$5::jsonb,$6,$7,$8::jsonb,$9,$10,$11) returning *`,
      [
        input.instanceId,
        input.jobKind,
        input.title,
        input.chatId,
        JSON.stringify(input.payload),
        input.scheduleType,
        input.runAt ?? null,
        JSON.stringify(input.cronTimes),
        input.timezone,
        input.enabled,
        input.nextRunAt,
      ]
    );
    return mapScheduledJob(res.rows[0]);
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
    const sets: string[] = [];
    const vals: unknown[] = [];
    let idx = 1;
    if (patch.title !== undefined) { sets.push(`title = $${idx++}`); vals.push(patch.title); }
    if (patch.chatId !== undefined) { sets.push(`chat_id = $${idx++}`); vals.push(patch.chatId); }
    if (patch.payload !== undefined) { sets.push(`payload = $${idx++}::jsonb`); vals.push(JSON.stringify(patch.payload)); }
    if (patch.scheduleType !== undefined) { sets.push(`schedule_type = $${idx++}`); vals.push(patch.scheduleType); }
    if (patch.runAt !== undefined) { sets.push(`run_at = $${idx++}`); vals.push(patch.runAt); }
    if (patch.cronTimes !== undefined) { sets.push(`cron_times = $${idx++}::jsonb`); vals.push(JSON.stringify(patch.cronTimes)); }
    if (patch.timezone !== undefined) { sets.push(`timezone = $${idx++}`); vals.push(patch.timezone); }
    if (patch.enabled !== undefined) { sets.push(`enabled = $${idx++}`); vals.push(patch.enabled); }
    if (patch.lastRunAt !== undefined) { sets.push(`last_run_at = $${idx++}`); vals.push(patch.lastRunAt); }
    if (patch.lastStatus !== undefined) { sets.push(`last_status = $${idx++}`); vals.push(patch.lastStatus); }
    if (patch.nextRunAt !== undefined) { sets.push(`next_run_at = $${idx++}`); vals.push(patch.nextRunAt); }
    if (sets.length === 0) return this.getScheduledJob(id);
    vals.push(id);
    const res = await this.pool.query(
      `update public.wa_scheduled_jobs set ${sets.join(', ')} where id = $${idx} returning *`,
      vals
    );
    return res.rows[0] ? mapScheduledJob(res.rows[0]) : null;
  }

  async deleteScheduledJob(id: number): Promise<boolean> {
    const res = await this.pool.query('delete from public.wa_scheduled_jobs where id = $1', [id]);
    return (res.rowCount || 0) > 0;
  }

  async listDueScheduledJobs(limit = 10): Promise<ScheduledJobRecord[]> {
    const res = await this.pool.query(
      `select * from public.wa_scheduled_jobs
       where enabled = true and next_run_at <= now()
       order by next_run_at asc limit $1`,
      [limit]
    );
    return res.rows.map(mapScheduledJob);
  }

  // ---- Maintenance ----
  async purgeOldLogs(olderThanDays = 3): Promise<{ notifications: number; deliveries: number; media: number }> {
    const days = Math.max(0, Math.min(365, Math.round(olderThanDays)));
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    const [nRes, dRes, mRes] = await Promise.all([
      this.pool.query('delete from public.wa_notifications where created_at < $1', [cutoff]),
      this.pool.query(
        `delete from public.wa_webhook_deliveries where status in ('delivered', 'failed') and created_at < $1`,
        [cutoff]
      ),
      this.pool.query('delete from public.wa_media where created_at < $1', [
        new Date(Date.now() - Math.max(days, 14) * 86_400_000).toISOString(),
      ]),
    ]);
    return {
      notifications: nRes.rowCount || 0,
      deliveries: dRes.rowCount || 0,
      media: mRes.rowCount || 0,
    };
  }

  // ---- Stats ----
  async getStats() {
    const sevenDaysAgo = new Date(Date.now() - 6 * 86_400_000);
    sevenDaysAgo.setUTCHours(0, 0, 0, 0);
    const startOfToday = new Date();
    startOfToday.setUTCHours(0, 0, 0, 0);
    const sevenDaysAgoSec = Math.floor(sevenDaysAgo.getTime() / 1000);
    const startOfTodaySec = Math.floor(startOfToday.getTime() / 1000);

    const [activeInsts, msgRes, whRes, qRes, countRes, dbSizeRes] = await Promise.all([
      this.listInstances(false),
      this.pool.query(
        `select instance_id, direction, timestamp_sec from public.wa_messages where timestamp_sec >= $1 limit 6000`,
        [sevenDaysAgoSec]
      ),
      this.pool.query(
        `select instance_id, status, latency_ms, created_at from public.wa_webhook_deliveries
         where created_at >= $1 order by created_at desc limit 2000`,
        [sevenDaysAgo.toISOString()]
      ),
      this.pool.query(`select count(*)::int as cnt from public.wa_outgoing_queue where status = 'pending'`),
      this.pool.query(`
        select
          (select count(*)::int from public.wa_messages) as messages,
          (select count(*)::int from public.wa_contacts) as contacts,
          (select count(*)::int from public.wa_notifications) as notifications,
          (select count(*)::int from public.wa_webhook_deliveries) as deliveries,
          (select count(*)::int from public.wa_media) as media
      `),
      this.pool.query('select pg_database_size(current_database())::bigint as bytes').catch(() => ({ rows: [{ bytes: 0 }] })),
    ]);

    const activeIds = new Set(activeInsts.map((i) => i.id));
    const days: Array<{ day: string; key: string; out: number; inc: number }> = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      days.push({
        day: d.toLocaleDateString('en-US', { weekday: 'short' }),
        key: d.toISOString().slice(0, 10),
        out: 0,
        inc: 0,
      });
    }
    const dayMap = new Map(days.map((d) => [d.key, d]));
    const hourlyHeatmap = new Array<number>(24).fill(0);
    let outToday = 0;
    let incToday = 0;

    for (const m of msgRes.rows) {
      if (!activeIds.has(Number(m.instance_id))) continue;
      const tsSec = Number(m.timestamp_sec || 0);
      const dObj = new Date(tsSec * 1000);
      if (m.direction === 'incoming') {
        // Group incoming heatmap in IST (+05:30)
        const istHour = (dObj.getUTCHours() + 5 + Math.floor((dObj.getUTCMinutes() + 30) / 60)) % 24;
        hourlyHeatmap[istHour]++;
      }
      if (tsSec >= startOfTodaySec) {
        if (m.direction === 'outgoing') outToday++;
        else incToday++;
      }
      const b = dayMap.get(dObj.toISOString().slice(0, 10));
      if (b) {
        if (m.direction === 'outgoing') b.out++;
        else b.inc++;
      }
    }

    const activeWhs = whRes.rows.filter((w) => activeIds.has(Number(w.instance_id)));
    const delivered = activeWhs.filter((w) => w.status === 'delivered');
    const totalWh = activeWhs.length;
    const avgLatency =
      delivered.length > 0
        ? Math.round(delivered.reduce((s, w) => s + Number(w.latency_ms || 0), 0) / delivered.length)
        : 0;
    const successRate = totalWh > 0 ? Math.round((delivered.length / totalWh) * 1000) / 10 : 100;
    const latencySeries = activeWhs
      .slice(0, 24)
      .reverse()
      .map((w) => ({
        ts: new Date(String(w.created_at)).toISOString(),
        ms: Number(w.latency_ms || 0),
        ok: w.status === 'delivered',
      }));

    const counts = countRes.rows[0] || {};
    const dbBytes = Number(dbSizeRes.rows[0]?.bytes || 0);
    const dbApproxMb =
      dbBytes > 0
        ? Math.round((dbBytes / (1024 * 1024)) * 100) / 100
        : Math.round(((Number(counts.messages || 0)) * 0.002 + 2.5) * 100) / 100;

    return {
      totalMessagesToday: outToday + incToday,
      outgoingToday: outToday,
      incomingToday: incToday,
      webhookSuccessRate: successRate,
      avgWebhookLatencyMs: avgLatency,
      pendingQueueCount: Number(qRes.rows[0]?.cnt || 0),
      dbApproxMb,
      traffic7d: days.map(({ day, out, inc }) => ({ day, out, inc })),
      hourlyHeatmap,
      latencySeries,
      tableCounts: {
        messages: Number(counts.messages || 0),
        contacts: Number(counts.contacts || 0),
        notifications: Number(counts.notifications || 0),
        deliveries: Number(counts.deliveries || 0),
        media: Number(counts.media || 0),
      },
    };
  }

  // ---- Media Storage (stored directly in Postgres `wa_media` bytea) ----
  async uploadMedia(key: string, buffer: Buffer, mimeType: string): Promise<MediaUploadResult> {
    await this.pool.query(
      `insert into public.wa_media (key, mime_type, size_bytes, data, created_at)
       values ($1, $2, $3, $4, now())
       on conflict (key) do update set mime_type = excluded.mime_type, size_bytes = excluded.size_bytes, data = excluded.data, created_at = now()`,
      [key, mimeType, buffer.length, buffer]
    );
    return { path: key, mimeType, size: buffer.length };
  }

  async downloadMedia(key: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
    const res = await this.pool.query('select mime_type, data from public.wa_media where key = $1 limit 1', [key]);
    if (!res.rows[0]) return null;
    return {
      buffer: Buffer.isBuffer(res.rows[0].data) ? res.rows[0].data : Buffer.from(res.rows[0].data),
      mimeType: String(res.rows[0].mime_type || 'application/octet-stream'),
    };
  }

  async deleteMedia(key: string): Promise<void> {
    await this.pool.query('delete from public.wa_media where key = $1', [key]).catch(() => {});
  }
}
