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

export interface ScheduledJobRecord {
  id: number;
  instanceId: number;
  jobKind: 'message' | 'ai_digest';
  title: string;
  chatId: string;
  payload: Record<string, unknown>;
  scheduleType: 'once' | 'daily';
  runAt?: string | null;
  cronTimes: string[]; // e.g. ['07:30', '19:30'] in timezone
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

export const DEFAULT_INSTANCE_SETTINGS: InstanceSettings = {
  webhookUrl: '',
  webhookUrlToken: '',
  delaySendMessagesMilliseconds: 3000,
  markIncomingMessagesReaded: 'no',
  incomingWebhook: 'yes',
  outgoingWebhook: 'yes',
  outgoingMessageWebhook: 'yes',
  outgoingAPIMessageWebhook: 'no',
  stateWebhook: 'yes',
  editedMessageWebhook: 'yes',
  deletedMessageWebhook: 'no',
  incomingCallWebhook: 'no',
  automationMode: 'all',
  ignoreGroups: 'no',
  automationAllowlist: [],
  automationBlocklist: [],
  pausedChats: [],
  autoPauseOnManualReply: 'yes',
  autoPauseDurationMinutes: 30,
  pausedUntil: {},
  dailyMessageLimit: 0,
  quietHoursEnabled: 'no',
  quietHoursStart: '22:00',
  quietHoursEnd: '08:00',
  quietHoursTz: 'Asia/Kolkata',
  disconnectAlertUrl: '',
  contactNotes: {},
  pinnedChats: [],
  quickReplies: [
    { id: 'qr_busy', shortcut: '/busy', text: 'Koncham busy unna, tarvata call chestha' },
    { id: 'qr_call', shortcut: '/call', text: 'Free ainaka call cheyi' },
    { id: 'qr_ok', shortcut: '/ok', text: 'Ha ok done' },
  ],
};

export interface AuditEvent {
  id: string;
  action: string;
  ip: string;
  target?: string;
  detail?: string;
  timestamp: string;
}

export interface WaInstanceRecord {
  id: number;
  name: string;
  apiToken: string;
  phoneNumber: string | null;
  wid: string | null;
  state: InstanceState;
  settings: InstanceSettings;
  deleted: boolean;
  lastConnectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type MessageDirection = 'incoming' | 'outgoing';
export type MessageStatus =
  | 'queued'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed'
  | 'received'
  | 'edited'
  | 'deleted';

export interface WaMessageRecord {
  id?: number;
  instanceId: number;
  messageId: string;
  chatId: string;
  direction: MessageDirection;
  senderJid?: string | null;
  senderName?: string | null;
  messageType: string;
  textContent?: string | null;
  mediaUrl?: string | null;
  mediaMime?: string | null;
  mediaName?: string | null;
  status: MessageStatus;
  rawPayload?: Record<string, unknown> | null;
  timestampSec: number;
  createdAt: string;
}

export interface WaContactRecord {
  instanceId: number;
  chatId: string;
  name?: string | null;
  lid?: string | null;
  isGroup: boolean;
  updatedAt: string;
}

export interface WaCallRecord {
  id?: number;
  instanceId: number;
  callId: string;
  chatId: string;
  direction: 'incoming' | 'outgoing';
  status: string;
  isVideo: boolean;
  timestampSec: number;
  createdAt: string;
}

export interface WaStateHistoryRecord {
  id?: number;
  instanceId: number;
  state: InstanceState;
  reason?: string | null;
  createdAt: string;
}

export interface WaStatusStatRecord {
  instanceId: number;
  messageId: string;
  viewerChatId: string;
  status: 'delivered' | 'read';
  timestampSec: number;
}

export type QueueJobType =
  | 'sendMessage'
  | 'sendFileByUrl'
  | 'sendFileByUpload'
  | 'sendLocation'
  | 'sendContact'
  | 'sendPoll'
  | 'forwardMessages'
  | 'sendTextStatus'
  | 'sendMediaStatus';

export type QueueJobStatus = 'pending' | 'processing' | 'sent' | 'failed' | 'cancelled';

export interface OutgoingQueueJob {
  id: number;
  instanceId: number;
  jobType: QueueJobType;
  chatId: string;
  payload: Record<string, unknown>;
  messageId: string;
  status: QueueJobStatus;
  attempts: number;
  lastError?: string | null;
  scheduledAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface IncomingNotification {
  receiptId: number;
  instanceId: number;
  webhookType: string;
  body: Record<string, unknown>;
  createdAt: string;
}

export type WebhookDeliveryStatus = 'pending' | 'delivered' | 'retrying' | 'failed';

export interface WebhookDeliveryRecord {
  id: number;
  instanceId: number;
  webhookType: string;
  targetUrl: string;
  payload: Record<string, unknown>;
  status: WebhookDeliveryStatus;
  responseCode?: number | null;
  latencyMs?: number | null;
  attempts: number;
  lastError?: string | null;
  nextRetryAt: string;
  expiresAt: string;
  createdAt: string;
  deliveredAt?: string | null;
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
