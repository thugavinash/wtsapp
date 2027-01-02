import { config } from '../config.js';
import { logger } from '../logger.js';
import type { DataStore } from '../store/types.js';
import type { ScheduledJobRecord } from '../types.js';
import { chatIdToJid, jidToChatId } from '../utils.js';
import type { OutgoingQueueService } from './queue.js';
import type { WebhookService } from './webhooks.js';

const DEFAULT_FEEDS = [
  'https://news.google.com/rss/search?q=artificial+intelligence+when:12h&hl=en-IN&gl=IN&ceid=IN:en',
  'https://hnrss.org/newest?q=AI&points=20',
];

function decodeXmlEntities(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseRssItems(xml: string): Array<{ title: string; link: string; snippet: string; pubMs: number }> {
  const out: Array<{ title: string; link: string; snippet: string; pubMs: number }> = [];
  // 1) RSS 2.0 <item> blocks
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(xml)) !== null) {
    const block = m[1];
    const tag = (name: string) => {
      const r = new RegExp(`<${name}[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i').exec(block);
      return r ? decodeXmlEntities(r[1]) : '';
    };
    const title = tag('title');
    const link = tag('link').trim();
    const snippet = tag('description').slice(0, 220);
    const pubRaw = tag('pubDate');
    const pubMs = pubRaw ? Date.parse(pubRaw) : Date.now();
    if (title && /^https?:\/\//i.test(link)) {
      out.push({ title, link, snippet, pubMs: Number.isNaN(pubMs) ? Date.now() : pubMs });
    }
  }
  // 2) Atom <entry> blocks (e.g. The Verge AI index.xml)
  if (out.length === 0) {
    const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
    while ((m = entryRe.exec(xml)) !== null) {
      const block = m[1];
      const tag = (name: string) => {
        const r = new RegExp(`<${name}[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i').exec(block);
        return r ? decodeXmlEntities(r[1]) : '';
      };
      const linkMatch = /<link\b[^>]*href=["']([^"']+)["'][^>]*>/i.exec(block);
      const title = tag('title');
      const link = (linkMatch?.[1] || tag('link')).trim();
      const snippet = (tag('summary') || tag('content')).slice(0, 220);
      const pubRaw = tag('published') || tag('updated');
      const pubMs = pubRaw ? Date.parse(pubRaw) : Date.now();
      if (title && /^https?:\/\//i.test(link)) {
        out.push({ title, link, snippet, pubMs: Number.isNaN(pubMs) ? Date.now() : pubMs });
      }
    }
  }
  return out;
}

async function shortenUrl(url: string): Promise<string> {
  if (!url || !/^https?:\/\//i.test(url) || url.length <= 60) return url;
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`https://tinyurl.com/api-create.php?url=${encodeURIComponent(url)}`, {
      signal: controller.signal,
    });
    if (!res.ok) return url;
    const text = (await res.text()).trim();
    return text.startsWith('https://') || text.startsWith('http://') ? text : url;
  } catch {
    return url;
  } finally {
    clearTimeout(t);
  }
}

async function summarizeWithGemini(
  articles: Array<{ id: number; title: string; snippet: string }>,
  language: string
): Promise<string | null> {
  if (!config.geminiApiKey) return null;
  const list = articles
    .map((a) => `[${a.id}] ${a.title}${a.snippet ? ` — ${a.snippet}` : ''}`)
    .join('\n');
  const langLine =
    language === 'tenglish'
      ? 'Write summaries in crisp Tenglish (Telugu written in English letters only).'
      : 'Write summaries in crisp plain English.';
  const prompt = [
    'Summarize ONLY real, important AI news updates below (skip career guides, college ads, SEO fluff, and duplicates).',
    'Never invent facts and never write URLs yourself.',
    langLine,
    'Output format per article (max 2 short lines, ~40-60 words max):',
    '[ID] *Short clean headline* — clear summary of what happened',
    'No intro, no outro, no markdown headings.',
    'If nothing meaningful is present, output: NONE',
    '',
    'Articles:',
    list,
  ].join('\n');

  const model = encodeURIComponent(config.geminiModel || 'gemini-2.5-flash-lite');
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.3, maxOutputTokens: 1200 },
        }),
        signal: controller.signal,
      }
    );
    if (!res.ok) {
      logger.warn({ status: res.status }, 'Gemini digest summarization failed — falling back to raw headlines');
      return null;
    }
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return json.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
  } catch (err) {
    logger.warn({ err }, 'Gemini digest request errored — falling back to raw headlines');
    return null;
  } finally {
    clearTimeout(t);
  }
}

export async function buildAiNewsDigestMessages(options: {
  feeds?: string[];
  maxItems?: number;
  language?: string;
  timezone?: string;
}): Promise<string[]> {
  const feeds = options.feeds && options.feeds.length > 0 ? options.feeds : DEFAULT_FEEDS;
  const maxItems = Math.max(3, Math.min(20, options.maxItems || 12));
  const tz = options.timezone || 'Asia/Kolkata';

  const fetched = await Promise.all(
    feeds.map(async (url) => {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 8000);
      try {
        const res = await fetch(url, {
          headers: { 'User-Agent': 'PINGBOX-Digest/1.0' },
          signal: ctrl.signal,
        });
        if (!res.ok) return [];
        const xml = await res.text();
        return parseRssItems(xml);
      } catch {
        return [];
      } finally {
        clearTimeout(t);
      }
    })
  );

  const cutoffMs = Date.now() - 14 * 60 * 60 * 1000;
  const seen = new Set<string>();
  const clean: Array<{ title: string; link: string; snippet: string; short: boolean }> = [];
  for (const list of fetched) {
    for (const item of list) {
      if (item.pubMs < cutoffMs) continue;
      const key = item.title.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 60);
      if (seen.has(key)) continue;
      seen.add(key);
      clean.push({
        title: item.title,
        link: item.link,
        snippet: item.snippet,
        short: !item.link.includes('news.google.com'),
      });
    }
  }
  clean.sort((a, b) => Number(b.short) - Number(a.short));
  const articles = clean.slice(0, maxItems).map((a, i) => ({ id: i + 1, ...a }));

  const nowLabel = new Date().toLocaleString('en-IN', {
    timeZone: tz,
    day: '2-digit',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

  if (articles.length === 0) {
    return [`🤖 *AI Updates* (${nowLabel})\n\nNo fresh AI updates in the last 12 hours.`];
  }

  const byId = new Map(articles.map((a) => [String(a.id), a]));
  const aiText = await summarizeWithGemini(articles, options.language || 'english');
  const parsed: Array<{ body: string; link: string }> = [];

  if (aiText && aiText.toUpperCase() !== 'NONE') {
    const used = new Set<string>();
    let curId: string | null = null;
    let curLines: string[] = [];
    const flush = () => {
      if (!curId || used.has(curId)) return;
      const art = byId.get(curId);
      const body = curLines.join('\n').trim();
      if (!art || !body) return;
      used.add(curId);
      parsed.push({ body, link: art.link });
    };
    for (const line of aiText.split('\n')) {
      const m = line.trim().match(/^\[(\d+)\]\s*(.*)$/);
      if (m) {
        flush();
        curId = m[1];
        curLines = m[2] ? [m[2].trim()] : [];
      } else if (curId && line.trim()) {
        curLines.push(line.trim());
      }
    }
    flush();
  }

  if (parsed.length === 0) {
    for (const art of articles.slice(0, Math.min(8, articles.length))) {
      parsed.push({ body: `*${art.title}*`, link: art.link });
    }
  }

  const blocks = await Promise.all(
    parsed.map(async (item) => {
      const finalLink = await shortenUrl(item.link);
      return `• ${item.body}\n  ${finalLink}`;
    })
  );

  const chunks: string[] = [];
  let current = '';
  for (const b of blocks) {
    const candidate = current ? `${current}\n\n${b}` : b;
    if (candidate.length > 3500 && current) {
      chunks.push(current);
      current = b;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);

  return chunks.map((body, idx) =>
    chunks.length === 1
      ? `🤖 *AI Updates* (${nowLabel}) · ${blocks.length} updates\n\n${body}`
      : `🤖 *AI Updates* (${nowLabel}) · Part ${idx + 1}/${chunks.length}\n\n${body}`
  );
}

/**
 * Computes the next UTC ISO timestamp for a daily list of HH:MM times in `timezone`.
 */
export function computeNextDailyRun(cronTimes: string[], timezone = 'Asia/Kolkata', after = new Date()): string {
  const valid = cronTimes
    .map((t) => /^(\d{1,2}):(\d{2})$/.exec(t.trim()))
    .filter((m): m is RegExpExecArray => Boolean(m))
    .map((m) => ({ h: Number(m[1]), m: Number(m[2]) }))
    .filter((t) => t.h >= 0 && t.h <= 23 && t.m >= 0 && t.m <= 59)
    .sort((a, b) => a.h * 60 + a.m - (b.h * 60 + b.m));
  if (valid.length === 0) valid.push({ h: 7, m: 30 }, { h: 19, m: 30 });

  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const getLocalParts = (d: Date) => {
    const parts = fmt.formatToParts(d);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    return {
      y: get('year'),
      mo: get('month'),
      da: get('day'),
      h: get('hour') % 24,
      mi: get('minute'),
    };
  };

  // Determine timezone offset relative to UTC using current wall time
  const nowParts = getLocalParts(after);
  const approxUtcOfLocal = Date.UTC(nowParts.y, nowParts.mo - 1, nowParts.da, nowParts.h, nowParts.mi, 0);
  const offsetMs = approxUtcOfLocal - Math.floor(after.getTime() / 60_000) * 60_000;

  // Check today and tomorrow for the first HH:MM strictly after `after`
  for (let dayOffset = 0; dayOffset <= 2; dayOffset++) {
    const baseDate = new Date(Date.UTC(nowParts.y, nowParts.mo - 1, nowParts.da + dayOffset));
    for (const slot of valid) {
      const candidateUtcMs =
        Date.UTC(baseDate.getUTCFullYear(), baseDate.getUTCMonth(), baseDate.getUTCDate(), slot.h, slot.m, 0) -
        offsetMs;
      if (candidateUtcMs > after.getTime() + 30_000) {
        return new Date(candidateUtcMs).toISOString();
      }
    }
  }
  return new Date(after.getTime() + 12 * 3600_000).toISOString();
}

export class SchedulerService {
  private store: DataStore;
  private queue: OutgoingQueueService;
  private webhooks: WebhookService;
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private hasJobs = true;

  constructor(store: DataStore, queue: OutgoingQueueService, webhooks: WebhookService) {
    this.store = store;
    this.queue = queue;
    this.webhooks = webhooks;
  }

  markDirty(): void {
    this.hasJobs = true;
  }

  start(): void {
    if (this.timer || config.isTest) return;
    // Check once on boot, then every 60s ONLY when scheduled jobs exist
    void this.tick();
    this.timer = setInterval(() => {
      if (this.hasJobs) void this.tick();
    }, 60_000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      // Query ONLY due enabled jobs (hits partial index; avoids loading all JSONB payloads every 60s)
      const due = await this.store.listDueScheduledJobs(5);
      for (const job of due) {
        await this.executeJob(job, false);
      }
      if (due.length === 0) {
        const all = await this.store.listScheduledJobs();
        if (!all.some((j) => j.enabled)) {
          this.hasJobs = false;
        }
      }
    } catch (err) {
      logger.warn({ err }, 'Scheduler tick failed');
    } finally {
      this.ticking = false;
    }
  }

  async runNow(jobId: number): Promise<{ sentParts: number; preview: string }> {
    const job = await this.store.getScheduledJob(jobId);
    if (!job) throw new Error('Scheduled job not found');
    return this.executeJob(job, true);
  }

  private async executeJob(job: ScheduledJobRecord, manual: boolean): Promise<{ sentParts: number; preview: string }> {
    const normChat = jidToChatId(chatIdToJid(job.chatId));
    let messages: string[] = [];
    let enqueuedCount = 0;

    try {
      if (job.jobKind === 'ai_digest') {
        const feeds = Array.isArray(job.payload.feeds) ? job.payload.feeds.map(String).filter(Boolean) : undefined;
        messages = await buildAiNewsDigestMessages({
          feeds,
          maxItems: Number(job.payload.maxItems || 12),
          language: String(job.payload.language || 'english'),
          timezone: job.timezone || 'Asia/Kolkata',
        });
      } else {
        const text = String(job.payload.message || '').trim();
        if (!text) throw new Error('Scheduled message text is empty');
        messages = [text];
      }

      for (const msg of messages) {
        await this.queue.enqueue(job.instanceId, 'sendMessage', normChat, { chatId: normChat, message: msg }, msg);
        enqueuedCount++;
      }

      const now = new Date();
      await this.store.updateScheduledJob(job.id, {
        lastRunAt: now.toISOString(),
        lastStatus: `ok (${enqueuedCount} msg)`,
        ...(manual
          ? {}
          : job.scheduleType === 'once'
            ? { enabled: false }
            : { nextRunAt: computeNextDailyRun(job.cronTimes, job.timezone, now) }),
      });

      this.webhooks.emitLive({
        type: 'queue',
        instanceId: job.instanceId,
        tag: 'SYS',
        summary: `Scheduler ran "${job.title}" → ${normChat}`,
        meta: `${enqueuedCount} msg`,
      });
      return { sentParts: enqueuedCount, preview: messages[0].slice(0, 180) };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Job failed';
      const prefix = enqueuedCount > 0 ? `partial (${enqueuedCount}/${messages.length}): ` : 'err: ';
      await this.store.updateScheduledJob(job.id, {
        lastRunAt: new Date().toISOString(),
        lastStatus: `${prefix}${msg}`.slice(0, 100),
        ...(manual
          ? {}
          : job.scheduleType === 'once'
            ? { enabled: false }
            : { nextRunAt: computeNextDailyRun(job.cronTimes, job.timezone, new Date()) }),
      });
      throw err;
    }
  }
}
