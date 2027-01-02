import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowRight,
  CalendarClock,
  Check,
  Clock,
  Copy,
  Filter,
  MessageSquare,
  Plus,
  Send,
  Smartphone,
  Webhook,
} from 'lucide-react';
import {
  AnimatedNumber,
  HourlyHeatmap,
  LatencySparkline,
  SpotlightCard,
  TrafficSplineChart,
} from '../components/MotionPrimitives';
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
  onOpenHealth: () => void;
  onDelayChange: (ms: number) => void;
  onDelayCommit: (ms: number) => void;
}

function statusMeta(state: WaInstance['state']): { label: string; dot: string; badge: string } {
  if (state === 'authorized') return { label: 'Connected', dot: 'bg-[var(--ok-dot)]', badge: 'badge-ok' };
  if (state === 'starting') return { label: 'Connecting', dot: 'bg-[var(--info-dot)]', badge: 'badge-info' };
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
  onOpenHealth,
  onDelayChange,
  onDelayCommit,
}: HomeViewProps) {
  const [filter, setFilter] = useState<'all' | 'IN' | 'OUT' | 'WH'>('all');
  const liveCount = overview.instances.filter((i) => i.state === 'authorized').length;
  const delayMs = activeInstance?.settings.delaySendMessagesMilliseconds ?? 3000;
  const filteredEvents = filter === 'all' ? liveEvents : liveEvents.filter((e) => e.tag === filter);
  const hasTraffic7d = overview.stats.traffic7d.some((d) => d.out > 0 || d.inc > 0);
  const hasWebhook = Boolean(activeInstance?.settings.webhookUrl);
  const autoMode = activeInstance?.settings.automationMode || 'all';
  const allowCount = activeInstance?.settings.automationAllowlist?.length || 0;
  const blockCount = activeInstance?.settings.automationBlocklist?.length || 0;
  const filterLabel =
    autoMode === 'allowlist'
      ? `Only Selected (${allowCount})`
      : autoMode === 'blocklist'
      ? `Block Selected (${blockCount})`
      : 'All Chats';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--fg)]">Overview</h1>
          <p className="text-xs text-[var(--muted)]">
            {liveCount > 0
              ? `Gateway live on ${overview.storageMode} storage · Filter: ${filterLabel}.`
              : 'Link a WhatsApp number to start syncing chats and n8n webhooks.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onCopyN8n}
            className="btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
          >
            <Copy className="h-3.5 w-3.5 text-[var(--muted)]" />
            <span>Copy n8n Node</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('chats')}
            className="btn-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            <span>Open Chats</span>
          </button>
        </div>
      </div>

      {/* Bento Spotlight KPI Row with Live Counting Springs */}
      <div className="stagger-1 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <SpotlightCard className="rounded-xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs text-[var(--muted)]">Connected</span>
            <Smartphone className="h-3.5 w-3.5 text-[var(--muted)]" />
          </div>
          <div className="mt-2.5 flex items-baseline gap-1.5">
            <AnimatedNumber
              value={liveCount}
              className="text-2xl font-semibold tabular-nums tracking-tight text-[var(--fg)]"
            />
            <span className="text-xs text-[var(--muted)]">/ {overview.instances.length}</span>
          </div>
          <div className="mt-2 flex items-center gap-1.5 text-xs text-[var(--muted)]">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                liveCount > 0 ? 'radar-dot bg-[var(--ok-dot)]' : 'bg-[var(--warn-dot)]'
              }`}
            />
            <span>{liveCount > 0 ? 'Online' : 'Scan QR'}</span>
          </div>
        </SpotlightCard>

        <SpotlightCard className="rounded-xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs text-[var(--muted)]">Messages Today</span>
            <MessageSquare className="h-3.5 w-3.5 text-[var(--muted)]" />
          </div>
          <div className="mt-2.5">
            <AnimatedNumber
              value={overview.stats.totalMessagesToday}
              className="text-2xl font-semibold tabular-nums tracking-tight text-[var(--fg)]"
            />
          </div>
          <div className="mt-2 font-mono text-[11px] tabular-nums text-[var(--muted)]">
            <span className="text-[var(--accent-text)]">{overview.stats.incomingToday} in</span> ·{' '}
            <span>{overview.stats.outgoingToday} out</span>
          </div>
        </SpotlightCard>

        <SpotlightCard className="rounded-xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs text-[var(--muted)]">Webhook Rate</span>
            <Webhook className="h-3.5 w-3.5 text-[var(--muted)]" />
          </div>
          <div className="mt-2.5 flex items-baseline gap-0.5">
            <AnimatedNumber
              value={overview.stats.webhookSuccessRate}
              decimals={overview.stats.webhookSuccessRate % 1 !== 0 ? 1 : 0}
              className="text-2xl font-semibold tabular-nums tracking-tight text-[var(--fg)]"
            />
            <span className="text-xs text-[var(--muted)]">%</span>
          </div>
          <div className="mt-2 font-mono text-[11px] tabular-nums text-[var(--muted)]">
            {overview.stats.avgWebhookLatencyMs || 0} ms avg
          </div>
        </SpotlightCard>

        <SpotlightCard className="rounded-xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs text-[var(--muted)]">Outgoing Queue</span>
            <Clock className="h-3.5 w-3.5 text-[var(--muted)]" />
          </div>
          <div className="mt-2.5">
            <AnimatedNumber
              value={overview.stats.pendingQueueCount}
              className="text-2xl font-semibold tabular-nums tracking-tight text-[var(--fg)]"
            />
          </div>
          <div className="mt-2 font-mono text-[11px] tabular-nums text-[var(--muted)]">
            {(delayMs / 1000).toFixed(1)}s spacing
          </div>
        </SpotlightCard>
      </div>

      {/* Live Quick-Nav Strip */}
      <div className="stagger-2 grid grid-cols-1 gap-3 md:grid-cols-3">
        <button
          type="button"
          onClick={() => onNavigate('scheduler')}
          className="panel-interactive specular-card flex items-center justify-between gap-3 rounded-xl p-4 text-left"
        >
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent-text)]">
              <CalendarClock className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-medium text-[var(--fg)]">Scheduler &amp; AI Digest</div>
              <div className="truncate text-xs text-[var(--accent-text)]">
                {overview.schedulerCount || 0} active jobs
              </div>
            </div>
          </div>
          <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('automation')}
          className="panel-interactive specular-card flex items-center justify-between gap-3 rounded-xl p-4 text-left"
        >
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/[0.05] text-[var(--fg-secondary)]">
              <Filter className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-medium text-[var(--fg)]">Chat Filter</div>
              <div className="truncate text-xs text-[var(--muted)]">{filterLabel}</div>
            </div>
          </div>
          <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('automation')}
          className="panel-interactive specular-card flex items-center justify-between gap-3 rounded-xl p-4 text-left"
        >
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/[0.05] text-[var(--fg-secondary)]">
              <Webhook className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-medium text-[var(--fg)]">n8n Webhook</div>
              <div className="truncate font-mono text-[11px] text-[var(--muted)]">
                {hasWebhook ? 'Configured · Active' : 'Not configured yet'}
              </div>
            </div>
          </div>
          <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
        </button>
      </div>

      {/* Bento Interactive Charts Row */}
      <div className="stagger-2 grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="panel specular-card relative space-y-3 rounded-xl p-4 lg:col-span-7">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[var(--fg)]">7-Day Traffic</h2>
            <div className="flex items-center gap-3 font-mono text-[10px] text-[var(--muted)]">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[var(--accent)]" /> Incoming
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-zinc-400" /> Outgoing
              </span>
            </div>
          </div>
          {hasTraffic7d ? (
            <TrafficSplineChart data={overview.stats.traffic7d} />
          ) : (
            <div className="surface-inset flex h-[156px] items-center justify-center rounded-lg text-xs text-[var(--muted)]">
              Spline chart fills after your first message
            </div>
          )}
        </div>

        <div className="panel specular-card relative flex flex-col justify-between gap-3 rounded-xl p-4 lg:col-span-5">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-[var(--fg)]">Webhook Latency</h2>
              <span className="font-mono text-[11px] text-[var(--accent-text)]">
                {overview.stats.avgWebhookLatencyMs || 0} ms avg
              </span>
            </div>
            <div className="surface-inset rounded-lg p-2">
              <LatencySparkline series={overview.stats.latencySeries || []} />
            </div>
          </div>

          <div className="border-t border-[var(--border)] pt-3">
            <HourlyHeatmap hours={overview.stats.hourlyHeatmap || []} />
          </div>
        </div>
      </div>

      {/* Main 2-column content: Live Activity + Delay & System */}
      <div className="stagger-3 grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="panel flex flex-col overflow-hidden rounded-xl lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3">
            <div className="flex items-center gap-2">
              <h2 className="text-xs font-semibold text-[var(--fg)]">Live Activity</h2>
              <span className="badge-ok inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-mono text-[10px]">
                <span className="radar-dot h-1.5 w-1.5 rounded-full bg-[var(--ok-dot)]" />
                LIVE
              </span>
            </div>
            <div className="surface-inset flex items-center gap-0.5 rounded-lg p-0.5">
              {([
                { id: 'all', label: 'All' },
                { id: 'IN', label: 'In' },
                { id: 'OUT', label: 'Out' },
                { id: 'WH', label: 'Webhooks' },
              ] as const).map((tab) => {
                const active = filter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilter(tab.id)}
                    className={`relative rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                      active ? 'text-[var(--fg)]' : 'text-[var(--muted)] hover:text-[var(--fg-secondary)]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="activity-filter-pill"
                        transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                        className="absolute inset-0 rounded-md bg-white/[0.09]"
                      />
                    )}
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="max-h-[340px] flex-1 divide-y divide-[var(--border)] overflow-y-auto">
            {filteredEvents.length === 0 ? (
              filter === 'all' ? (
                <div className="space-y-3 p-4">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--muted)]">
                    Quick Setup
                  </div>
                  <div className="space-y-2 text-xs">
                    {[
                      {
                        done: liveCount > 0,
                        title: 'Link your WhatsApp number',
                        desc: 'Scan QR in Numbers to sync chats.',
                        cta: liveCount > 0 ? 'Linked' : 'Open Numbers',
                        action: () => onNavigate('numbers'),
                      },
                      {
                        done: hasWebhook,
                        title: 'Connect n8n Webhook URL',
                        desc: 'Paste your webhook URL and choose chat filters.',
                        cta: hasWebhook ? 'Configured' : 'Configure',
                        action: () => onNavigate('automation'),
                      },
                      {
                        done: overview.stats.totalMessagesToday > 0,
                        title: 'Verify live delivery',
                        desc: hasWebhook ? 'Send a test ping or message your phone.' : 'Add a webhook first.',
                        cta: hasWebhook ? 'Test Ping' : 'API Docs',
                        action: () => (hasWebhook ? onTestPing() : onNavigate('api')),
                      },
                    ].map((step, i) => (
                      <div
                        key={step.title}
                        className="surface-inset flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2.5"
                      >
                        <div className="flex min-w-0 items-start gap-2.5">
                          <span
                            className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-semibold ${
                              step.done ? 'badge-ok' : 'badge-neutral'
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
                          className={`shrink-0 rounded-md px-2.5 py-1 text-[11px] font-medium ${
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
                      className="btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
                    >
                      <Send className="h-3 w-3" /> Send test webhook
                    </button>
                  )}
                </div>
              )
            ) : (
              <AnimatePresence initial={false}>
                {filteredEvents.slice(0, 16).map((evt) => {
                  const badgeCls =
                    evt.tag === 'IN' ? 'badge-ok' : evt.tag === 'WH' ? 'badge-info' : 'badge-neutral';
                  return (
                    <motion.div
                      key={evt.id}
                      initial={{ opacity: 0, y: -8, backgroundColor: 'rgba(16, 185, 129, 0.14)' }}
                      animate={{ opacity: 1, y: 0, backgroundColor: 'rgba(16, 185, 129, 0)' }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
                      className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-[var(--hover)]"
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
                        <span className="hidden shrink-0 font-mono text-[11px] text-[var(--muted)] sm:inline">
                          {evt.meta}
                        </span>
                      )}
                    </motion.div>
                  );
                })}
              </AnimatePresence>
            )}
          </div>
        </div>

        {/* Right column: Delay + System */}
        <div className="flex flex-col gap-4 lg:col-span-5">
          <div className="panel specular-card relative space-y-3 rounded-xl p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-xs font-semibold text-[var(--fg)]">Anti-Ban Send Delay</h2>
                <p className="mt-0.5 text-xs text-[var(--muted)]">Gap between outgoing replies.</p>
              </div>
              <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-[var(--accent-text)]">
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
              <span>10s</span>
            </div>
          </div>

          <div className="panel specular-card relative space-y-4 rounded-xl p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-[var(--fg)]">System</h2>
              <span className="font-mono text-[11px] tabular-nums text-[var(--muted)]">
                up {formatUptime(overview.uptimeSec)} · {overview.storageMode}
              </span>
            </div>

            <div className="space-y-3">
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-[var(--muted)]">Memory</span>
                  <span className="font-mono tabular-nums text-[var(--fg-secondary)]">
                    {overview.memoryMb.rss} / 512 MB
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
                  <div
                    className="h-full rounded-full bg-zinc-300 transition-[width] duration-500 ease-out"
                    style={{ width: `${Math.min(100, Math.max(2, (overview.memoryMb.rss / 512) * 100))}%` }}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-[var(--muted)]">
                    {overview.storageMode === 'local' ? 'Local Store' : 'Database'}
                  </span>
                  <span className="font-mono tabular-nums text-[var(--fg-secondary)]">
                    {overview.stats.dbApproxMb} / 500 MB
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
                  <div
                    className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-500 ease-out"
                    style={{ width: `${Math.min(100, Math.max(2, (overview.stats.dbApproxMb / 500) * 100))}%` }}
                  />
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onOpenHealth}
              className="btn-secondary flex w-full items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-medium"
            >
              Open Health &amp; DB Cleanup →
            </button>
          </div>
        </div>
      </div>

      {/* Connected Numbers */}
      {overview.instances.length > 1 ? (
        <div className="panel overflow-hidden rounded-xl">
          <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
            <h2 className="text-xs font-semibold text-[var(--fg)]">
              Numbers ({overview.instances.length})
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('numbers')}
              className="text-xs text-[var(--muted)] transition hover:text-[var(--fg)]"
            >
              Manage →
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[540px] text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border)] text-[11px] text-[var(--muted)]">
                  <th className="px-4 py-2.5 font-medium">Name</th>
                  <th className="px-4 py-2.5 font-medium">Phone</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium">Delay</th>
                  <th className="px-4 py-2.5 text-right font-medium">Open</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {overview.instances.map((inst) => {
                  const st = statusMeta(inst.state);
                  return (
                    <tr key={inst.id} className="transition hover:bg-[var(--hover)]">
                      <td className="px-4 py-2.5 font-medium text-[var(--fg)]">
                        {inst.name}{' '}
                        <span className="font-mono text-[11px] font-normal text-[var(--muted)]">
                          #{inst.id}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-[var(--fg-secondary)]">
                        {inst.phoneNumber || '—'}
                      </td>
                      <td className="px-4 py-2.5">
                        <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${st.badge}`}>
                          <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
                          {st.label}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums text-[var(--fg-secondary)]">
                        {inst.settings.delaySendMessagesMilliseconds}ms
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            onSelectInstance(inst.id);
                            onNavigate('chats');
                          }}
                          className="btn-ghost rounded-md px-2 py-1 text-xs"
                        >
                          Chats →
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : overview.instances.length === 0 ? (
        <div className="panel flex flex-wrap items-center justify-between gap-3 rounded-xl px-5 py-4">
          <div className="text-xs text-[var(--muted)]">
            No WhatsApp numbers linked yet. Create one to get started.
          </div>
          <button
            type="button"
            onClick={onOpenAdd}
            className="btn-primary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs"
          >
            <Plus className="h-3.5 w-3.5" /> Add Number
          </button>
        </div>
      ) : null}
    </div>
  );
}
