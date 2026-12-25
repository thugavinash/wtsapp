import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Eye, EyeOff, KeyRound, Plus, QrCode, RefreshCw, Smartphone, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { WaInstance } from '../types';

function NumberCard({
  inst,
  onRefresh,
  onOpenApi,
  onOpenChats,
  onNotify,
}: {
  inst: WaInstance;
  onRefresh: () => void;
  onOpenApi: (id: number) => void;
  onOpenChats: (id: number) => void;
  onNotify: (msg: string) => void;
}) {
  const [qrUrl, setQrUrl] = useState<string | null>(inst.qrDataUrl || null);
  const [qrExpiresAt, setQrExpiresAt] = useState<number | null>(null);
  const [qrSecsLeft, setQrSecsLeft] = useState<number | null>(null);
  const [showToken, setShowToken] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [mode, setMode] = useState<'qr' | 'pair'>('qr');
  const [phoneInput, setPhoneInput] = useState('');
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isAuth = inst.state === 'authorized';
  const didRedirectRef = useRef(false);
  const callbacksRef = useRef({ onRefresh, onOpenChats, onNotify });
  callbacksRef.current = { onRefresh, onOpenChats, onNotify };

  // Always poll while unpaired (both QR and Phone Code tabs) so linking redirects immediately
  useEffect(() => {
    if (isAuth) return;
    didRedirectRef.current = false;
    let active = true;
    const poll = async (start = false) => {
      try {
        const res = await api.getQr(inst.id, start);
        if (!active) return;
        setQrUrl(res.qrDataUrl ?? null);
        setQrExpiresAt(res.expiresAt ?? null);
        setConnecting(Boolean(res.connecting));
        setLastError(res.lastError ?? null);
        if (res.state === 'authorized' && !didRedirectRef.current) {
          didRedirectRef.current = true;
          callbacksRef.current.onNotify(`${inst.name} linked. Opening Chats...`);
          callbacksRef.current.onRefresh();
          callbacksRef.current.onOpenChats(inst.id);
        }
      } catch {
        // ignore transient polling errors
      }
    };
    void poll(false);
    const id = window.setInterval(() => void poll(false), 2000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [inst.id, inst.name, isAuth]);

  useEffect(() => {
    if (!qrExpiresAt || !qrUrl) {
      setQrSecsLeft(null);
      return;
    }
    const tick = () => {
      setQrSecsLeft(Math.max(0, Math.ceil((qrExpiresAt - Date.now()) / 1000)));
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [qrExpiresAt, qrUrl]);

  const handleGetQr = async () => {
    setBusy(true);
    setLastError(null);
    setConnecting(true);
    try {
      const res = await api.getQr(inst.id, true);
      setQrUrl(res.qrDataUrl ?? null);
      setLastError(res.lastError ?? null);
      onNotify(res.qrDataUrl ? 'QR code refreshed' : 'Connecting to WhatsApp...');
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Failed loading QR';
      setLastError(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleFreshQr = async () => {
    setBusy(true);
    setQrUrl(null);
    setPairCode(null);
    setLastError(null);
    setConnecting(true);
    try {
      await api.rebootInstance(inst.id, true);
      onNotify(`Starting fresh QR session for ${inst.name}...`);
      setTimeout(onRefresh, 600);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Failed resetting session';
      setLastError(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const handlePair = async () => {
    if (!phoneInput.trim()) return;
    setBusy(true);
    setLastError(null);
    try {
      const res = await api.pairWithPhone(inst.id, phoneInput.trim());
      setPairCode(res.code);
      onNotify('Pairing code generated — enter it on your phone');
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Pairing failed';
      setLastError(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const statusBadge = isAuth
    ? { cls: 'badge-ok', dot: 'bg-[var(--ok-dot)]', text: 'Connected' }
    : qrUrl
    ? { cls: 'badge-warn', dot: 'bg-[var(--warn-dot)]', text: 'Scan QR' }
    : inst.state === 'starting' || connecting
    ? { cls: 'badge-info', dot: 'bg-[var(--info-dot)]', text: 'Connecting' }
    : { cls: 'badge-warn', dot: 'bg-[var(--warn-dot)]', text: 'Needs Pairing' };

  return (
    <div className="panel flex flex-col justify-between rounded-lg">
      {/* Header */}
      <div className="flex items-start justify-between gap-2 border-b border-[var(--border)] px-4 py-3">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-[var(--fg)]">{inst.name}</div>
          <div className="font-mono text-[11px] text-[var(--muted)]">idInstance: {inst.id}</div>
        </div>
        <span className={`inline-flex shrink-0 items-center gap-1.5 rounded px-2 py-0.5 text-[11px] font-medium ${statusBadge.cls}`}>
          <span className={`radar-dot h-1.5 w-1.5 rounded-full ${statusBadge.dot}`} />
          {statusBadge.text}
        </span>
      </div>

      {/* Body */}
      <div className="flex min-h-[290px] flex-1 flex-col items-center justify-center p-4">
        {isAuth ? (
          <div className="w-full space-y-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-[var(--ok-border)] bg-[var(--ok-bg)] text-[var(--ok-fg)]">
                <Check className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-medium text-[var(--muted)]">Linked Account</div>
                <div className="truncate font-mono text-sm font-medium text-[var(--fg)]">
                  {inst.phoneNumber || inst.wid}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-[var(--border)] bg-[var(--border)] text-xs">
              <div className="bg-[var(--bg)] p-3">
                <div className="text-[11px] text-[var(--muted)]">Send Delay</div>
                <div className="mt-1 font-mono font-medium tabular-nums">
                  {inst.settings.delaySendMessagesMilliseconds}ms
                </div>
              </div>
              <div className="bg-[var(--bg)] p-3">
                <div className="text-[11px] text-[var(--muted)]">n8n Webhook</div>
                <div className="mt-1 font-medium">
                  {inst.settings.webhookUrl ? 'Configured' : 'Not set'}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => onOpenChats(inst.id)}
                className="btn-primary rounded-md py-2 text-xs font-medium"
              >
                Open Chats
              </button>
              <button
                type="button"
                onClick={() => onOpenApi(inst.id)}
                className="btn-secondary rounded-md py-2 text-xs font-medium"
              >
                Test API
              </button>
            </div>
          </div>
        ) : (
          <div className="w-full space-y-3">
            {/* Segmented switch */}
            <div className="grid grid-cols-2 rounded-md border border-[var(--border)] bg-[var(--bg)] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setMode('qr')}
                  className={`rounded py-1.5 font-medium transition ${
                    mode === 'qr'
                      ? 'bg-[var(--primary-soft)] text-[var(--primary-text)]'
                      : 'text-[var(--muted)] hover:text-[var(--fg-secondary)]'
                  }`}
              >
                QR Code
              </button>
              <button
                type="button"
                onClick={() => setMode('pair')}
                  className={`rounded py-1.5 font-medium transition ${
                    mode === 'pair'
                      ? 'bg-[var(--primary-soft)] text-[var(--primary-text)]'
                      : 'text-[var(--muted)] hover:text-[var(--fg-secondary)]'
                  }`}
              >
                Phone Code
              </button>
            </div>

            {mode === 'qr' ? (
              <div className="flex flex-col items-center justify-center gap-2.5 py-2 text-center">
                {qrUrl ? (
                  <>
                    <div className="rounded-md border border-[var(--border-strong)] bg-white p-2.5">
                      <img src={qrUrl} alt={`QR code for ${inst.name}`} className="h-56 w-56" />
                    </div>
                    <p className="text-[11px] text-[var(--muted)]">
                      WhatsApp → Linked Devices → Link a Device
                      {qrSecsLeft !== null && (
                        <span className="ml-1.5 font-mono text-[var(--primary-text)]">
                          · {qrSecsLeft > 0 ? `${qrSecsLeft}s` : 'refreshing...'}
                        </span>
                      )}
                    </p>
                  </>
                ) : (
                  <div className="flex flex-col items-center gap-2.5 py-6">
                    <QrCode className="h-8 w-8 text-[var(--muted)]" />
                    <p className="max-w-[230px] text-xs text-[var(--muted)]">
                      {connecting
                        ? 'Waiting for WhatsApp to send a fresh QR code...'
                        : 'Start the session to generate a WhatsApp QR code.'}
                    </p>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleGetQr}
                      className="btn-primary rounded-md px-3.5 py-1.5 text-xs font-medium"
                    >
                      {busy || connecting ? 'Connecting...' : 'Generate QR'}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-2.5 py-2">
                <label className="block text-[11px] text-[var(--muted)]">
                  Phone number with country code (e.g. 91...)
                </label>
                <input
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="919876543210"
                  className="input-field w-full rounded-md px-3 py-2 font-mono text-xs"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={handlePair}
                  className="btn-primary w-full rounded-md py-2 text-xs font-medium"
                >
                  {busy ? 'Generating...' : 'Get Pairing Code'}
                </button>
                {pairCode && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between rounded-md border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-2.5">
                      <span className="font-mono text-base font-semibold tracking-[0.2em] text-[var(--fg)]">
                        {pairCode}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(pairCode);
                          onNotify('Pairing code copied');
                        }}
                        className="btn-ghost rounded p-1"
                        aria-label="Copy pairing code"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <p className="text-[11px] text-[var(--muted)]">
                      WhatsApp → Linked Devices → Link with phone number instead
                    </p>
                  </div>
                )}
              </div>
            )}

            {lastError && (
              <div className="badge-warn rounded-md px-2.5 py-2 text-left text-[11px] leading-snug">
                {lastError}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Footer credentials & actions */}
      <div className="space-y-2.5 border-t border-[var(--border)] bg-[var(--bg)]/50 px-4 py-3 text-xs">
        <div className="flex items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 font-mono text-[11px]">
          <span className="truncate text-[var(--muted)]">
            {showToken ? inst.apiToken : `pb_live_••••••••••••`}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setShowToken((v) => !v)}
              className="text-[var(--muted)] hover:text-[var(--fg)]"
              aria-label={showToken ? 'Hide API token' : 'Reveal API token'}
              title={showToken ? 'Hide token' : 'Reveal token'}
            >
              {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!window.confirm(`Rotate API token for "${inst.name}" (#${inst.id})? Existing n8n workflows using the old token will need updating.`)) return;
                await api.rotateToken(inst.id);
                setShowToken(true);
                onNotify(`Rotated API token for #${inst.id}`);
                onRefresh();
              }}
              className="text-[var(--muted)] hover:text-[var(--warn-fg)]"
              aria-label={`Rotate API token for ${inst.name}`}
              title="Rotate API token"
            >
              <KeyRound className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(inst.apiToken);
                onNotify(`Copied API token for #${inst.id}`);
              }}
              className="inline-flex items-center gap-1 text-[var(--fg-secondary)] hover:text-[var(--fg)]"
            >
              <Copy className="h-3 w-3" /> Copy
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={isAuth ? async () => {
              await api.rebootInstance(inst.id, false);
              onNotify(`Reconnecting ${inst.name}...`);
              setTimeout(onRefresh, 800);
            } : handleFreshQr}
            className="btn-secondary inline-flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-[11px] font-medium"
          >
            <RefreshCw className="h-3 w-3" /> {isAuth ? 'Reconnect' : 'Fresh QR'}
          </button>
          {isAuth && (
            <button
              type="button"
              onClick={async () => {
                if (!window.confirm(`Log out "${inst.name}" (#${inst.id})?`)) return;
                await api.logoutInstance(inst.id);
                onNotify(`Logged out ${inst.name}`);
                onRefresh();
              }}
              className="btn-secondary rounded-md px-3 py-1.5 text-[11px] text-[var(--fg-secondary)]"
            >
              Logout
            </button>
          )}
          <button
            type="button"
            onClick={async () => {
              if (!window.confirm(`Delete number "${inst.name}" (#${inst.id}) permanently?`)) return;
              await api.deleteInstance(inst.id);
              onNotify(`Deleted ${inst.name}`);
              onRefresh();
            }}
            className="btn-secondary rounded-md p-1.5 text-[var(--muted)] hover:border-[var(--err-border)] hover:text-[var(--err-fg)]"
            title="Delete number"
            aria-label={`Delete ${inst.name}`}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

export function NumbersView({
  instances,
  onRefresh,
  onOpenAdd,
  onOpenApi,
  onOpenChats,
  onNotify,
}: {
  instances: WaInstance[];
  onRefresh: () => void;
  onOpenAdd: () => void;
  onOpenApi: (id: number) => void;
  onOpenChats: (id: number) => void;
  onNotify: (msg: string) => void;
}) {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-[var(--fg)]">Numbers</h1>
          <p className="text-xs text-[var(--muted)]">
            Each number runs an isolated WhatsApp session with encrypted credentials.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenAdd}
          className="btn-primary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium"
        >
          <Plus className="h-3.5 w-3.5" /> Add Number
        </button>
      </div>

      {instances.length === 0 ? (
        <div className="panel flex flex-col items-center justify-center gap-3 rounded-lg px-6 py-16 text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-[var(--primary-border)] bg-[var(--primary-soft)]">
            <Smartphone className="h-5 w-5 text-[var(--primary-text)]" />
          </div>
          <div className="text-sm font-semibold">No WhatsApp numbers yet</div>
          <p className="max-w-sm text-xs text-[var(--muted)]">
            Create an instance to get your Green-API compatible credentials and link your phone via QR code.
          </p>
          <button
            type="button"
            onClick={onOpenAdd}
            className="btn-primary mt-1 rounded-md px-4 py-2 text-xs font-medium"
          >
            Add First Number
          </button>
        </div>
      ) : instances.length === 1 ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(340px,420px)_1fr]">
          <NumberCard
            inst={instances[0]}
            onRefresh={onRefresh}
            onOpenApi={onOpenApi}
            onOpenChats={onOpenChats}
            onNotify={onNotify}
          />
          <div className="panel flex flex-col justify-between gap-5 rounded-lg p-5">
            <div className="space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-[var(--fg)]">How to link your WhatsApp</h2>
                <p className="mt-1 text-xs text-[var(--muted)]">
                  Your credentials are encrypted with AES-256-GCM before saving. Once linked, your real chats sync straight into the Chats tab.
                </p>
              </div>
              <ol className="space-y-3 text-xs">
                {[
                  { title: 'Open WhatsApp on your phone', desc: 'Go to Settings (or ⋮ menu on Android) → Linked Devices.' },
                  { title: 'Scan QR or enter Phone Code', desc: 'Tap Link a Device and scan the QR code on the left (or switch to Phone Code).' },
                  { title: 'Auto-open Chats & wire n8n', desc: 'As soon as it connects, Chats opens automatically. Paste your n8n webhook URL in n8n Automation.' },
                ].map((s, idx) => (
                  <li key={s.title} className="flex items-start gap-3 rounded-md border border-[var(--border)] bg-[var(--bg)] p-3">
                    <span className="badge-info flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-semibold">
                      {idx + 1}
                    </span>
                    <div>
                      <div className="font-medium text-[var(--fg)]">{s.title}</div>
                      <div className="mt-0.5 text-[11px] text-[var(--muted)]">{s.desc}</div>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
            <div className="grid grid-cols-2 gap-2 border-t border-[var(--border)] pt-4 text-xs">
              <div className="rounded-md border border-[var(--border)] bg-[var(--bg)] p-3">
                <div className="text-[11px] text-[var(--muted)]">Instance ID</div>
                <div className="mt-0.5 font-mono font-medium text-[var(--fg)]">{instances[0].id}</div>
              </div>
              <div className="rounded-md border border-[var(--border)] bg-[var(--bg)] p-3">
                <div className="text-[11px] text-[var(--muted)]">Anti-ban Delay</div>
                <div className="mt-0.5 font-mono font-medium text-[var(--primary-text)]">
                  {instances[0].settings.delaySendMessagesMilliseconds}ms
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {instances.map((inst) => (
            <NumberCard
              key={inst.id}
              inst={inst}
              onRefresh={onRefresh}
              onOpenApi={onOpenApi}
              onOpenChats={onOpenChats}
              onNotify={onNotify}
            />
          ))}
        </div>
      )}
    </div>
  );
}
