import { useEffect, useState } from 'react';
import { RefreshCw, Shield, X } from 'lucide-react';
import { api } from '../api';
import type { AutomationMode, InstanceSettings, WaInstance, WebhookDelivery } from '../types';

const FLAGS: Array<{ key: keyof InstanceSettings; label: string; desc: string }> = [
  { key: 'incomingWebhook', label: 'Message Received', desc: 'incomingMessageReceived' },
  { key: 'outgoingMessageWebhook', label: 'Sent from Phone', desc: 'outgoingMessageReceived' },
  { key: 'outgoingAPIMessageWebhook', label: 'Sent via API', desc: 'outgoingAPIMessageReceived' },
  { key: 'outgoingWebhook', label: 'Delivery / Read Ticks', desc: 'outgoingMessageStatus' },
  { key: 'stateWebhook', label: 'Socket State Change', desc: 'stateInstanceChanged' },
  { key: 'editedMessageWebhook', label: 'Message Edited', desc: 'editedMessageReceived' },
  { key: 'deletedMessageWebhook', label: 'Message Deleted', desc: 'deletedMessageReceived' },
  { key: 'incomingCallWebhook', label: 'Incoming Call', desc: 'incomingCall' },
];

export function FlowView({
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
  const [draft, setDraft] = useState<InstanceSettings | null>(activeInstance ? { ...activeInstance.settings } : null);
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [pingResult, setPingResult] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [listInput, setListInput] = useState('');

  useEffect(() => {
    setDraft(activeInstance ? { ...activeInstance.settings } : null);
    setDeliveries([]);
    setPingResult(null);
    if (activeInstance) void api.listDeliveries(activeInstance.id).then(setDeliveries).catch(() => {});
  }, [activeInstance?.id]);

  if (!activeInstance || !draft) {
    return (
      <div className="bento rounded-3xl p-12 text-center text-xs text-[var(--muted)]">
        Create a WhatsApp line first to configure n8n webhook flows.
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
      onNotify(`Saved n8n flow for ${activeInstance.name}`);
      onRefresh();
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };
  const handlePing = async () => {
    setPingResult('Sending ping...');
    try {
      const res = await api.testWebhook(activeInstance.id, draft.webhookUrl, draft.webhookUrlToken);
      setPingResult(JSON.stringify(res, null, 2));
      onNotify(`Ping → HTTP ${res.statusCode} (${res.latencyMs}ms)`);
      setDeliveries(await api.listDeliveries(activeInstance.id));
    } catch (e) {
      setPingResult(`Error: ${e instanceof Error ? e.message : 'Ping failed'}`);
    }
  };
  const beatDuration = Math.max(0.45, draft.delaySendMessagesMilliseconds / 2500);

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
    if (!cur.includes(norm)) {
      setDraft({ ...draft, [field]: [...cur, norm] });
    }
    setListInput('');
  };

  const removeListEntry = (field: 'automationAllowlist' | 'automationBlocklist' | 'pausedChats', id: string) => {
    setDraft({ ...draft, [field]: (draft[field] || []).filter((x) => x !== id) });
  };

  const mode = draft.automationMode || 'all';
  const ignoreGroupsOn = draft.ignoreGroups === 'yes';

  return (
    <section className="screen-in space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">n8n Signal Flow</h1>
          <p className="text-xs text-[var(--muted)]">Flip any trigger to wire live Bezier signals into your n8n Webhook URL.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select value={activeInstance.id} onChange={(e) => onSelectInstance(Number(e.target.value))} className="rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2 font-mono text-xs">
            {instances.map((i) => <option key={i.id} value={i.id}>{i.name} (#{i.id})</option>)}
          </select>
          <button onClick={handlePing} className="rounded-full border border-[var(--border)] bg-[var(--card)] px-4 py-2 text-xs font-semibold hover:border-[var(--primary)]">Ping n8n</button>
          <button disabled={saving} onClick={handleSave} className="rounded-full bg-[var(--primary)] px-4 py-2 text-xs font-semibold text-[var(--primary-foreground)] hover:opacity-90">
            {saving ? 'Saving...' : 'Save Flow'}
          </button>
        </div>
      </div>

      <div className="bento-hero rounded-3xl p-4 sm:p-6">
        <div className="grid grid-cols-1 items-center gap-4 lg:grid-cols-12">
          <div className="space-y-2 lg:col-span-5">
            {FLAGS.map((f) => {
              const on = draft[f.key] === 'yes';
              return (
                <button
                  key={String(f.key)}
                  type="button"
                  onClick={() => toggleFlag(f.key)}
                  className={`flex w-full items-center justify-between gap-2 rounded-2xl border px-4 py-2.5 text-left text-xs transition ${on ? 'border-[var(--primary)] bg-[var(--bg)]/85' : 'border-[var(--border)] bg-[var(--card)]/60 opacity-65 hover:opacity-100'}`}
                >
                  <div className="min-w-0">
                    <div className="truncate font-semibold">{f.label}</div>
                    <div className="truncate font-mono text-[var(--muted)]">{f.desc}</div>
                  </div>
                  <span className={`shrink-0 rounded-full px-2.5 py-0.5 font-mono font-semibold ${on ? 'chip-ok' : 'chip-dim'}`}>{on ? 'WIRED' : 'OFF'}</span>
                </button>
              );
            })}
          </div>
          <div className="flex items-center justify-center gap-2 py-1 font-mono text-xs text-[var(--primary)] lg:hidden">
            <span className="h-px flex-1 border-t-2 border-dashed border-[var(--primary)]/50" />
            <span>{FLAGS.filter((f) => draft[f.key] === 'yes').length} wired → n8n</span>
            <span className="h-px flex-1 border-t-2 border-dashed border-[var(--primary)]/50" />
          </div>
          <div className="hidden items-center justify-center lg:col-span-2 lg:flex">
            <svg viewBox="0 0 140 310" className="h-auto w-full" aria-hidden="true">
              {FLAGS.map((f, i) => {
                const y1 = 22 + i * (266 / (FLAGS.length - 1));
                const on = draft[f.key] === 'yes';
                return on ? (
                  <path key={String(f.key)} d={`M 0 ${y1} C 65 ${y1}, 75 155, 140 155`} fill="none" stroke="var(--primary)" strokeWidth="2.2" className="wire-flow" />
                ) : (
                  <path key={String(f.key)} d={`M 0 ${y1} C 65 ${y1}, 75 155, 140 155`} fill="none" stroke="var(--border)" strokeWidth="1.4" strokeDasharray="3 5" />
                );
              })}
            </svg>
          </div>
          <div className="space-y-3 lg:col-span-5">
            <div className="space-y-3 rounded-2xl border border-[var(--primary)] bg-[var(--bg)]/85 p-4 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-mono font-bold text-[var(--primary)]">DESTINATION NODE</span>
                <span className="rounded-full chip-ok px-2.5 py-0.5 font-mono">HTTP POST</span>
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">n8n Webhook URL</label>
                <input
                  type="url"
                  value={draft.webhookUrl}
                  onChange={(e) => setDraft({ ...draft, webhookUrl: e.target.value })}
                  placeholder="https://your-n8n.cloud/webhook/whatsapp"
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2 font-mono focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">Webhook Secret (Authorization Header)</label>
                <div className="flex gap-2">
                  <input
                    value={draft.webhookUrlToken}
                    onChange={(e) => setDraft({ ...draft, webhookUrlToken: e.target.value })}
                    placeholder="whsec_optional"
                    className="w-full rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2 font-mono focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                  />
                  <button
                    type="button"
                    onClick={() => setDraft({ ...draft, webhookUrlToken: `pb_whsec_${Math.random().toString(36).slice(2, 12)}` })}
                    className="shrink-0 rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2 font-medium hover:border-[var(--primary)]"
                  >
                    Rotate
                  </button>
                </div>
              </div>
              <div>
                <div className="mb-1 flex justify-between">
                  <span className="text-[var(--muted)]">Anti-ban Delay (ms)</span>
                  <span className="font-mono text-[var(--primary)]">{draft.delaySendMessagesMilliseconds} ms</span>
                </div>
                <input
                  type="range"
                  min={500}
                  max={10000}
                  step={250}
                  value={draft.delaySendMessagesMilliseconds}
                  onChange={(e) => setDraft({ ...draft, delaySendMessagesMilliseconds: Number(e.target.value) })}
                  className="w-full accent-[var(--primary)]"
                />
              </div>
              {pingResult && <pre className="max-h-40 overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 font-mono text-xs text-[var(--code-fg)]">{pingResult}</pre>}
            </div>
            <div className="space-y-2 rounded-2xl border border-[var(--border)] bg-[var(--bg)]/85 p-4 text-xs">
              <div className="flex justify-between">
                <span className="font-semibold">Outgoing Beat Rhythm</span>
                <span className="font-mono text-[var(--primary)]">{(draft.delaySendMessagesMilliseconds / 1000).toFixed(1)}s / msg</span>
              </div>
              <div className="flex h-9 items-end gap-1.5 px-1">
                {Array.from({ length: 14 }, (_, i) => (
                  <div
                    key={i}
                    className="flex-1 rounded-full"
                    style={{
                      height: `${i % 3 === 0 ? 100 : i % 3 === 1 ? 38 : 22}%`,
                      background: i % 3 === 0 ? 'var(--primary)' : 'var(--border)',
                      transformOrigin: 'bottom',
                      animation: `beatPulse ${beatDuration.toFixed(2)}s ${(i * 0.11).toFixed(2)}s infinite ease-in-out`,
                    }}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Automation Mode, Ignore Groups & Allowlist / Blocklist */}
      <div className="bento space-y-4 rounded-3xl p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl chip-pri">
              <Shield className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold">Chat Automation Controls (AI Filter)</h2>
              <p className="text-xs text-[var(--muted)]">Choose exactly which WhatsApp chats trigger your n8n / AI workflow.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setDraft({ ...draft, ignoreGroups: ignoreGroupsOn ? 'no' : 'yes' })}
            className={`rounded-full px-3.5 py-1.5 font-mono text-xs font-semibold transition ${
              ignoreGroupsOn ? 'chip-ok' : 'chip-dim'
            }`}
          >
            Ignore Groups (@g.us): {ignoreGroupsOn ? 'ON' : 'OFF'}
          </button>
        </div>

        {/* Mode Selector */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 text-xs">
          {([
            { id: 'all', title: 'All Chats', desc: 'Every unpaused chat triggers n8n' },
            { id: 'allowlist', title: 'Allowlist Only', desc: 'ONLY listed chats trigger n8n' },
            { id: 'blocklist', title: 'Blocklist', desc: 'Skip listed chats, run others' },
          ] as Array<{ id: AutomationMode; title: string; desc: string }>).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setDraft({ ...draft, automationMode: opt.id })}
              className={`rounded-2xl border p-3 text-left transition ${
                mode === opt.id
                  ? 'border-[var(--primary)] bg-[var(--bg)]/90'
                  : 'border-[var(--border)] bg-[var(--card)]/60 opacity-75 hover:opacity-100'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold">{opt.title}</span>
                {mode === opt.id && <span className="rounded-full chip-ok px-2 py-0.5 font-mono">ACTIVE</span>}
              </div>
              <div className="mt-0.5 text-[var(--muted)]">{opt.desc}</div>
            </button>
          ))}
        </div>

        {/* Allowlist / Blocklist Editor */}
        {(mode === 'allowlist' || mode === 'blocklist') && (() => {
          const field = mode === 'allowlist' ? 'automationAllowlist' : 'automationBlocklist';
          const items = draft[field] || [];
          return (
            <div className="space-y-2.5 rounded-2xl border border-[var(--border)] bg-[var(--bg)]/75 p-4 text-xs">
              <div className="font-semibold">
                {mode === 'allowlist' ? 'Allowed Chats (ONLY these trigger AI / n8n)' : 'Blocked Chats (AI / n8n skips these)'}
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
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2 font-mono focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                />
                <button
                  type="button"
                  onClick={() => addListEntry(field)}
                  className="shrink-0 rounded-xl bg-[var(--primary)] px-4 py-2 font-semibold text-[var(--primary-foreground)]"
                >
                  Add
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {items.length === 0 ? (
                  <span className="text-[var(--muted)]">
                    {mode === 'allowlist' ? 'Empty list — no chats will trigger n8n until you add one.' : 'No chats blocked yet.'}
                  </span>
                ) : (
                  items.map((id) => (
                    <span key={id} className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-mono ${mode === 'allowlist' ? 'chip-ok' : 'chip-err'}`}>
                      {id}
                      <button type="button" onClick={() => removeListEntry(field, id)} aria-label={`Remove ${id}`}>
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))
                )}
              </div>
            </div>
          );
        })()}

        {/* Paused Chats from Inbox */}
        {(draft.pausedChats || []).length > 0 && (
          <div className="space-y-2 rounded-2xl border border-[var(--border)] bg-[var(--bg)]/75 p-4 text-xs">
            <div className="font-semibold text-[var(--warning)]">
              Paused Chats (Manual takeover from Inbox)
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(draft.pausedChats || []).map((id) => (
                <span key={id} className="inline-flex items-center gap-1.5 rounded-full chip-warn px-3 py-1 font-mono">
                  {id}
                  <button type="button" onClick={() => removeListEntry('pausedChats', id)} title="Resume AI">
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="bento overflow-hidden rounded-3xl">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3">
          <h2 className="text-sm font-bold">Webhook Deliveries</h2>
          <button onClick={() => void api.listDeliveries(activeInstance.id).then(setDeliveries)} className="inline-flex items-center gap-1 text-xs text-[var(--link)] hover:underline">
            <RefreshCw className="h-3 w-3" /> Refresh
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-left text-xs">
            <thead className="border-b border-[var(--border)] bg-[var(--bg)]/60 text-[var(--muted)]">
              <tr>
                <th className="px-4 py-2.5">Time</th>
                <th className="px-4 py-2.5">Event</th>
                <th className="px-4 py-2.5">Target</th>
                <th className="px-4 py-2.5">HTTP</th>
                <th className="px-4 py-2.5">Latency</th>
                <th className="px-4 py-2.5">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {deliveries.length === 0 ? (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-[var(--muted)]">No webhook deliveries yet. Configure a URL and hit Ping n8n.</td></tr>
              ) : (
                deliveries.map((d) => (
                  <tr key={d.id}>
                    <td className="px-4 py-2.5 font-mono text-[var(--muted)]">{new Date(d.createdAt).toTimeString().slice(0, 8)}</td>
                    <td className="px-4 py-2.5 font-mono">{d.webhookType}</td>
                    <td className="max-w-[200px] truncate px-4 py-2.5 font-mono text-[var(--muted)]">{d.targetUrl}</td>
                    <td className="px-4 py-2.5">
                      <span className={`rounded-full px-2 py-0.5 font-mono ${d.status === 'delivered' ? 'chip-ok' : d.status === 'retrying' ? 'chip-warn' : 'chip-err'}`}>
                        {d.responseCode ?? d.status}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums">{d.latencyMs != null ? `${d.latencyMs} ms` : '—'}</td>
                    <td className="px-4 py-2.5">
                      {d.status !== 'delivered' ? (
                        <button
                          onClick={async () => { await api.retryDelivery(d.id); setDeliveries(await api.listDeliveries(activeInstance.id)); onNotify('Retry attempted'); }}
                          className="font-semibold text-[var(--link)] hover:underline"
                        >
                          Retry
                        </button>
                      ) : <span className="text-[var(--muted)]">—</span>}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
