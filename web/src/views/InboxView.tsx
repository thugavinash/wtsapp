import { FormEvent, useEffect, useState } from 'react';
import { Pause, Play, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { ChatMessage, ChatSummary, QueueJob, WaInstance } from '../types';

function getChatAutoStatus(inst: WaInstance, chatId: string): {
  label: string;
  cls: string;
  paused: boolean;
} {
  const s = inst.settings;
  if (s.ignoreGroups === 'yes' && chatId.endsWith('@g.us')) {
    return { label: 'GRP OFF', cls: 'chip-dim', paused: true };
  }
  if ((s.pausedChats || []).includes(chatId)) {
    return { label: 'PAUSED', cls: 'chip-warn', paused: true };
  }
  const mode = s.automationMode || 'all';
  if (mode === 'allowlist' && !(s.automationAllowlist || []).includes(chatId)) {
    return { label: 'SKIP', cls: 'chip-dim', paused: true };
  }
  if (mode === 'blocklist' && (s.automationBlocklist || []).includes(chatId)) {
    return { label: 'BLOCKED', cls: 'chip-err', paused: true };
  }
  return { label: 'AUTO', cls: 'chip-ok', paused: false };
}

export function InboxView({
  instances,
  activeInstance,
  onSelectInstance,
  onRefresh,
  onNotify,
}: {
  instances: WaInstance[];
  activeInstance: WaInstance | null;
  onSelectInstance: (id: number) => void;
  onRefresh: () => void;
  onNotify: (msg: string) => void;
}) {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [activeChatId, setActiveChatId] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [queueJobs, setQueueJobs] = useState<QueueJob[]>([]);
  const [newChatId, setNewChatId] = useState('');
  const [draftMsg, setDraftMsg] = useState('');

  const loadData = async () => {
    if (!activeInstance) return;
    const [c, q] = await Promise.all([api.listChats(activeInstance.id).catch(() => []), api.listQueue(activeInstance.id).catch(() => [])]);
    setChats(c);
    setQueueJobs(q);
    if (!activeChatId && c[0] && window.innerWidth >= 1024) setActiveChatId(c[0].chatId);
  };

  useEffect(() => {
    setChats([]);
    setQueueJobs([]);
    setMessages([]);
    void loadData();
    const id = window.setInterval(() => void loadData(), 2500);
    return () => clearInterval(id);
  }, [activeInstance?.id]);

  useEffect(() => {
    if (!activeInstance || !activeChatId) { setMessages([]); return; }
    void api.listChatMessages(activeInstance.id, activeChatId).then(setMessages).catch(() => {});
  }, [activeInstance?.id, activeChatId]);

  if (!activeInstance) {
    return <div className="bento rounded-3xl p-12 text-center text-xs text-[var(--muted)]">Create a WhatsApp line first to view chats and outgoing queue.</div>;
  }

  const handleSend = async (e: FormEvent) => {
    e.preventDefault();
    const target = (activeChatId || newChatId).trim();
    if (!target || !draftMsg.trim()) return;
    try {
      await api.sendChat(activeInstance.id, target, draftMsg.trim());
      setDraftMsg('');
      if (!activeChatId && newChatId.trim()) { setActiveChatId(target.includes('@') ? target : `${target.replace(/\D/g, '')}@c.us`); setNewChatId(''); }
      onNotify('Queued via anti-ban FIFO pacing');
      await loadData();
      if (activeChatId) setMessages(await api.listChatMessages(activeInstance.id, activeChatId));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Send failed');
    }
  };

  const toggleAuto = async (chatId: string, currentlyPaused: boolean) => {
    try {
      await api.toggleChatAutomation(activeInstance.id, chatId, currentlyPaused ? 'resume' : 'pause');
      onNotify(currentlyPaused ? `AI resumed for ${chatId}` : `AI paused for ${chatId}`);
      onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed updating automation');
    }
  };

  const activeAuto = activeChatId ? getChatAutoStatus(activeInstance, activeChatId) : null;
  const activeIsPausedExplicitly = activeChatId ? (activeInstance.settings.pausedChats || []).includes(activeChatId) : false;

  return (
    <section className="screen-in space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Signal Inbox &amp; Queue</h1>
          <p className="text-xs text-[var(--muted)]">Inspect persisted conversations and monitor the outgoing FIFO buffer.</p>
        </div>
        <select value={activeInstance.id} onChange={(e) => { setActiveChatId(''); onSelectInstance(Number(e.target.value)); }} className="rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2 font-mono text-xs">
          {instances.map((i) => <option key={i.id} value={i.id}>{i.name} (#{i.id})</option>)}
        </select>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className={`bento space-y-3 rounded-3xl p-3 lg:col-span-4 lg:block ${activeChatId ? 'hidden' : 'block'}`}>
          <div className="flex gap-1.5">
            <input value={newChatId} onChange={(e) => setNewChatId(e.target.value)} placeholder="919876543210@c.us" className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-[var(--primary)]" />
            <button onClick={() => { if (!newChatId.trim()) return; setActiveChatId(newChatId.includes('@') ? newChatId.trim() : `${newChatId.replace(/\D/g, '')}@c.us`); setNewChatId(''); }} className="shrink-0 rounded-xl chip-pri px-3 py-1.5 text-xs font-semibold">Open</button>
          </div>
          <div className="max-h-[380px] space-y-1.5 overflow-y-auto">
            {chats.length === 0 ? (
              <div className="px-3 py-8 text-center text-xs text-[var(--muted)]">
                {activeInstance.state === 'authorized'
                  ? 'Syncing your WhatsApp chats… they will appear here automatically in a few seconds.'
                  : 'Scan QR in Lines first, or open any phone@c.us above.'}
              </div>
            ) : (
              chats.map((c) => {
                const st = getChatAutoStatus(activeInstance, c.chatId);
                const isExplicitPaused = (activeInstance.settings.pausedChats || []).includes(c.chatId);
                return (
                  <div
                    key={c.chatId}
                    className={`flex w-full items-center gap-2 rounded-2xl p-2 text-left text-xs transition ${c.chatId === activeChatId ? 'chip-pri' : 'hover:bg-[var(--bg)]/80'}`}
                  >
                    <button
                      type="button"
                      onClick={() => setActiveChatId(c.chatId)}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                    >
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg)] font-bold">
                        {c.name.slice(0, 2).toUpperCase()}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate font-semibold">{c.name}</span>
                          <span className={`shrink-0 rounded-full px-1.5 py-0.5 font-mono text-xs ${st.cls}`}>
                            {st.label}
                          </span>
                        </div>
                        <div className="truncate opacity-75">{c.lastMessage}</div>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => void toggleAuto(c.chatId, isExplicitPaused)}
                      title={isExplicitPaused ? 'Resume AI automation' : 'Pause AI automation'}
                      className="shrink-0 rounded-lg border border-[var(--border)] bg-[var(--bg)]/85 p-1.5 hover:border-[var(--primary)]"
                    >
                      {isExplicitPaused ? <Play className="h-3.5 w-3.5 text-[var(--success)]" /> : <Pause className="h-3.5 w-3.5 text-[var(--warning)]" />}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className={`bento flex-col overflow-hidden rounded-3xl lg:col-span-8 lg:flex ${activeChatId ? 'flex' : 'hidden'}`}>
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3 sm:px-5">
            <div className="flex min-w-0 items-center gap-2.5">
              {activeChatId && <button onClick={() => setActiveChatId('')} className="shrink-0 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-xs font-semibold lg:hidden">← Back</button>}
              <div className="min-w-0">
                <div className="truncate text-sm font-bold">{activeChatId || 'Select or open a chat'}</div>
                <div className="font-mono text-xs text-[var(--muted)]">Delay: {activeInstance.settings.delaySendMessagesMilliseconds}ms FIFO</div>
              </div>
            </div>
            {activeChatId && activeAuto && (
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => void toggleAuto(activeChatId, activeIsPausedExplicitly)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-mono text-xs font-semibold ${
                    activeIsPausedExplicitly ? 'chip-warn' : activeAuto.cls
                  }`}
                >
                  {activeIsPausedExplicitly ? (
                    <>
                      <Play className="h-3 w-3" /> Auto: PAUSED
                    </>
                  ) : (
                    <>
                      <Pause className="h-3 w-3" /> Auto: {activeAuto.label}
                    </>
                  )}
                </button>
                <span className="hidden rounded-full chip-dim px-2.5 py-0.5 text-xs sm:inline">
                  {activeChatId.endsWith('@g.us') ? 'Group' : 'Direct'}
                </span>
              </div>
            )}
          </div>
          <div className="min-h-[260px] max-h-[360px] flex-1 space-y-2.5 overflow-y-auto bg-[var(--bg)]/70 p-4">
            {messages.length === 0 ? <div className="py-16 text-center text-xs text-[var(--muted)]">No messages in this thread yet.</div> : messages.map((m) => (
              <div key={m.messageId} className={`flex ${m.direction === 'outgoing' ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-xs ${m.direction === 'outgoing' ? 'bg-[var(--primary)] text-[var(--primary-foreground)]' : 'border border-[var(--border)] bg-[var(--card)]'}`}>
                  <div>{m.textContent || `[${m.messageType}]`}</div>
                  <div className="mt-1 text-right font-mono opacity-75">{m.status}</div>
                </div>
              </div>
            ))}
          </div>
          <form onSubmit={handleSend} className="flex gap-2 border-t border-[var(--border)] p-3">
            <input value={draftMsg} onChange={(e) => setDraftMsg(e.target.value)} placeholder={activeChatId ? `Queue reply to ${activeChatId}...` : 'Enter chatId on left first...'} className="w-full rounded-full border border-[var(--border)] bg-[var(--bg)] px-4 py-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-[var(--primary)]" />
            <button type="submit" disabled={!activeChatId} className="shrink-0 rounded-full bg-[var(--primary)] px-5 py-2.5 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-45">Queue</button>
          </form>
        </div>
      </div>

      <div className="bento overflow-hidden rounded-3xl">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3">
          <h2 className="text-sm font-bold">Outgoing Anti-Ban Queue ({queueJobs.length})</h2>
          {queueJobs.length > 0 && (
            <button onClick={async () => { await api.clearQueue(activeInstance.id); onNotify('Cleared pending outgoing queue'); await loadData(); }} className="inline-flex items-center gap-1 rounded-full chip-err px-3 py-1 text-xs font-semibold">
              <Trash2 className="h-3 w-3" /> Clear
            </button>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-left text-xs">
            <thead className="border-b border-[var(--border)] bg-[var(--bg)]/60 text-[var(--muted)]">
              <tr>
                <th className="px-4 py-2">Job</th>
                <th className="px-4 py-2">Method</th>
                <th className="px-4 py-2">Chat ID</th>
                <th className="px-4 py-2">Scheduled</th>
                <th className="px-4 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {queueJobs.length === 0 ? <tr><td colSpan={5} className="px-4 py-6 text-center text-[var(--muted)]">Queue is clear.</td></tr> : queueJobs.map((j) => (
                <tr key={j.id}>
                  <td className="px-4 py-2 font-mono">#{j.id}</td>
                  <td className="px-4 py-2 font-mono">{j.jobType}</td>
                  <td className="px-4 py-2 font-mono">{j.chatId}</td>
                  <td className="px-4 py-2 font-mono text-[var(--muted)]">{new Date(j.scheduledAt).toTimeString().slice(0, 8)}</td>
                  <td className="px-4 py-2"><span className="rounded-full chip-warn px-2 py-0.5 font-mono">{j.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
