import { FormEvent, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, MotionConfig } from 'framer-motion';
import {
  CalendarClock,
  LayoutGrid,
  Lock,
  LogOut,
  MessageSquare,
  Plus,
  Search,
  Smartphone,
  Terminal,
  Webhook,
  X,
} from 'lucide-react';
import { api, createEventStreamUrl } from './api';
import { CommandPalette, type CmdAction } from './components/CommandPalette';
import type { LiveEvent, OverviewResponse, ViewId } from './types';
import type { ActiveBurstMap } from './views/ChatsView';
import { HomeView } from './views/HomeView';

const ApiDocsView = lazy(() => import('./views/ApiDocsView').then((m) => ({ default: m.ApiDocsView })));
const AutomationView = lazy(() => import('./views/AutomationView').then((m) => ({ default: m.AutomationView })));
const ChatsView = lazy(() => import('./views/ChatsView').then((m) => ({ default: m.ChatsView })));
const NumbersView = lazy(() => import('./views/NumbersView').then((m) => ({ default: m.NumbersView })));
const SchedulerView = lazy(() => import('./views/SchedulerView').then((m) => ({ default: m.SchedulerView })));

const NAV_ITEMS: Array<{ id: ViewId; label: string; short: string; Icon: typeof LayoutGrid }> = [
  { id: 'home', label: 'Home', short: 'Home', Icon: LayoutGrid },
  { id: 'chats', label: 'Chats', short: 'Chats', Icon: MessageSquare },
  { id: 'automation', label: 'Automation', short: 'n8n', Icon: Webhook },
  { id: 'scheduler', label: 'Scheduler', short: 'Jobs', Icon: CalendarClock },
  { id: 'numbers', label: 'Numbers', short: 'Numbers', Icon: Smartphone },
  { id: 'api', label: 'API Docs', short: 'API', Icon: Terminal },
];

const VALID_VIEWS = new Set<ViewId>(['home', 'numbers', 'automation', 'scheduler', 'api', 'chats']);

function readHashView(): ViewId {
  const h = window.location.hash.replace(/^#\/?/, '').trim() as ViewId;
  return VALID_VIEWS.has(h) ? h : 'home';
}

function DashboardSkeleton() {
  return (
    <div className="space-y-5">
      <div className="flex items-end justify-between">
        <div className="space-y-2">
          <div className="skeleton h-6 w-36" />
          <div className="skeleton h-3.5 w-64" />
        </div>
        <div className="skeleton h-8 w-28" />
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="skeleton h-24" />
        <div className="skeleton h-24" />
        <div className="skeleton h-24" />
        <div className="skeleton h-24" />
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="skeleton h-64 lg:col-span-7" />
        <div className="skeleton h-64 lg:col-span-5" />
      </div>
    </div>
  );
}

export function App() {
  const [view, setViewState] = useState<ViewId>(() => readHashView());
  const [schedulerTab, setSchedulerTab] = useState<'jobs' | 'templates' | 'health'>('jobs');
  const [authNeeded, setAuthNeeded] = useState(false);
  const [requiresKey, setRequiresKey] = useState(false);
  const [adminInput, setAdminInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [liveEvents, setLiveEvents] = useState<LiveEvent[]>([]);
  const [activeBursts, setActiveBursts] = useState<ActiveBurstMap>({});
  const burstTimersRef = useRef<Map<string, number>>(new Map());
  const [statusFlash, setStatusFlash] = useState<{ label: string; tag: LiveEvent['tag'] } | null>(null);
  const statusFlashTimer = useRef<number | null>(null);
  const [msgSeq, setMsgSeq] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDelay, setNewDelay] = useState(3000);
  const [newWebhook, setNewWebhook] = useState('');

  const setView = useCallback((next: ViewId) => {
    setViewState(next);
    if (window.location.hash !== `#${next}`) {
      window.history.replaceState(null, '', `#${next}`);
    }
  }, []);

  useEffect(() => {
    const onHash = () => setViewState(readHashView());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout((window as unknown as { _pbToast?: number })._pbToast);
    (window as unknown as { _pbToast?: number })._pbToast = window.setTimeout(
      () => setToast(null),
      2600
    );
  }, []);

  const loadOverview = useCallback(async () => {
    try {
      const data = await api.overview();
      setOverview(data);
      setLiveEvents((prev) => (prev.length === 0 ? data.recentEvents : prev));
      setSelectedId((prev) => {
        if (prev && data.instances.some((i) => i.id === prev)) return prev;
        return data.instances[0]?.id ?? null;
      });
      setAuthNeeded(false);
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 401) setAuthNeeded(true);
      else notify(e instanceof Error ? e.message : 'Failed loading overview');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void (async () => {
      try {
        const st = await api.authStatus();
        setRequiresKey(st.requiresKey);
        if (st.requiresKey && !st.authenticated) {
          setAuthNeeded(true);
          setLoading(false);
          return;
        }
      } catch {
        // continue
      }
      await loadOverview();
    })();
  }, [loadOverview]);

  useEffect(() => {
    if (authNeeded || !overview) return;
    const es = new EventSource(createEventStreamUrl());
    es.onmessage = (ev) => {
      try {
        const evt = JSON.parse(ev.data) as LiveEvent;
        if (evt.type === 'burst' && evt.payload && typeof evt.payload.chatId === 'string') {
          const cid = evt.payload.chatId;
          const burstKey = `${evt.instanceId || 0}::${cid}`;
          const prevTimer = burstTimersRef.current.get(burstKey);
          if (prevTimer) {
            window.clearTimeout(prevTimer);
            burstTimersRef.current.delete(burstKey);
          }
          if (evt.payload.cleared) {
            setActiveBursts((prev) => {
              if (!(burstKey in prev)) return prev;
              const next = { ...prev };
              delete next[burstKey];
              return next;
            });
            return;
          }
          const waitMs = Number(evt.payload.waitMs || 4000);
          const expiresAt = Number(evt.payload.expiresAt || Date.now() + waitMs);
          const count = Number(evt.payload.count || 1);
          setActiveBursts((prev) => ({ ...prev, [burstKey]: { count, waitMs, expiresAt } }));
          const tId = window.setTimeout(() => {
            burstTimersRef.current.delete(burstKey);
            setActiveBursts((prev) => {
              const cur = prev[burstKey];
              if (!cur || cur.expiresAt > Date.now() + 50) return prev;
              const next = { ...prev };
              delete next[burstKey];
              return next;
            });
          }, waitMs + 250);
          burstTimersRef.current.set(burstKey, tId);
        }
        setLiveEvents((prev) => [evt, ...prev].slice(0, 40));
        if (evt.id !== 'init' && (evt.type === 'burst' || evt.type === 'webhook' || evt.type === 'queue' || evt.type === 'message')) {
          const compact = evt.meta ? `${evt.summary} · ${evt.meta}` : evt.summary;
          setStatusFlash({ label: compact, tag: evt.tag });
          if (statusFlashTimer.current) window.clearTimeout(statusFlashTimer.current);
          statusFlashTimer.current = window.setTimeout(() => setStatusFlash(null), 3500);
        }
        if (evt.type === 'state') void loadOverview();
        if (evt.type === 'message' || evt.tag === 'IN' || evt.tag === 'OUT') {
          setMsgSeq((n) => n + 1);
        }
      } catch {
        // ignore malformed frames
      }
    };
    return () => {
      es.close();
      if (statusFlashTimer.current) {
        window.clearTimeout(statusFlashTimer.current);
        statusFlashTimer.current = null;
      }
      for (const t of burstTimersRef.current.values()) window.clearTimeout(t);
      burstTimersRef.current.clear();
    };
  }, [authNeeded, Boolean(overview), loadOverview]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setCmdOpen(false);
        setAddOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const activeInstance = useMemo(() => {
    if (!overview) return null;
    return overview.instances.find((i) => i.id === selectedId) || overview.instances[0] || null;
  }, [overview, selectedId]);

  const handleCopyN8n = useCallback(() => {
    const inst = activeInstance;
    const base = overview?.publicBaseUrl || window.location.origin;
    const json = JSON.stringify(
      {
        name: 'PINGBOX Send Message',
        type: 'n8n-nodes-base.httpRequest',
        parameters: {
          method: 'POST',
          url: `${base}/waInstance${inst?.id || 1101}/sendMessage/${inst?.apiToken || 'YOUR_TOKEN'}`,
          sendBody: true,
          jsonBody: '={{ { chatId: "919876543210@c.us", message: $json.output } }}',
        },
      },
      null,
      2
    );
    void navigator.clipboard?.writeText(json);
    notify('Copied n8n HTTP Request config');
  }, [activeInstance, overview?.publicBaseUrl, notify]);

  const handleTestPing = useCallback(async () => {
    if (!activeInstance) return;
    try {
      const res = await api.testWebhook(
        activeInstance.id,
        activeInstance.settings.webhookUrl,
        activeInstance.settings.webhookUrlToken
      );
      notify(`Test webhook → HTTP ${res.statusCode} (${res.latencyMs}ms)`);
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Test webhook failed');
    }
  }, [activeInstance, notify]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const created = await api.createInstance({
        name: newName.trim() || 'WhatsApp Number',
        webhookUrl: newWebhook.trim(),
        delaySendMessagesMilliseconds: newDelay,
      });
      setNewName('');
      setNewWebhook('');
      setAddOpen(false);
      await loadOverview();
      setSelectedId(created.id);
      setView('numbers');
      notify(`Created ${created.name} (#${created.id})`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed creating number');
    }
  };

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError('');
    try {
      await api.login(adminInput.trim());
      setAdminInput('');
      setAuthNeeded(false);
      setLoading(true);
      await loadOverview();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Invalid admin key');
    }
  };

  const handleSignOut = async () => {
    try {
      await api.logout();
    } finally {
      setOverview(null);
      setAuthNeeded(true);
    }
  };

  const liveCount = overview?.instances.filter((i) => i.state === 'authorized').length ?? 0;

  const cmdActions: CmdAction[] = useMemo(() => {
    const base: CmdAction[] = [
      { label: 'Home Overview', group: 'Navigate', run: () => setView('home') },
      { label: 'Chats Inbox', group: 'Navigate', run: () => setView('chats') },
      { label: 'n8n Automation & Chat Filter', group: 'Navigate', run: () => setView('automation') },
      { label: 'Scheduler, Templates & Health', group: 'Navigate', run: () => setView('scheduler') },
      { label: 'WhatsApp Numbers', group: 'Navigate', run: () => setView('numbers') },
      { label: 'API Docs & Tester', group: 'Navigate', run: () => setView('api') },
      { label: 'Add new WhatsApp number', group: 'Action', run: () => setAddOpen(true) },
      { label: 'Copy n8n HTTP Request JSON', group: 'Action', run: handleCopyN8n },
    ];
    if (activeInstance?.settings.webhookUrl) {
      base.push({ label: 'Send test webhook ping', group: 'Action', run: () => void handleTestPing() });
    }
    if (overview && overview.instances.length > 1) {
      for (const inst of overview.instances) {
        base.push({
          label: `Switch to ${inst.name} (#${inst.id})`,
          group: 'Number',
          run: () => setSelectedId(inst.id),
        });
      }
    }
    return base;
  }, [setView, handleCopyN8n, handleTestPing, activeInstance, overview]);

  if (authNeeded) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] p-4">
        <form onSubmit={handleUnlock} className="panel w-full max-w-sm space-y-5 rounded-2xl p-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)]">
              <Lock className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-base font-semibold tracking-tight text-[var(--fg)]">PINGBOX</h1>
              <p className="text-xs text-[var(--muted)]">Enter your ADMIN_API_KEY to unlock.</p>
            </div>
          </div>
          <input
            type="password"
            value={adminInput}
            onChange={(e) => setAdminInput(e.target.value)}
            placeholder="ADMIN_API_KEY"
            className="input-field w-full rounded-lg px-3.5 py-2.5 font-mono text-xs"
            autoFocus
          />
          {authError && <div className="text-xs text-[var(--err-fg)]">{authError}</div>}
          <button type="submit" className="btn-primary w-full rounded-lg py-2.5 text-xs">
            Unlock Workspace
          </button>
        </form>
      </div>
    );
  }

  const isChats = view === 'chats';

  return (
    <MotionConfig reducedMotion="user">
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] md:flex">
      {/* Full Labeled Desktop Sidebar (240px) */}
      <aside className="hidden w-[240px] shrink-0 flex-col justify-between border-r border-[var(--border)] bg-[var(--sidebar)] md:sticky md:top-0 md:flex md:h-screen">
        <div className="flex flex-col">
          {/* Brand Header */}
          <div className="flex h-[58px] items-center gap-3 border-b border-[var(--border)] px-4">
            <button
              type="button"
              onClick={() => setView('home')}
              className="flex items-center gap-2.5 text-left"
            >
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-fg)]">
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 12h4l2.5-6 3 12L16 12h4" />
                </svg>
              </div>
              <span className="text-base font-semibold tracking-tight text-[var(--fg)]">PINGBOX</span>
            </button>
          </div>

          {/* Active Number Switcher */}
          {overview && overview.instances.length > 0 && (
            <div className="border-b border-[var(--border)] px-3.5 py-3">
              <div className="mb-1.5 px-1 text-[11px] font-medium uppercase tracking-wider text-[var(--muted)]">
                Active Number
              </div>
              <select
                value={activeInstance?.id ?? ''}
                onChange={(e) => setSelectedId(Number(e.target.value))}
                className="input-field w-full rounded-lg px-2.5 py-2 font-mono text-xs"
              >
                {overview.instances.map((i) => (
                  <option key={i.id} value={i.id} className="bg-[#101014]">
                    {i.name} (#{i.id})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Primary Navigation */}
          <nav className="flex flex-col gap-1 p-3" aria-label="Primary navigation">
            {NAV_ITEMS.map(({ id, label, Icon }) => {
              const active = view === id;
              const badge =
                id === 'numbers' && overview
                  ? overview.instances.length
                  : id === 'scheduler' && overview && (overview.schedulerCount || 0) > 0
                  ? overview.schedulerCount || 0
                  : id === 'chats' && overview && overview.stats.pendingQueueCount > 0
                  ? overview.stats.pendingQueueCount
                  : null;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    if (id === 'scheduler') setSchedulerTab('jobs');
                    setView(id);
                  }}
                  className={`relative flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                    active
                      ? 'text-[var(--accent-text)]'
                      : 'text-[var(--fg-secondary)] hover:bg-white/[0.04] hover:text-[var(--fg)]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="sidebar-nav-pill"
                      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                      className="absolute inset-0 rounded-xl bg-[var(--accent-soft)]"
                    />
                  )}
                  {active && (
                    <motion.span
                      layoutId="sidebar-nav-bar"
                      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                      className="absolute left-0 h-5 w-[3px] rounded-r-full bg-[var(--accent)]"
                    />
                  )}
                  <span className="relative z-10 flex items-center gap-3">
                    <Icon className="h-[18px] w-[18px] shrink-0" />
                    <span>{label}</span>
                  </span>
                  {badge !== null && (
                    <span
                      className={`relative z-10 rounded-full px-2 py-0.5 font-mono text-[11px] tabular-nums ${
                        active
                          ? 'bg-[var(--accent)]/20 text-[var(--accent-text)]'
                          : 'bg-white/[0.06] text-[var(--muted)]'
                      }`}
                    >
                      {badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Sidebar Footer */}
        <div className="space-y-2.5 border-t border-[var(--border)] p-3.5">
          <button
            type="button"
            onClick={() => setCmdOpen(true)}
            className="surface-inset flex w-full items-center justify-between rounded-lg px-3 py-2 text-xs text-[var(--muted)] transition hover:border-[var(--border-strong)] hover:text-[var(--fg)]"
          >
            <span className="flex items-center gap-2">
              <Search className="h-3.5 w-3.5" />
              <span>Search...</span>
            </span>
            <kbd className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px]">⌘K</kbd>
          </button>

          <div className="flex items-center justify-between px-1 font-mono text-[11px] text-[var(--muted)]">
            <span className="inline-flex items-center gap-1.5">
              <span
                className={`h-2 w-2 rounded-full ${
                  liveCount > 0 ? 'radar-dot bg-[var(--ok-dot)]' : 'bg-[var(--warn-dot)]'
                }`}
              />
              {liveCount}/{overview?.instances.length ?? 0} online
            </span>
            <span className="uppercase text-[var(--accent-text)]">{overview?.storageMode || '—'}</span>
          </div>

          {requiresKey && (
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="btn-ghost flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs text-[var(--muted)] hover:text-[var(--err-fg)]"
            >
              <LogOut className="h-4 w-4" />
              <span>Sign out</span>
            </button>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Single Minimal Top Bar (no triple title repetition!) */}
        <header className="sticky top-0 z-30 flex h-[52px] items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg)]/90 px-3 backdrop-blur-md sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setView('home')}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] md:hidden"
              aria-label="Go to Home"
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 12h4l2.5-6 3 12L16 12h4" />
              </svg>
            </button>
            <span className="hidden text-xs font-semibold tracking-tight text-[var(--fg)] sm:inline">
              PINGBOX
            </span>
            <span className="hidden text-[var(--muted)] sm:inline">/</span>
            {overview && overview.instances.length > 0 ? (
              <motion.div
                layout
                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                className={`flex max-w-[56vw] min-w-0 items-center gap-2 overflow-hidden rounded-full border py-1 pl-2.5 pr-2 transition-colors sm:max-w-[340px] ${
                  statusFlash
                    ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]'
                    : 'border-[var(--border-strong)] bg-[var(--card)]'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    statusFlash
                      ? 'radar-dot bg-[var(--accent)]'
                      : activeInstance?.state === 'authorized'
                      ? 'bg-[var(--ok-dot)]'
                      : 'bg-[var(--warn-dot)]'
                  }`}
                />
                <AnimatePresence mode="wait" initial={false}>
                  {statusFlash ? (
                    <motion.span
                      key={statusFlash.label}
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={{ duration: 0.16 }}
                      className="truncate font-mono text-[10px] font-medium text-[var(--accent-text)] sm:text-[11px]"
                    >
                      {statusFlash.label}
                    </motion.span>
                  ) : (
                    <motion.div
                      key="idle-line"
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={{ duration: 0.16 }}
                      className="flex min-w-0 items-center"
                    >
                      {overview.instances.length > 1 ? (
                        <select
                          value={activeInstance?.id ?? ''}
                          onChange={(e) => setSelectedId(Number(e.target.value))}
                          className="max-w-[140px] truncate bg-transparent pr-1 font-mono text-[11px] text-[var(--fg-secondary)] focus:outline-none"
                        >
                          {overview.instances.map((i) => (
                            <option key={i.id} value={i.id} className="bg-[#101014]">
                              {i.name} (#{i.id})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="truncate font-mono text-[11px] text-[var(--fg-secondary)]">
                          {activeInstance?.phoneNumber
                            ? `+${activeInstance.phoneNumber}`
                            : `${activeInstance?.name} (#${activeInstance?.id})`}
                        </span>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>
            ) : (
              <span className="font-mono text-[11px] text-[var(--muted)]">No number</span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              className="hidden items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-xs text-[var(--muted)] transition hover:border-[var(--border-strong)] hover:text-[var(--fg-secondary)] md:inline-flex"
            >
              <Search className="h-3.5 w-3.5" />
              <span>Search</span>
              <kbd className="rounded bg-white/[0.06] px-1 font-mono text-[10px]">⌘K</kbd>
            </button>
            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              className="btn-secondary flex h-8 w-8 items-center justify-center rounded-lg md:hidden"
              aria-label="Search commands"
            >
              <Search className="h-3.5 w-3.5" />
            </button>
            {requiresKey && (
              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="btn-secondary flex h-8 w-8 items-center justify-center rounded-lg md:hidden"
                aria-label="Sign out"
                title="Sign out"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-medium ${
                liveCount > 0 ? 'btn-secondary' : 'btn-primary'
              } ${view === 'numbers' ? 'md:hidden' : ''}`}
              aria-label="Add number"
            >
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">Add</span>
            </button>
          </div>
        </header>

        {/* Page body */}
        <main
          key={view}
          className={`view-enter mx-auto w-full flex-1 ${
            isChats
              ? 'max-w-[1680px] px-0 pb-[calc(60px+env(safe-area-inset-bottom))] pt-0 sm:px-3 sm:pt-3 md:pb-3'
              : 'max-w-[1400px] px-3.5 pb-[calc(86px+env(safe-area-inset-bottom))] pt-5 sm:px-7 sm:pt-6 md:pb-12'
          }`}
        >
          {loading || !overview ? (
            <div className={isChats ? 'p-4 sm:p-2' : ''}>
              <DashboardSkeleton />
            </div>
          ) : view === 'home' ? (
            <HomeView
              overview={overview}
              activeInstance={activeInstance}
              liveEvents={liveEvents}
              onCopyN8n={handleCopyN8n}
              onTestPing={() => void handleTestPing()}
              onNavigate={(v) => {
                if (v === 'scheduler') setSchedulerTab('jobs');
                setView(v);
              }}
              onSelectInstance={setSelectedId}
              onOpenAdd={() => setAddOpen(true)}
              onOpenHealth={() => {
                setSchedulerTab('health');
                setView('scheduler');
              }}
              onDelayChange={(ms) => {
                if (!activeInstance) return;
                setOverview({
                  ...overview,
                  instances: overview.instances.map((i) =>
                    i.id === activeInstance.id
                      ? { ...i, settings: { ...i.settings, delaySendMessagesMilliseconds: ms } }
                      : i
                  ),
                });
              }}
              onDelayCommit={async (ms) => {
                if (!activeInstance) return;
                try {
                  await api.updateSettings(activeInstance.id, {
                    delaySendMessagesMilliseconds: ms,
                  });
                  notify(`Send delay updated to ${ms}ms`);
                } catch (e) {
                  notify(e instanceof Error ? e.message : 'Update failed');
                }
              }}
            />
          ) : (
            <Suspense fallback={<div className={isChats ? 'p-4 sm:p-2' : ''}><DashboardSkeleton /></div>}>
              {view === 'numbers' ? (
                <NumbersView
                  instances={overview.instances}
                  publicBaseUrl={overview.publicBaseUrl}
                  onRefresh={() => void loadOverview()}
                  onOpenAdd={() => setAddOpen(true)}
                  onOpenApi={(id) => {
                    setSelectedId(id);
                    setView('api');
                  }}
                  onOpenChats={(id) => {
                    setSelectedId(id);
                    setView('chats');
                  }}
                  onNotify={notify}
                />
              ) : view === 'automation' ? (
                <AutomationView
                  instances={overview.instances}
                  activeInstance={activeInstance}
                  publicBaseUrl={overview.publicBaseUrl}
                  onSelectInstance={setSelectedId}
                  onRefresh={() => void loadOverview()}
                  onNotify={notify}
                />
              ) : view === 'scheduler' ? (
                <SchedulerView
                  instances={overview.instances}
                  activeInstance={activeInstance}
                  overview={overview}
                  initialTab={schedulerTab}
                  onTabChange={setSchedulerTab}
                  onSelectInstance={setSelectedId}
                  onRefresh={() => void loadOverview()}
                  onNotify={notify}
                />
              ) : view === 'api' ? (
                <ApiDocsView
                  instances={overview.instances}
                  activeInstance={activeInstance}
                  publicBaseUrl={overview.publicBaseUrl}
                  onSelectInstance={setSelectedId}
                  onNotify={notify}
                />
              ) : (
                <ChatsView
                  instances={overview.instances}
                  activeInstance={activeInstance}
                  liveMessageSeq={msgSeq}
                  activeBursts={activeBursts}
                  recentEvents={liveEvents}
                  onSelectInstance={setSelectedId}
                  onOpenAutomation={() => setView('automation')}
                  onRefresh={() => void loadOverview()}
                  onNotify={notify}
                />
              )}
            </Suspense>
          )}
        </main>
      </div>

      {/* Mobile Bottom Nav */}
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-30 flex items-stretch justify-around border-t border-[var(--border)] bg-[var(--sidebar)]/95 backdrop-blur-md md:hidden"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        {NAV_ITEMS.map(({ id, short, Icon }) => {
          const active = view === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                if (id === 'scheduler') setSchedulerTab('jobs');
                setView(id);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className={`relative flex min-h-[60px] flex-1 flex-col items-center justify-center gap-1 px-0.5 text-[10px] font-medium transition sm:text-[11px] ${
                active ? 'text-[var(--accent-text)]' : 'text-[var(--muted)]'
              }`}
            >
              {active && (
                <motion.span
                  layoutId="mobile-nav-indicator"
                  transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                  className="absolute inset-x-2 top-0 h-[2.5px] rounded-b-full bg-[var(--accent)]"
                />
              )}
              <Icon className="h-[19px] w-[19px] shrink-0" />
              <span className="whitespace-nowrap leading-none">{short}</span>
            </button>
          );
        })}
      </nav>

      {/* Toast */}
      {toast && (
        <div className="panel toast-enter fixed bottom-20 left-1/2 z-50 flex max-w-[92vw] -translate-x-1/2 items-center gap-2 rounded-lg border-[var(--accent-border)] px-3.5 py-2 text-xs text-[var(--fg)] shadow-2xl md:bottom-5 md:left-auto md:right-5 md:translate-x-0">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]" />
          <span className="truncate">{toast}</span>
        </div>
      )}

      <CommandPalette open={cmdOpen} onClose={() => setCmdOpen(false)} actions={cmdActions} />

      {/* Add Number Modal */}
      {addOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/70 backdrop-blur-[2px]" onClick={() => setAddOpen(false)} />
          <form
            role="dialog"
            aria-modal="true"
            aria-label="Add WhatsApp Number"
            onSubmit={handleCreate}
            className="panel modal-enter relative z-10 w-full max-w-sm space-y-4 rounded-xl p-5"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[var(--fg)]">Add WhatsApp Number</h3>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="btn-ghost rounded-lg p-1"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="mb-1.5 block font-medium text-[var(--fg-secondary)]">
                  Display Name
                </label>
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Support Line"
                  className="input-field w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1.5 block font-medium text-[var(--fg-secondary)]">
                  n8n Webhook URL (optional)
                </label>
                <input
                  type="url"
                  value={newWebhook}
                  onChange={(e) => setNewWebhook(e.target.value)}
                  placeholder="https://my-n8n.example.com/webhook/wa"
                  className="input-field w-full rounded-lg px-3 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1.5 block font-medium text-[var(--fg-secondary)]">
                  Send Delay (ms)
                </label>
                <input
                  type="number"
                  min={500}
                  step={250}
                  value={newDelay}
                  onChange={(e) => setNewDelay(Number(e.target.value))}
                  className="input-field w-full rounded-lg px-3 py-2 font-mono text-xs"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="btn-secondary rounded-lg px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn-primary rounded-lg px-3.5 py-1.5 text-xs"
              >
                Create &amp; Link
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
    </MotionConfig>
  );
}
