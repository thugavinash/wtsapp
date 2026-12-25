import { useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  MessageSquare,
  Plus,
  Send,
  Smartphone,
  Webhook,
} from 'lucide-react';
import type { LiveEvent, OverviewResponse, ViewId, WaInstance } from '../types';

interface HomeViewProps {
  overview: OverviewResponse;
  activeInstance: WaInstance | null;
  liveEvents: LiveEvent[];
  onCopyN8n: () => void;
  onTestPing: () => void;
  onNavigate: (view: ViewId) => void;
  onSelectInstance: (id: number) => void;
  onOpenAdd: () => void;
  onDelayChange: (ms: number) => void;
  onDelayCommit: (ms: number) => void;
}

function statusMeta(state: WaInstance['state']): { label: string; dot: string; badge: string } {
  if (state === 'authorized') {
    return { label: 'Connected', dot: 'bg-[var(--ok-dot)]', badge: 'badge-ok' };
  }
  if (state === 'starting') {
    return { label: 'Connecting', dot: 'bg-[var(--info-dot)]', badge: 'badge-info' };
  }
  if (state === 'blocked' || state === 'suspended') {
    return { label: state === 'blocked' ? 'Blocked' : 'Suspended', dot: 'bg-[var(--err-dot)]', badge: 'badge-err' };
  }
  return { label: 'Needs QR', dot: 'bg-[var(--warn-dot)]', badge: 'badge-warn' };
}

function formatUptime(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export function HomeView({
  overview,
  activeInstance,
  liveEvents,
  onCopyN8n,
  onTestPing,
  onNavigate,
  onSelectInstance,
  onOpenAdd,
  onDelayChange,
  onDelayCommit,
}: HomeViewProps) {
  const [filter, setFilter] = useState<'all' | 'IN' | 'OUT' | 'WH'>('all');
  const liveCount = overview.instances.filter((i) => i.state === 'authorized').length;
  const delayMs = activeInstance?.settings.delaySendMessagesMilliseconds ?? 3000;
  const filteredEvents =
    filter === 'all' ? liveEvents : liveEvents.filter((e) => e.tag === filter);
  const maxBar = Math.max(8, ...overview.stats.traffic7d.map((d) => Math.max(d.out, d.inc)));
  const hasTraffic7d = overview.stats.traffic7d.some((d) => d.out > 0 || d.inc > 0);
  const hasWebhook = Boolean(activeInstance?.settings.webhookUrl);

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-[var(--fg)]">Home</h1>
          <p className="text-xs text-[var(--muted)]">
            Overview of your WhatsApp gateway, message queue, and n8n webhooks.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onCopyN8n}
            className="btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium"
          >
            <Copy className="h-3.5 w-3.5 text-[var(--muted)]" />
            <span>Copy n8n Node</span>
          </button>
          <button
            type="button"
            onClick={onOpenAdd}
            className="btn-primary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Number</span>
          </button>
        </div>
      </div>

      {/* 4 Crisp KPI tiles with sweeping 1px trace + deep top hairlines */}
      <div className="stagger-1 top-trace grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--border)] lg:grid-cols-4">
        <div className="relative bg-[var(--card)] p-4">
          <div className="absolute inset-x-0 top-0 h-[2px] bg-[var(--ok-dot)] opacity-85" />
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-medium text-[var(--muted)]">Connected Numbers</div>
            <Smartphone className="h-3.5 w-3.5 shrink-0 text-[var(--ok-fg)] opacity-80" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums tracking-tight">
              {liveCount}
              <span className="text-sm font-normal text-[var(--muted)]"> / {overview.instances.length}</span>
            </span>
          </div>
          <div className="mt-2 flex items-center gap-1.5 text-xs text-[var(--muted)]">
            <span
              className={`radar-dot h-1.5 w-1.5 rounded-full ${
                liveCount > 0 ? 'bg-[var(--ok-dot)]' : 'bg-[var(--warn-dot)]'
              }`}
            />
            <span>{liveCount > 0 ? 'Online and ready' : 'Scan QR to connect'}</span>
          </div>
        </div>

        <div className="relative bg-[var(--card)] p-4">
          <div className="absolute inset-x-0 top-0 h-[2px] bg-[var(--primary)] opacity-90" />
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-medium text-[var(--muted)]">Messages Today</div>
            <MessageSquare className="h-3.5 w-3.5 shrink-0 text-[var(--primary-text)] opacity-85" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums tracking-tight">
            {overview.stats.totalMessagesToday}
          </div>
          <div className="mt-2 font-mono text-[11px] tabular-nums text-[var(--muted)]">
            <span className="text-[var(--teal-text)]">{overview.stats.incomingToday} in</span> ·{' '}
            <span className="text-[var(--primary-text)]">{overview.stats.outgoingToday} out</span>
          </div>
        </div>

        <div className="relative bg-[var(--card)] p-4">
          <div className="absolute inset-x-0 top-0 h-[2px] bg-[var(--teal)] opacity-90" />
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-medium text-[var(--muted)]">Webhook Delivery</div>
            <Webhook className="h-3.5 w-3.5 shrink-0 text-[var(--teal-text)] opacity-85" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums tracking-tight">
            {overview.stats.webhookSuccessRate}
            <span className="text-sm font-normal text-[var(--muted)]">%</span>
          </div>
          <div className="mt-2 font-mono text-[11px] tabular-nums text-[var(--muted)]">
            {overview.stats.avgWebhookLatencyMs || 0} ms avg latency
          </div>
        </div>

        <div className="relative bg-[var(--card)] p-4">
          <div className="absolute inset-x-0 top-0 h-[2px] bg-[var(--indigo)] opacity-90" />
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-medium text-[var(--muted)]">Outgoing Queue</div>
            <Clock className="h-3.5 w-3.5 shrink-0 text-[var(--indigo-text)] opacity-85" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums tracking-tight">
            {overview.stats.pendingQueueCount}
          </div>
          <div className="mt-2 font-mono text-[11px] tabular-nums text-[var(--muted)]">
            {(delayMs / 1000).toFixed(1)}s delay per msg
          </div>
        </div>
      </div>

      {/* Animated 3-step Gateway Path with gliding signal packets */}
      <div className="stagger-2 grid grid-cols-1 items-center md:grid-cols-[1fr_auto_1fr_auto_1fr]">
        <button
          type="button"
          onClick={() => onNavigate('numbers')}
          className="panel-interactive flex items-center justify-between gap-3 rounded-lg p-3.5 text-left"
        >
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[var(--primary-border)] bg-[var(--primary-soft)]">
              <Smartphone className="h-4 w-4 text-[var(--primary-text)]" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-medium text-[var(--fg)]">WhatsApp Numbers</div>
              <div className="truncate text-[11px] text-[var(--muted)]">
                {overview.instances.length === 0
                  ? 'No number linked yet'
                  : `${liveCount} of ${overview.instances.length} linked`}
              </div>
            </div>
          </div>
          <span className="shrink-0 font-mono text-[11px] text-[var(--primary-text)]">Manage</span>
        </button>

        <div className="flex items-center justify-center py-1 md:px-2 md:py-0" aria-hidden="true">
          <div className="packet-rail-y md:hidden" />
          <div className="packet-rail-x hidden md:block" />
        </div>

        <button
          type="button"
          onClick={() => onNavigate('chats')}
          className="panel-interactive flex items-center justify-between gap-3 rounded-lg p-3.5 text-left"
        >
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[var(--teal-border)] bg-[var(--teal-soft)]">
              <MessageSquare className="h-4 w-4 text-[var(--teal-text)]" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-medium text-[var(--fg)]">Rate-Safe Queue</div>
              <div className="truncate font-mono text-[11px] text-[var(--muted)]">
                {overview.stats.pendingQueueCount} pending · {delayMs}ms gap
              </div>
            </div>
          </div>
          <span className="shrink-0 font-mono text-[11px] text-[var(--teal-text)]">Chats</span>
        </button>

        <div className="flex items-center justify-center py-1 md:px-2 md:py-0" aria-hidden="true">
          <div className="packet-rail-y teal md:hidden" />
          <div className="packet-rail-x teal hidden md:block" />
        </div>

        <button
          type="button"
          onClick={() => onNavigate('automation')}
          className="panel-interactive flex items-center justify-between gap-3 rounded-lg p-3.5 text-left"
        >
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[var(--indigo-border)] bg-[var(--indigo-soft)]">
              <Webhook className="h-4 w-4 text-[var(--indigo-text)]" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-medium text-[var(--fg)]">n8n Webhook</div>
              <div className="truncate text-[11px] text-[var(--muted)]">
                {hasWebhook ? activeInstance!.settings.webhookUrl : 'Not configured yet'}
              </div>
            </div>
          </div>
          <span className="shrink-0 font-mono text-[11px] text-[var(--indigo-text)]">Configure</span>
        </button>
      </div>

      {/* Main 2-column content */}
      <div className="stagger-3 grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Live Activity Feed */}
        <div className="panel flex flex-col overflow-hidden rounded-lg lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3">
            <div className="flex items-center gap-2">
              <h2 className="text-xs font-semibold text-[var(--fg)]">Recent Activity</h2>
              <span className="badge-info inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 font-mono text-[10px]">
                <span className="radar-dot h-1.5 w-1.5 rounded-full bg-[var(--primary-text)]" />
                LIVE
              </span>
            </div>
            <div className="flex items-center gap-1">
              {([
                { id: 'all', label: 'All' },
                { id: 'IN', label: 'Incoming' },
                { id: 'OUT', label: 'Outgoing' },
                { id: 'WH', label: 'Webhooks' },
              ] as const).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition ${
                    filter === tab.id
                      ? 'bg-[var(--primary-soft)] text-[var(--primary-text)]'
                      : 'text-[var(--muted)] hover:text-[var(--fg-secondary)]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="max-h-[320px] flex-1 divide-y divide-[var(--border)] overflow-y-auto">
            {filteredEvents.length === 0 ? (
              filter === 'all' ? (
                <div className="space-y-3 p-4">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--muted)]">
                    Quick Setup Checklist
                  </div>
                  <div className="space-y-2 text-xs">
                    {[
                      {
                        done: liveCount > 0,
                        title: 'Link your WhatsApp number',
                        desc: 'Scan the QR code in Numbers to sync chats.',
                        cta: liveCount > 0 ? 'Linked' : 'Open Numbers',
                        action: () => onNavigate('numbers'),
                      },
                      {
                        done: hasWebhook,
                        title: 'Connect your n8n Webhook URL',
                        desc: 'Paste your webhook URL and choose event triggers.',
                        cta: hasWebhook ? 'Configured' : 'Configure n8n',
                        action: () => onNavigate('automation'),
                      },
                      {
                        done: overview.stats.totalMessagesToday > 0,
                        title: 'Verify live delivery',
                        desc: hasWebhook
                          ? 'Send a test ping or message your linked phone.'
                          : 'Add a webhook URL first, then test end-to-end.',
                        cta: hasWebhook ? 'Test Ping' : 'View API Docs',
                        action: () => (hasWebhook ? onTestPing() : onNavigate('api')),
                      },
                    ].map((step, i) => (
                      <div
                        key={step.title}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
                      >
                        <div className="flex min-w-0 items-start gap-2.5">
                          <span
                            className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-semibold ${
                              step.done ? 'badge-ok' : 'badge-info'
                            }`}
                          >
                            {step.done ? <Check className="h-3 w-3" /> : i + 1}
                          </span>
                          <div className="min-w-0">
                            <div className="font-medium text-[var(--fg)]">{step.title}</div>
                            <div className="text-[11px] text-[var(--muted)]">{step.desc}</div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={step.action}
                          className={`shrink-0 rounded px-2.5 py-1 text-[11px] font-medium ${
                            step.done ? 'badge-ok' : 'btn-secondary'
                          }`}
                        >
                          {step.cta}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center gap-2.5 px-6 py-12 text-center">
                  <p className="text-xs text-[var(--muted)]">No matching events yet.</p>
                  {hasWebhook && activeInstance && (
                    <button
                      type="button"
                      onClick={onTestPing}
                      className="btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium"
                    >
                      <Send className="h-3 w-3" /> Send test webhook
                    </button>
                  )}
                </div>
              )
            ) : (
              filteredEvents.slice(0, 16).map((evt) => {
                const badgeCls =
                  evt.tag === 'WH'
                    ? 'badge-indigo'
                    : evt.tag === 'IN'
                    ? 'badge-teal'
                    : evt.tag === 'OUT'
                    ? 'badge-info'
                    : 'badge-neutral';
                return (
                  <div
                    key={evt.id}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs transition hover:bg-[var(--hover)]"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--muted)]">
                        {new Date(evt.timestamp).toTimeString().slice(0, 8)}
                      </span>
                      <span className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${badgeCls}`}>
                        {evt.tag}
                      </span>
                      <span className="truncate text-[var(--fg-secondary)]">{evt.summary}</span>
                    </div>
                    {evt.meta && (
                      <span className="shrink-0 font-mono text-[11px] text-[var(--muted)]">
                        {evt.meta}
                      </span>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right column: Delay + System Usage + 7d chart */}
        <div className="flex flex-col gap-4 lg:col-span-5">
          {/* Anti-ban Delay quick control */}
          <div className="panel space-y-3 rounded-lg p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-xs font-semibold text-[var(--fg)]">Send Delay</h2>
                <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                  Minimum gap between outgoing messages to protect your number.
                </p>
              </div>
              <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-[var(--primary-text)]">
                {(delayMs / 1000).toFixed(2)}s
              </span>
            </div>
            <input
              type="range"
              min={500}
              max={10000}
              step={250}
              disabled={!activeInstance}
              value={delayMs}
              onChange={(e) => onDelayChange(Number(e.target.value))}
              onMouseUp={(e) => onDelayCommit(Number((e.target as HTMLInputElement).value))}
              onTouchEnd={(e) => onDelayCommit(Number((e.target as HTMLInputElement).value))}
              onKeyUp={(e) => onDelayCommit(Number((e.target as HTMLInputElement).value))}
              className="matte-range w-full disabled:opacity-40"
            />
            <div className="flex justify-between font-mono text-[10px] text-[var(--muted)]">
              <span>0.5s</span>
              <span>{activeInstance ? `${activeInstance.name} (#${activeInstance.id})` : 'No active number'}</span>
              <span>10s</span>
            </div>
            {/* Live rhythm equalizer synced to Send Delay */}
            <div
              className="flex h-6 items-end gap-1 pt-1"
              aria-hidden="true"
              style={{ ['--rhythm-sec' as string]: `${Math.max(0.6, delayMs / 1800).toFixed(2)}s` }}
            >
              {Array.from({ length: 16 }, (_, i) => (
                <div
                  key={i}
                  className="rhythm-bar flex-1 rounded-t-[2px]"
                  style={{
                    height: i % 4 === 0 ? '100%' : i % 2 === 0 ? '62%' : '38%',
                    background: i % 4 === 0 ? 'var(--primary-text)' : i % 2 === 0 ? 'var(--teal)' : 'var(--border-strong)',
                    animationDelay: `${(i * 0.1).toFixed(2)}s`,
                  }}
                />
              ))}
            </div>
          </div>

          {/* Runtime & 7-day chart */}
          <div className="panel space-y-4 rounded-lg p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-[var(--fg)]">System Usage</h2>
              <span className="font-mono text-[11px] tabular-nums text-[var(--muted)]">
                up {formatUptime(overview.uptimeSec)} · {overview.storageMode}
              </span>
            </div>

            <div className="space-y-3">
              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[var(--muted)]">Server Memory</span>
                  <span className="font-mono tabular-nums text-[var(--fg-secondary)]">
                    {overview.memoryMb.rss} / 512 MB
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-[var(--elevated)]">
                  <div
                    className="h-full rounded-full bg-[var(--primary)] transition-[width] duration-500 ease-out"
                    style={{ width: `${Math.min(100, Math.max(2, (overview.memoryMb.rss / 512) * 100))}%` }}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[var(--muted)]">
                    {overview.storageMode === 'supabase' ? 'Database (Supabase)' : 'Local Store'}
                  </span>
                  <span className="font-mono tabular-nums text-[var(--fg-secondary)]">
                    {overview.stats.dbApproxMb} / 500 MB
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-[var(--elevated)]">
                  <div
                    className="h-full rounded-full bg-[var(--teal)] transition-[width] duration-500 ease-out"
                    style={{
                      width: `${Math.min(100, Math.max(2, (overview.stats.dbApproxMb / 500) * 100))}%`,
                    }}
                  />
                </div>
              </div>
            </div>

            <div className="space-y-2 border-t border-[var(--border)] pt-3">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[var(--muted)]">Last 7 Days</span>
                <div className="flex items-center gap-3 text-[10px] text-[var(--muted)]">
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-2 w-2 rounded-[2px] bg-[var(--primary)]" /> Out
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-2 w-2 rounded-[2px] bg-[var(--teal)]" /> In
                  </span>
                </div>
              </div>
              {hasTraffic7d ? (
                <div className="flex h-20 items-end gap-2 pt-1">
                  {overview.stats.traffic7d.map((d) => (
                    <div key={d.day} className="flex h-full flex-1 flex-col items-center justify-end gap-1.5">
                      <div className="flex w-full flex-1 items-end justify-center gap-1">
                        <div
                          className="bar-grow w-2.5 rounded-t-[2px] bg-[var(--primary)]"
                          title={`Out: ${d.out}`}
                          style={{ height: `${Math.max(5, (d.out / maxBar) * 100)}%` }}
                        />
                        <div
                          className="bar-grow w-2.5 rounded-t-[2px] bg-[var(--teal)]"
                          title={`In: ${d.inc}`}
                          style={{ height: `${Math.max(5, (d.inc / maxBar) * 100)}%` }}
                        />
                      </div>
                      <span className="font-mono text-[10px] text-[var(--muted)]">{d.day.slice(0, 1)}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="flex h-20 items-center justify-center rounded-md border border-dashed border-[var(--border-strong)] bg-[var(--bg)] text-[11px] text-[var(--muted)]">
                  Traffic chart fills after your first message
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Connected Numbers Summary Table */}
      <div className="stagger-4 panel overflow-hidden rounded-lg">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
          <h2 className="text-xs font-semibold text-[var(--fg)]">
            Numbers ({overview.instances.length})
          </h2>
          <button
            type="button"
            onClick={() => onNavigate('numbers')}
            className="text-xs text-[var(--muted)] transition hover:text-[var(--fg)]"
          >
            View all →
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[580px] text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border)] text-[11px] font-medium text-[var(--muted)]">
                <th className="px-4 py-2.5 font-medium">Name</th>
                <th className="px-4 py-2.5 font-medium">Phone</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Webhook</th>
                <th className="px-4 py-2.5 font-medium">Delay</th>
                <th className="px-4 py-2.5 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {overview.instances.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-[var(--muted)]">
                    No numbers added yet. Click{' '}
                    <button type="button" onClick={onOpenAdd} className="text-[var(--fg)] underline">
                      Add Number
                    </button>{' '}
                    to pair your WhatsApp account.
                  </td>
                </tr>
              ) : (
                overview.instances.map((inst) => {
                  const st = statusMeta(inst.state);
                  return (
                    <tr key={inst.id} className="transition hover:bg-[var(--hover)]">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-[var(--fg)]">{inst.name}</div>
                        <div className="font-mono text-[11px] text-[var(--muted)]">#{inst.id}</div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-[var(--fg-secondary)]">
                        {inst.phoneNumber || '—'}
                      </td>
                      <td className="px-4 py-2.5">
                        <span className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-[11px] font-medium ${st.badge}`}>
                          <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
                          {st.label}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-[11px] text-[var(--muted)]">
                        {inst.settings.webhookUrl ? 'Configured' : 'Not set'}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums text-[var(--fg-secondary)]">
                        {inst.settings.delaySendMessagesMilliseconds}ms
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              onSelectInstance(inst.id);
                              onNavigate('chats');
                            }}
                            className="btn-ghost rounded px-2 py-1 text-[11px]"
                          >
                            Chats
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onSelectInstance(inst.id);
                              onNavigate('automation');
                            }}
                            className="btn-secondary rounded px-2 py-1 text-[11px]"
                          >
                            n8n
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
