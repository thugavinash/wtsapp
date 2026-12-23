import type {
  ChatMessage,
  ChatSummary,
  InstanceSettings,
  OverviewResponse,
  QueueJob,
  WaInstance,
  WebhookDelivery,
} from './types';

const ADMIN_KEY_STORAGE = 'pingbox_admin_key';

export function getStoredAdminKey(): string {
  try {
    return localStorage.getItem(ADMIN_KEY_STORAGE) || '';
  } catch {
    return '';
  }
}

export function setStoredAdminKey(key: string): void {
  try {
    if (key) localStorage.setItem(ADMIN_KEY_STORAGE, key);
    else localStorage.removeItem(ADMIN_KEY_STORAGE);
  } catch {
    // ignore storage errors
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const key = getStoredAdminKey();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string>) || {}),
  };
  if (key) headers['X-Admin-Key'] = key;

  const res = await fetch(path, { ...init, headers });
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
    req<{ requiresKey: boolean; storageMode: 'supabase' | 'local'; publicBaseUrl: string }>('/api/auth/status'),
  overview: () => req<OverviewResponse>('/api/overview'),
  listInstances: () => req<WaInstance[]>('/api/instances'),
  createInstance: (input: { name: string; webhookUrl?: string; delaySendMessagesMilliseconds?: number }) =>
    req<WaInstance>('/api/instances', { method: 'POST', body: JSON.stringify(input) }),
  updateSettings: (id: number, patch: Partial<InstanceSettings>) =>
    req<WaInstance>(`/api/instances/${id}/settings`, { method: 'PATCH', body: JSON.stringify(patch) }),
  getQr: (id: number, start = true) =>
    req<{ type: string; state: string; qrDataUrl: string | null }>(`/api/instances/${id}/qr?start=${start ? 1 : 0}`),
  pairWithPhone: (id: number, phoneNumber: string) =>
    req<{ status: boolean; code: string }>(`/api/instances/${id}/pair`, {
      method: 'POST',
      body: JSON.stringify({ phoneNumber }),
    }),
  rebootInstance: (id: number) => req(`/api/instances/${id}/reboot`, { method: 'POST' }),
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
  listDeliveries: (instanceId?: number) =>
    req<WebhookDelivery[]>(`/api/webhooks/deliveries${instanceId ? `?instanceId=${instanceId}` : ''}`),
  retryDelivery: (id: number) =>
    req<{ ok: boolean; statusCode: number | null; latencyMs: number }>(`/api/webhooks/deliveries/${id}/retry`, {
      method: 'POST',
    }),
  listQueue: (id: number) => req<QueueJob[]>(`/api/instances/${id}/queue`),
  clearQueue: (id: number) => req<{ cleared: number }>(`/api/instances/${id}/queue`, { method: 'DELETE' }),
};

export function createEventStreamUrl(): string {
  const key = getStoredAdminKey();
  return key ? `/api/events?key=${encodeURIComponent(key)}` : '/api/events';
}
