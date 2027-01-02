export interface BurstMessageItem {
  idMessage: string;
  text: string;
  senderData: {
    chatId: string;
    sender: string;
    senderName: string;
    chatName: string;
  };
  quotedMessage?: Record<string, unknown>;
}

export interface FlushedBurst {
  instanceId: number;
  chatId: string;
  idMessage: string;
  combinedText: string;
  texts: string[];
  senderData: {
    chatId: string;
    sender: string;
    senderName: string;
    chatName: string;
  };
  quotedMessage?: Record<string, unknown>;
}

interface PendingBucket {
  instanceId: number;
  chatId: string;
  firstAt: number;
  timer: NodeJS.Timeout | null;
  items: BurstMessageItem[];
}

export interface BurstStateEvent {
  instanceId: number;
  chatId: string;
  count: number;
  waitMs: number;
  expiresAt: number;
}

/**
 * Sliding-window debouncer for fast back-to-back incoming WhatsApp text messages.
 * Waits `debounceMs` after the LAST message in a burst (capped at `maxWaitMs` from the FIRST)
 * so 2, 3, 4+ rapid messages from the same sender merge into ONE webhook call.
 */
export class MessageBurstDebouncer {
  private buckets = new Map<string, PendingBucket>();
  private readonly debounceMs: number;
  private readonly maxWaitMs: number;
  private readonly onFlush: (burst: FlushedBurst) => void | Promise<void>;
  private readonly onPending?: (evt: BurstStateEvent) => void;
  private readonly onClear?: (info: { instanceId: number; chatId: string }) => void;

  constructor(
    onFlush: (burst: FlushedBurst) => void | Promise<void>,
    options: {
      debounceMs?: number;
      maxWaitMs?: number;
      onPending?: (evt: BurstStateEvent) => void;
      onClear?: (info: { instanceId: number; chatId: string }) => void;
    } = {}
  ) {
    this.onFlush = onFlush;
    this.onPending = options.onPending;
    this.onClear = options.onClear;
    this.debounceMs = options.debounceMs ?? 4000;
    this.maxWaitMs = options.maxWaitMs ?? 12_000;
  }

  private key(instanceId: number, chatId: string, sender: string): string {
    return `${instanceId}::${chatId}::${sender || chatId}`;
  }

  enqueue(instanceId: number, item: BurstMessageItem): void {
    const k = this.key(instanceId, item.senderData.chatId, item.senderData.sender);
    const now = Date.now();
    let bucket = this.buckets.get(k);
    if (!bucket) {
      bucket = {
        instanceId,
        chatId: item.senderData.chatId,
        firstAt: now,
        timer: null,
        items: [],
      };
      this.buckets.set(k, bucket);
    }

    bucket.items.push(item);
    if (bucket.timer) {
      clearTimeout(bucket.timer);
      bucket.timer = null;
    }

    const elapsed = now - bucket.firstAt;
    const remainingCap = Math.max(0, this.maxWaitMs - elapsed);
    if (remainingCap === 0) {
      this.flushKey(k);
      return;
    }
    const waitMs = Math.min(this.debounceMs, remainingCap);
    this.onPending?.({
      instanceId,
      chatId: item.senderData.chatId,
      count: bucket.items.length,
      waitMs,
      expiresAt: now + waitMs,
    });
    bucket.timer = setTimeout(() => this.flushKey(k), waitMs);
  }

  flushChat(instanceId: number, chatId: string): void {
    const prefix = `${instanceId}::${chatId}::`;
    for (const k of [...this.buckets.keys()]) {
      if (k.startsWith(prefix)) this.flushKey(k);
    }
  }

  cancelChat(instanceId: number, chatId: string): void {
    const prefix = `${instanceId}::${chatId}::`;
    let cleared = false;
    for (const [k, b] of [...this.buckets.entries()]) {
      if (!k.startsWith(prefix)) continue;
      if (b.timer) clearTimeout(b.timer);
      this.buckets.delete(k);
      cleared = true;
    }
    if (cleared) this.onClear?.({ instanceId, chatId });
  }

  clearInstance(instanceId: number): void {
    const prefix = `${instanceId}::`;
    for (const [k, b] of [...this.buckets.entries()]) {
      if (!k.startsWith(prefix)) continue;
      if (b.timer) clearTimeout(b.timer);
      this.buckets.delete(k);
    }
  }

  private flushKey(k: string): void {
    const bucket = this.buckets.get(k);
    if (!bucket) return;
    if (bucket.timer) clearTimeout(bucket.timer);
    this.buckets.delete(k);
    this.onClear?.({ instanceId: bucket.instanceId, chatId: bucket.chatId });
    if (bucket.items.length === 0) return;

    const last = bucket.items[bucket.items.length - 1];
    const texts = bucket.items.map((x) => x.text);
    const senderName =
      [...bucket.items].reverse().find((x) => x.senderData.senderName)?.senderData.senderName || '';
    const chatName =
      [...bucket.items].reverse().find((x) => x.senderData.chatName)?.senderData.chatName ||
      last.senderData.chatId.split('@')[0];
    const quotedMessage = [...bucket.items].reverse().find((x) => x.quotedMessage)?.quotedMessage;

    void Promise.resolve(
      this.onFlush({
        instanceId: bucket.instanceId,
        chatId: bucket.chatId,
        idMessage: last.idMessage,
        combinedText: texts.join('\n'),
        texts,
        senderData: {
          chatId: last.senderData.chatId,
          sender: last.senderData.sender,
          senderName,
          chatName,
        },
        quotedMessage,
      })
    ).catch(() => {});
  }
}
