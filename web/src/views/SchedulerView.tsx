import { FormEvent, useCallback, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Activity,
  CalendarClock,
  Check,
  Database,
  MessageSquareText,
  Play,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api } from '../api';
import { LatencySparkline } from '../components/MotionPrimitives';
import type { OverviewResponse, QuickReplyTemplate, ScheduledJob, WaInstance } from '../types';

type TabId = 'jobs' | 'templates' | 'health';

export function SchedulerView({
  instances,
  activeInstance,
  overview,
  initialTab = 'jobs',
  onTabChange,
  onSelectInstance,
  onRefresh,
  onNotify,
}: {
  instances: WaInstance[];
  activeInstance: WaInstance | null;
  overview: OverviewResponse;
  initialTab?: TabId;
  onTabChange?: (tab: TabId) => void;
  onSelectInstance: (id: number) => void;
  onRefresh: () => void;
  onNotify: (msg: string) => void;
}) {
  const [tab, setTabState] = useState<TabId>(initialTab);
  const setTab = (next: TabId) => {
    setTabState(next);
    onTabChange?.(next);
  };
  useEffect(() => {
    setTabState(initialTab);
  }, [initialTab]);
  const [jobs, setJobs] = useState<ScheduledJob[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(false);
  const [runningId, setRunningId] = useState<number | null>(null);

  // Create job form
  const [jobKind, setJobKind] = useState<'ai_digest' | 'message'>('ai_digest');
  const [title, setTitle] = useState('Daily AI News Digest');
  const [chatId, setChatId] = useState('');
  const [scheduleType, setScheduleType] = useState<'daily' | 'once'>('daily');
  const [timeA, setTimeA] = useState('07:30');
  const [timeB, setTimeB] = useState('19:30');
  const [runAt, setRunAt] = useState('');
  const [digestLang, setDigestLang] = useState<'english' | 'tenglish'>('english');
  const [msgText, setMsgText] = useState('');

  // Quick reply templates
  const [templates, setTemplates] = useState<QuickReplyTemplate[]>(
    activeInstance?.settings.quickReplies || []
  );
  const [newShortcut, setNewShortcut] = useState('');
  const [newReplyText, setNewReplyText] = useState('');
  const [savingTpl, setSavingTpl] = useState(false);

  // DB purge
  const [purgeDays, setPurgeDays] = useState(3);
  const [purging, setPurging] = useState(false);

  const loadJobs = useCallback(async () => {
    setLoadingJobs(true);
    try {
      const list = await api.listScheduledJobs(activeInstance?.id);
      setJobs(list);
    } catch {
      // ignore
    } finally {
      setLoadingJobs(false);
    }
  }, [activeInstance?.id]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  useEffect(() => {
    setTemplates(activeInstance?.settings.quickReplies || []);
  }, [activeInstance?.id, activeInstance?.settings.quickReplies]);

  const handleCreateJob = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeInstance) return;
    if (!chatId.trim()) {
      onNotify('Enter a target WhatsApp number (e.g. 919876543210)');
      return;
    }
    if (scheduleType === 'once' && !runAt) {
      onNotify('Pick a Run Date & Time for one-time jobs');
      return;
    }
    if (jobKind === 'message' && !msgText.trim()) {
      onNotify('Enter message text to schedule');
      return;
    }
    try {
      const cronTimes = [timeA, timeB].filter((t) => /^\d{2}:\d{2}$/.test(t));
      await api.createScheduledJob({
        instanceId: activeInstance.id,
        jobKind,
        title: title.trim() || (jobKind === 'ai_digest' ? 'Daily AI News Digest' : 'Scheduled Message'),
        chatId: chatId.trim(),
        scheduleType,
        runAt: scheduleType === 'once' && runAt ? new Date(runAt).toISOString() : null,
        cronTimes: scheduleType === 'daily' ? cronTimes : [],
        timezone: 'Asia/Kolkata',
        enabled: true,
        payload:
          jobKind === 'ai_digest'
            ? { language: digestLang, maxItems: 12 }
            : { message: msgText.trim() },
      });
      setMsgText('');
      onNotify('Scheduled job created');
      await loadJobs();
      onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed creating job');
    }
  };

  const handleRunNow = async (id: number) => {
    setRunningId(id);
    try {
      const res = await api.runScheduledJob(id);
      onNotify(`Queued ${res.sentParts} message${res.sentParts > 1 ? 's' : ''}`);
      await loadJobs();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Run failed');
    } finally {
      setRunningId(null);
    }
  };

  const handleToggleJob = async (job: ScheduledJob) => {
    try {
      await api.updateScheduledJob(job.id, { enabled: !job.enabled });
      await loadJobs();
      onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Update failed');
    }
  };

  const handleDeleteJob = async (id: number) => {
    try {
      await api.deleteScheduledJob(id);
      onNotify('Deleted scheduled job');
      await loadJobs();
      onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const saveTemplates = async (next: QuickReplyTemplate[]) => {
    if (!activeInstance) return;
    setSavingTpl(true);
    try {
      await api.updateSettings(activeInstance.id, { quickReplies: next });
      setTemplates(next);
      onNotify('Saved quick reply templates');
      onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed saving templates');
    } finally {
      setSavingTpl(false);
    }
  };

  const handleAddTemplate = (e: FormEvent) => {
    e.preventDefault();
    const raw = newShortcut.trim().toLowerCase().replace(/\s+/g, '');
    const sc = raw ? (raw.startsWith('/') ? raw : `/${raw}`) : '';
    const txt = newReplyText.trim();
    if (!sc || !txt) return;
    const next = [...templates.filter((t) => t.shortcut !== sc), { id: `qr_${Date.now()}`, shortcut: sc, text: txt }];
    setNewShortcut('');
    setNewReplyText('');
    void saveTemplates(next);
  };

  const handlePurge = async () => {
    setPurging(true);
    try {
      const res = await api.purgeOldLogs(purgeDays);
      onNotify(`Cleaned ${res.notifications} notifications & ${res.deliveries} webhook logs`);
      onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Purge failed');
    } finally {
      setPurging(false);
    }
  };

  const ramPct = Math.min(100, Math.max(2, (overview.memoryMb.rss / 512) * 100));
  const counts = overview.stats.tableCounts || {
    messages: 0,
    contacts: 0,
    notifications: 0,
    deliveries: 0,
    media: 0,
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--fg)]">Scheduler &amp; Health</h1>
          <p className="text-xs text-[var(--muted)]">
            Built-in AI news digest, scheduled messages, quick replies, and DB maintenance.
          </p>
        </div>
        {instances.length > 1 && activeInstance && (
          <select
            value={activeInstance.id}
            onChange={(e) => onSelectInstance(Number(e.target.value))}
            className="input-field rounded-lg px-2.5 py-1.5 font-mono text-xs"
          >
            {instances.map((i) => (
              <option key={i.id} value={i.id} className="bg-[#101014]">
                {i.name} (#{i.id})
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Sliding layoutId Tab Bar */}
      <div className="surface-inset no-scrollbar flex w-full gap-1 overflow-x-auto rounded-xl p-1 sm:inline-flex sm:w-auto">
        {([
          { id: 'jobs', label: 'AI Digest & Jobs', Icon: CalendarClock },
          { id: 'templates', label: 'Quick Replies', Icon: MessageSquareText },
          { id: 'health', label: 'Health & DB', Icon: Activity },
        ] as const).map(({ id, label, Icon }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition sm:px-3.5 ${
                active ? 'text-[var(--fg)]' : 'text-[var(--muted)] hover:text-[var(--fg-secondary)]'
              }`}
            >
              {active && (
                <motion.span
                  layoutId="scheduler-tab-pill"
                  transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                  className="absolute inset-0 rounded-lg border border-[var(--border-strong)] bg-[var(--elevated)]"
                />
              )}
              <Icon className={`relative z-10 h-3.5 w-3.5 ${active ? 'text-[var(--accent-text)]' : ''}`} />
              <span className="relative z-10">{label}</span>
            </button>
          );
        })}
      </div>

      {tab === 'jobs' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Create Form */}
          <form onSubmit={handleCreateJob} className="panel specular-card relative space-y-4 rounded-xl p-5 lg:col-span-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[var(--fg)]">New Scheduled Job</h2>
              <span className={`rounded-full px-2 py-0.5 font-mono text-[10px] ${overview.geminiConfigured ? 'badge-ok' : 'badge-neutral'}`}>
                {overview.geminiConfigured ? 'Gemini AI On' : 'Headlines mode'}
              </span>
            </div>

            {!overview.geminiConfigured && (
              <div className="surface-inset rounded-lg px-3 py-2 text-[11px] text-[var(--muted)]">
                Optional: set <code className="text-[var(--fg-secondary)]">GEMINI_API_KEY</code> in Render for AI summaries. Without it, clean RSS headlines + short links still send!
              </div>
            )}

            <div className="surface-inset grid grid-cols-2 gap-1 rounded-lg p-1 text-xs">
              <button
                type="button"
                onClick={() => {
                  setJobKind('ai_digest');
                  setTitle('Daily AI News Digest');
                  setScheduleType('daily');
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 font-medium transition ${
                  jobKind === 'ai_digest'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" /> AI Digest
              </button>
              <button
                type="button"
                onClick={() => {
                  setJobKind('message');
                  setTitle('Scheduled Send');
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 font-medium transition ${
                  jobKind === 'message'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                <CalendarClock className="h-3.5 w-3.5" /> Message
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block text-[var(--muted)]">Job Title</label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="input-field w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>

              <div>
                <label className="mb-1 block text-[var(--muted)]">Send To (Target Phone / Group)</label>
                <input
                  value={chatId}
                  onChange={(e) => setChatId(e.target.value)}
                  placeholder="919876543210"
                  className="input-field w-full rounded-lg px-3 py-2 font-mono text-xs"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setScheduleType('daily')}
                  className={`rounded-lg py-1.5 text-xs font-medium ${
                    scheduleType === 'daily' ? 'badge-ok' : 'btn-secondary'
                  }`}
                >
                  Daily (IST)
                </button>
                <button
                  type="button"
                  onClick={() => setScheduleType('once')}
                  className={`rounded-lg py-1.5 text-xs font-medium ${
                    scheduleType === 'once' ? 'badge-ok' : 'btn-secondary'
                  }`}
                >
                  One-time
                </button>
              </div>

              {scheduleType === 'daily' ? (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">Morning (IST)</label>
                    <input
                      type="time"
                      value={timeA}
                      onChange={(e) => setTimeA(e.target.value)}
                      className="input-field w-full rounded-lg px-3 py-2 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">Evening (IST)</label>
                    <input
                      type="time"
                      value={timeB}
                      onChange={(e) => setTimeB(e.target.value)}
                      className="input-field w-full rounded-lg px-3 py-2 font-mono text-xs"
                    />
                  </div>
                </div>
              ) : (
                <div>
                  <label className="mb-1 block text-[var(--muted)]">Run Date &amp; Time</label>
                  <input
                    type="datetime-local"
                    value={runAt}
                    onChange={(e) => setRunAt(e.target.value)}
                    className="input-field w-full rounded-lg px-3 py-2 font-mono text-xs"
                  />
                </div>
              )}

              {jobKind === 'ai_digest' ? (
                <div>
                  <label className="mb-1 block text-[var(--muted)]">Digest Language</label>
                  <select
                    value={digestLang}
                    onChange={(e) => setDigestLang(e.target.value as 'english' | 'tenglish')}
                    className="input-field w-full rounded-lg px-3 py-2 text-xs"
                  >
                    <option value="english" className="bg-[#101014]">Clean English</option>
                    <option value="tenglish" className="bg-[#101014]">Tenglish (English letters)</option>
                  </select>
                </div>
              ) : (
                <div>
                  <label className="mb-1 block text-[var(--muted)]">Message Text</label>
                  <textarea
                    rows={3}
                    value={msgText}
                    onChange={(e) => setMsgText(e.target.value)}
                    placeholder="Write the message to send via anti-ban queue..."
                    className="input-field w-full rounded-lg px-3 py-2 text-xs"
                  />
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={!activeInstance}
              className="btn-primary inline-flex w-full items-center justify-center gap-1.5 rounded-lg py-2 text-xs"
            >
              <Plus className="h-3.5 w-3.5" /> Add Scheduled Job
            </button>
          </form>

          {/* Active Jobs List */}
          <div className="panel flex flex-col overflow-hidden rounded-xl lg:col-span-7">
            <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
              <h2 className="text-sm font-semibold text-[var(--fg)]">Active Schedules ({jobs.length})</h2>
              <span className="font-mono text-[11px] text-[var(--muted)]">Asia/Kolkata</span>
            </div>
            <div className="flex-1 space-y-2.5 p-4">
              {loadingJobs ? (
                <div className="skeleton h-20" />
              ) : jobs.length === 0 ? (
                <div className="surface-inset flex h-44 flex-col items-center justify-center gap-2 rounded-xl px-6 text-center text-xs text-[var(--muted)]">
                  <Sparkles className="h-5 w-5 text-[var(--accent-text)] opacity-70" />
                  <span>No scheduled jobs yet. Add a 7:30 AM &amp; 7:30 PM AI News Digest on the left!</span>
                </div>
              ) : (
                jobs.map((job) => (
                  <div
                    key={job.id}
                    className="surface-inset flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 text-xs"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[var(--fg)]">{job.title}</span>
                        <span className={`rounded-full px-2 py-0.5 font-mono text-[10px] ${job.jobKind === 'ai_digest' ? 'badge-ok' : 'badge-neutral'}`}>
                          {job.jobKind === 'ai_digest' ? 'AI Digest' : 'Message'}
                        </span>
                        <span className={`rounded-full px-2 py-0.5 font-mono text-[10px] ${job.enabled ? 'badge-ok' : 'badge-neutral'}`}>
                          {job.enabled ? 'ON' : 'PAUSED'}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-[var(--muted)]">
                        → {job.chatId} ·{' '}
                        {job.scheduleType === 'daily'
                          ? `Daily ${job.cronTimes.join(' & ')} IST`
                          : `Once ${new Date(job.nextRunAt).toLocaleString()}`}
                      </div>
                      <div className="font-mono text-[10px] text-[var(--muted)]">
                        Next: {new Date(job.nextRunAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}
                        {job.lastStatus ? ` · Last: ${job.lastStatus}` : ''}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={runningId === job.id}
                        onClick={() => void handleRunNow(job.id)}
                        className="btn-secondary inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium"
                      >
                        <Play className="h-3 w-3 text-[var(--accent-text)]" />
                        {runningId === job.id ? 'Running...' : 'Run Now'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggleJob(job)}
                        className="btn-ghost rounded-lg px-2 py-1.5 text-[11px]"
                      >
                        {job.enabled ? 'Pause' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteJob(job.id)}
                        aria-label="Delete job"
                        className="btn-ghost rounded-lg p-1.5 hover:text-[var(--err-fg)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'templates' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <form onSubmit={handleAddTemplate} className="panel space-y-3 rounded-xl p-5 lg:col-span-5">
            <h2 className="text-sm font-semibold text-[var(--fg)]">Add Quick Reply Shortcut</h2>
            <p className="text-xs text-[var(--muted)]">
              Type <code className="text-[var(--accent-text)]">/</code> inside the Chats composer to insert saved replies instantly.
            </p>
            <div className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block text-[var(--muted)]">Shortcut</label>
                <input
                  value={newShortcut}
                  onChange={(e) => setNewShortcut(e.target.value)}
                  placeholder="/address"
                  className="input-field w-full rounded-lg px-3 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">Reply Text</label>
                <textarea
                  rows={3}
                  value={newReplyText}
                  onChange={(e) => setNewReplyText(e.target.value)}
                  placeholder="Full reply inserted when you pick this shortcut..."
                  className="input-field w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={savingTpl || !activeInstance}
              className="btn-primary inline-flex w-full items-center justify-center gap-1.5 rounded-lg py-2 text-xs"
            >
              <Check className="h-3.5 w-3.5" /> Save Shortcut
            </button>
          </form>

          <div className="panel space-y-2.5 rounded-xl p-5 lg:col-span-7">
            <h2 className="text-sm font-semibold text-[var(--fg)]">Saved Shortcuts ({templates.length})</h2>
            {templates.length === 0 ? (
              <div className="surface-inset rounded-xl p-8 text-center text-xs text-[var(--muted)]">
                No shortcuts saved yet.
              </div>
            ) : (
              templates.map((tpl) => (
                <div
                  key={tpl.id}
                  className="surface-inset flex items-start justify-between gap-3 rounded-xl px-4 py-3 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <span className="font-mono font-semibold text-[var(--accent-text)]">{tpl.shortcut}</span>
                    <div className="break-words text-[var(--fg-secondary)]">{tpl.text}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void saveTemplates(templates.filter((t) => t.id !== tpl.id))}
                    className="btn-ghost shrink-0 rounded-lg p-1.5 hover:text-[var(--err-fg)]"
                    aria-label="Delete template"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {tab === 'health' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="panel space-y-4 rounded-xl p-5 lg:col-span-6">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[var(--fg)]">Render Server &amp; Latency</h2>
              <span className="badge-ok rounded-full px-2.5 py-0.5 font-mono text-[10px] uppercase">
                {overview.storageMode}
              </span>
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between text-xs">
                <span className="text-[var(--muted)]">RAM Usage</span>
                <span className="font-mono tabular-nums text-[var(--fg)]">
                  {overview.memoryMb.rss} / 512 MB ({Math.round(ramPct)}%)
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-white/[0.06]">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${ramPct}%` }}
                  transition={{ type: 'spring', stiffness: 120, damping: 20 }}
                  className={`h-full rounded-full ${ramPct > 80 ? 'bg-[var(--err-dot)]' : 'bg-[var(--accent)]'}`}
                />
              </div>
            </div>

            <div className="space-y-1.5 pt-1">
              <div className="flex justify-between text-xs">
                <span className="text-[var(--muted)]">Webhook Latency (last 24 calls)</span>
                <span className="font-mono tabular-nums text-[var(--accent-text)]">
                  {overview.stats.avgWebhookLatencyMs || 0} ms avg
                </span>
              </div>
              <div className="surface-inset rounded-xl p-3">
                <LatencySparkline series={overview.stats.latencySeries || []} />
              </div>
            </div>
          </div>

          <div className="panel space-y-4 rounded-xl p-5 lg:col-span-6">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--fg)]">
                <Database className="h-4 w-4 text-[var(--accent-text)]" />
                Database &amp; Cleanup
              </h2>
              <span className="font-mono text-xs text-[var(--fg-secondary)]">
                {overview.stats.dbApproxMb} MB
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3">
              {[
                { label: 'Messages', val: counts.messages },
                { label: 'Contacts', val: counts.contacts },
                { label: 'Notifications', val: counts.notifications },
                { label: 'Webhook Logs', val: counts.deliveries },
                { label: 'Cached Media', val: counts.media },
                { label: 'Queue Pending', val: overview.stats.pendingQueueCount },
              ].map((row) => (
                <div key={row.label} className="surface-inset rounded-lg px-3 py-2.5">
                  <div className="text-[11px] text-[var(--muted)]">{row.label}</div>
                  <div className="mt-1 font-mono text-base font-semibold tabular-nums text-[var(--fg)]">
                    {row.val}
                  </div>
                </div>
              ))}
            </div>

            <div className="surface-inset flex flex-wrap items-center justify-between gap-3 rounded-xl p-3.5 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-[var(--muted)]">Purge logs older than</span>
                <select
                  value={purgeDays}
                  onChange={(e) => setPurgeDays(Number(e.target.value))}
                  className="input-field rounded-md px-2 py-1 font-mono text-xs"
                >
                  <option value={0} className="bg-[#101014]">All logs (media &gt;14d)</option>
                  <option value={1} className="bg-[#101014]">1 day</option>
                  <option value={3} className="bg-[#101014]">3 days</option>
                  <option value={7} className="bg-[#101014]">7 days</option>
                  <option value={14} className="bg-[#101014]">14 days</option>
                </select>
              </div>
              <button
                type="button"
                disabled={purging}
                onClick={() => void handlePurge()}
                className="btn-danger inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {purging ? 'Cleaning...' : 'Purge Now'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
