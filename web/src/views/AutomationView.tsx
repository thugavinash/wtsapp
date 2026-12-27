import { useEffect, useState } from 'react';
import { Download, RefreshCw, Send, Shield, X } from 'lucide-react';
import { api } from '../api';
import type { AuditEvent, AutomationMode, ChatSummary, InstanceSettings, WaInstance, WebhookDelivery } from '../types';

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

  // Keep draft synced with external setting changes (e.g. Pause/Allow AI toggled in Chats)
  // whenever the user has NO unsaved local edits in this view.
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
      <div className="panel rounded-lg p-12 text-center text-xs text-[var(--muted)]">
        Add a WhatsApp number first to configure n8n automation and webhook triggers.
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

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-[var(--fg)]">n8n Automation</h1>
          <p className="text-xs text-[var(--muted)]">
            Configure webhook delivery, event triggers, and which chats trigger your workflow.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={activeInstance.id}
            onChange={(e) => onSelectInstance(Number(e.target.value))}
            className="input-field rounded-md px-2.5 py-1.5 font-mono text-xs"
          >
            {instances.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name} (#{i.id})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={downloadN8nWorkflow}
            className="btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium"
          >
            <Download className="h-3 w-3" /> Export n8n JSON
          </button>
          <button
            type="button"
            onClick={handlePing}
            className="btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium"
          >
            <Send className="h-3 w-3" /> Test Webhook
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="btn-primary rounded-md px-3.5 py-1.5 text-xs font-medium"
          >
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </div>

      {/* Main settings grid */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left: Destination + Chat Filters */}
        <div className="space-y-4 lg:col-span-7">
          {/* Webhook Endpoint */}
          <div className="panel space-y-4 rounded-lg p-5">
            <div>
              <h2 className="text-xs font-semibold text-[var(--fg)]">Webhook Endpoint</h2>
              <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                Events are sent as HTTP POST JSON payloads with automatic retry.
              </p>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="mb-1.5 block font-medium text-[var(--fg-secondary)]">
                  n8n Webhook URL
                </label>
                <input
                  type="url"
                  value={draft.webhookUrl}
                  onChange={(e) => setDraft({ ...draft, webhookUrl: e.target.value })}
                  placeholder="https://your-n8n.example.com/webhook/whatsapp"
                  className="input-field w-full rounded-md px-3 py-2 font-mono text-xs"
                />
              </div>

              <div>
                <label className="mb-1.5 block font-medium text-[var(--fg-secondary)]">
                  Secret Token (optional Authorization header)
                </label>
                <div className="flex gap-2">
                  <input
                    value={draft.webhookUrlToken}
                    onChange={(e) => setDraft({ ...draft, webhookUrlToken: e.target.value })}
                    placeholder="whsec_optional"
                    className="input-field w-full rounded-md px-3 py-2 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        webhookUrlToken: `pb_whsec_${Math.random().toString(36).slice(2, 12)}`,
                      })
                    }
                    className="btn-secondary shrink-0 rounded-md px-3 py-2 text-xs font-medium"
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
                <span className="font-mono text-xs tabular-nums text-[var(--primary-text)]">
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
                <pre className="max-h-44 overflow-x-auto rounded-md border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-[11px] text-[var(--code-fg)]">
                  {pingResult}
                </pre>
              )}
            </div>
          </div>

          {/* Chat Filter / AI Control */}
          <div className="panel space-y-4 rounded-lg p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-xs font-semibold text-[var(--fg)]">Chat Filter</h2>
                <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                  Control which conversations trigger your n8n / AI replies.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDraft({ ...draft, ignoreGroups: ignoreGroupsOn ? 'no' : 'yes' })}
                className="inline-flex items-center gap-2 rounded-md border border-[var(--border-strong)] bg-[var(--bg)] px-2.5 py-1.5 text-xs"
              >
                <span className="text-[var(--fg-secondary)]">Ignore groups</span>
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                    ignoreGroupsOn ? 'badge-ok' : 'badge-neutral'
                  }`}
                >
                  {ignoreGroupsOn ? 'ON' : 'OFF'}
                </span>
              </button>
            </div>

            {/* Mode selector */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 text-xs">
              {([
                { id: 'all', title: 'All Chats', desc: 'Trigger for every chat' },
                { id: 'allowlist', title: 'Only Selected', desc: 'Allowlist chats only' },
                { id: 'blocklist', title: 'Block Selected', desc: 'Skip listed chats' },
              ] as Array<{ id: AutomationMode; title: string; desc: string }>).map((opt) => {
                const active = mode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setDraft({ ...draft, automationMode: opt.id })}
                    className={`rounded-md border p-3 text-left transition ${
                      active
                        ? 'border-[var(--primary-border)] bg-[var(--primary-soft)]'
                        : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[var(--fg)]">{opt.title}</span>
                      <span
                        className={`h-2 w-2 rounded-full ${
                          active ? 'bg-[var(--primary)]' : 'border border-[#52525b]'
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
                  <div className="space-y-2.5 rounded-md border border-[var(--border)] bg-[var(--bg)] p-3.5 text-xs">
                    <div className="font-medium text-[var(--fg-secondary)]">
                      {mode === 'allowlist'
                        ? 'Allowed chats (only these trigger n8n)'
                        : 'Blocked chats (ignored by n8n)'}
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
                        className="input-field w-full rounded-md px-3 py-1.5 font-mono text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => addListEntry(field)}
                        className="btn-primary shrink-0 rounded-md px-3 py-1.5 text-xs font-medium"
                      >
                        Add
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {items.length === 0 ? (
                        <span className="text-[11px] text-[var(--muted)]">
                          {mode === 'allowlist'
                            ? 'No chats added yet — n8n will stay paused until you add at least one.'
                            : 'No chats blocked yet.'}
                        </span>
                      ) : (
                        items.map((id) => (
                          <span
                            key={id}
                            className={`inline-flex items-center gap-1.5 rounded px-2 py-1 font-mono text-[11px] ${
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

                    {syncedChats.length > 0 && (
                      <div className="space-y-1.5 border-t border-[var(--border)] pt-2.5">
                        <div className="text-[11px] text-[var(--muted)]">
                          Pick from synced WhatsApp chats (click to toggle):
                        </div>
                        <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                          {syncedChats.map((c) => {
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
                                className={`rounded px-2 py-1 text-[11px] font-medium transition ${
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
              <div className="space-y-2 rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)]/40 p-3.5 text-xs">
                <div className="font-medium text-[var(--warn-fg)]">
                  Paused from Chats ({draft.pausedChats.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {draft.pausedChats.map((id) => (
                    <span
                      key={id}
                      className="badge-warn inline-flex items-center gap-1.5 rounded px-2 py-1 font-mono text-[11px]"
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
        </div>

        {/* Right: Event Triggers */}
        <div className="panel flex flex-col overflow-hidden rounded-lg lg:col-span-5">
          <div className="border-b border-[var(--border)] px-4 py-3">
            <h2 className="text-xs font-semibold text-[var(--fg)]">Event Triggers</h2>
            <p className="mt-0.5 text-[11px] text-[var(--muted)]">
              Choose which WhatsApp events are forwarded to n8n.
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
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition ${
                      on
                        ? 'border-[var(--primary)] bg-[var(--primary)]'
                        : 'border-[var(--border-strong)] bg-[var(--bg)]'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                        on
                          ? 'translate-x-[18px] bg-[#eff6ff]'
                          : 'translate-x-[2px] bg-[#71717a]'
                      }`}
                    />
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Safety, Human Takeover, Quiet Hours & Alerts */}
      <div className="panel space-y-4 rounded-lg p-5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[var(--indigo-border)] bg-[var(--indigo-soft)]">
            <Shield className="h-4 w-4 text-[var(--indigo-text)]" />
          </div>
          <div>
            <h2 className="text-xs font-semibold text-[var(--fg)]">Safety &amp; Human Takeover</h2>
            <p className="text-[11px] text-[var(--muted)]">
              Anti-ban daily cap, quiet hours, auto-pause when you reply manually, and disconnect alerts.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 text-xs md:grid-cols-2">
          <div className="space-y-2 rounded-md border border-[var(--border)] bg-[var(--bg)] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-[var(--fg)]">Auto-pause on manual reply</span>
              <button
                type="button"
                onClick={() =>
                  setDraft({
                    ...draft,
                    autoPauseOnManualReply: draft.autoPauseOnManualReply === 'yes' ? 'no' : 'yes',
                  })
                }
                className={`rounded px-2 py-0.5 font-mono text-[10px] font-medium ${
                  draft.autoPauseOnManualReply === 'yes' ? 'badge-ok' : 'badge-neutral'
                }`}
              >
                {draft.autoPauseOnManualReply === 'yes' ? 'ON' : 'OFF'}
              </button>
            </div>
            <p className="text-[11px] text-[var(--muted)]">
              When you reply from your phone, AI pauses for that chat automatically.
            </p>
            <div className="flex items-center gap-2 pt-1">
              <label className="text-[11px] text-[var(--muted)]">Pause duration (min)</label>
              <input
                type="number"
                min={1}
                max={1440}
                value={draft.autoPauseDurationMinutes ?? 30}
                onChange={(e) =>
                  setDraft({ ...draft, autoPauseDurationMinutes: Number(e.target.value) })
                }
                className="input-field w-20 rounded-md px-2 py-1 font-mono text-xs"
              />
            </div>
          </div>

          <div className="space-y-2 rounded-md border border-[var(--border)] bg-[var(--bg)] p-3.5">
            <label className="block font-medium text-[var(--fg)]">Daily outgoing message cap</label>
            <p className="text-[11px] text-[var(--muted)]">
              Protects your WhatsApp number from spam bans. Set 0 for unlimited.
            </p>
            <input
              type="number"
              min={0}
              max={10000}
              value={draft.dailyMessageLimit ?? 0}
              onChange={(e) =>
                setDraft({ ...draft, dailyMessageLimit: Number(e.target.value) })
              }
              className="input-field w-28 rounded-md px-2.5 py-1.5 font-mono text-xs"
            />
          </div>

          <div className="space-y-2 rounded-md border border-[var(--border)] bg-[var(--bg)] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-[var(--fg)]">Quiet Hours</span>
              <button
                type="button"
                onClick={() =>
                  setDraft({
                    ...draft,
                    quietHoursEnabled: draft.quietHoursEnabled === 'yes' ? 'no' : 'yes',
                  })
                }
                className={`rounded px-2 py-0.5 font-mono text-[10px] font-medium ${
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
                className="input-field rounded-md px-2 py-1 font-mono text-xs"
              />
              <span className="text-[var(--muted)]">to</span>
              <input
                type="time"
                value={draft.quietHoursEnd || '08:00'}
                onChange={(e) => setDraft({ ...draft, quietHoursEnd: e.target.value })}
                className="input-field rounded-md px-2 py-1 font-mono text-xs"
              />
              <input
                value={draft.quietHoursTz || 'Asia/Kolkata'}
                onChange={(e) => setDraft({ ...draft, quietHoursTz: e.target.value })}
                placeholder="Asia/Kolkata"
                className="input-field w-32 rounded-md px-2 py-1 font-mono text-[11px]"
              />
            </div>
          </div>

          <div className="space-y-2 rounded-md border border-[var(--border)] bg-[var(--bg)] p-3.5">
            <label className="block font-medium text-[var(--fg)]">Disconnect Alert URL (optional)</label>
            <p className="text-[11px] text-[var(--muted)]">
              Receives a signed POST alert if WhatsApp logs out or gets blocked.
            </p>
            <input
              type="url"
              value={draft.disconnectAlertUrl || ''}
              onChange={(e) => setDraft({ ...draft, disconnectAlertUrl: e.target.value })}
              placeholder="https://your-n8n.example.com/webhook/alert"
              className="input-field w-full rounded-md px-2.5 py-1.5 font-mono text-xs"
            />
          </div>
        </div>
      </div>

      {/* Webhook Delivery History */}
      <div className="panel overflow-hidden rounded-lg">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
          <h2 className="text-xs font-semibold text-[var(--fg)]">Delivery History</h2>
          <button
            type="button"
            onClick={() => void api.listDeliveries(activeInstance.id).then(setDeliveries)}
            className="inline-flex items-center gap-1.5 text-xs text-[var(--muted)] hover:text-[var(--fg)]"
          >
            <RefreshCw className="h-3 w-3" /> Refresh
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
                    No webhook deliveries yet. Set a URL above and click Test Webhook.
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
                        className={`rounded px-2 py-0.5 font-mono text-[11px] ${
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
                          className="btn-secondary rounded px-2.5 py-1 text-[11px] font-medium"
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
      {/* Security Audit Log */}
      <div className="panel overflow-hidden rounded-lg">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
          <h2 className="text-xs font-semibold text-[var(--fg)]">Security Audit Log</h2>
          <button
            type="button"
            onClick={() => void api.listAudit(25).then(setAuditLogs)}
            className="inline-flex items-center gap-1.5 text-xs text-[var(--muted)] hover:text-[var(--fg)]"
          >
            <RefreshCw className="h-3 w-3" /> Refresh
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
                    No security events recorded yet.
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
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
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
      {/* Floating Unsaved Changes Save Bar */}
      {isDirty && (
        <div className="panel toast-enter fixed bottom-16 left-1/2 z-40 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 items-center justify-between gap-3 rounded-lg border-[var(--primary-border)] px-4 py-2.5 md:bottom-5">
          <div className="flex min-w-0 items-center gap-2 text-xs">
            <span className="radar-dot h-2 w-2 shrink-0 rounded-full bg-[var(--warn-dot)]" />
            <span className="truncate font-medium text-[var(--fg)]">Unsaved changes</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setDraft({ ...activeInstance.settings })}
              className="btn-secondary rounded-md px-2.5 py-1 text-xs font-medium"
            >
              Discard
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="btn-primary rounded-md px-3 py-1 text-xs font-medium"
            >
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
