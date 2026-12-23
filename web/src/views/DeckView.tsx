import { useState } from 'react';
import { Copy, Zap } from 'lucide-react';
import { PipelineCanvas } from '../components/PipelineCanvas';
import { RadialGauge } from '../components/RadialGauge';
import type { LiveEvent, OverviewResponse, ViewId, WaInstance } from '../types';

interface DeckViewProps {
  overview: OverviewResponse;
  activeInstance: WaInstance | null;
  liveEvents: LiveEvent[];
  pulseSeq: number;
  onFireDemo: () => void;
  onCopyN8n: () => void;
  onNavigate: (view: ViewId) => void;
  onDelayChange: (ms: number) => void;
  onDelayCommit: (ms: number) => void;
}

export function DeckView({
  overview,
  activeInstance,
  liveEvents,
  pulseSeq,
  onFireDemo,
  onCopyN8n,
  onNavigate,
  onDelayChange,
  onDelayCommit,
}: DeckViewProps) {
  const [streamFilter, setStreamFilter] = useState<'all' | 'IN' | 'OUT' | 'WH'>('all');
  const liveCount = overview.instances.filter((i) => i.state === 'authorized').length;
  const delayMs = activeInstance?.settings.delaySendMessagesMilliseconds ?? 3000;
  const filtered = streamFilter === 'all' ? liveEvents : liveEvents.filter((e) => e.tag === streamFilter);
  const maxBar = Math.max(10, ...overview.stats.traffic7d.map((d) => Math.max(d.out, d.inc)));

  return (
    <section className="screen-in space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-2xl space-y-2.5">
          <div className="inline-flex items-center gap-2 rounded-full chip-ok px-3 py-1 font-mono text-xs font-medium">
            <span className="relative inline-block h-2 w-2 rounded-full bg-[var(--success)] live-ping" />
            <span>
              {liveCount} / {overview.instances.length} LINES LIVE · {overview.storageMode.toUpperCase()} ·{' '}
              {overview.stats.avgWebhookLatencyMs || 0}MS RTT
            </span>
          </div>
          <h1 className="text-3xl font-bold leading-[1.08] tracking-tight sm:text-4xl">
            Your WhatsApp signals,
            <br className="hidden sm:block" /> wired straight into{' '}
            <span className="text-[var(--primary)]">n8n</span>.
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={onFireDemo}
            className="inline-flex items-center gap-2 rounded-full bg-[var(--primary)] px-4 py-2.5 text-xs font-semibold text-[var(--primary-foreground)] shadow-md transition hover:opacity-90 active:scale-[0.98]"
          >
            <Zap className="h-3.5 w-3.5" />
            <span>Fire Test Signal</span>
          </button>
          <button
            onClick={onCopyN8n}
            className="inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--card)]/90 px-4 py-2.5 text-xs font-semibold transition hover:border-[var(--primary)]"
          >
            <Copy className="h-3.5 w-3.5" />
            <span>Copy n8n Node</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="lg:col-span-8">
          <PipelineCanvas
            instances={overview.instances}
            totalToday={overview.stats.totalMessagesToday}
            pendingQueue={overview.stats.pendingQueueCount}
            delayMs={delayMs}
            storageMode={overview.storageMode}
            dbMb={overview.stats.dbApproxMb}
            webhookRate={overview.stats.webhookSuccessRate}
            pulseSeq={pulseSeq}
            onFireDemo={onFireDemo}
            onNavigate={onNavigate}
          />
        </div>
        <div className="lg:col-span-4">
          <RadialGauge
            delayMs={delayMs}
            disabled={!activeInstance}
            onChange={onDelayChange}
            onCommit={onDelayCommit}
          />
        </div>

        <div className="bento space-y-3 rounded-3xl p-4 sm:p-5 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold">Live Wire Stream</h2>
              <span className="rounded-full chip-dim px-2 py-0.5 font-mono text-xs">SSE</span>
            </div>
            <div className="flex items-center gap-1.5 text-xs">
              {(['all', 'IN', 'OUT', 'WH'] as const).map((f) => (
                <button
                  key={f}
                  onClick={() => setStreamFilter(f)}
                  className={`rounded-lg px-2.5 py-1 font-mono font-medium ${streamFilter === f ? 'chip-pri' : 'chip-dim'}`}
                >
                  {f.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
          <div className="max-h-[240px] space-y-1.5 overflow-y-auto pr-1 font-mono text-xs">
            {filtered.length === 0 ? (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)]/70 px-4 py-8 text-center text-[var(--muted)]">
                No events yet — create a line or hit Fire Test Signal!
              </div>
            ) : (
              filtered.slice(0, 14).map((e) => {
                const cls = e.tag === 'IN' ? 'chip-pri' : e.tag === 'WH' ? 'chip-ok' : e.tag === 'OUT' ? 'chip-c2' : 'chip-dim';
                return (
                  <div key={e.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg)]/80 px-3 py-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 text-[var(--muted)]">{new Date(e.timestamp).toTimeString().slice(0, 8)}</span>
                      <span className={`shrink-0 rounded px-1.5 py-0.5 ${cls}`}>{e.tag}</span>
                      <span className="truncate">{e.summary}</span>
                    </div>
                    {e.meta && <span className="shrink-0 text-[var(--muted)]">{e.meta}</span>}
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="bento flex flex-col justify-between gap-4 rounded-3xl p-4 sm:p-5 lg:col-span-5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold">Cloud Vitals</h2>
              <p className="text-xs text-[var(--muted)]">
                {overview.storageMode === 'supabase' ? 'Supabase + Render runtime' : 'Local ./.data dev store'}
              </p>
            </div>
            <span className="rounded-full chip-dim px-2 py-0.5 font-mono text-xs">up {Math.floor(overview.uptimeSec / 60)}m</span>
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="space-y-1.5 rounded-2xl border border-[var(--border)] bg-[var(--bg)]/80 p-3">
              <div className="font-mono text-[var(--muted)]">SERVER RAM</div>
              <div className="text-xl font-extrabold tabular-nums">
                {overview.memoryMb.rss}
                <span className="text-xs font-medium text-[var(--muted)]"> / 512 MB</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-[var(--border)]">
                <div className="h-full rounded-full bg-[var(--primary)]" style={{ width: `${Math.min(100, (overview.memoryMb.rss / 512) * 100)}%` }} />
              </div>
            </div>
            <div className="space-y-1.5 rounded-2xl border border-[var(--border)] bg-[var(--bg)]/80 p-3">
              <div className="font-mono text-[var(--muted)]">{overview.storageMode === 'supabase' ? 'SUPABASE DB' : 'LOCAL DB'}</div>
              <div className="text-xl font-extrabold tabular-nums">
                {overview.stats.dbApproxMb}
                <span className="text-xs font-medium text-[var(--muted)]"> MB</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-[var(--border)]">
                <div className="h-full rounded-full bg-[var(--success)]" style={{ width: `${Math.min(100, Math.max(4, (overview.stats.dbApproxMb / 500) * 100))}%` }} />
              </div>
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="flex justify-between font-mono text-xs text-[var(--muted)]">
              <span>7-DAY TRAFFIC</span>
              <span>OUT {overview.stats.outgoingToday} · IN {overview.stats.incomingToday}</span>
            </div>
            <div className="flex h-16 items-end gap-2 rounded-2xl border border-[var(--border)] bg-[var(--bg)]/80 px-3 py-2">
              {overview.stats.traffic7d.map((d) => (
                <div key={d.day} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
                  <div className="flex w-full flex-1 items-end justify-center gap-0.5">
                    <div className="w-2 rounded-t bg-[var(--primary)]" style={{ height: `${Math.max(8, (d.out / maxBar) * 100)}%` }} />
                    <div className="w-2 rounded-t bg-[var(--c2)]" style={{ height: `${Math.max(8, (d.inc / maxBar) * 100)}%` }} />
                  </div>
                  <span className="font-mono text-xs text-[var(--muted)]">{d.day.slice(0, 1)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
