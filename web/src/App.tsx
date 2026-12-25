import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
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
import { ApiDocsView } from './views/ApiDocsView';
import { AutomationView } from './views/AutomationView';
import { ChatsView } from './views/ChatsView';
import { HomeView } from './views/HomeView';
import { NumbersView } from './views/NumbersView';

const NAV_ITEMS: Array<{ id: ViewId; label: string; short: string; Icon: typeof LayoutGrid }> = [
  { id: 'home', label: 'Home', short: 'Home', Icon: LayoutGrid },
  { id: 'numbers', label: 'Numbers', short: 'Numbers', Icon: Smartphone },
  { id: 'automation', label: 'n8n Automation', short: 'n8n', Icon: Webhook },
  { id: 'api', label: 'API Docs', short: 'API', Icon: Terminal },
  { id: 'chats', label: 'Chats', short: 'Chats', Icon: MessageSquare },
];

export function App() {
  const [view, setView] = useState<ViewId>('home');
  const [authNeeded, setAuthNeeded] = useState(false);
  const [requiresKey, setRequiresKey] = useState(false);
  const [adminInput, setAdminInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [liveEvents, setLiveEvents] = useState<LiveEvent[]>([]);
  const [msgSeq, setMsgSeq] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDelay, setNewDelay] = useState(3000);
  const [newWebhook, setNewWebhook] = useState('');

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
        setLiveEvents((prev) => [evt, ...prev].slice(0, 40));
        if (evt.type === 'state') void loadOverview();
        if (evt.type === 'message' || evt.tag === 'IN' || evt.tag === 'OUT') {
          setMsgSeq((n) => n + 1);
        }
      } catch {
        // ignore malformed frames
      }
    };
    return () => es.close();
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
          jsonBody: '={{ { chatId: "919876543210@c.us", message: $json.text } }}',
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
  const activeNav = NAV_ITEMS.find((n) => n.id === view) || NAV_ITEMS[0];

  const cmdActions: CmdAction[] = [
    { label: 'Home', group: 'Navigate', run: () => setView('home') },
    { label: 'Numbers', group: 'Navigate', run: () => setView('numbers') },
    { label: 'n8n Automation', group: 'Navigate', run: () => setView('automation') },
    { label: 'API Docs', group: 'Navigate', run: () => setView('api') },
    { label: 'Chats', group: 'Navigate', run: () => setView('chats') },
    { label: 'Add new WhatsApp number', group: 'Action', run: () => setAddOpen(true) },
    { label: 'Copy n8n HTTP Request JSON', group: 'Action', run: handleCopyN8n },
  ];

  if (authNeeded) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] p-4">
        <form onSubmit={handleUnlock} className="panel w-full max-w-sm space-y-4 rounded-lg p-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-md border border-[var(--primary-border)] bg-[var(--primary-soft)]">
              <Lock className="h-4 w-4 text-[var(--primary-text)]" />
            </div>
            <div>
              <h1 className="text-sm font-semibold text-[var(--fg)]">Sign in to PINGBOX</h1>
              <p className="text-xs text-[var(--muted)]">Enter your ADMIN_API_KEY to continue.</p>
            </div>
          </div>
          <input
            type="password"
            value={adminInput}
            onChange={(e) => setAdminInput(e.target.value)}
            placeholder="ADMIN_API_KEY"
            className="input-field w-full rounded-md px-3 py-2 font-mono text-xs"
          />
          {authError && <div className="text-xs text-[var(--err-fg)]">{authError}</div>}
          <button type="submit" className="btn-primary w-full rounded-md py-2 text-xs font-medium">
            Unlock
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] md:flex">
      {/* Desktop Sidebar */}
      <aside className="hidden w-[228px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--sidebar)] md:sticky md:top-0 md:flex md:h-screen">
        {/* Brand */}
        <div className="flex h-[52px] items-center gap-2.5 border-b border-[var(--border)] px-4">
          <button
            type="button"
            onClick={() => setView('home')}
            className="flex items-center gap-2.5 text-left"
          >
            <div className="flex h-6 w-6 items-center justify-center rounded bg-[var(--primary)] text-[var(--primary-fg)]">
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 12h4l2.5-6 3 12L16 12h4" />
              </svg>
            </div>
            <span className="text-sm font-semibold tracking-tight">PINGBOX</span>
          </button>
        </div>

        {/* Active Number Switcher */}
        {overview && overview.instances.length > 0 && (
          <div className="border-b border-[var(--border)] px-3 py-2.5">
            <label className="mb-1 block px-1 text-[10px] font-medium uppercase tracking-wider text-[var(--muted)]">
              Active Number
            </label>
            <select
              value={activeInstance?.id ?? ''}
              onChange={(e) => setSelectedId(Number(e.target.value))}
              className="input-field w-full rounded-md px-2 py-1.5 font-mono text-[11px]"
            >
              {overview.instances.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name} (#{i.id})
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Primary Nav */}
        <nav className="flex-1 space-y-0.5 p-2" aria-label="Primary navigation">
          {NAV_ITEMS.map(({ id, label, Icon }) => {
            const active = view === id;
            const badge =
              id === 'numbers' && overview
                ? overview.instances.length
                : id === 'chats' && overview && overview.stats.pendingQueueCount > 0
                ? overview.stats.pendingQueueCount
                : null;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setView(id)}
                className={`flex w-full items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-xs font-medium transition ${
                  active
                    ? 'border-[var(--primary-border)] bg-[var(--primary-soft)] text-[var(--fg)]'
                    : 'border-transparent text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg)]'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={`h-4 w-4 shrink-0 transition-colors ${
                      active ? 'text-[var(--primary-text)]' : ''
                    }`}
                  />
                  <span>{label}</span>
                </span>
                {badge !== null && (
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${
                      active
                        ? 'bg-[var(--primary-soft)] text-[var(--primary-text)]'
                        : 'bg-[var(--bg)] text-[var(--muted)]'
                    }`}
                  >
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom sidebar utilities */}
        <div className="space-y-2 border-t border-[var(--border)] p-3">
          <button
            type="button"
            onClick={() => setCmdOpen(true)}
            className="flex w-full items-center justify-between rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs text-[var(--muted)] transition hover:border-[var(--border-strong)] hover:text-[var(--fg-secondary)]"
          >
            <span className="flex items-center gap-2">
              <Search className="h-3.5 w-3.5" />
              <span>Search...</span>
            </span>
            <kbd className="font-mono text-[10px]">⌘K</kbd>
          </button>

          <div className="flex items-center justify-between px-1 font-mono text-[10px] text-[var(--muted)]">
            <span className="inline-flex items-center gap-1.5">
              <span
                className={`radar-dot h-1.5 w-1.5 rounded-full ${
                  liveCount > 0 ? 'bg-[var(--ok-dot)]' : 'bg-[var(--warn-dot)]'
                }`}
              />
              {liveCount}/{overview?.instances.length ?? 0} online
            </span>
            <span className="uppercase text-[var(--teal-text)]">{overview?.storageMode || '—'}</span>
          </div>

          {requiresKey && (
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="btn-ghost flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-[var(--muted)] hover:text-[var(--fg)]"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign out</span>
            </button>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar */}
        <header className="top-trace sticky top-0 z-30 flex h-[52px] items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg)] px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            {/* Mobile logo */}
            <button
              type="button"
              onClick={() => setView('home')}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-[var(--primary)] text-[var(--primary-fg)] md:hidden"
              aria-label="Go to Home"
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 12h4l2.5-6 3 12L16 12h4" />
              </svg>
            </button>
            <span className="truncate text-xs font-medium text-[var(--fg)]">{activeNav.label}</span>
            {overview && (
              <span className="hidden items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 font-mono text-[10px] text-[var(--muted)] sm:inline-flex">
                <span
                  className={`radar-dot h-1.5 w-1.5 rounded-full ${
                    liveCount > 0 ? 'bg-[var(--ok-dot)]' : 'bg-[var(--warn-dot)]'
                  }`}
                />
                {liveCount} connected
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              className="btn-secondary flex h-8 w-8 items-center justify-center rounded-md md:hidden"
              aria-label="Search commands"
            >
              <Search className="h-3.5 w-3.5" />
            </button>
            {requiresKey && (
              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="btn-secondary flex h-8 w-8 items-center justify-center rounded-md md:hidden"
                aria-label="Sign out"
                title="Sign out"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className={`btn-primary inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium ${
                view === 'home' || view === 'numbers' ? 'md:hidden' : ''
              }`}
              aria-label="Add number"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Add Number</span>
            </button>
          </div>
        </header>

        {/* Page body */}
        <main key={view} className="view-enter mx-auto w-full max-w-6xl flex-1 px-4 pb-24 pt-6 sm:px-6 md:pb-12">
          {loading || !overview ? (
            <div className="panel rounded-lg p-12 text-center font-mono text-xs text-[var(--muted)]">
              Loading PINGBOX...
            </div>
          ) : view === 'home' ? (
            <HomeView
              overview={overview}
              activeInstance={activeInstance}
              liveEvents={liveEvents}
              onCopyN8n={handleCopyN8n}
              onTestPing={() => void handleTestPing()}
              onNavigate={setView}
              onSelectInstance={setSelectedId}
              onOpenAdd={() => setAddOpen(true)}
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
          ) : view === 'numbers' ? (
            <NumbersView
              instances={overview.instances}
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
              onSelectInstance={setSelectedId}
              onRefresh={() => void loadOverview()}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      {/* Mobile Bottom Nav */}
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-30 flex items-stretch justify-around border-t border-[var(--border)] bg-[var(--sidebar)] md:hidden"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        {NAV_ITEMS.map(({ id, short, Icon }) => {
          const active = view === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                setView(id);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className={`relative flex min-h-[52px] flex-1 flex-col items-center justify-center gap-1 px-1 text-[11px] font-medium transition ${
                active ? 'text-[var(--primary-text)]' : 'text-[var(--muted)]'
              }`}
            >
              {active && <span className="absolute inset-x-3 top-0 h-[2px] bg-[var(--primary)]" />}
              <Icon className="h-4 w-4 shrink-0" />
              <span className="leading-none">{short}</span>
            </button>
          );
        })}
      </nav>

      {/* Toast */}
      {toast && (
        <div className="panel toast-enter fixed bottom-20 left-1/2 z-50 flex max-w-[92vw] -translate-x-1/2 items-center gap-2 rounded-md border-[var(--primary-border)] px-3.5 py-2 text-xs text-[var(--fg)] md:bottom-5 md:left-auto md:right-5 md:translate-x-0">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--primary-text)]" />
          <span className="truncate">{toast}</span>
        </div>
      )}

      <CommandPalette open={cmdOpen} onClose={() => setCmdOpen(false)} actions={cmdActions} />

      {/* Add Number Modal */}
      {addOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/70" onClick={() => setAddOpen(false)} />
          <form
            role="dialog"
            aria-modal="true"
            aria-label="Add WhatsApp Number"
            onSubmit={handleCreate}
            className="panel modal-enter relative z-10 w-full max-w-sm space-y-4 rounded-lg p-5"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[var(--fg)]">Add WhatsApp Number</h3>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="btn-ghost rounded p-1"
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
                  className="input-field w-full rounded-md px-3 py-2 text-xs"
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
                  className="input-field w-full rounded-md px-3 py-2 font-mono text-xs"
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
                  className="input-field w-full rounded-md px-3 py-2 font-mono text-xs"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="btn-secondary rounded-md px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn-primary rounded-md px-3.5 py-1.5 text-xs font-medium"
              >
                Create &amp; Link
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
