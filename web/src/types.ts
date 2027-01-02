export type InstanceState =
  | 'starting'
  | 'notAuthorized'
  | 'authorized'
  | 'suspended'
  | 'blocked';

export type YesNo = 'yes' | 'no';
export type AutomationMode = 'all' | 'allowlist' | 'blocklist';
export type StorageMode = 'postgres' | 'supabase' | 'local';

export interface QuickReplyTemplate {
  id: string;
  shortcut: string;
  text: string;
}

export interface ScheduledJob {
  id: number;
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
  lastRunAt?: string | null;
  lastStatus?: string | null;
  nextRunAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface InstanceSettings {
  webhookUrl: string;
  webhookUrlToken: string;
  delaySendMessagesMilliseconds: number;
  markIncomingMessagesReaded: YesNo;
  incomingWebhook: YesNo;
  outgoingWebhook: YesNo;
  outgoingMessageWebhook: YesNo;
  outgoingAPIMessageWebhook: YesNo;
  stateWebhook: YesNo;
  editedMessageWebhook: YesNo;
  deletedMessageWebhook: YesNo;
  incomingCallWebhook: YesNo;
  automationMode: AutomationMode;
  ignoreGroups: YesNo;
  automationAllowlist: string[];
  automationBlocklist: string[];
  pausedChats: string[];
  autoPauseOnManualReply: YesNo;
  autoPauseDurationMinutes: number;
  pausedUntil: Record<string, number>;
  dailyMessageLimit: number;
  quietHoursEnabled: YesNo;
  quietHoursStart: string;
  quietHoursEnd: string;
  quietHoursTz: string;
  disconnectAlertUrl: string;
  contactNotes: Record<string, string>;
  pinnedChats: string[];
  quickReplies: QuickReplyTemplate[];
}

export interface AuditEvent {
  id: string;
  action: string;
  ip: string;
  target?: string;
  detail?: string;
  timestamp: string;
}

export interface WaInstance {
  id: number;
  name: string;
  apiToken: string;
  phoneNumber: string | null;
  wid: string | null;
  state: InstanceState;
  settings: InstanceSettings;
  lastConnectedAt: string | null;
  createdAt: string;
  updatedAt: string;
  qrDataUrl?: string | null;
  hasQr?: boolean;
}

export interface LiveEvent {
  id: string;
  type: 'signal' | 'state' | 'webhook' | 'queue' | 'message' | 'burst';
  instanceId?: number;
  tag: 'IN' | 'OUT' | 'WH' | 'SYS' | 'QUEUE';
  summary: string;
  meta?: string;
  timestamp: string;
  payload?: Record<string, unknown>;
}

export interface WebhookDelivery {
  id: number;
  instanceId: number;
  webhookType: string;
  targetUrl: string;
  payload?: Record<string, unknown>;
  status: 'pending' | 'delivered' | 'retrying' | 'failed';
  responseCode?: number | null;
  latencyMs?: number | null;
  attempts: number;
  lastError?: string | null;
  createdAt: string;
}

export interface OverviewResponse {
  storageMode: StorageMode;
  publicBaseUrl: string;
  geminiConfigured?: boolean;
  schedulerCount?: number;
  uptimeSec: number;
  memoryMb: { rss: number; limit: number };
  rateLimitRps: number;
  instances: WaInstance[];
  stats: {
    totalMessagesToday: number;
    outgoingToday: number;
    incomingToday: number;
    webhookSuccessRate: number;
    avgWebhookLatencyMs: number;
    pendingQueueCount: number;
    dbApproxMb: number;
    traffic7d: Array<{ day: string; out: number; inc: number }>;
    hourlyHeatmap: number[];
    latencySeries: Array<{ ts: string; ms: number; ok: boolean }>;
    tableCounts: {
      messages: number;
      contacts: number;
      notifications: number;
      deliveries: number;
      media: number;
    };
  };
  recentEvents: LiveEvent[];
  recentDeliveries: WebhookDelivery[];
}

export interface ChatSummary {
  chatId: string;
  name: string;
  isGroup: boolean;
  lastMessage: string;
  lastDirection: 'incoming' | 'outgoing';
  lastTimestampSec: number;
  messageCount: number;
}

export interface ChatMessage {
  id?: number;
  messageId: string;
  chatId: string;
  direction: 'incoming' | 'outgoing';
  senderName?: string | null;
  messageType: string;
  textContent?: string | null;
  mediaUrl?: string | null;
  mediaMime?: string | null;
  mediaName?: string | null;
  status: string;
  timestampSec: number;
}

export interface QueueJob {
  id: number;
  instanceId: number;
  jobType: string;
  chatId: string;
  messageId: string;
  status: string;
  scheduledAt: string;
}

export type ViewId = 'home' | 'chats' | 'automation' | 'scheduler' | 'numbers' | 'api';
