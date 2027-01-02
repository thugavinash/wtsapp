import type {
  IncomingNotification,
  InstanceSettings,
  InstanceState,
  MessageStatus,
  OutgoingQueueJob,
  QueueJobStatus,
  QueueJobType,
  ScheduledJobRecord,
  StorageMode,
  WaCallRecord,
  WaContactRecord,
  WaInstanceRecord,
  WaMessageRecord,
  WaStateHistoryRecord,
  WaStatusStatRecord,
  WebhookDeliveryRecord,
  WebhookDeliveryStatus,
} from '../types.js';

export interface MediaUploadResult {
  path: string;
  mimeType: string;
  size: number;
}

export interface DataStore {
  readonly mode: StorageMode;
  init(): Promise<void>;

  // Instances
  listInstances(includeDeleted?: boolean): Promise<WaInstanceRecord[]>;
  getInstance(id: number): Promise<WaInstanceRecord | null>;
  createInstance(input: {
    name: string;
    apiToken: string;
    settings?: Partial<InstanceSettings>;
  }): Promise<WaInstanceRecord>;
  updateInstanceState(
    id: number,
    patch: { state: InstanceState; phoneNumber?: string | null; wid?: string | null; lastConnectedAt?: string | null }
  ): Promise<WaInstanceRecord | null>;
  updateInstanceSettings(id: number, settings: InstanceSettings): Promise<WaInstanceRecord | null>;
  updateInstanceToken(id: number, apiToken: string): Promise<WaInstanceRecord | null>;
  softDeleteInstance(id: number): Promise<boolean>;

  // Encrypted Auth State (Baileys creds + signal keys)
  getAuthKey(instanceId: number, keyId: string): Promise<string | null>;
  getAuthKeys(instanceId: number, keyIds: string[]): Promise<Record<string, string>>;
  setAuthKeys(instanceId: number, entries: Record<string, string | null>): Promise<void>;
  clearAuthKeys(instanceId: number): Promise<void>;

  // Messages Journal
  upsertMessage(msg: Omit<WaMessageRecord, 'id' | 'createdAt'>): Promise<WaMessageRecord>;
  upsertMessages(msgs: Array<Omit<WaMessageRecord, 'id' | 'createdAt'>>): Promise<void>;
  updateMessageStatus(
    instanceId: number,
    messageId: string,
    status: MessageStatus,
    textContent?: string,
    newMessageId?: string
  ): Promise<void>;
  getMessage(instanceId: number, messageId: string): Promise<WaMessageRecord | null>;
  getChatHistory(instanceId: number, chatId: string, count?: number): Promise<WaMessageRecord[]>;
  listRecentMessages(instanceId: number, direction?: 'incoming' | 'outgoing', minutes?: number, limit?: number): Promise<WaMessageRecord[]>;
  countOutgoingSentToday(instanceId: number): Promise<number>;
  listChatSummaries(instanceId: number, limit?: number): Promise<
    Array<{
      chatId: string;
      name: string;
      isGroup: boolean;
      lastMessage: string;
      lastDirection: 'incoming' | 'outgoing';
      lastTimestampSec: number;
      messageCount: number;
    }>
  >;

  // Contacts
  upsertContacts(contacts: WaContactRecord[]): Promise<void>;
  listContacts(instanceId: number): Promise<WaContactRecord[]>;
  getContact(instanceId: number, chatId: string): Promise<WaContactRecord | null>;
  deleteContact(instanceId: number, chatId: string): Promise<void>;
  mergeChatAlias(instanceId: number, fromLid: string, toPn: string): Promise<number>;

  // Calls Journal
  upsertCall(call: Omit<WaCallRecord, 'id' | 'createdAt'>): Promise<WaCallRecord>;
  listCalls(instanceId: number, direction?: 'incoming' | 'outgoing', minutes?: number, limit?: number): Promise<WaCallRecord[]>;

  // Instance State History
  recordStateChange(instanceId: number, state: InstanceState, reason?: string | null): Promise<void>;
  listStateHistory(instanceId: number, limit?: number): Promise<WaStateHistoryRecord[]>;

  // Statuses (Stories) Journal & Stats
  listStatuses(instanceId: number, direction: 'incoming' | 'outgoing', minutes?: number, limit?: number): Promise<WaMessageRecord[]>;
  upsertStatusStat(stat: WaStatusStatRecord): Promise<void>;
  listStatusStats(instanceId: number, messageId: string): Promise<WaStatusStatRecord[]>;

  // Outgoing FIFO Queue
  enqueueOutgoing(input: {
    instanceId: number;
    jobType: QueueJobType;
    chatId: string;
    payload: Record<string, unknown>;
    messageId: string;
    scheduledAt: string;
  }): Promise<OutgoingQueueJob>;
  listPendingQueue(instanceId: number, limit?: number): Promise<OutgoingQueueJob[]>;
  listDueQueueJobs(limit?: number): Promise<OutgoingQueueJob[]>;
  getLastScheduledAt(instanceId: number): Promise<Date | null>;
  updateQueueJob(
    id: number,
    patch: { status: QueueJobStatus; attempts?: number; lastError?: string | null; scheduledAt?: string }
  ): Promise<void>;
  clearOutgoingQueue(instanceId: number): Promise<number>;
  resetStuckQueueJobs(): Promise<number>;

  // Incoming Polling Notifications Queue
  pushNotification(instanceId: number, webhookType: string, body: Record<string, unknown>): Promise<IncomingNotification>;
  popNotificationPeek(instanceId: number): Promise<IncomingNotification | null>;
  deleteNotification(instanceId: number, receiptId: number): Promise<boolean>;
  countNotifications(instanceId: number): Promise<number>;
  clearNotifications(instanceId: number): Promise<number>;

  // Webhook Delivery Log & Retry
  createWebhookDelivery(input: {
    instanceId: number;
    webhookType: string;
    targetUrl: string;
    payload: Record<string, unknown>;
    expiresAt: string;
  }): Promise<WebhookDeliveryRecord>;
  updateWebhookDelivery(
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
  ): Promise<void>;
  getWebhookDelivery(id: number): Promise<WebhookDeliveryRecord | null>;
  listWebhookDeliveries(instanceId?: number, limit?: number): Promise<WebhookDeliveryRecord[]>;
  listDueWebhookRetries(limit?: number): Promise<WebhookDeliveryRecord[]>;
  cancelPendingWebhookRetries(instanceId: number): Promise<number>;

  // Scheduled Jobs (Built-in Cron / AI News Digest / Scheduled Sends)
  listScheduledJobs(instanceId?: number): Promise<ScheduledJobRecord[]>;
  getScheduledJob(id: number): Promise<ScheduledJobRecord | null>;
  createScheduledJob(input: {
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
  }): Promise<ScheduledJobRecord>;
  updateScheduledJob(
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
  ): Promise<ScheduledJobRecord | null>;
  deleteScheduledJob(id: number): Promise<boolean>;
  listDueScheduledJobs(limit?: number): Promise<ScheduledJobRecord[]>;

  // Maintenance / 1-click DB cleanup
  purgeOldLogs(olderThanDays?: number): Promise<{
    notifications: number;
    deliveries: number;
    media: number;
  }>;

  // Stats for Deck & Health Panel
  getStats(): Promise<{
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
  }>;

  // Media Storage (private bucket or local disk)
  uploadMedia(key: string, buffer: Buffer, mimeType: string): Promise<MediaUploadResult>;
  downloadMedia(key: string): Promise<{ buffer: Buffer; mimeType: string } | null>;
  deleteMedia(key: string): Promise<void>;
}
