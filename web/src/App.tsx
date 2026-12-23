import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Code2,
  Lock,
  MessageSquare,
  Moon,
  Plus,
  Search,
  Smartphone,
  Sun,
  Webhook,
} from 'lucide-react';
import { api, createEventStreamUrl, getStoredAdminKey, setStoredAdminKey } from './api';
import { AmbientBg } from './components/AmbientBg';
import { CommandPalette, type CmdAction } from './components/CommandPalette';
import type { LiveEvent, OverviewResponse, ViewId } from './types';
import { ConsoleView } from './views/ConsoleView';
import { DeckView } from './views/DeckView';
import { FlowView } from './views/FlowView';
import { InboxView } from './views/InboxView';
import { LinesView } from './views/LinesView';

const NAV_ITEMS: Array<{ id: ViewId; label: string; short: string; Icon: typeof Activity }> = [
  { id: 'deck', label: 'Deck', short: 'Deck', Icon: Activity },
  { id: 'lines', label: 'Lines', short: 'Lines', Icon: Smartphone },
  { id: 'flow', label: 'n8n Flow', short: 'Flow', Icon: Webhook },
  { id: 'console', label: 'Console', short: 'API', Icon: Code2 },
  { id: 'inbox', label: 'Inbox', short: 'Inbox', Icon: MessageSquare },
];

export function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [view, setView] = useState<ViewId>('deck');
  const [authNeeded, setAuthNeeded] = useState(false);
  const [adminInput, setAdminInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [liveEvents, setLiveEvents] = useState<LiveEvent[]>([]);
  const [pulseSeq, setPulseSeq] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [ticker, setTicker] = useState('engine.ready · waiting for next WhatsApp frame');
  const [cmdOpen, setCmdOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDelay, setNewDelay] = useState(3000);
  const [newWebhook, setNewWebhook] = useState('');

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.documentElement.classList.toggle('light', theme === 'light');
  }, [theme]);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setTicker(msg);
    window.clearTimeout((window as unknown as { _pbToast?: number })._pbToast);
    (window as unknown as { _pbToast?: number })._pbToast = window.setTimeout(() => setToast(null), 2400);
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
        if (st.requiresKey && !getStoredAdminKey()) {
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
        setTicker(`${evt.tag} · ${evt.summary}`);
        if (evt.tag === 'IN' || evt.tag === 'OUT' || evt.tag === 'WH') setPulseSeq((n) => n + 1);
        if (evt.type === 'state') void loadOverview();
      } catch {
        // ignore
      }
    };
    return () => es.close();
  }, [authNeeded, Boolean(overview), loadOverview]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setCmdOpen((v) => !v); }
      else if (e.key === 'Escape') { setCmdOpen(false); setAddOpen(false); }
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
    const json = JSON.stringify({
      name: 'PINGBOX Send Message',
      type: 'n8n-nodes-base.httpRequest',
      parameters: {
        method: 'POST',
        url: `${base}/waInstance${inst?.id || 1101}/sendMessage/${inst?.apiToken || 'YOUR_TOKEN'}`,
        sendBody: true,
        jsonBody: '={{ { chatId: "919876543210@c.us", message: $json.text } }}',
      },
    }, null, 2);
    void navigator.clipboard?.writeText(json);
    notify('Copied n8n HTTP Request config');
  }, [activeInstance, overview?.publicBaseUrl, notify]);

  const handleFireDemo = useCallback(() => {
    setPulseSeq((n) => n + 1);
    const demoEvt: LiveEvent = {
      id: String(Date.now()),
      type: 'signal',
      tag: 'WH',
      summary: 'TEST signal burst → pipeline animated',
      meta: 'visual',
      timestamp: new Date().toISOString(),
    };
    setLiveEvents((prev) => [demoEvt, ...prev].slice(0, 40));
    notify('Test signal fired through pipeline');
  }, [notify]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const created = await api.createInstance({ name: newName.trim() || 'WhatsApp Line', webhookUrl: newWebhook.trim(), delaySendMessagesMilliseconds: newDelay });
      setNewName(''); setNewWebhook(''); setAddOpen(false);
      await loadOverview();
      setSelectedId(created.id);
      setView('lines');
      notify(`Created ${created.name} (#${created.id})`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed creating line');
    }
  };

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault();
    setStoredAdminKey(adminInput.trim());
    setAuthError('');
    try { await loadOverview(); } catch { setAuthError('Invalid admin key'); }
  };

  const cmdActions: CmdAction[] = [
    { label: 'Go to Deck (Signal Pipeline)', hint: 'deck', run: () => setView('deck') },
    { label: 'Go to Lines (Phone Frame Studio)', hint: 'lines', run: () => setView('lines') },
    { label: 'Go to n8n Flow (Wire Mapper)', hint: 'flow', run: () => setView('flow') },
    { label: 'Go to Console (API Studio)', hint: 'console', run: () => setView('console') },
    { label: 'Go to Inbox & Queue', hint: 'inbox', run: () => setView('inbox') },
    { label: 'Fire Test Signal Pulse', hint: 'action', run: () => { setView('deck'); handleFireDemo(); } },
    { label: 'Create New WhatsApp Line', hint: 'action', run: () => setAddOpen(true) },
    { label: 'Copy n8n HTTP Request JSON', hint: 'copy', run: handleCopyN8n },
    { label: `Switch to ${theme === 'dark' ? 'Light' : 'Dark'} Theme`, hint: 'theme', run: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')) },
  ];

  if (authNeeded) {
    return (
      <div className="relative flex min-h-screen items-center justify-center p-4">
        <AmbientBg />
        <form onSubmit={handleUnlock} className="bento-hero relative z-10 w-full max-w-sm space-y-4 rounded-3xl p-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--primary)] text-[var(--primary-foreground)]">
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold">PINGBOX Locked</h1>
              <p className="text-xs text-[var(--muted)]">Enter your ADMIN_API_KEY to continue.</p>
            </div>
          </div>
          <input type="password" value={adminInput} onChange={(e) => setAdminInput(e.target.value)} placeholder="ADMIN_API_KEY" className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-[var(--primary)]" />
          {authError && <div className="text-xs text-[var(--error)]">{authError}</div>}
          <button type="submit" className="w-full rounded-full bg-[var(--primary)] py-2.5 text-xs font-semibold text-[var(--primary-foreground)]">Unlock Signal OS</button>
        </form>
      </div>
    );
  }

  return (
    <div className="relative min-h-screen">
      <AmbientBg />

      {toast && (
        <div className="glass-dock fixed bottom-24 left-1/2 z-50 flex max-w-[92vw] -translate-x-1/2 items-center gap-2 rounded-full px-4 py-2 text-xs font-medium md:bottom-14 md:left-auto md:right-4 md:translate-x-0">
          <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--success)]" />
          <span className="truncate">{toast}</span>
        </div>
      )}

      <header className="sticky top-0 z-30 px-3 pt-3 sm:px-6 sm:pt-4">
        <div className="glass-dock mx-auto flex max-w-7xl items-center justify-between gap-2 rounded-2xl px-3 py-2 sm:px-4">
          <button onClick={() => setView('deck')} className="flex shrink-0 items-center gap-2.5 text-left">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--primary)] text-[var(--primary-foreground)]">
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round"><path d="M4 12h3l2.2-6 3.6 12L15 12h5" /></svg>
            </div>
            <div>
              <div className="text-sm font-bold leading-none tracking-tight">PINGBOX</div>
              <div className="mt-0.5 font-mono text-xs leading-none text-[var(--muted)]">signal.os</div>
            </div>
          </button>

          <nav className="hidden items-center gap-1 md:flex" aria-label="Primary navigation">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
                onClick={() => setView(item.id)}
                className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${view === item.id ? 'bg-[var(--primary)] text-[var(--primary-foreground)] shadow-sm' : 'text-[var(--muted)] hover:text-[var(--fg)]'}`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex shrink-0 items-center gap-1.5">
            <button onClick={() => setCmdOpen(true)} className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg)]/70 p-2 text-xs text-[var(--muted)] hover:border-[var(--primary)] md:px-2.5 md:py-1.5" aria-label="Open command palette">
              <Search className="h-3.5 w-3.5" />
              <kbd className="hidden font-mono text-xs md:inline">⌘K</kbd>
            </button>
            <button onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))} className="rounded-xl border border-[var(--border)] bg-[var(--bg)]/70 p-2 text-[var(--muted)] hover:text-[var(--fg)]" aria-label="Toggle theme">
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>
            <button onClick={() => setAddOpen(true)} aria-label="Add new WhatsApp line" className="inline-flex items-center gap-1 rounded-xl bg-[var(--primary)] px-2.5 py-2 text-xs font-semibold text-[var(--primary-foreground)] hover:opacity-90 md:px-3 md:py-1.5">
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Add Line</span>
            </button>
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-7xl px-3 pb-28 pt-5 sm:px-6 sm:pt-7 md:pb-20">
        {loading || !overview ? (
          <div className="bento rounded-3xl p-12 text-center font-mono text-xs text-[var(--muted)]">Booting PINGBOX Signal OS...</div>
        ) : view === 'deck' ? (
          <DeckView
            overview={overview}
            activeInstance={activeInstance}
            liveEvents={liveEvents}
            pulseSeq={pulseSeq}
            onFireDemo={handleFireDemo}
            onCopyN8n={handleCopyN8n}
            onNavigate={setView}
            onDelayChange={(ms) => {
              if (!activeInstance) return;
              setOverview({ ...overview, instances: overview.instances.map((i) => i.id === activeInstance.id ? { ...i, settings: { ...i.settings, delaySendMessagesMilliseconds: ms } } : i) });
            }}
            onDelayCommit={async (ms) => {
              if (!activeInstance) return;
              try { await api.updateSettings(activeInstance.id, { delaySendMessagesMilliseconds: ms }); notify(`Pacing updated to ${ms}ms`); }
              catch (e) { notify(e instanceof Error ? e.message : 'Update failed'); }
            }}
          />
        ) : view === 'lines' ? (
          <LinesView
            instances={overview.instances}
            onRefresh={() => void loadOverview()}
            onOpenAdd={() => setAddOpen(true)}
            onOpenConsole={(id) => { setSelectedId(id); setView('console'); }}
            onOpenInbox={(id) => { setSelectedId(id); setView('inbox'); }}
            onNotify={notify}
          />
        ) : view === 'flow' ? (
          <FlowView instances={overview.instances} activeInstance={activeInstance} onSelectInstance={setSelectedId} onRefresh={() => void loadOverview()} onNotify={notify} />
        ) : view === 'console' ? (
          <ConsoleView instances={overview.instances} activeInstance={activeInstance} publicBaseUrl={overview.publicBaseUrl} onSelectInstance={setSelectedId} onNotify={notify} />
        ) : (
          <InboxView
            instances={overview.instances}
            activeInstance={activeInstance}
            onSelectInstance={setSelectedId}
            onRefresh={() => void loadOverview()}
            onNotify={notify}
          />
        )}
      </main>

      <nav aria-label="Mobile navigation" className="glass-dock fixed inset-x-3 bottom-3 z-30 flex items-center justify-around gap-1 rounded-2xl px-1.5 py-1.5 md:hidden" style={{ paddingBottom: 'max(0.375rem, env(safe-area-inset-bottom))' }}>
        {NAV_ITEMS.map(({ id, short, Icon }) => {
          const active = view === id;
          return (
            <button key={id} onClick={() => { setView(id); window.scrollTo({ top: 0, behavior: 'smooth' }); }} className={`flex min-h-[46px] flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-xs font-semibold transition ${active ? 'bg-[var(--primary)] text-[var(--primary-foreground)] shadow-sm' : 'text-[var(--muted)]'}`}>
              <Icon className="h-4 w-4 shrink-0" />
              <span className="leading-none">{short}</span>
            </button>
          );
        })}
      </nav>

      <footer className="fixed inset-x-0 bottom-0 z-20 hidden border-t border-[var(--border)] px-4 py-2 backdrop-blur-xl md:block" style={{ background: 'color-mix(in srgb, var(--content) 94%, transparent)' }}>
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 font-mono text-xs">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="relative inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--success)] live-ping" />
            <span className="truncate text-[var(--muted)]">{ticker}</span>
          </div>
          <div className="flex shrink-0 items-center gap-3 text-[var(--muted)]">
            <span>QUEUE: <strong className="tabular-nums text-[var(--fg)]">{overview?.stats.pendingQueueCount ?? 0}</strong></span>
            <span>·</span>
            <span>STORE: <strong className="uppercase text-[var(--primary)]">{overview?.storageMode || '...'}</strong></span>
          </div>
        </div>
      </footer>

      <CommandPalette open={cmdOpen} onClose={() => setCmdOpen(false)} actions={cmdActions} />

      {addOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/55 backdrop-blur-sm" onClick={() => setAddOpen(false)} />
          <form onSubmit={handleCreate} className="glass-dock relative z-10 w-full max-w-sm space-y-4 rounded-3xl p-5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">Create WhatsApp Line</h3>
              <button type="button" onClick={() => setAddOpen(false)} className="text-[var(--muted)] hover:text-[var(--fg)]">✕</button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block text-[var(--muted)]">Line Name</label>
                <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Personal Bot" className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 focus:outline-none focus:ring-2 focus:ring-[var(--primary)]" />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">n8n Webhook URL (optional)</label>
                <input type="url" value={newWebhook} onChange={(e) => setNewWebhook(e.target.value)} placeholder="https://my-n8n.cloud/webhook/wa" className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono focus:outline-none focus:ring-2 focus:ring-[var(--primary)]" />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">Anti-ban Delay (ms)</label>
                <input type="number" min={500} step={250} value={newDelay} onChange={(e) => setNewDelay(Number(e.target.value))} className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono focus:outline-none focus:ring-2 focus:ring-[var(--primary)]" />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAddOpen(false)} className="rounded-full border border-[var(--border)] px-4 py-2 text-xs">Cancel</button>
              <button type="submit" className="rounded-full bg-[var(--primary)] px-4 py-2 text-xs font-semibold text-[var(--primary-foreground)]">Create &amp; Pair</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
