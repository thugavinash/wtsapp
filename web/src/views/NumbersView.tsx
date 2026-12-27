import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Plus,
  QrCode,
  RefreshCw,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { api } from '../api';
import { ConfirmModal } from '../components/ConfirmModal';
import type { WaInstance } from '../types';

type ConfirmState = {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
} | null;

function NumberCard({
  inst,
  publicBaseUrl,
  onRefresh,
  onOpenApi,
  onOpenChats,
  onNotify,
}: {
  inst: WaInstance;
  publicBaseUrl: string;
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
  const [confirmState, setConfirmState] = useState<ConfirmState>(null);

  const isAuth = inst.state === 'authorized';
  const didRedirectRef = useRef(false);
  const callbacksRef = useRef({ onRefresh, onOpenChats, onNotify });
  callbacksRef.current = { onRefresh, onOpenChats, onNotify };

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
    const tick = () => setQrSecsLeft(Math.max(0, Math.ceil((qrExpiresAt - Date.now()) / 1000)));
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

  const copySendUrl = () => {
    const base = publicBaseUrl || window.location.origin;
    void navigator.clipboard?.writeText(`${base}/waInstance${inst.id}/sendMessage/${inst.apiToken}`);
    onNotify(`Copied n8n sendMessage URL for #${inst.id}`);
  };

  const statusBadge = isAuth
    ? { cls: 'badge-ok', dot: 'bg-[var(--ok-dot)]', text: 'Connected' }
    : qrUrl
    ? { cls: 'badge-warn', dot: 'bg-[var(--warn-dot)]', text: 'Scan QR' }
    : inst.state === 'starting' || connecting
    ? { cls: 'badge-info', dot: 'bg-[var(--info-dot)]', text: 'Connecting' }
    : { cls: 'badge-warn', dot: 'bg-[var(--warn-dot)]', text: 'Needs Pairing' };

  return (
    <>
      <div className="panel flex flex-col justify-between rounded-xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-2 border-b border-[var(--border)] px-4 py-3.5">
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-[var(--fg)]">{inst.name}</div>
            <div className="font-mono text-[11px] text-[var(--muted)]">ID #{inst.id}</div>
          </div>
          <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${statusBadge.cls}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${isAuth ? 'radar-dot' : ''} ${statusBadge.dot}`} />
            {statusBadge.text}
          </span>
        </div>

        {/* Body */}
        <div className="flex min-h-[280px] flex-1 flex-col items-center justify-center p-4">
          {isAuth ? (
            <div className="w-full space-y-4">
              <div className="flex items-center gap-3">
                <div className="badge-ok flex h-10 w-10 shrink-0 items-center justify-center rounded-xl">
                  <Check className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs text-[var(--muted)]">Linked WhatsApp</div>
                  <div className="truncate font-mono text-sm font-medium text-[var(--fg)]">
                    {inst.phoneNumber ? `+${inst.phoneNumber}` : inst.wid}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="surface-inset rounded-lg p-3">
                  <div className="text-[11px] text-[var(--muted)]">Send Delay</div>
                  <div className="mt-1 font-mono font-medium tabular-nums text-[var(--fg)]">
                    {inst.settings.delaySendMessagesMilliseconds}ms
                  </div>
                </div>
                <div className="surface-inset rounded-lg p-3">
                  <div className="text-[11px] text-[var(--muted)]">n8n Webhook</div>
                  <div className="mt-1 font-medium text-[var(--fg)]">
                    {inst.settings.webhookUrl ? 'Active' : 'Not set'}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onOpenChats(inst.id)}
                  className="btn-primary rounded-lg py-2 text-xs"
                >
                  Open Chats
                </button>
                <button
                  type="button"
                  onClick={() => onOpenApi(inst.id)}
                  className="btn-secondary rounded-lg py-2 text-xs font-medium"
                >
                  Test API
                </button>
              </div>
            </div>
          ) : (
            <div className="w-full space-y-3">
              <div className="surface-inset grid grid-cols-2 rounded-lg p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setMode('qr')}
                  className={`rounded-md py-1.5 font-medium transition ${
                    mode === 'qr'
                      ? 'bg-[var(--elevated)] text-[var(--fg)]'
                      : 'text-[var(--muted)] hover:text-[var(--fg-secondary)]'
                  }`}
                >
                  QR Code
                </button>
                <button
                  type="button"
                  onClick={() => setMode('pair')}
                  className={`rounded-md py-1.5 font-medium transition ${
                    mode === 'pair'
                      ? 'bg-[var(--elevated)] text-[var(--fg)]'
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
                      <div className="rounded-xl bg-white p-2.5 shadow-lg">
                        <img src={qrUrl} alt={`QR code for ${inst.name}`} className="h-56 w-56" />
                      </div>
                      <p className="text-xs text-[var(--muted)]">
                        WhatsApp → Linked Devices → Link a Device
                        {qrSecsLeft !== null && (
                          <span className="ml-1.5 font-mono text-[var(--accent-text)]">
                            · {qrSecsLeft > 0 ? `${qrSecsLeft}s` : 'refreshing'}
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
                        className="btn-primary rounded-lg px-4 py-1.5 text-xs"
                      >
                        {busy || connecting ? 'Connecting...' : 'Generate QR'}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5 py-2">
                  <label className="block text-xs text-[var(--muted)]">
                    Phone number with country code (e.g. 91...)
                  </label>
                  <input
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    placeholder="919876543210"
                    className="input-field w-full rounded-lg px-3 py-2 font-mono text-xs"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handlePair}
                    className="btn-primary w-full rounded-lg py-2 text-xs"
                  >
                    {busy ? 'Generating...' : 'Get Pairing Code'}
                  </button>
                  {pairCode && (
                    <div className="space-y-1.5">
                      <div className="surface-inset flex items-center justify-between rounded-lg px-3 py-2.5">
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
                        WhatsApp → Linked Devices → Link with phone number
                      </p>
                    </div>
                  )}
                </div>
              )}

              {lastError && (
                <div className="badge-warn rounded-lg px-3 py-2 text-left text-xs leading-snug">
                  {lastError}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer credentials & actions */}
        <div className="space-y-2.5 border-t border-[var(--border)] px-4 py-3 text-xs">
          <div className="surface-inset flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 font-mono text-[11px]">
            <span className="truncate text-[var(--muted)]">
              {showToken ? inst.apiToken : 'pb_live_••••••••••••'}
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
                onClick={() =>
                  setConfirmState({
                    title: 'Rotate API token?',
                    message: `Existing n8n workflows using the old token for "${inst.name}" (#${inst.id}) will need the new URL.`,
                    confirmLabel: 'Rotate Token',
                    onConfirm: async () => {
                      await api.rotateToken(inst.id);
                      setShowToken(true);
                      onNotify(`Rotated API token for #${inst.id}`);
                      onRefresh();
                    },
                  })
                }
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
                title="Copy token"
              >
                <Copy className="h-3 w-3" />
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={copySendUrl}
            className="btn-secondary flex w-full items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium"
          >
            <Link2 className="h-3.5 w-3.5 text-[var(--accent-text)]" />
            Copy n8n Send URL
          </button>

          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={
                isAuth
                  ? async () => {
                      await api.rebootInstance(inst.id, false);
                      onNotify(`Reconnecting ${inst.name}...`);
                      setTimeout(onRefresh, 800);
                    }
                  : handleFreshQr
              }
              className="btn-secondary inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium"
            >
              <RefreshCw className="h-3 w-3" /> {isAuth ? 'Reconnect' : 'Fresh QR'}
            </button>
            {isAuth && (
              <button
                type="button"
                onClick={() =>
                  setConfirmState({
                    title: 'Log out WhatsApp?',
                    message: `This unlinks "${inst.name}" (#${inst.id}) so you can scan a fresh QR. Your n8n settings, API token, and chat history stay safe.`,
                    confirmLabel: 'Logout',
                    onConfirm: async () => {
                      await api.logoutInstance(inst.id);
                      onNotify(`Logged out ${inst.name}`);
                      onRefresh();
                    },
                  })
                }
                className="btn-secondary rounded-lg px-3 py-1.5 text-xs text-[var(--fg-secondary)]"
              >
                Logout
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                setConfirmState({
                  title: 'Delete number permanently?',
                  message: `"${inst.name}" (#${inst.id}) and its active queues will be removed.`,
                  confirmLabel: 'Delete',
                  danger: true,
                  onConfirm: async () => {
                    await api.deleteInstance(inst.id);
                    onNotify(`Deleted ${inst.name}`);
                    onRefresh();
                  },
                })
              }
              className="btn-secondary rounded-lg p-1.5 text-[var(--muted)] hover:border-[var(--err-border)] hover:text-[var(--err-fg)]"
              title="Delete number"
              aria-label={`Delete ${inst.name}`}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      <ConfirmModal
        open={Boolean(confirmState)}
        title={confirmState?.title || ''}
        message={confirmState?.message || ''}
        confirmLabel={confirmState?.confirmLabel}
        danger={confirmState?.danger}
        onCancel={() => setConfirmState(null)}
        onConfirm={() => {
          const fn = confirmState?.onConfirm;
          setConfirmState(null);
          if (fn) void fn();
        }}
      />
    </>
  );
}

export function NumbersView({
  instances,
  publicBaseUrl,
  onRefresh,
  onOpenAdd,
  onOpenApi,
  onOpenChats,
  onNotify,
}: {
  instances: WaInstance[];
  publicBaseUrl: string;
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
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--fg)]">Numbers</h1>
          <p className="text-xs text-[var(--muted)]">
            Isolated WhatsApp sessions with AES-256-GCM encrypted credentials.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenAdd}
          className="btn-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs"
        >
          <Plus className="h-3.5 w-3.5" /> Add Number
        </button>
      </div>

      {instances.length === 0 ? (
        <div className="panel flex flex-col items-center justify-center gap-3 rounded-xl px-6 py-16 text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)]">
            <Smartphone className="h-5 w-5" />
          </div>
          <div className="text-sm font-semibold">No WhatsApp numbers yet</div>
          <p className="max-w-sm text-xs text-[var(--muted)]">
            Create an instance to get your Green-API credentials and link your phone via QR code.
          </p>
          <button
            type="button"
            onClick={onOpenAdd}
            className="btn-primary mt-1 rounded-lg px-4 py-2 text-xs"
          >
            Add First Number
          </button>
        </div>
      ) : instances.length === 1 ? (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(380px,460px)_1fr]">
          <NumberCard
            inst={instances[0]}
            publicBaseUrl={publicBaseUrl}
            onRefresh={onRefresh}
            onOpenApi={onOpenApi}
            onOpenChats={onOpenChats}
            onNotify={onNotify}
          />
          <div className="panel flex flex-col justify-between gap-5 rounded-xl p-5">
            <div className="space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-[var(--fg)]">How linking works</h2>
                <p className="mt-1 text-xs text-[var(--muted)]">
                  Your WhatsApp session is encrypted before saving to Postgres so Render restarts never log you out.
                </p>
              </div>
              <ol className="space-y-2.5 text-xs">
                {[
                  { title: 'Open WhatsApp on your phone', desc: 'Go to Settings (or ⋮ menu) → Linked Devices.' },
                  { title: 'Scan QR or enter Phone Code', desc: 'Tap Link a Device and scan the QR on the left.' },
                  { title: 'Copy n8n Send URL', desc: 'Use the button under the token card to paste directly into n8n HTTP Request.' },
                ].map((s, idx) => (
                  <li key={s.title} className="surface-inset flex items-start gap-3 rounded-lg p-3">
                    <span className="badge-ok flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-semibold">
                      {idx + 1}
                    </span>
                    <div>
                      <div className="font-medium text-[var(--fg)]">{s.title}</div>
                      <div className="mt-0.5 text-xs text-[var(--muted)]">{s.desc}</div>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
            <div className="grid grid-cols-2 gap-2.5 pt-2 text-xs">
              <div className="surface-inset rounded-lg p-3">
                <div className="text-[11px] text-[var(--muted)]">Instance ID</div>
                <div className="mt-0.5 font-mono font-medium text-[var(--fg)]">{instances[0].id}</div>
              </div>
              <div className="surface-inset rounded-lg p-3">
                <div className="text-[11px] text-[var(--muted)]">Send Delay</div>
                <div className="mt-0.5 font-mono font-medium text-[var(--accent-text)]">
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
              publicBaseUrl={publicBaseUrl}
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
