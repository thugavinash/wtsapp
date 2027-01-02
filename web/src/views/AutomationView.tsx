import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Download, Filter, RefreshCw, Send, Shield, Webhook, X } from 'lucide-react';
import { api } from '../api';
import type {
  AuditEvent,
  AutomationMode,
  ChatSummary,
  InstanceSettings,
  WaInstance,
  WebhookDelivery,
} from '../types';

const TRIGGERS: Array<{ key: keyof InstanceSettings; label: string; event: string }> = [
  { key: 'incomingWebhook', label: 'Message Received', event: 'incomingMessageReceived' },
  { key: 'outgoingMessageWebhook', label: 'Sent from Phone', event: 'outgoingMessageReceived' },
  { key: 'outgoingAPIMessageWebhook', label: 'Sent via API', event: 'outgoingAPIMessageReceived' },
  { key: 'outgoingWebhook', label: 'Delivery & Read Receipts', event: 'outgoingMessageStatus' },
  { key: 'stateWebhook', label: 'Connection State Change', event: 'stateInstanceChanged' },
  { key: 'editedMessageWebhook', label: 'Message Edited', event: 'editedMessageReceived' },
  { key: 'deletedMessageWebhook', label: 'Message Deleted', event: 'deletedMessageReceived' },
  { key: 'incomingCallWebhook', label: 'Incoming Call', event: 'incomingCall' },
];

type AutoTab = 'filter' | 'safety' | 'logs';

export function AutomationView({
  instances,
  activeInstance,
  publicBaseUrl,
  onSelectInstance,
  onRefresh,
  onNotify,
}: {
  instances: WaInstance[];
  activeInstance: WaInstance | null;
  publicBaseUrl: string;
  onSelectInstance: (id: number) => void;
  onRefresh: () => void;
  onNotify: (msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<AutoTab>('filter');
  const [draft, setDraft] = useState<InstanceSettings | null>(
    activeInstance ? { ...activeInstance.settings } : null
  );
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditEvent[]>([]);
  const [syncedChats, setSyncedChats] = useState<ChatSummary[]>([]);
  const [pingResult, setPingResult] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [listInput, setListInput] = useState('');
  const [dirtyBaseId, setDirtyBaseId] = useState<number | null>(activeInstance?.id ?? null);
  const [lastSyncedJson, setLastSyncedJson] = useState<string>(
    activeInstance ? JSON.stringify(activeInstance.settings) : ''
  );

  useEffect(() => {
    setDraft(activeInstance ? { ...activeInstance.settings } : null);
    setDirtyBaseId(activeInstance?.id ?? null);
    setLastSyncedJson(activeInstance ? JSON.stringify(activeInstance.settings) : '');
    setDeliveries([]);
    setSyncedChats([]);
    setPingResult(null);
    if (activeInstance) {
      void api.listDeliveries(activeInstance.id).then(setDeliveries).catch(() => {});
      void api.listChats(activeInstance.id).then(setSyncedChats).catch(() => {});
    }
    void api.listAudit(25).then(setAuditLogs).catch(() => {});
  }, [activeInstance?.id]);

  // Keep draft synced with external setting updates when user has NO unsaved local edits
  const serverSettingsJson = activeInstance ? JSON.stringify(activeInstance.settings) : '';
  useEffect(() => {
    if (!activeInstance || dirtyBaseId !== activeInstance.id) return;
    if (serverSettingsJson === lastSyncedJson) return;
    const localChanged = draft ? JSON.stringify(draft) !== lastSyncedJson : false;
    if (!localChanged) {
      setDraft({ ...activeInstance.settings });
      setLastSyncedJson(serverSettingsJson);
    }
  }, [serverSettingsJson, lastSyncedJson, dirtyBaseId, activeInstance, draft]);

  const downloadN8nWorkflow = () => {
    if (!activeInstance) return;
    const base = publicBaseUrl || window.location.origin;
    const workflow = {
      name: `PINGBOX WhatsApp Bot (${activeInstance.name} #${activeInstance.id})`,
      nodes: [
        {
          id: 'webhook-in',
          name: 'PINGBOX Webhook',
          type: 'n8n-nodes-base.webhook',
          typeVersion: 2,
          position: [200, 300],
          parameters: {
            httpMethod: 'POST',
            path: `pingbox-${activeInstance.id}`,
            options: {},
          },
        },
        {
          id: 'filter-msg',
          name: 'Only Incoming Text',
          type: 'n8n-nodes-base.if',
          typeVersion: 2,
          position: [440, 300],
          parameters: {
            conditions: {
              string: [
                {
                  value1: '={{ $json.body.typeWebhook }}',
                  operation: 'equals',
                  value2: 'incomingMessageReceived',
                },
              ],
            },
          },
        },
        {
          id: 'send-reply',
          name: 'PINGBOX Reply',
          type: 'n8n-nodes-base.httpRequest',
          typeVersion: 4.2,
          position: [700, 260],
          parameters: {
            method: 'POST',
            url: `${base}/waInstance${activeInstance.id}/sendMessage/${activeInstance.apiToken}`,
            sendBody: true,
            specifyBody: 'json',
            jsonBody:
              '={{ { chatId: $json.body.senderData.chatId, message: "Got your message: " + ($json.body.messageData.textMessageData?.textMessage || $json.body.messageData.extendedTextMessageData?.text || "") } }}',
          },
        },
      ],
      connections: {
        'PINGBOX Webhook': { main: [[{ node: 'Only Incoming Text', type: 'main', index: 0 }]] },
        'Only Incoming Text': { main: [[{ node: 'PINGBOX Reply', type: 'main', index: 0 }]] },
      },
      active: false,
    };
    const blob = new Blob([JSON.stringify(workflow, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pingbox-n8n-${activeInstance.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify('Downloaded importable n8n workflow (.json)');
  };

  if (!activeInstance || !draft) {
    return (
      <div className="panel rounded-xl p-12 text-center text-xs text-[var(--muted)]">
        Add a WhatsApp number first to configure n8n automation and chat filters.
      </div>
    );
  }

  const toggleFlag = (key: keyof InstanceSettings) => {
    setDraft({ ...draft, [key]: draft[key] === 'yes' ? 'no' : 'yes' });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.updateSettings(activeInstance.id, draft);
      setLastSyncedJson(JSON.stringify(draft));
      onNotify(`Saved automation settings for ${activeInstance.name}`);
      onRefresh();
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handlePing = async () => {
    setPingResult('Sending test webhook...');
    try {
      const res = await api.testWebhook(activeInstance.id, draft.webhookUrl, draft.webhookUrlToken);
      setPingResult(JSON.stringify(res, null, 2));
      onNotify(`Test webhook → HTTP ${res.statusCode} (${res.latencyMs}ms)`);
      setDeliveries(await api.listDeliveries(activeInstance.id));
    } catch (e) {
      setPingResult(`Error: ${e instanceof Error ? e.message : 'Test failed'}`);
    }
  };

  const normalizeChat = (raw: string) => {
    const t = raw.trim();
    if (!t) return '';
    if (t.endsWith('@c.us') || t.endsWith('@g.us') || t.endsWith('@lid')) return t;
    const digits = t.replace(/\D/g, '');
    return digits ? `${digits}@c.us` : '';
  };

  const addListEntry = (field: 'automationAllowlist' | 'automationBlocklist') => {
    const norm = normalizeChat(listInput);
    if (!norm) return;
    const cur = draft[field] || [];
    if (!cur.includes(norm)) setDraft({ ...draft, [field]: [...cur, norm] });
    setListInput('');
  };

  const removeListEntry = (
    field: 'automationAllowlist' | 'automationBlocklist' | 'pausedChats',
    id: string
  ) => {
    setDraft({ ...draft, [field]: (draft[field] || []).filter((x) => x !== id) });
  };

  const mode = draft.automationMode || 'all';
  const ignoreGroupsOn = draft.ignoreGroups === 'yes';
  const isDirty = JSON.stringify(draft) !== JSON.stringify(activeInstance.settings);
  const realSyncedChats = syncedChats.filter(
    (c) => !c.chatId.endsWith('@newsletter') && c.messageCount > 0
  );

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--fg)]">Automation</h1>
          <p className="text-xs text-[var(--muted)]">
            n8n webhook endpoint, chat filters, safety limits, and logs.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {instances.length > 1 && (
            <select
              value={activeInstance.id}
              onChange={(e) => onSelectInstance(Number(e.target.value))}
              className="input-field rounded-lg px-2.5 py-1.5 font-mono text-xs"
            >
              {instances.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name} (#{i.id})
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={downloadN8nWorkflow}
            className="btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
          >
            <Download className="h-3.5 w-3.5" /> Export n8n
          </button>
          <button
            type="button"
            onClick={handlePing}
            className="btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
          >
            <Send className="h-3.5 w-3.5" /> Test
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="btn-primary rounded-lg px-3.5 py-1.5 text-xs"
          >
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </div>

      {/* Crisp Segmented Sub-Tabs (eliminates the giant scroll wall!) */}
      <div className="no-scrollbar flex items-center gap-1 overflow-x-auto border-b border-[var(--border)]">
        {([
          { id: 'filter', label: 'Webhook & Chat Filter', Icon: Filter },
          { id: 'safety', label: 'Triggers & Safety', Icon: Shield },
          { id: 'logs', label: `Logs (${deliveries.length})`, Icon: Webhook },
        ] as const).map(({ id, label, Icon }) => {
          const active = subTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`relative inline-flex shrink-0 items-center gap-2 whitespace-nowrap px-3.5 py-2.5 text-xs font-medium transition ${
                active
                  ? 'text-[var(--fg)]'
                  : 'text-[var(--muted)] hover:text-[var(--fg-secondary)]'
              }`}
            >
              <Icon className={`h-3.5 w-3.5 ${active ? 'text-[var(--accent-text)]' : ''}`} />
              <span>{label}</span>
              {active && (
                <motion.span
                  layoutId="automation-tab-indicator"
                  transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                  className="absolute inset-x-0 bottom-0 h-[2px] rounded-t-full bg-[var(--accent)]"
                />
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Webhook & Chat Filter (front & center — zero scrolling!) */}
      {subTab === 'filter' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Chat Filter FIRST so it's impossible to miss */}
          <div className="panel space-y-4 rounded-xl p-5 lg:col-span-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-[var(--fg)]">Chat Filter</h2>
                <p className="mt-0.5 text-xs text-[var(--muted)]">
                  Choose which chats trigger n8n / AI replies.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDraft({ ...draft, ignoreGroups: ignoreGroupsOn ? 'no' : 'yes' })}
                className="surface-inset inline-flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs"
              >
                <span className="text-[var(--fg-secondary)]">Ignore groups</span>
                <span
                  className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-medium ${
                    ignoreGroupsOn ? 'badge-ok' : 'badge-neutral'
                  }`}
                >
                  {ignoreGroupsOn ? 'ON' : 'OFF'}
                </span>
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 text-xs">
              {([
                { id: 'all', title: 'All Chats', desc: 'Every direct chat' },
                { id: 'allowlist', title: 'Only Selected', desc: 'Allowlist only' },
                { id: 'blocklist', title: 'Block Selected', desc: 'Skip listed' },
              ] as Array<{ id: AutomationMode; title: string; desc: string }>).map((opt) => {
                const active = mode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setDraft({ ...draft, automationMode: opt.id })}
                    className={`rounded-xl border p-3 text-left transition ${
                      active
                        ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border)] bg-[var(--inset)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[var(--fg)]">{opt.title}</span>
                      <span
                        className={`h-2 w-2 rounded-full ${
                          active ? 'bg-[var(--accent)]' : 'border border-zinc-600'
                        }`}
                      />
                    </div>
                    <div className="mt-1 text-[11px] text-[var(--muted)]">{opt.desc}</div>
                  </button>
                );
              })}
            </div>

            {(mode === 'allowlist' || mode === 'blocklist') &&
              (() => {
                const field = mode === 'allowlist' ? 'automationAllowlist' : 'automationBlocklist';
                const items = draft[field] || [];
                return (
                  <div className="surface-inset space-y-3 rounded-xl p-3.5 text-xs">
                    <div className="font-medium text-[var(--fg-secondary)]">
                      {mode === 'allowlist'
                        ? `Allowed chats (${items.length})`
                        : `Blocked chats (${items.length})`}
                    </div>
                    <div className="flex gap-2">
                      <input
                        value={listInput}
                        onChange={(e) => setListInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addListEntry(field);
                          }
                        }}
                        placeholder="919876543210 or 120363...@g.us"
                        className="input-field w-full rounded-lg px-3 py-1.5 font-mono text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => addListEntry(field)}
                        className="btn-primary shrink-0 rounded-lg px-3.5 py-1.5 text-xs"
                      >
                        Add
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {items.length === 0 ? (
                        <span className="text-xs text-[var(--muted)]">
                          {mode === 'allowlist'
                            ? 'No chats added — AI stays paused until you add one.'
                            : 'No chats blocked yet.'}
                        </span>
                      ) : (
                        items.map((id) => (
                          <span
                            key={id}
                            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-mono text-[11px] ${
                              mode === 'allowlist' ? 'badge-ok' : 'badge-err'
                            }`}
                          >
                            {id}
                            <button
                              type="button"
                              onClick={() => removeListEntry(field, id)}
                              aria-label={`Remove ${id}`}
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        ))
                      )}
                    </div>

                    {realSyncedChats.length > 0 && (
                      <div className="space-y-1.5 border-t border-[var(--border)] pt-2.5">
                        <div className="text-[11px] text-[var(--muted)]">
                          Quick pick from recent chats:
                        </div>
                        <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                          {realSyncedChats.map((c) => {
                            const selected = items.includes(c.chatId);
                            return (
                              <button
                                key={c.chatId}
                                type="button"
                                onClick={() =>
                                  selected
                                    ? removeListEntry(field, c.chatId)
                                    : setDraft({ ...draft, [field]: [...items, c.chatId] })
                                }
                                className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                                  selected
                                    ? mode === 'allowlist'
                                      ? 'badge-ok'
                                      : 'badge-err'
                                    : 'btn-secondary'
                                }`}
                              >
                                {selected ? '✓ ' : '+ '}
                                {c.name}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

            {(draft.pausedChats || []).length > 0 && (
              <div className="space-y-2 rounded-xl border border-[var(--warn-border)] bg-[var(--warn-bg)] p-3.5 text-xs">
                <div className="font-medium text-[var(--warn-fg)]">
                  Paused from Chats ({draft.pausedChats.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {draft.pausedChats.map((id) => (
                    <span
                      key={id}
                      className="badge-warn inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-mono text-[11px]"
                    >
                      {id}
                      <button
                        type="button"
                        onClick={() => removeListEntry('pausedChats', id)}
                        title="Resume automation"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Webhook Endpoint */}
          <div className="panel space-y-4 rounded-xl p-5 lg:col-span-6">
            <div>
              <h2 className="text-sm font-semibold text-[var(--fg)]">Webhook Endpoint</h2>
              <p className="mt-0.5 text-xs text-[var(--muted)]">
                Events are posted as signed JSON with automatic retry.
              </p>
            </div>

            <div className="space-y-3.5 text-xs">
              <div>
                <label className="mb-1.5 block font-medium text-[var(--fg-secondary)]">
                  n8n Webhook URL
                </label>
                <input
                  type="url"
                  value={draft.webhookUrl}
                  onChange={(e) => setDraft({ ...draft, webhookUrl: e.target.value })}
                  placeholder="https://your-n8n.app.n8n.cloud/webhook/pingbox-1101"
                  className="input-field w-full rounded-lg px-3 py-2 font-mono text-xs"
                />
              </div>

              <div>
                <label className="mb-1.5 block font-medium text-[var(--fg-secondary)]">
                  Secret Token (optional HMAC signature)
                </label>
                <div className="flex gap-2">
                  <input
                    value={draft.webhookUrlToken}
                    onChange={(e) => setDraft({ ...draft, webhookUrlToken: e.target.value })}
                    placeholder="whsec_optional"
                    className="input-field w-full rounded-lg px-3 py-2 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        webhookUrlToken: `pb_whsec_${Math.random().toString(36).slice(2, 12)}`,
                      })
                    }
                    className="btn-secondary shrink-0 rounded-lg px-3 py-2 text-xs font-medium"
                  >
                    Generate
                  </button>
                </div>
              </div>

              <div className="pt-1">
                <div className="mb-2 flex items-center justify-between">
                  <label className="font-medium text-[var(--fg-secondary)]">
                    Outgoing Send Delay
                  </label>
                  <span className="font-mono text-xs tabular-nums text-[var(--accent-text)]">
                    {draft.delaySendMessagesMilliseconds} ms
                  </span>
                </div>
                <input
                  type="range"
                  min={500}
                  max={10000}
                  step={250}
                  value={draft.delaySendMessagesMilliseconds}
                  onChange={(e) =>
                    setDraft({ ...draft, delaySendMessagesMilliseconds: Number(e.target.value) })
                  }
                  className="matte-range w-full"
                />
              </div>

              {pingResult && (
                <pre className="surface-inset max-h-44 overflow-auto rounded-lg p-3 font-mono text-[11px] text-[var(--code-fg)]">
                  {pingResult}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Event Triggers & Safety */}
      {subTab === 'safety' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="panel flex flex-col overflow-hidden rounded-xl lg:col-span-5">
            <div className="border-b border-[var(--border)] px-4 py-3.5">
              <h2 className="text-sm font-semibold text-[var(--fg)]">Event Triggers</h2>
              <p className="mt-0.5 text-xs text-[var(--muted)]">
                Tip: keep only Message Received ON to save n8n executions.
              </p>
            </div>
            <div className="divide-y divide-[var(--border)]">
              {TRIGGERS.map((t) => {
                const on = draft[t.key] === 'yes';
                return (
                  <button
                    key={String(t.key)}
                    type="button"
                    onClick={() => toggleFlag(t.key)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-[var(--hover)]"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-[var(--fg)]">{t.label}</div>
                      <div className="truncate font-mono text-[11px] text-[var(--muted)]">
                        {t.event}
                      </div>
                    </div>
                    <span
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${
                        on ? 'bg-[var(--accent)]' : 'bg-white/[0.12]'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                          on
                            ? 'translate-x-[19px] bg-[#04130d]'
                            : 'translate-x-[3px] bg-zinc-400'
                        }`}
                      />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 self-start text-xs sm:grid-cols-2 lg:col-span-7">
            <div className="panel space-y-2.5 rounded-xl p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[var(--fg)]">Auto-pause on manual reply</span>
                <button
                  type="button"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      autoPauseOnManualReply: draft.autoPauseOnManualReply === 'yes' ? 'no' : 'yes',
                    })
                  }
                  className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] font-medium ${
                    draft.autoPauseOnManualReply === 'yes' ? 'badge-ok' : 'badge-neutral'
                  }`}
                >
                  {draft.autoPauseOnManualReply === 'yes' ? 'ON' : 'OFF'}
                </button>
              </div>
              <p className="text-xs text-[var(--muted)]">
                Pause AI automatically when you reply from your phone.
              </p>
              <div className="flex items-center gap-2 pt-1">
                <label className="text-xs text-[var(--muted)]">Duration (min)</label>
                <input
                  type="number"
                  min={1}
                  max={1440}
                  value={draft.autoPauseDurationMinutes ?? 30}
                  onChange={(e) =>
                    setDraft({ ...draft, autoPauseDurationMinutes: Number(e.target.value) })
                  }
                  className="input-field w-20 rounded-lg px-2 py-1 font-mono text-xs"
                />
              </div>
            </div>

            <div className="panel space-y-2.5 rounded-xl p-4">
              <label className="block font-semibold text-[var(--fg)]">Daily outgoing cap</label>
              <p className="text-xs text-[var(--muted)]">
                Reduces ban risk. Set 0 for unlimited.
              </p>
              <input
                type="number"
                min={0}
                max={10000}
                value={draft.dailyMessageLimit ?? 0}
                onChange={(e) =>
                  setDraft({ ...draft, dailyMessageLimit: Number(e.target.value) })
                }
                className="input-field w-28 rounded-lg px-2.5 py-1.5 font-mono text-xs"
              />
            </div>

            <div className="panel space-y-2.5 rounded-xl p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[var(--fg)]">Quiet Hours</span>
                <button
                  type="button"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      quietHoursEnabled: draft.quietHoursEnabled === 'yes' ? 'no' : 'yes',
                    })
                  }
                  className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] font-medium ${
                    draft.quietHoursEnabled === 'yes' ? 'badge-ok' : 'badge-neutral'
                  }`}
                >
                  {draft.quietHoursEnabled === 'yes' ? 'ON' : 'OFF'}
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <input
                  type="time"
                  value={draft.quietHoursStart || '22:00'}
                  onChange={(e) => setDraft({ ...draft, quietHoursStart: e.target.value })}
                  className="input-field rounded-lg px-2 py-1 font-mono text-xs"
                />
                <span className="text-[var(--muted)]">to</span>
                <input
                  type="time"
                  value={draft.quietHoursEnd || '08:00'}
                  onChange={(e) => setDraft({ ...draft, quietHoursEnd: e.target.value })}
                  className="input-field rounded-lg px-2 py-1 font-mono text-xs"
                />
                <input
                  value={draft.quietHoursTz || 'Asia/Kolkata'}
                  onChange={(e) => setDraft({ ...draft, quietHoursTz: e.target.value })}
                  placeholder="Asia/Kolkata"
                  className="input-field w-32 rounded-lg px-2 py-1 font-mono text-[11px]"
                />
              </div>
            </div>

            <div className="panel space-y-2.5 rounded-xl p-4">
              <label className="block font-semibold text-[var(--fg)]">Disconnect Alert URL</label>
              <p className="text-xs text-[var(--muted)]">
                Receives a signed POST if WhatsApp logs out or gets blocked.
              </p>
              <input
                type="url"
                value={draft.disconnectAlertUrl || ''}
                onChange={(e) => setDraft({ ...draft, disconnectAlertUrl: e.target.value })}
                placeholder="https://your-n8n.example.com/webhook/alert"
                className="input-field w-full rounded-lg px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Delivery History & Security Audit Logs */}
      {subTab === 'logs' && (
        <div className="space-y-4">
          <div className="panel overflow-hidden rounded-xl">
            <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
              <h2 className="text-sm font-semibold text-[var(--fg)]">Webhook Deliveries</h2>
              <button
                type="button"
                onClick={() => void api.listDeliveries(activeInstance.id).then(setDeliveries)}
                className="inline-flex items-center gap-1.5 text-xs text-[var(--muted)] hover:text-[var(--fg)]"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Refresh
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[580px] text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border)] text-[11px] text-[var(--muted)]">
                    <th className="px-4 py-2.5 font-medium">Time</th>
                    <th className="px-4 py-2.5 font-medium">Event</th>
                    <th className="px-4 py-2.5 font-medium">Target URL</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium">Latency</th>
                    <th className="px-4 py-2.5 text-right font-medium">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {deliveries.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-[var(--muted)]">
                        No webhook deliveries yet.
                      </td>
                    </tr>
                  ) : (
                    deliveries.map((d) => (
                      <tr key={d.id} className="transition hover:bg-[var(--hover)]">
                        <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums text-[var(--muted)]">
                          {new Date(d.createdAt).toTimeString().slice(0, 8)}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[11px] text-[var(--fg-secondary)]">
                          {d.webhookType}
                        </td>
                        <td className="max-w-[220px] truncate px-4 py-2.5 font-mono text-[11px] text-[var(--muted)]">
                          {d.targetUrl}
                        </td>
                        <td className="px-4 py-2.5">
                          <span
                            className={`rounded-full px-2 py-0.5 font-mono text-[11px] ${
                              d.status === 'delivered'
                                ? 'badge-ok'
                                : d.status === 'retrying'
                                ? 'badge-warn'
                                : 'badge-err'
                            }`}
                          >
                            {d.responseCode ?? d.status}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums text-[var(--fg-secondary)]">
                          {d.latencyMs != null ? `${d.latencyMs} ms` : '—'}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          {d.status !== 'delivered' ? (
                            <button
                              type="button"
                              onClick={async () => {
                                await api.retryDelivery(d.id);
                                setDeliveries(await api.listDeliveries(activeInstance.id));
                                onNotify('Retry attempted');
                              }}
                              className="btn-secondary rounded-md px-2.5 py-1 text-[11px] font-medium"
                            >
                              Retry
                            </button>
                          ) : (
                            <span className="text-[var(--muted)]">—</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="panel overflow-hidden rounded-xl">
            <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
              <h2 className="text-sm font-semibold text-[var(--fg)]">Security Audit Log</h2>
              <button
                type="button"
                onClick={() => void api.listAudit(25).then(setAuditLogs)}
                className="inline-flex items-center gap-1.5 text-xs text-[var(--muted)] hover:text-[var(--fg)]"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Refresh
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[480px] text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border)] text-[11px] text-[var(--muted)]">
                    <th className="px-4 py-2 font-medium">Time</th>
                    <th className="px-4 py-2 font-medium">Action</th>
                    <th className="px-4 py-2 font-medium">IP</th>
                    <th className="px-4 py-2 font-medium">Target</th>
                    <th className="px-4 py-2 font-medium">Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {auditLogs.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-[var(--muted)]">
                        No security events yet.
                      </td>
                    </tr>
                  ) : (
                    auditLogs.map((a) => (
                      <tr key={a.id} className="hover:bg-[var(--hover)]">
                        <td className="px-4 py-2 font-mono text-[11px] text-[var(--muted)]">
                          {new Date(a.timestamp).toTimeString().slice(0, 8)}
                        </td>
                        <td className="px-4 py-2">
                          <span
                            className={`rounded-full px-2 py-0.5 font-mono text-[10px] ${
                              a.action.includes('fail') || a.action.includes('locked') || a.action.includes('deleted')
                                ? 'badge-err'
                                : a.action.includes('rotated')
                                ? 'badge-warn'
                                : 'badge-neutral'
                            }`}
                          >
                            {a.action}
                          </span>
                        </td>
                        <td className="px-4 py-2 font-mono text-[11px] text-[var(--fg-secondary)]">{a.ip}</td>
                        <td className="px-4 py-2 font-mono text-[11px] text-[var(--muted)]">{a.target || '—'}</td>
                        <td className="px-4 py-2 text-[11px] text-[var(--muted)]">{a.detail || '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Floating Unsaved Changes Save Bar */}
      {isDirty && (
        <div className="panel toast-enter fixed bottom-16 left-1/2 z-40 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 items-center justify-between gap-3 rounded-xl border-[var(--accent-border)] px-4 py-2.5 shadow-2xl md:bottom-5">
          <div className="flex min-w-0 items-center gap-2 text-xs">
            <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--warn-dot)]" />
            <span className="truncate font-medium text-[var(--fg)]">Unsaved changes</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setDraft({ ...activeInstance.settings })}
              className="btn-secondary rounded-lg px-2.5 py-1 text-xs font-medium"
            >
              Discard
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="btn-primary rounded-lg px-3 py-1 text-xs"
            >
              {saving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
