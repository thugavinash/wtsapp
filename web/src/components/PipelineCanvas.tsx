import { useCallback, useEffect, useRef, useState } from 'react';
import type { ViewId, WaInstance } from '../types';

interface PipelineCanvasProps {
  instances: WaInstance[];
  totalToday: number;
  pendingQueue: number;
  delayMs: number;
  storageMode: 'supabase' | 'local';
  dbMb: number;
  webhookRate: number;
  pulseSeq: number;
  onFireDemo: () => void;
  onNavigate: (view: ViewId) => void;
}

export function PipelineCanvas({
  instances,
  totalToday,
  pendingQueue,
  delayMs,
  storageMode,
  dbMb,
  webhookRate,
  pulseSeq,
  onFireDemo,
  onNavigate,
}: PipelineCanvasProps) {
  const layerRef = useRef<SVGGElement | null>(null);
  const w1Ref = useRef<SVGPathElement | null>(null);
  const wN8nRef = useRef<SVGPathElement | null>(null);
  const wDbRef = useRef<SVGPathElement | null>(null);
  const [badge, setBadge] = useState<'idle' | 'tx' | 'ok'>('idle');
  const [inspector, setInspector] = useState<{ title: string; desc: string; target: ViewId; cta: string } | null>(null);

  const runPacketAnimation = useCallback(() => {
    const layer = layerRef.current;
    const p1 = w1Ref.current;
    const pOut = wN8nRef.current;
    const pDb = wDbRef.current;
    if (!layer || !p1 || !pOut || !pDb) return;
    setBadge('tx');
    const shoot = (path: SVGPathElement, color: string, delay: number, done?: () => void) => {
      window.setTimeout(() => {
        const len = path.getTotalLength();
        const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        dot.setAttribute('r', '6');
        dot.setAttribute('fill', color);
        dot.setAttribute('filter', 'url(#pipeGlow)');
        layer.appendChild(dot);
        const start = performance.now();
        const dur = 640;
        const step = (now: number) => {
          const p = Math.min(1, (now - start) / dur);
          const pt = path.getPointAtLength(p * len);
          dot.setAttribute('cx', String(pt.x));
          dot.setAttribute('cy', String(pt.y));
          if (p < 1) requestAnimationFrame(step);
          else {
            dot.remove();
            done?.();
          }
        };
        requestAnimationFrame(step);
      }, delay);
    };
    shoot(p1, 'var(--primary)', 0, () => {
      shoot(pOut, 'var(--success)', 90, () => {
        setBadge('ok');
        window.setTimeout(() => setBadge('idle'), 2400);
      });
      shoot(pDb, 'var(--c4)', 160);
    });
  }, []);

  useEffect(() => {
    if (pulseSeq > 0) runPacketAnimation();
  }, [pulseSeq, runPacketAnimation]);

  const l1 = instances[0];
  const l2 = instances[1];
  const inspect = (k: 'l1' | 'l2' | 'hub' | 'n8n' | 'db') => {
    if (k === 'l1') {
      setInspector({
        title: l1 ? `${l1.name} (#${l1.id})` : 'No Line Yet',
        desc: l1 ? `state: ${l1.state} · ${l1.phoneNumber || 'scan QR to pair'}` : 'Create your first WhatsApp line in Lines.',
        target: 'lines',
        cta: 'Open Lines →',
      });
    } else if (k === 'l2') {
      setInspector({
        title: l2 ? `${l2.name} (#${l2.id})` : 'Add 2nd Line',
        desc: l2 ? `state: ${l2.state} · ${l2.phoneNumber || 'scan QR to pair'}` : 'Multi-instance ready.',
        target: 'lines',
        cta: 'Open Lines →',
      });
    } else if (k === 'hub') {
      setInspector({
        title: 'PINGBOX Core',
        desc: `Baileys v7 socket engine · FIFO pacing ${(delayMs / 1000).toFixed(1)}s · 50 req/s limiter`,
        target: 'console',
        cta: 'API Studio →',
      });
    } else if (k === 'n8n') {
      setInspector({
        title: 'n8n Webhook Target',
        desc: `Delivery health ${webhookRate}% · auto-retry every 60s for 24 hrs`,
        target: 'flow',
        cta: 'Edit Wires →',
      });
    } else {
      setInspector({
        title: storageMode === 'supabase' ? 'Supabase Postgres Vault' : 'Local Dev Store (./.data)',
        desc: `AES-256-GCM encrypted auth sessions · ~${dbMb} MB used`,
        target: 'console',
        cta: 'Journals →',
      });
    }
  };

  return (
    <div className="bento-hero relative flex flex-col justify-between gap-4 overflow-hidden rounded-3xl p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold tracking-tight">Live Signal Pipeline</h2>
            <span className={`rounded-full px-2.5 py-0.5 font-mono text-xs ${badge === 'tx' ? 'chip-ok' : badge === 'ok' ? 'chip-pri' : 'chip-dim'}`}>
              {badge === 'tx' ? 'transmitting...' : badge === 'ok' ? 'delivered · 200 OK' : 'idle · listening'}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-[var(--muted)]">
            Pulses fire live on every incoming/outgoing WhatsApp event. Click any node to inspect.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="font-mono text-xs text-[var(--muted)]">
            TODAY: <strong className="tabular-nums text-[var(--fg)]">{totalToday}</strong>
          </div>
          <button
            onClick={() => { runPacketAnimation(); onFireDemo(); }}
            className="rounded-full chip-pri px-3 py-1 font-mono text-xs font-semibold hover:opacity-85 transition"
          >
            ⚡ Pulse
          </button>
        </div>
      </div>

      {/* Mobile Vertical Signal Stack */}
      <div className="flex flex-col items-stretch gap-2 sm:hidden">
        <button
          onClick={() => inspect('l1')}
          className="flex items-center justify-between rounded-2xl border border-[var(--primary)]/45 bg-[var(--card)] px-3.5 py-2.5 text-left text-xs"
        >
          <span className="flex items-center gap-2 font-semibold">
            <span className={`h-2 w-2 rounded-full ${l1?.state === 'authorized' ? 'bg-[var(--success)]' : 'bg-[var(--warning)]'}`} />
            {l1 ? l1.name : 'Create Line 1'}
          </span>
          <span className="font-mono text-[var(--muted)]">{l1 ? `#${l1.id}` : 'add'}</span>
        </button>
        <div className="flex justify-center"><div className="h-5 w-0.5 border-l-2 border-dashed border-[var(--primary)] opacity-75" /></div>
        <button onClick={() => inspect('hub')} className="rounded-2xl border-2 border-[var(--primary)] bg-[var(--card)] px-4 py-3 text-center">
          <div className="font-mono text-xs font-bold text-[var(--primary)]">BAILEYS v7 · CORE</div>
          <div className="mt-0.5 font-mono text-xs text-[var(--muted)]">{(delayMs / 1000).toFixed(1)}s FIFO · {pendingQueue} queued</div>
        </button>
        <div className="grid grid-cols-2 gap-2">
          <div className="flex justify-center"><div className="h-4 border-l-2 border-dashed border-[var(--success)] opacity-75" /></div>
          <div className="flex justify-center"><div className="h-4 border-l-2 border-dashed border-[var(--c4)] opacity-75" /></div>
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <button onClick={() => inspect('n8n')} className="rounded-2xl border border-[var(--success)]/45 bg-[var(--card)] p-3 text-left">
            <div className="font-bold">n8n Webhook</div>
            <div className="font-mono text-[var(--muted)]">{webhookRate}% ok</div>
          </button>
          <button onClick={() => inspect('db')} className="rounded-2xl border border-[var(--c4)]/45 bg-[var(--card)] p-3 text-left">
            <div className="font-bold">{storageMode === 'supabase' ? 'Supabase' : 'Local DB'}</div>
            <div className="font-mono text-[var(--muted)]">{dbMb} MB</div>
          </button>
        </div>
      </div>

      {/* Desktop SVG Pipeline */}
      <div className="hidden w-full overflow-x-auto py-1 sm:block">
        <svg viewBox="0 0 760 246" className="h-auto w-full min-w-[540px] select-none">
          <defs>
            <filter id="pipeGlow" x="-80%" y="-80%" width="260%" height="260%">
              <feGaussianBlur stdDeviation="3.5" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <path ref={w1Ref} d="M 170 70 C 236 70, 240 123, 300 123" fill="none" stroke="var(--primary)" strokeWidth="2" strokeOpacity="0.32" />
          <path d="M 170 70 C 236 70, 240 123, 300 123" fill="none" stroke="var(--primary)" strokeWidth="2" className="wire-flow" />
          <path d="M 170 176 C 236 176, 240 123, 300 123" fill="none" stroke="var(--c2)" strokeWidth="2" strokeOpacity="0.3" />
          <path d="M 170 176 C 236 176, 240 123, 300 123" fill="none" stroke="var(--c2)" strokeWidth="2" className="wire-flow-slow" />
          <path ref={wN8nRef} d="M 466 123 C 526 123, 530 70, 592 70" fill="none" stroke="var(--success)" strokeWidth="2" strokeOpacity="0.32" />
          <path d="M 466 123 C 526 123, 530 70, 592 70" fill="none" stroke="var(--success)" strokeWidth="2" className="wire-flow" />
          <path ref={wDbRef} d="M 466 123 C 526 123, 530 176, 592 176" fill="none" stroke="var(--c4)" strokeWidth="2" strokeOpacity="0.32" />
          <path d="M 466 123 C 526 123, 530 176, 592 176" fill="none" stroke="var(--c4)" strokeWidth="2" className="wire-flow-slow" />
          <g ref={layerRef} />
          <g onClick={() => inspect('l1')} className="cursor-pointer">
            <rect x="14" y="38" width="156" height="64" rx="16" fill="var(--card)" stroke="var(--primary)" strokeOpacity="0.48" strokeWidth="1.5" />
            <circle cx="34" cy="62" r="5" fill={l1?.state === 'authorized' ? 'var(--success)' : 'var(--warning)'} />
            <text x="46" y="66" fill="var(--fg)" fontSize="13" fontWeight="700">{l1 ? l1.name.slice(0, 14) : 'Create Line 1'}</text>
            <text x="30" y="86" fill="var(--muted)" fontSize="12" fontFamily="monospace">{l1 ? `#${l1.id} · ${l1.state.slice(0, 10)}` : 'click to add'}</text>
          </g>
          <g onClick={() => inspect('l2')} className="cursor-pointer">
            <rect x="14" y="144" width="156" height="64" rx="16" fill="var(--card)" stroke="var(--c2)" strokeOpacity="0.48" strokeWidth="1.5" />
            <circle cx="34" cy="168" r="5" fill={l2?.state === 'authorized' ? 'var(--success)' : 'var(--muted)'} />
            <text x="46" y="172" fill="var(--fg)" fontSize="13" fontWeight="700">{l2 ? l2.name.slice(0, 14) : 'Slot Ready'}</text>
            <text x="30" y="192" fill="var(--muted)" fontSize="12" fontFamily="monospace">{l2 ? `#${l2.id} · ${l2.state.slice(0, 10)}` : 'multi-line ready'}</text>
          </g>
          <g onClick={() => inspect('hub')} className="cursor-pointer">
            <rect x="300" y="70" width="166" height="106" rx="22" fill="var(--card)" stroke="var(--primary)" strokeWidth="2" />
            <rect x="314" y="84" width="138" height="22" rx="11" fill="var(--primary)" fillOpacity="0.14" />
            <text x="383" y="99" textAnchor="middle" fill="var(--primary)" fontSize="12" fontWeight="700" fontFamily="monospace">BAILEYS v7</text>
            <text x="383" y="130" textAnchor="middle" fill="var(--fg)" fontSize="15" fontWeight="800">PINGBOX CORE</text>
            <text x="383" y="154" textAnchor="middle" fill="var(--muted)" fontSize="12" fontFamily="monospace">{(delayMs / 1000).toFixed(1)}s · {pendingQueue} queued</text>
          </g>
          <g onClick={() => inspect('n8n')} className="cursor-pointer">
            <rect x="592" y="38" width="154" height="64" rx="16" fill="var(--card)" stroke="var(--success)" strokeOpacity="0.52" strokeWidth="1.5" />
            <circle cx="612" cy="62" r="5" fill="var(--success)" />
            <text x="624" y="66" fill="var(--fg)" fontSize="13" fontWeight="700">n8n Webhook</text>
            <text x="608" y="86" fill="var(--muted)" fontSize="12" fontFamily="monospace">{webhookRate}% ok</text>
          </g>
          <g onClick={() => inspect('db')} className="cursor-pointer">
            <rect x="592" y="144" width="154" height="64" rx="16" fill="var(--card)" stroke="var(--c4)" strokeOpacity="0.52" strokeWidth="1.5" />
            <circle cx="612" cy="168" r="5" fill="var(--c4)" />
            <text x="624" y="172" fill="var(--fg)" fontSize="13" fontWeight="700">{storageMode === 'supabase' ? 'Supabase DB' : 'Local Store'}</text>
            <text x="608" y="192" fill="var(--muted)" fontSize="12" fontFamily="monospace">AES · {dbMb} MB</text>
          </g>
        </svg>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--border)] bg-[var(--bg)]/80 px-3.5 py-2.5 text-xs">
        <span className="font-mono text-[var(--muted)]">
          <strong className="text-[var(--primary)]">{inspector ? `${inspector.title}:` : 'INSPECTOR:'}</strong>{' '}
          {inspector ? inspector.desc : 'Tap any node above to view live details.'}
        </span>
        <button onClick={() => onNavigate(inspector?.target || 'flow')} className="font-semibold text-[var(--link)] hover:underline">
          {inspector?.cta || 'Open n8n Flow →'}
        </button>
      </div>
    </div>
  );
}
