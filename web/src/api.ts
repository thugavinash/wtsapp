import type {
  AuditEvent,
  ChatMessage,
  ChatSummary,
  InstanceSettings,
  OverviewResponse,
  QueueJob,
  ScheduledJob,
  StorageMode,
  WaInstance,
  WebhookDelivery,
} from './types';

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string>) || {}),
  };

  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers,
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data
        ? String((data as { error: unknown }).error)
        : `HTTP ${res.status}`;
    const err = new Error(errMsg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export const api = {
  authStatus: () =>
    req<{
      requiresKey: boolean;
      authenticated: boolean;
      storageMode: StorageMode;
      publicBaseUrl: string;
    }>('/api/auth/status'),
  login: (key: string) =>
    req<{ ok: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ key }),
    }),
  logout: () => req<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  listAudit: (limit = 40) => req<AuditEvent[]>(`/api/audit?limit=${limit}`),
  overview: () => req<OverviewResponse>('/api/overview'),
  listInstances: () => req<WaInstance[]>('/api/instances'),
  createInstance: (input: { name: string; webhookUrl?: string; delaySendMessagesMilliseconds?: number }) =>
    req<WaInstance>('/api/instances', { method: 'POST', body: JSON.stringify(input) }),
  updateSettings: (id: number, patch: Partial<InstanceSettings>) =>
    req<WaInstance>(`/api/instances/${id}/settings`, { method: 'PATCH', body: JSON.stringify(patch) }),
  rotateToken: (id: number) =>
    req<WaInstance>(`/api/instances/${id}/rotate-token`, { method: 'POST' }),
  getQr: (id: number, start = true) =>
    req<{
      type: string;
      state: string;
      qrDataUrl: string | null;
      updatedAt?: number | null;
      expiresAt?: number | null;
      lastError?: string | null;
      connecting?: boolean;
    }>(`/api/instances/${id}/qr?start=${start ? 1 : 0}`),
  pairWithPhone: (id: number, phoneNumber: string) =>
    req<{ status: boolean; code: string }>(`/api/instances/${id}/pair`, {
      method: 'POST',
      body: JSON.stringify({ phoneNumber }),
    }),
  rebootInstance: (id: number, reset = false) =>
    req(`/api/instances/${id}/reboot${reset ? '?reset=1' : ''}`, { method: 'POST' }),
  logoutInstance: (id: number) => req(`/api/instances/${id}/logout`, { method: 'POST' }),
  deleteInstance: (id: number) => req(`/api/instances/${id}`, { method: 'DELETE' }),
  testWebhook: (id: number, webhookUrl?: string, webhookUrlToken?: string) =>
    req<{ delivered: boolean; statusCode: number; latencyMs: number; target: string; payload: unknown }>(
      `/api/instances/${id}/test-webhook`,
      { method: 'POST', body: JSON.stringify({ webhookUrl, webhookUrlToken }) }
    ),
  listChats: (id: number) => req<ChatSummary[]>(`/api/instances/${id}/chats`),
  listChatMessages: (id: number, chatId: string) =>
    req<ChatMessage[]>(`/api/instances/${id}/chats/${encodeURIComponent(chatId)}/messages`),
  getAvatar: (id: number, chatId: string) =>
    req<{ urlAvatar: string }>(`/api/instances/${id}/avatar?chatId=${encodeURIComponent(chatId)}`),
  markChatRead: (id: number, chatId: string) =>
    req<{ ok: boolean }>(`/api/instances/${id}/chats/${encodeURIComponent(chatId)}/read`, {
      method: 'POST',
    }),
  mediaSrc: (id: number, key: string) =>
    `/api/instances/${id}/media?key=${encodeURIComponent(key)}`,
  sendChat: (id: number, chatId: string, message: string) =>
    req<{ idMessage: string; scheduledAt: string }>(`/api/instances/${id}/send`, {
      method: 'POST',
      body: JSON.stringify({ chatId, message }),
    }),
  toggleChatAutomation: (
    id: number,
    chatId: string,
    action: 'pause' | 'resume' | 'allow' | 'removeAllow' | 'block' | 'removeBlock'
  ) =>
    req<WaInstance>(`/api/instances/${id}/chats/${encodeURIComponent(chatId)}/automation`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  updateChatMeta: (id: number, chatId: string, patch: { pinned?: boolean; aiNote?: string }) =>
    req<WaInstance>(`/api/instances/${id}/chats/${encodeURIComponent(chatId)}/meta`, {
      method: 'POST',
      body: JSON.stringify(patch),
    }),
  listScheduledJobs: (instanceId?: number) =>
    req<ScheduledJob[]>(`/api/scheduler${instanceId ? `?instanceId=${instanceId}` : ''}`),
  createScheduledJob: (input: {
    instanceId: number;
    jobKind: 'message' | 'ai_digest';
    title: string;
    chatId: string;
    payload: Record<string, unknown>;
    scheduleType: 'once' | 'daily';
    runAt?: string | null;
    cronTimes?: string[];
    timezone?: string;
    enabled?: boolean;
  }) => req<ScheduledJob>('/api/scheduler', { method: 'POST', body: JSON.stringify(input) }),
  updateScheduledJob: (id: number, patch: Partial<ScheduledJob>) =>
    req<ScheduledJob>(`/api/scheduler/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteScheduledJob: (id: number) => req<{ deleted: boolean }>(`/api/scheduler/${id}`, { method: 'DELETE' }),
  runScheduledJob: (id: number) =>
    req<{ ok: boolean; sentParts: number; preview: string }>(`/api/scheduler/${id}/run`, { method: 'POST' }),
  purgeOldLogs: (olderThanDays = 3) =>
    req<{ ok: boolean; notifications: number; deliveries: number; media: number }>('/api/system/purge', {
      method: 'POST',
      body: JSON.stringify({ olderThanDays }),
    }),
  listDeliveries: (instanceId?: number, limit?: number) => {
    const qs = new URLSearchParams();
    if (instanceId) qs.set('instanceId', String(instanceId));
    if (limit) qs.set('limit', String(limit));
    const q = qs.toString();
    return req<WebhookDelivery[]>(`/api/webhooks/deliveries${q ? `?${q}` : ''}`);
  },
  retryDelivery: (id: number) =>
    req<{ ok: boolean; statusCode: number | null; latencyMs: number }>(`/api/webhooks/deliveries/${id}/retry`, {
      method: 'POST',
    }),
  listQueue: (id: number) => req<QueueJob[]>(`/api/instances/${id}/queue`),
  clearQueue: (id: number) => req<{ cleared: number }>(`/api/instances/${id}/queue`, { method: 'DELETE' }),
};

export function createEventStreamUrl(): string {
  // Uses HttpOnly SameSite=Strict session cookie — no admin key leaked into query strings!
  return '/api/events';
}
