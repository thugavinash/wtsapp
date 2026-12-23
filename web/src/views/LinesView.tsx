import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Plus, RefreshCw, Smartphone, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { WaInstance } from '../types';

function PhoneLineCard({
  inst,
  onRefresh,
  onOpenConsole,
  onOpenInbox,
  onNotify,
}: {
  inst: WaInstance;
  onRefresh: () => void;
  onOpenConsole: (id: number) => void;
  onOpenInbox: (id: number) => void;
  onNotify: (msg: string) => void;
}) {
  const [qrUrl, setQrUrl] = useState<string | null>(inst.qrDataUrl || null);
  const [mode, setMode] = useState<'qr' | 'pair'>('qr');
  const [phoneInput, setPhoneInput] = useState('');
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isAuth = inst.state === 'authorized';
  const didRedirectRef = useRef(false);
  const callbacksRef = useRef({ onRefresh, onOpenInbox, onNotify });
  callbacksRef.current = { onRefresh, onOpenInbox, onNotify };

  useEffect(() => {
    if (isAuth || mode !== 'qr') return;
    didRedirectRef.current = false;
    let active = true;
    const poll = async (start = false) => {
      try {
        const res = await api.getQr(inst.id, start);
        if (!active) return;
        if (res.qrDataUrl) setQrUrl(res.qrDataUrl);
        if (res.state === 'authorized' && !didRedirectRef.current) {
          didRedirectRef.current = true;
          callbacksRef.current.onNotify(`${inst.name} linked! Opening your WhatsApp chats...`);
          callbacksRef.current.onRefresh();
          callbacksRef.current.onOpenInbox(inst.id);
        }
      } catch {
        // ignore
      }
    };
    void poll(false);
    const id = window.setInterval(() => void poll(false), 2500);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [inst.id, inst.name, isAuth, mode]);

  const handleGetQr = async () => {
    setBusy(true);
    try {
      const res = await api.getQr(inst.id, true);
      if (res.qrDataUrl) setQrUrl(res.qrDataUrl);
      onNotify(res.qrDataUrl ? 'QR code refreshed' : 'Connecting socket — wait a moment...');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'Failed loading QR');
    } finally {
      setBusy(false);
    }
  };

  const handlePair = async () => {
    if (!phoneInput.trim()) return;
    setBusy(true);
    try {
      const res = await api.pairWithPhone(inst.id, phoneInput.trim());
      setPairCode(res.code);
      onNotify('Pairing code generated!');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'Pairing failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="phone-frame flex flex-col justify-between gap-4 rounded-[2rem] p-4">
      <div className="flex flex-col items-center gap-3">
        <div className="h-1.5 w-16 rounded-full bg-[var(--border)]" />
        <div className="flex w-full items-center justify-between px-1 text-xs">
          <span className="font-mono text-[var(--muted)]">#{inst.id}</span>
          <span className={`rounded-full px-2.5 py-0.5 font-mono font-medium ${isAuth ? 'chip-ok' : inst.state === 'starting' ? 'chip-c2' : 'chip-warn'}`}>
            {isAuth ? '● LIVE' : inst.state === 'starting' ? '◌ INIT' : '◌ PAIR'}
          </span>
        </div>
      </div>

      <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--card)]/90 p-4 text-center">
        {isAuth ? (
          <>
            <div className="flex h-14 w-14 items-center justify-center rounded-full chip-ok">
              <Check className="h-7 w-7" />
            </div>
            <div className="text-base font-bold">{inst.name}</div>
            <div className="font-mono text-xs text-[var(--muted)]">{inst.phoneNumber || inst.wid}</div>
            <div className="mt-1 grid w-full grid-cols-2 gap-2 text-xs">
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2">
                <div className="font-mono text-[var(--muted)]">DELAY</div>
                <div className="font-bold tabular-nums">{inst.settings.delaySendMessagesMilliseconds}ms</div>
              </div>
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2">
                <div className="font-mono text-[var(--muted)]">WEBHOOK</div>
                <div className="font-bold">{inst.settings.webhookUrl ? 'Wired' : 'None'}</div>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="flex w-full gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-1 text-xs">
              <button onClick={() => setMode('qr')} className={`flex-1 rounded-md py-1 font-medium ${mode === 'qr' ? 'chip-pri' : 'text-[var(--muted)]'}`}>QR Code</button>
              <button onClick={() => setMode('pair')} className={`flex-1 rounded-md py-1 font-medium ${mode === 'pair' ? 'chip-pri' : 'text-[var(--muted)]'}`}>Phone Code</button>
            </div>
            {mode === 'qr' ? (
              qrUrl ? (
                <div className="rounded-xl border border-[var(--border)] bg-white p-2">
                  <img src={qrUrl} alt={`QR for ${inst.name}`} className="h-36 w-36" />
                </div>
              ) : (
                <div className="flex flex-col items-center gap-2 py-4">
                  <Smartphone className="h-8 w-8 text-[var(--muted)]" />
                  <p className="text-xs text-[var(--muted)]">Start session to generate live WhatsApp QR</p>
                  <button disabled={busy} onClick={handleGetQr} className="rounded-full chip-pri px-3 py-1.5 text-xs font-semibold">
                    {busy ? 'Starting...' : 'Generate QR'}
                  </button>
                </div>
              )
            ) : (
              <div className="w-full space-y-2 py-2 text-xs">
                <input
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="919876543210"
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                />
                <button disabled={busy} onClick={handlePair} className="w-full rounded-xl bg-[var(--primary)] py-2 font-semibold text-[var(--primary-foreground)]">
                  Get Pairing Code
                </button>
                {pairCode && (
                  <div className="rounded-xl border border-[var(--primary)] bg-[var(--bg)] py-2.5 font-mono text-lg font-bold tracking-[0.2em] text-[var(--primary)]">
                    {pairCode}
                  </div>
                )}
              </div>
            )}
            <div className="text-sm font-bold">{inst.name}</div>
          </>
        )}
      </div>

      <div className="space-y-2.5 text-xs">
        <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg)]/85 px-3 py-2 font-mono">
          <span className="truncate text-[var(--muted)]">{inst.apiToken.slice(0, 16)}…</span>
          <button
            onClick={() => { void navigator.clipboard?.writeText(inst.apiToken); onNotify(`Copied token for #${inst.id}`); }}
            className="inline-flex shrink-0 items-center gap-1 text-[var(--link)] hover:underline"
          >
            <Copy className="h-3 w-3" /> Copy
          </button>
        </div>
        <div className="flex gap-2">
          {isAuth ? (
            <>
              <button onClick={() => onOpenInbox(inst.id)} className="flex-1 rounded-full bg-[var(--primary)] py-2 font-semibold text-[var(--primary-foreground)]">
                Open Chats
              </button>
              <button onClick={() => onOpenConsole(inst.id)} className="rounded-full border border-[var(--border)] px-3 py-2 font-medium hover:border-[var(--primary)]">
                API
              </button>
              <button
                onClick={async () => { await api.logoutInstance(inst.id); onNotify(`Logged out ${inst.name}`); onRefresh(); }}
                className="rounded-full border border-[var(--border)] px-3 py-2 text-[var(--muted)] hover:text-[var(--fg)]"
              >
                Logout
              </button>
            </>
          ) : (
            <button
              onClick={async () => { await api.rebootInstance(inst.id); onNotify(`Rebooting ${inst.name}...`); setTimeout(onRefresh, 800); }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--card)] py-2 font-semibold hover:border-[var(--primary)]"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Reconnect / QR
            </button>
          )}
          <button
            onClick={async () => {
              if (!window.confirm(`Delete line "${inst.name}" (#${inst.id})?`)) return;
              await api.deleteInstance(inst.id);
              onNotify(`Deleted ${inst.name}`);
              onRefresh();
            }}
            className="rounded-full border border-[var(--border)] p-2 text-[var(--muted)] hover:text-[var(--error)]"
            title="Delete instance"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

export function LinesView({
  instances,
  onRefresh,
  onOpenAdd,
  onOpenConsole,
  onOpenInbox,
  onNotify,
}: {
  instances: WaInstance[];
  onRefresh: () => void;
  onOpenAdd: () => void;
  onOpenConsole: (id: number) => void;
  onOpenInbox: (id: number) => void;
  onNotify: (msg: string) => void;
}) {
  return (
    <section className="screen-in space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Connected WhatsApp Lines</h1>
          <p className="text-xs text-[var(--muted)]">Every phone holds an isolated Baileys v7 socket with AES-256 encrypted keys saved persistently.</p>
        </div>
        <button onClick={onOpenAdd} className="inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)] px-4 py-2 text-xs font-semibold text-[var(--primary-foreground)] hover:opacity-90">
          <Plus className="h-3.5 w-3.5" /> Pair New Phone
        </button>
      </div>
      {instances.length === 0 ? (
        <div className="bento flex flex-col items-center justify-center gap-3 rounded-3xl px-6 py-16 text-center">
          <Smartphone className="h-10 w-10 text-[var(--primary)]" />
          <div className="text-base font-bold">No WhatsApp lines yet</div>
          <p className="max-w-sm text-xs text-[var(--muted)]">Create your first line to get a Green-API compatible idInstance + apiTokenInstance and scan your QR code.</p>
          <button onClick={onOpenAdd} className="mt-1 rounded-full bg-[var(--primary)] px-5 py-2.5 text-xs font-semibold text-[var(--primary-foreground)]">
            Create First Line
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {instances.map((inst) => (
            <PhoneLineCard key={inst.id} inst={inst} onRefresh={onRefresh} onOpenConsole={onOpenConsole} onOpenInbox={onOpenInbox} onNotify={onNotify} />
          ))}
        </div>
      )}
    </section>
  );
}
