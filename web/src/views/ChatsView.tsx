import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCheck,
  Clock,
  Download,
  Megaphone,
  MessageSquare,
  PanelRight,
  Pause,
  Play,
  Plus,
  Search,
  Send,
  SlidersHorizontal,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { ChatMessage, ChatSummary, QueueJob, WaInstance } from '../types';

function isChannelId(chatId: string): boolean {
  return chatId.endsWith('@newsletter');
}

function formatCleanPhone(chatId: string): string {
  const num = chatId.split('@')[0];
  if (chatId.endsWith('@c.us') && /^91\d{10}$/.test(num)) {
    return `+91 ${num.slice(2, 7)} ${num.slice(7)}`;
  }
  if (chatId.endsWith('@c.us') && /^\d{8,15}$/.test(num)) {
    return `+${num}`;
  }
  return num;
}

function isChatPausedNow(inst: WaInstance, chatId: string): boolean {
  if ((inst.settings.pausedChats || []).includes(chatId)) return true;
  const until = inst.settings.pausedUntil?.[chatId];
  return typeof until === 'number' && until > Date.now();
}

function getChatAutoStatus(inst: WaInstance, chatId: string): {
  label: string;
  cls: string;
  dot: string;
  quiet?: boolean;
} {
  if (isChannelId(chatId)) {
    return { label: 'Channel', cls: 'badge-neutral', dot: 'bg-zinc-500' };
  }
  const s = inst.settings;
  if (s.ignoreGroups === 'yes' && chatId.endsWith('@g.us')) {
    return { label: 'Groups off', cls: 'badge-neutral', dot: 'bg-zinc-500' };
  }
  if ((s.pausedChats || []).includes(chatId)) {
    return { label: 'Paused', cls: 'badge-warn', dot: 'bg-[var(--warn-dot)]' };
  }
  const until = s.pausedUntil?.[chatId];
  if (typeof until === 'number' && until > Date.now()) {
    const mins = Math.max(1, Math.ceil((until - Date.now()) / 60_000));
    return { label: `Paused ${mins}m`, cls: 'badge-warn', dot: 'bg-[var(--warn-dot)]' };
  }
  const mode = s.automationMode || 'all';
  if (mode === 'allowlist') {
    return (s.automationAllowlist || []).includes(chatId)
      ? { label: 'AI On', cls: 'badge-ok', dot: 'bg-[var(--ok-dot)]' }
      : { label: 'AI Off', cls: 'badge-neutral', dot: 'bg-zinc-600', quiet: true };
  }
  if (mode === 'blocklist' && (s.automationBlocklist || []).includes(chatId)) {
    return { label: 'Blocked', cls: 'badge-err', dot: 'bg-[var(--err-dot)]' };
  }
  return { label: 'AI On', cls: 'badge-ok', dot: 'bg-[var(--ok-dot)]', quiet: true };
}

function formatTime(sec: number): string {
  if (!sec) return '';
  return new Date(sec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatDayLabel(sec: number): string {
  if (!sec) return '';
  const d = new Date(sec * 1000);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return 'Today';
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  if (d.toDateString() === yest.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatListTime(sec: number): string {
  if (!sec) return '';
  const d = new Date(sec * 1000);
  if (d.toDateString() === new Date().toDateString()) return formatTime(sec);
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

function MessageTick({ status }: { status: string }) {
  if (status === 'queued') return <Clock className="h-3 w-3 opacity-60" />;
  if (status === 'failed') return <AlertCircle className="h-3 w-3 text-[var(--err-fg)]" />;
  if (status === 'read') return <CheckCheck className="h-3.5 w-3.5 text-[#34d399]" />;
  if (status === 'delivered') return <CheckCheck className="h-3.5 w-3.5 opacity-75" />;
  return <Check className="h-3.5 w-3.5 opacity-75" />;
}

function ChatAvatar({
  instanceId,
  chatId,
  name,
  isGroup,
  authorized,
  size = 'md',
}: {
  instanceId: number;
  chatId: string;
  name: string;
  isGroup: boolean;
  authorized: boolean;
  size?: 'md' | 'lg';
}) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setUrl('');
    setFailed(false);
    if (!authorized || !chatId) return;
    let active = true;
    void api
      .getAvatar(instanceId, chatId)
      .then((res) => {
        if (active && res.urlAvatar) setUrl(res.urlAvatar);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [instanceId, chatId, authorized]);

  const dim = size === 'lg' ? 'h-12 w-12 text-sm' : 'h-9 w-9 text-[11px]';

  if (url && !failed) {
    return (
      <img
        src={url}
        alt={name}
        onError={() => setFailed(true)}
        className={`${dim} shrink-0 rounded-full object-cover ring-1 ring-white/10`}
      />
    );
  }
  return (
    <div
      className={`${dim} flex shrink-0 items-center justify-center rounded-full bg-[var(--elevated)] font-semibold text-[var(--fg-secondary)] ring-1 ring-white/10`}
    >
      {isChannelId(chatId) ? (
        <Megaphone className="h-4 w-4 text-[var(--muted)]" />
      ) : isGroup ? (
        <Users className="h-4 w-4 text-[var(--accent-text)]" />
      ) : (
        name.slice(0, 2).toUpperCase()
      )}
    </div>
  );
}

export function ChatsView({
  instances,
  activeInstance,
  liveMessageSeq = 0,
  onSelectInstance,
  onOpenAutomation,
  onRefresh,
  onNotify,
}: {
  instances: WaInstance[];
  activeInstance: WaInstance | null;
  liveMessageSeq?: number;
  onSelectInstance: (id: number) => void;
  onOpenAutomation: () => void;
  onRefresh: () => void;
  onNotify: (msg: string) => void;
}) {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [activeChatId, setActiveChatId] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [queueJobs, setQueueJobs] = useState<QueueJob[]>([]);
  const [search, setSearch] = useState('');
  const [chatFilter, setChatFilter] = useState<'all' | 'direct' | 'groups' | 'channels' | 'contacts'>('all');
  const [visibleCount, setVisibleCount] = useState(150);
  const [paneTab, setPaneTab] = useState<'chats' | 'queue'>('chats');
  const [showInspector, setShowInspector] = useState(true);
  const [mobileInspector, setMobileInspector] = useState(false);
  const [showNewChat, setShowNewChat] = useState(false);
  const [newChatId, setNewChatId] = useState('');
  const [draftMsg, setDraftMsg] = useState('');
  const threadRef = useRef<HTMLDivElement | null>(null);
  const activeChatIdRef = useRef(activeChatId);
  activeChatIdRef.current = activeChatId;

  const isAuth = activeInstance?.state === 'authorized';

  const loadData = useCallback(async () => {
    if (!activeInstance) return;
    const currentChat = activeChatIdRef.current;
    const [c, q, m] = await Promise.all([
      api.listChats(activeInstance.id).catch(() => []),
      api.listQueue(activeInstance.id).catch(() => []),
      currentChat ? api.listChatMessages(activeInstance.id, currentChat).catch(() => null) : Promise.resolve(null),
    ]);
    setChats(c);
    setQueueJobs(q);
    if (m) setMessages(m);
    const firstActive = c.find((x) => !isChannelId(x.chatId) && x.messageCount > 0) || c[0];
    if (!currentChat && firstActive && window.innerWidth >= 1024) setActiveChatId(firstActive.chatId);
  }, [activeInstance?.id]);

  // Initial load + gentle 30s safety poll (paused when tab hidden — SSE handles instant updates!)
  useEffect(() => {
    setChats([]);
    setQueueJobs([]);
    setMessages([]);
    void loadData();
    const id = window.setInterval(() => {
      if (!document.hidden) void loadData();
    }, 30_000);
    const onVisible = () => {
      if (!document.hidden) void loadData();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [activeInstance?.id, loadData]);

  // Debounced refresh on SSE incoming/outgoing message events
  useEffect(() => {
    if (liveMessageSeq <= 0) return;
    const t = window.setTimeout(() => void loadData(), 400);
    return () => clearTimeout(t);
  }, [liveMessageSeq, loadData]);

  useEffect(() => {
    if (!activeInstance || !activeChatId) {
      setMessages([]);
      return;
    }
    void api.listChatMessages(activeInstance.id, activeChatId).then(setMessages).catch(() => {});
    if (activeInstance.state === 'authorized') {
      void api.markChatRead(activeInstance.id, activeChatId).catch(() => {});
    }
  }, [activeInstance?.id, activeInstance?.state, activeChatId]);

  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    if (nearBottom || messages.length <= 20) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, activeChatId]);

  useEffect(() => {
    setVisibleCount(150);
  }, [chatFilter, search, activeInstance?.id]);

  const realChatCount = useMemo(
    () => chats.filter((c) => !isChannelId(c.chatId) && c.messageCount > 0).length,
    [chats]
  );
  const channelCount = useMemo(() => chats.filter((c) => isChannelId(c.chatId)).length, [chats]);
  const contactOnlyCount = useMemo(
    () => chats.filter((c) => !isChannelId(c.chatId) && c.messageCount === 0).length,
    [chats]
  );

  const filteredChats = useMemo(() => {
    const q = search.trim().toLowerCase();
    return chats.filter((c) => {
      const isChan = isChannelId(c.chatId);
      if (q) {
        return (
          c.name.toLowerCase().includes(q) ||
          c.chatId.toLowerCase().includes(q) ||
          c.lastMessage.toLowerCase().includes(q)
        );
      }
      if (chatFilter === 'channels') return isChan;
      if (isChan) return false;
      if (chatFilter === 'contacts') return c.messageCount === 0;
      if (c.messageCount === 0) return false;
      if (chatFilter === 'direct' && c.isGroup) return false;
      if (chatFilter === 'groups' && !c.isGroup) return false;
      return true;
    });
  }, [chats, search, chatFilter]);

  const activeChatSummary = useMemo(
    () => chats.find((c) => c.chatId === activeChatId) || null,
    [chats, activeChatId]
  );

  if (!activeInstance) {
    return (
      <div className="panel m-4 rounded-xl p-12 text-center text-xs text-[var(--muted)]">
        Add a WhatsApp number first to view real synced conversations.
      </div>
    );
  }

  const handleSend = async (e: FormEvent) => {
    e.preventDefault();
    const target = (activeChatId || newChatId).trim();
    const text = draftMsg.trim();
    if (!target || !text) return;

    const resolvedId = target.includes('@') ? target : `${target.replace(/\D/g, '')}@c.us`;
    // Optimistic bubble for instant 0ms chat feel
    const optimisticId = `tmp_${Date.now()}`;
    const optimistic: ChatMessage = {
      messageId: optimisticId,
      chatId: resolvedId,
      direction: 'outgoing',
      senderName: null,
      messageType: 'sendMessage',
      textContent: text,
      status: 'queued',
      timestampSec: Math.floor(Date.now() / 1000),
    };
    setDraftMsg('');
    setMessages((prev) => [...prev, optimistic]);
    if (!activeChatId && newChatId.trim()) {
      setActiveChatId(resolvedId);
      setNewChatId('');
      setShowNewChat(false);
    }

    try {
      await api.sendChat(activeInstance.id, resolvedId, text);
      await loadData();
      setMessages(await api.listChatMessages(activeInstance.id, resolvedId));
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.messageId !== optimisticId));
      setDraftMsg(text);
      onNotify(err instanceof Error ? err.message : 'Send failed');
    }
  };

  const toggleAuto = async (
    chatId: string,
    action: 'pause' | 'resume' | 'allow' | 'removeAllow' | 'block' | 'removeBlock'
  ) => {
    try {
      await api.toggleChatAutomation(activeInstance.id, chatId, action);
      const labels: Record<typeof action, string> = {
        pause: 'AI paused for this chat',
        resume: 'AI resumed for this chat',
        allow: 'Added to AI allowlist',
        removeAllow: 'Removed from AI allowlist',
        block: 'Blocked AI for this chat',
        removeBlock: 'Unblocked AI for this chat',
      };
      onNotify(labels[action]);
      onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed updating automation');
    }
  };

  const autoMode = activeInstance.settings.automationMode || 'all';
  const allowList = activeInstance.settings.automationAllowlist || [];
  const blockList = activeInstance.settings.automationBlocklist || [];
  const activeAuto = activeChatId ? getChatAutoStatus(activeInstance, activeChatId) : null;
  const activeIsPaused = activeChatId ? isChatPausedNow(activeInstance, activeChatId) : false;
  const activeIsAllowed = activeChatId ? allowList.includes(activeChatId) : false;
  const activeIsBlocked = activeChatId ? blockList.includes(activeChatId) : false;
  const activeDisplayName =
    activeChatSummary?.name || (activeChatId ? formatCleanPhone(activeChatId) : 'Select a chat');
  const isGroupActive = activeChatId.endsWith('@g.us');
  const isChannelActive = isChannelId(activeChatId);

  const InspectorContent = (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-4 text-xs">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
          AI Controls
        </span>
        <button
          type="button"
          onClick={() => {
            setMobileInspector(false);
            setShowInspector(false);
          }}
          className="btn-ghost rounded-md p-1"
          aria-label="Close AI Controls"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {activeChatId && (
        <div className="surface-inset flex flex-col items-center gap-2 rounded-xl p-4 text-center">
          <ChatAvatar
            instanceId={activeInstance.id}
            chatId={activeChatId}
            name={activeDisplayName}
            isGroup={isGroupActive}
            authorized={Boolean(isAuth)}
            size="lg"
          />
          <div className="w-full min-w-0">
            <div className="truncate text-sm font-semibold text-[var(--fg)]">
              {activeDisplayName}
            </div>
            <div className="truncate font-mono text-[11px] text-[var(--muted)]">
              {isChannelActive
                ? 'WhatsApp Channel'
                : isGroupActive
                ? 'Group conversation'
                : formatCleanPhone(activeChatId)}
            </div>
          </div>
          {activeAuto && (
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[10px] ${activeAuto.cls}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${activeAuto.dot}`} />
              {activeAuto.label}
            </span>
          )}
        </div>
      )}

      {activeChatId && !isChannelActive && (
        <div className="surface-inset space-y-2 rounded-xl p-3">
          <div className="text-[11px] font-medium text-[var(--muted)]">This Conversation</div>
          {autoMode === 'allowlist' ? (
            <button
              type="button"
              onClick={() => void toggleAuto(activeChatId, activeIsAllowed ? 'removeAllow' : 'allow')}
              className={`flex w-full items-center justify-center gap-1.5 rounded-lg py-2 font-medium ${
                activeIsAllowed ? 'badge-ok' : 'btn-primary'
              }`}
            >
              {activeIsAllowed ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
              {activeIsAllowed ? 'AI Allowed (Tap to remove)' : 'Allow AI for this chat'}
            </button>
          ) : autoMode === 'blocklist' ? (
            <button
              type="button"
              onClick={() => void toggleAuto(activeChatId, activeIsBlocked ? 'removeBlock' : 'block')}
              className={`flex w-full items-center justify-center gap-1.5 rounded-lg py-2 font-medium ${
                activeIsBlocked ? 'btn-primary' : 'btn-danger'
              }`}
            >
              {activeIsBlocked ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
              {activeIsBlocked ? 'Unblock AI' : 'Block AI'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void toggleAuto(activeChatId, activeIsPaused ? 'resume' : 'pause')}
              className={`flex w-full items-center justify-center gap-1.5 rounded-lg py-2 font-medium ${
                activeIsPaused ? 'btn-primary' : 'btn-secondary'
              }`}
            >
              {activeIsPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
              {activeIsPaused ? 'Resume AI now' : 'Pause AI'}
            </button>
          )}
        </div>
      )}

      {isChannelActive && (
        <div className="surface-inset rounded-xl p-3 text-xs text-[var(--muted)]">
          WhatsApp Channels are permanently excluded from n8n webhooks and AI replies.
        </div>
      )}

      <div className="surface-inset space-y-2.5 rounded-xl p-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-[var(--muted)]">Bot Mode</span>
          <span className="font-mono text-[11px] text-[var(--fg)]">
            {autoMode === 'allowlist'
              ? `Only (${allowList.length})`
              : autoMode === 'blocklist'
              ? `Block (${blockList.length})`
              : 'All Chats'}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-[var(--muted)]">n8n Webhook</span>
          <span className={`font-mono text-[11px] ${activeInstance.settings.webhookUrl ? 'text-[var(--accent-text)]' : 'text-[var(--muted)]'}`}>
            {activeInstance.settings.webhookUrl ? 'Active' : 'Not set'}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-[var(--muted)]">Ignore Groups</span>
          <span className="font-mono text-[11px] text-[var(--fg-secondary)]">
            {activeInstance.settings.ignoreGroups === 'yes' ? 'ON' : 'OFF'}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-[var(--muted)]">Auto-pause</span>
          <span className="font-mono text-[11px] text-[var(--fg-secondary)]">
            {activeInstance.settings.autoPauseOnManualReply === 'yes'
              ? `${activeInstance.settings.autoPauseDurationMinutes || 30}m`
              : 'OFF'}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-[var(--muted)]">Queue</span>
          <span className="font-mono text-[11px] text-[var(--fg-secondary)]">
            {queueJobs.length} pending
          </span>
        </div>
      </div>

      <button
        type="button"
        onClick={() => {
          setMobileInspector(false);
          onOpenAutomation();
        }}
        className="btn-secondary flex w-full items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-medium"
      >
        <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--accent-text)]" />
        Edit Filters &amp; Webhook
      </button>
    </div>
  );

  return (
    <div className="flex h-[calc(100dvh-122px)] min-h-[480px] flex-col overflow-hidden bg-[var(--card)] sm:rounded-xl sm:border sm:border-[var(--border)] md:h-[calc(100dvh-80px)]">
      {paneTab === 'chats' ? (
        <div className="flex min-h-0 flex-1">
          {/* PANE 1: Clean Conversation List */}
          <div
            className={`min-h-0 w-full flex-col border-r border-[var(--border)] bg-[var(--sidebar)] lg:flex lg:w-[300px] lg:shrink-0 ${
              activeChatId ? 'hidden' : 'flex'
            }`}
          >
            {/* Compact List Header */}
            <div className="space-y-2.5 border-b border-[var(--border)] p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="surface-inset inline-flex rounded-lg p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setPaneTab('chats')}
                    className="rounded-md bg-[var(--elevated)] px-2.5 py-1 font-medium text-[var(--fg)]"
                  >
                    Chats
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaneTab('queue')}
                    className="rounded-md px-2.5 py-1 font-medium text-[var(--muted)] hover:text-[var(--fg-secondary)]"
                  >
                    Queue ({queueJobs.length})
                  </button>
                </div>
                <div className="flex items-center gap-1">
                  {instances.length > 1 && (
                    <select
                      value={activeInstance.id}
                      onChange={(e) => {
                        setActiveChatId('');
                        onSelectInstance(Number(e.target.value));
                      }}
                      className="input-field rounded-lg px-2 py-1 font-mono text-[10px]"
                    >
                      {instances.map((i) => (
                        <option key={i.id} value={i.id}>
                          #{i.id}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowNewChat((v) => !v)}
                    className="btn-secondary flex h-7 w-7 items-center justify-center rounded-lg"
                    title="Start new chat"
                    aria-label="New chat"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search chats or contacts..."
                  className="input-field w-full rounded-lg py-1.5 pl-8 pr-7 text-xs"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    aria-label="Clear search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--fg)]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              {showNewChat && (
                <div className="flex gap-1.5">
                  <input
                    value={newChatId}
                    onChange={(e) => setNewChatId(e.target.value)}
                    placeholder="919876543210"
                    className="input-field w-full rounded-lg px-2.5 py-1.5 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!newChatId.trim()) return;
                      setActiveChatId(
                        newChatId.includes('@') ? newChatId.trim() : `${newChatId.replace(/\D/g, '')}@c.us`
                      );
                      setNewChatId('');
                      setShowNewChat(false);
                    }}
                    className="btn-primary shrink-0 rounded-lg px-3 py-1.5 text-xs"
                  >
                    Open
                  </button>
                </div>
              )}

              <div className="no-scrollbar flex items-center gap-1 overflow-x-auto">
                {([
                  { id: 'all', label: `All (${realChatCount})` },
                  { id: 'direct', label: 'Direct' },
                  { id: 'groups', label: 'Groups' },
                  ...(channelCount > 0 ? [{ id: 'channels' as const, label: `Channels (${channelCount})` }] : []),
                  { id: 'contacts', label: `Contacts (${contactOnlyCount})` },
                ] as Array<{ id: 'all' | 'direct' | 'groups' | 'channels' | 'contacts'; label: string }>).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setChatFilter(tab.id)}
                    className={`shrink-0 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium transition ${
                      chatFilter === tab.id
                        ? 'bg-white/[0.09] text-[var(--fg)]'
                        : 'text-[var(--muted)] hover:text-[var(--fg-secondary)]'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Clean Calm Chat Rows (no button clutter!) */}
            <div className="flex-1 overflow-y-auto p-1.5">
              {filteredChats.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 px-5 py-16 text-center">
                  <MessageSquare className="h-6 w-6 text-[var(--muted)]" />
                  <p className="text-xs text-[var(--muted)]">
                    {search.trim()
                      ? 'No chats or contacts match.'
                      : chatFilter === 'contacts'
                      ? 'No extra contacts synced yet.'
                      : isAuth
                      ? 'No chats in this filter yet.'
                      : 'Scan QR in Numbers to sync WhatsApp chats.'}
                  </p>
                </div>
              ) : (
                <>
                  {filteredChats.slice(0, visibleCount).map((c) => {
                    const st = getChatAutoStatus(activeInstance, c.chatId);
                    const isChan = isChannelId(c.chatId);
                    const selected = c.chatId === activeChatId;
                    const displayName =
                      c.name.startsWith('+') && c.chatId.endsWith('@c.us')
                        ? formatCleanPhone(c.chatId)
                        : c.name;
                    return (
                      <button
                        key={c.chatId}
                        type="button"
                        onClick={() => setActiveChatId(c.chatId)}
                        className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-left transition ${
                          selected ? 'bg-[var(--accent-soft)]' : 'hover:bg-white/[0.04]'
                        }`}
                      >
                        <ChatAvatar
                          instanceId={activeInstance.id}
                          chatId={c.chatId}
                          name={displayName}
                          isGroup={c.isGroup}
                          authorized={Boolean(isAuth)}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`truncate text-[13px] font-medium ${
                                selected ? 'text-[var(--fg)]' : 'text-[var(--fg)]'
                              }`}
                            >
                              {displayName}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-[var(--muted)]">
                              {formatListTime(c.lastTimestampSec)}
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-center justify-between gap-1.5">
                            <span className="truncate text-xs text-[var(--muted)]">
                              {c.messageCount > 0 && c.lastDirection === 'outgoing' ? 'You: ' : ''}
                              {c.lastMessage}
                            </span>
                            {!st.quiet && !isChan && (
                              <span
                                className={`h-2 w-2 shrink-0 rounded-full ${st.dot}`}
                                title={st.label}
                              />
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                  {filteredChats.length > visibleCount && (
                    <div className="p-2">
                      <button
                        type="button"
                        onClick={() => setVisibleCount((n) => n + 200)}
                        className="btn-secondary w-full rounded-lg py-1.5 text-xs font-medium"
                      >
                        Show more ({filteredChats.length - visibleCount} remaining)
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {/* PANE 2: Pure Live WhatsApp Thread */}
          <div
            className={`min-h-0 flex-1 flex-col bg-[var(--bg)] ${
              activeChatId ? 'flex' : 'hidden lg:flex'
            }`}
          >
            {/* Thread Header */}
            <div className="flex h-[56px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--card)] px-3 sm:px-4">
              <div className="flex min-w-0 items-center gap-2.5">
                {activeChatId && (
                  <button
                    type="button"
                    onClick={() => setActiveChatId('')}
                    className="btn-ghost flex h-8 w-8 shrink-0 items-center justify-center rounded-lg lg:hidden"
                    aria-label="Back to chats"
                  >
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                )}
                {activeChatId && (
                  <ChatAvatar
                    instanceId={activeInstance.id}
                    chatId={activeChatId}
                    name={activeDisplayName}
                    isGroup={isGroupActive}
                    authorized={Boolean(isAuth)}
                  />
                )}
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-semibold text-[var(--fg)]">
                    {activeDisplayName}
                  </div>
                  <div className="truncate font-mono text-[11px] text-[var(--muted)]">
                    {activeChatId
                      ? isChannelActive
                        ? 'Channel · AI off'
                        : isGroupActive
                        ? 'Group chat'
                        : formatCleanPhone(activeChatId)
                      : 'Choose a conversation'}
                  </div>
                </div>
              </div>

              {activeChatId && (
                <div className="flex shrink-0 items-center gap-1.5">
                  {activeAuto && !isChannelActive && (
                    <span className={`hidden items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[10px] sm:inline-flex ${activeAuto.cls}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${activeAuto.dot}`} />
                      {activeAuto.label}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      if (window.innerWidth >= 1280) setShowInspector((v) => !v);
                      else setMobileInspector(true);
                    }}
                    className="btn-secondary inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
                    aria-label="Toggle AI Controls"
                    title="AI Controls"
                  >
                    <PanelRight className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                    <span className="hidden sm:inline">AI</span>
                  </button>
                </div>
              )}
            </div>

            {/* Messages */}
            <div ref={threadRef} className="chat-wallpaper flex-1 space-y-1.5 overflow-y-auto px-3 py-4 sm:px-6">
              {messages.length === 0 ? (
                <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-2 text-center text-xs text-[var(--muted)]">
                  <MessageSquare className="h-6 w-6 opacity-40" />
                  <span>
                    {activeChatId
                      ? 'No messages synced in this chat yet.'
                      : 'Select a chat to view messages.'}
                  </span>
                </div>
              ) : (
                messages.map((m, idx) => {
                  const day = formatDayLabel(m.timestampSec);
                  const prevDay = idx > 0 ? formatDayLabel(messages[idx - 1].timestampSec) : '';
                  const showDate = day && day !== prevDay;
                  const isOut = m.direction === 'outgoing';
                  const mediaUrl = m.mediaUrl ? api.mediaSrc(activeInstance.id, m.mediaUrl) : null;
                  const isImg = Boolean(mediaUrl && m.mediaMime?.startsWith('image/'));

                  return (
                    <div key={m.messageId}>
                      {showDate && (
                        <div className="my-3 flex justify-center">
                          <span className="rounded-full bg-[var(--elevated)] px-3 py-0.5 font-mono text-[10px] text-[var(--muted)]">
                            {day}
                          </span>
                        </div>
                      )}
                      <div className={`flex ${isOut ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`max-w-[85%] space-y-1 rounded-2xl px-3.5 py-2 text-[13px] leading-snug sm:max-w-[68%] ${
                            isOut
                              ? 'rounded-br-sm border border-[var(--bubble-out-border)] bg-[var(--bubble-out-bg)] text-[var(--bubble-out-fg)]'
                              : 'rounded-bl-sm bg-[var(--elevated)] text-[var(--fg)]'
                          }`}
                        >
                          {!isOut && isGroupActive && m.senderName && (
                            <div className="text-[11px] font-medium text-[var(--accent-text)]">
                              {m.senderName}
                            </div>
                          )}
                          {isImg && mediaUrl && (
                            <img
                              src={mediaUrl}
                              alt={m.mediaName || 'WhatsApp image'}
                              className="max-h-64 rounded-xl object-cover"
                            />
                          )}
                          {mediaUrl && !isImg && (
                            <a
                              href={mediaUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 rounded-lg bg-black/30 px-2.5 py-1.5 text-xs underline"
                            >
                              <Download className="h-3.5 w-3.5" />
                              {m.mediaName || 'Download attachment'}
                            </a>
                          )}
                          {m.textContent && (
                            <div className="whitespace-pre-wrap break-words">{m.textContent}</div>
                          )}
                          <div
                            className={`flex items-center justify-end gap-1 font-mono text-[10px] ${
                              isOut ? 'text-emerald-200/60' : 'text-[var(--muted)]'
                            }`}
                          >
                            <span>{formatTime(m.timestampSec)}</span>
                            {isOut && <MessageTick status={m.status} />}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Clean Rounded Composer */}
            <form
              onSubmit={handleSend}
              className="flex shrink-0 items-center gap-2 border-t border-[var(--border)] bg-[var(--card)] px-3 py-2.5 sm:px-4"
            >
              <input
                value={draftMsg}
                onChange={(e) => setDraftMsg(e.target.value)}
                placeholder={
                  !activeChatId
                    ? 'Select a chat first...'
                    : isAuth
                    ? `Message ${activeDisplayName}...`
                    : 'Scan QR in Numbers to send messages'
                }
                disabled={!activeChatId && !newChatId}
                className="input-field flex-1 rounded-full px-4 py-2 text-[13px] disabled:opacity-40"
              />
              <button
                type="submit"
                disabled={!draftMsg.trim() || (!activeChatId && !newChatId)}
                className="btn-primary flex h-9 w-9 shrink-0 items-center justify-center rounded-full sm:w-auto sm:gap-1.5 sm:px-4"
                aria-label="Send message"
              >
                <Send className="h-3.5 w-3.5" />
                <span className="hidden text-xs sm:inline">Send</span>
              </button>
            </form>
          </div>

          {/* PANE 3: Desktop Right AI Control Sidecar */}
          {showInspector && (
            <aside className="hidden w-[272px] shrink-0 border-l border-[var(--border)] bg-[var(--sidebar)] xl:flex xl:flex-col">
              {InspectorContent}
            </aside>
          )}
        </div>
      ) : (
        /* Outgoing Queue View */
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setPaneTab('chats')}
                className="btn-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Back to Chats
              </button>
              <h2 className="text-sm font-semibold text-[var(--fg)]">
                Outgoing Queue ({queueJobs.length})
              </h2>
            </div>
            {queueJobs.length > 0 && (
              <button
                type="button"
                onClick={async () => {
                  await api.clearQueue(activeInstance.id);
                  setQueueJobs([]);
                  onNotify('Cleared pending queue');
                }}
                className="btn-danger inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium"
              >
                <Trash2 className="h-3.5 w-3.5" /> Clear All
              </button>
            )}
          </div>

          <div className="flex-1 overflow-auto p-4">
            {queueJobs.length === 0 ? (
              <div className="flex h-48 items-center justify-center text-xs text-[var(--muted)]">
                No pending outgoing messages.
              </div>
            ) : (
              <div className="space-y-2">
                {queueJobs.map((j) => (
                  <div
                    key={j.id}
                    className="surface-inset flex flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-3 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-mono text-[11px] text-[var(--fg)]">{j.chatId}</div>
                      <div className="font-mono text-[11px] text-[var(--muted)]">
                        {j.jobType} · scheduled {new Date(j.scheduledAt).toTimeString().slice(0, 8)}
                      </div>
                    </div>
                    <span className="badge-warn rounded-full px-2.5 py-0.5 font-mono text-[10px]">
                      {j.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Mobile / Tablet Slide-over AI Controls Drawer */}
      {mobileInspector && (
        <div className="fixed inset-0 z-50 flex justify-end xl:hidden">
          <div className="fixed inset-0 bg-black/70 backdrop-blur-[2px]" onClick={() => setMobileInspector(false)} />
          <div className="relative z-10 h-full w-[290px] max-w-[88vw] border-l border-[var(--border)] bg-[var(--sidebar)] shadow-2xl">
            {InspectorContent}
          </div>
        </div>
      )}
    </div>
  );
}
