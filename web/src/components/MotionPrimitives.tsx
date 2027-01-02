import { type MouseEvent as ReactMouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useSpring } from 'framer-motion';
import { Download, Pause, Play, X } from 'lucide-react';

/**
 * Smooth spring-animated numeric counter for live KPI readouts.
 */
export function AnimatedNumber({
  value,
  decimals = 0,
  className = '',
}: {
  value: number;
  decimals?: number;
  className?: string;
}) {
  const spring = useSpring(value, { stiffness: 180, damping: 24, mass: 0.6 });
  const [display, setDisplay] = useState(value);

  useEffect(() => {
    spring.set(value);
  }, [value, spring]);

  useEffect(() => {
    return spring.on('change', (v) => setDisplay(v));
  }, [spring]);

  const text = decimals > 0 ? display.toFixed(decimals) : String(Math.round(display));
  return <span className={className}>{text}</span>;
}

/**
 * Matte obsidian card with crisp top specular hairline and soft cursor-follow emerald glow.
 */
export function SpotlightCard({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  const [pos, setPos] = useState<{ x: number; y: number; active: boolean }>({
    x: 0,
    y: 0,
    active: false,
  });

  const handleMove = (e: ReactMouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setPos({ x: e.clientX - rect.left, y: e.clientY - rect.top, active: true });
  };

  return (
    <div
      onMouseMove={handleMove}
      onMouseLeave={() => setPos((p) => ({ ...p, active: false }))}
      className={`specular-card panel relative overflow-hidden ${className}`}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 transition-opacity duration-300"
        style={{
          opacity: pos.active ? 1 : 0,
          background: `radial-gradient(240px circle at ${pos.x}px ${pos.y}px, rgba(16, 185, 129, 0.085), transparent 70%)`,
        }}
      />
      <div className="relative z-10">{children}</div>
    </div>
  );
}

/**
 * Smooth SVG cubic-bezier area spline chart with hover tooltips for 7-day traffic.
 */
export function TrafficSplineChart({
  data,
}: {
  data: Array<{ day: string; out: number; inc: number }>;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const w = 520;
  const h = 156;
  const padX = 16;
  const padTop = 14;
  const padBottom = 26;
  const plotW = w - padX * 2;
  const plotH = h - padTop - padBottom;

  const maxVal = Math.max(4, ...data.map((d) => Math.max(d.inc, d.out)));
  const stepX = data.length > 1 ? plotW / (data.length - 1) : plotW;

  const toPts = (key: 'inc' | 'out') =>
    data.map((d, i) => ({
      x: padX + i * stepX,
      y: padTop + plotH - (d[key] / maxVal) * plotH,
      v: d[key],
      day: d.day,
    }));

  const buildSmoothPath = (pts: Array<{ x: number; y: number }>) => {
    if (pts.length === 0) return '';
    if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
    let d = `M ${pts[0].x} ${pts[0].y}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const cx = (p0.x + p1.x) / 2;
      d += ` C ${cx} ${p0.y}, ${cx} ${p1.y}, ${p1.x} ${p1.y}`;
    }
    return d;
  };

  const incPts = toPts('inc');
  const outPts = toPts('out');
  const incLine = buildSmoothPath(incPts);
  const outLine = buildSmoothPath(outPts);
  const incArea =
    incPts.length > 0
      ? `${incLine} L ${incPts[incPts.length - 1].x} ${padTop + plotH} L ${incPts[0].x} ${padTop + plotH} Z`
      : '';
  const active = hoverIdx !== null ? data[hoverIdx] : null;
  const activeX = hoverIdx !== null ? padX + hoverIdx * stepX : 0;

  return (
    <div className="relative select-none">
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="h-[156px] w-full overflow-visible"
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id="incAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgba(16,185,129,0.28)" />
            <stop offset="100%" stopColor="rgba(16,185,129,0.0)" />
          </linearGradient>
        </defs>

        {/* Subtle horizontal guides */}
        {[0, 0.5, 1].map((t) => {
          const gy = padTop + plotH * t;
          return (
            <line
              key={t}
              x1={padX}
              x2={w - padX}
              y1={gy}
              y2={gy}
              stroke="rgba(255,255,255,0.05)"
              strokeDasharray={t === 1 ? undefined : '3 4'}
            />
          );
        })}

        {incArea && (
          <motion.path
            d={incArea}
            fill="url(#incAreaGrad)"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.45 }}
          />
        )}

        <motion.path
          d={outLine}
          fill="none"
          stroke="rgba(255,255,255,0.34)"
          strokeWidth="1.75"
          strokeLinecap="round"
          initial={{ pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 0.65, ease: [0.22, 1, 0.36, 1] }}
        />

        <motion.path
          d={incLine}
          fill="none"
          stroke="#10b981"
          strokeWidth="2.2"
          strokeLinecap="round"
          initial={{ pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 0.75, ease: [0.22, 1, 0.36, 1] }}
        />

        {hoverIdx !== null && (
          <line
            x1={activeX}
            x2={activeX}
            y1={padTop}
            y2={padTop + plotH}
            stroke="rgba(52,211,153,0.35)"
            strokeWidth="1"
            strokeDasharray="3 3"
          />
        )}

        {data.map((d, i) => {
          const x = padX + i * stepX;
          const isH = hoverIdx === i;
          return (
            <g key={`${d.day}-${i}`}>
              <circle
                cx={x}
                cy={incPts[i].y}
                r={isH ? 4.5 : 2.5}
                fill="#10b981"
                stroke="#101014"
                strokeWidth="1.5"
                className="transition-all"
              />
              <circle
                cx={x}
                cy={outPts[i].y}
                r={isH ? 3.5 : 2}
                fill="rgba(240,240,243,0.75)"
                stroke="#101014"
                strokeWidth="1.2"
                className="transition-all"
              />
              <text
                x={x}
                y={h - 6}
                textAnchor="middle"
                fill={isH ? '#f0f0f3' : '#84848f'}
                fontSize="10"
                fontFamily="ui-monospace, monospace"
              >
                {d.day}
              </text>
              <rect
                x={x - stepX / 2}
                y={0}
                width={stepX}
                height={h}
                fill="transparent"
                onMouseEnter={() => setHoverIdx(i)}
              />
            </g>
          );
        })}
      </svg>

      <AnimatePresence>
        {active && hoverIdx !== null && (
          <motion.div
            initial={{ opacity: 0, y: 4, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 2 }}
            transition={{ duration: 0.14 }}
            className="panel pointer-events-none absolute top-0 rounded-lg border-[var(--border-strong)] px-2.5 py-1.5 font-mono text-[10px] shadow-xl"
            style={{
              left: `${Math.min(72, Math.max(4, (hoverIdx / Math.max(1, data.length - 1)) * 76))}%`,
            }}
          >
            <div className="mb-0.5 font-semibold text-[var(--fg)]">{active.day}</div>
            <div className="text-[var(--accent-text)]">In: {active.inc}</div>
            <div className="text-[var(--fg-secondary)]">Out: {active.out}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/**
 * Compact webhook latency sparkline with status dots.
 */
export function LatencySparkline({
  series,
}: {
  series: Array<{ ts: string; ms: number; ok: boolean }>;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  if (!series || series.length === 0) {
    return (
      <div className="flex h-[76px] items-center justify-center font-mono text-[11px] text-[var(--muted)]">
        No webhook latency samples yet
      </div>
    );
  }
  const w = 360;
  const h = 76;
  const pad = 10;
  const maxMs = Math.max(200, ...series.map((s) => s.ms));
  const stepX = series.length > 1 ? (w - pad * 2) / (series.length - 1) : 0;
  const pts = series.map((s, i) => ({
    x: pad + (series.length > 1 ? i * stepX : (w - pad * 2) / 2),
    y: pad + (h - pad * 2) - (s.ms / maxMs) * (h - pad * 2),
    ...s,
  }));
  const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
  const active = hoverIdx !== null ? pts[hoverIdx] : null;

  return (
    <div className="relative" onMouseLeave={() => setHoverIdx(null)}>
      <svg viewBox={`0 0 ${w} ${h}`} className="h-[76px] w-full">
        <path d={d} fill="none" stroke="rgba(16,185,129,0.7)" strokeWidth="1.7" strokeLinejoin="round" />
        {pts.map((p, i) => (
          <circle
            key={`${p.ts}-${i}`}
            cx={p.x}
            cy={p.y}
            r={hoverIdx === i ? 4 : 2.3}
            fill={p.ok ? '#10b981' : '#ef4444'}
            stroke="#101014"
            strokeWidth="1.2"
            onMouseEnter={() => setHoverIdx(i)}
          />
        ))}
      </svg>
      {active && (
        <div className="absolute right-0 top-0 rounded-md border border-[var(--border-strong)] bg-[var(--card)] px-2 py-0.5 font-mono text-[10px] text-[var(--fg)]">
          {active.ms}ms · {active.ok ? 'OK' : 'ERR'}
        </div>
      )}
    </div>
  );
}

/**
 * 24-hour IST incoming message activity heatmap.
 */
export function HourlyHeatmap({ hours }: { hours: number[] }) {
  const safe = hours.length === 24 ? hours : new Array<number>(24).fill(0);
  const max = Math.max(1, ...safe);
  const [hover, setHover] = useState<number | null>(null);

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-12 gap-1 sm:grid-cols-24">
        {safe.map((count, hr) => {
          const intensity = count === 0 ? 0 : 0.2 + (count / max) * 0.8;
          return (
            <button
              key={hr}
              type="button"
              onMouseEnter={() => setHover(hr)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(hr)}
              aria-label={`${hr}:00 — ${count} incoming`}
              className="group relative h-6 rounded-[4px] border border-white/[0.04] transition hover:scale-110 hover:border-[var(--accent-border)]"
              style={{
                backgroundColor:
                  count === 0 ? 'rgba(255,255,255,0.035)' : `rgba(16, 185, 129, ${intensity.toFixed(2)})`,
              }}
            />
          );
        })}
      </div>
      <div className="flex items-center justify-between font-mono text-[10px] text-[var(--muted)]">
        <span>00:00</span>
        <span className="text-[var(--fg-secondary)]">
          {hover !== null
            ? `${String(hover).padStart(2, '0')}:00 IST · ${safe[hover]} incoming`
            : '24h incoming activity (IST)'}
        </span>
        <span>23:00</span>
      </div>
    </div>
  );
}

/**
 * Real-time SVG 4-second burst-debounce countdown ring shown on a chat row before n8n fires.
 */
export function BurstRing({
  expiresAt,
  durationMs,
  count,
}: {
  expiresAt: number;
  durationMs: number;
  count: number;
}) {
  const [remaining, setRemaining] = useState(() => Math.max(0, expiresAt - Date.now()));
  useEffect(() => {
    const id = window.setInterval(() => {
      setRemaining(Math.max(0, expiresAt - Date.now()));
    }, 80);
    return () => clearInterval(id);
  }, [expiresAt]);

  if (remaining <= 0) return null;
  const pct = Math.min(1, remaining / Math.max(1000, durationMs));
  const r = 9;
  const c = 2 * Math.PI * r;
  return (
    <div
      className="relative flex h-6 w-6 shrink-0 items-center justify-center"
      title={`Batching ${count} rapid messages — sending to n8n in ${(remaining / 1000).toFixed(1)}s`}
    >
      <svg className="h-6 w-6 -rotate-90" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r={r} fill="none" stroke="rgba(16,185,129,0.2)" strokeWidth="2.5" />
        <circle
          cx="12"
          cy="12"
          r={r}
          fill="none"
          stroke="#10b981"
          strokeWidth="2.5"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - pct)}
          strokeLinecap="round"
        />
      </svg>
      <span className="absolute font-mono text-[9px] font-semibold text-[var(--accent-text)]">
        {Math.ceil(remaining / 1000)}
      </span>
    </div>
  );
}

/**
 * Matte waveform audio player backed by a real HTMLAudioElement.
 */
export function VoiceWaveformPlayer({ src, isOut }: { src: string; isOut: boolean }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const bars = useMemo(() => {
    let seed = 0;
    for (let i = 0; i < src.length; i++) seed = (seed * 31 + src.charCodeAt(i)) % 997;
    return Array.from({ length: 22 }, (_, i) => {
      const v = Math.abs(Math.sin((seed + i * 1.7) * 0.65));
      return Math.round(28 + v * 68);
    });
  }, [src]);

  const toggle = () => {
    const a = audioRef.current;
    if (!a) return;
    if (playing) a.pause();
    else void a.play().catch(() => {});
  };

  const fmt = (sec: number) => {
    if (!Number.isFinite(sec) || sec <= 0) return '0:00';
    return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
  };

  return (
    <div className="flex min-w-[210px] items-center gap-2.5 rounded-xl bg-black/25 px-2.5 py-2">
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setProgress(0);
        }}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
        onTimeUpdate={(e) => {
          const d = e.currentTarget.duration || 1;
          setProgress(e.currentTarget.currentTime / d);
        }}
      />
      <button
        type="button"
        onClick={toggle}
        aria-label={playing ? 'Pause voice note' : 'Play voice note'}
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition active:scale-95 ${
          isOut ? 'bg-[var(--accent)] text-[var(--accent-fg)]' : 'bg-white/15 text-[var(--fg)]'
        }`}
      >
        {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 pl-0.5" />}
      </button>
      <div className="flex h-7 flex-1 items-center gap-[2px]">
        {bars.map((pct, i) => {
          const active = i / bars.length <= progress;
          return (
            <button
              key={i}
              type="button"
              onClick={() => {
                const a = audioRef.current;
                if (a && a.duration) a.currentTime = (i / bars.length) * a.duration;
              }}
              className="flex h-full flex-1 items-center justify-center"
              aria-label="Seek audio"
            >
              <span
                className="w-[3px] rounded-full transition-colors"
                style={{
                  height: `${pct}%`,
                  backgroundColor: active
                    ? '#10b981'
                    : isOut
                      ? 'rgba(234,250,244,0.28)'
                      : 'rgba(255,255,255,0.24)',
                }}
              />
            </button>
          );
        })}
      </div>
      <span className="w-8 shrink-0 text-right font-mono text-[10px] opacity-70">
        {fmt(playing && audioRef.current ? audioRef.current.currentTime : duration)}
      </span>
    </div>
  );
}

/**
 * Fullscreen animated image lightbox modal with download button.
 */
export function ImageLightbox({
  image,
  onClose,
}: {
  image: { src: string; name?: string } | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!image) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [image, onClose]);

  return (
    <AnimatePresence>
      {image && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={{ type: 'spring', stiffness: 320, damping: 28 }}
            className="relative max-h-[88vh] max-w-[92vw]"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={image.src}
              alt={image.name || 'Preview'}
              className="max-h-[82vh] max-w-full rounded-xl border border-white/10 object-contain shadow-2xl"
            />
            <div className="mt-3 flex items-center justify-between gap-3">
              <span className="truncate font-mono text-xs text-zinc-300">
                {image.name || 'WhatsApp image'}
              </span>
              <div className="flex items-center gap-2">
                <a
                  href={image.src}
                  download={image.name || 'image'}
                  className="btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
                >
                  <Download className="h-3.5 w-3.5" /> Download
                </a>
                <button
                  type="button"
                  onClick={onClose}
                  className="btn-secondary rounded-lg p-1.5"
                  aria-label="Close lightbox"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
