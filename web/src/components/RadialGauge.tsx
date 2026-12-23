interface RadialGaugeProps {
  delayMs: number;
  onChange: (ms: number) => void;
  onCommit: (ms: number) => void;
  disabled?: boolean;
}

export function RadialGauge({ delayMs, onChange, onCommit, disabled }: RadialGaugeProps) {
  const pct = Math.min(1, delayMs / 8000);
  const offset = 314.16 * (1 - pct);
  const sec = `${(delayMs / 1000).toFixed(1)}s`;
  const level =
    delayMs < 1500
      ? { label: 'RISKY', cls: 'chip-err', stroke: 'var(--error)' }
      : delayMs < 2500
        ? { label: 'MOD', cls: 'chip-warn', stroke: 'var(--warning)' }
        : { label: 'SAFE', cls: 'chip-ok', stroke: 'var(--success)' };

  return (
    <div className="bento flex flex-col justify-between gap-4 rounded-3xl p-5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold tracking-tight">Anti-Ban Pacing</h2>
          <p className="text-xs text-[var(--muted)]">FIFO queue spacing guard</p>
        </div>
        <span className={`rounded-full px-2.5 py-0.5 font-mono text-xs font-medium ${level.cls}`}>{level.label}</span>
      </div>
      <div className="flex items-center justify-center py-1">
        <div className="relative h-40 w-40">
          <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90">
            <circle cx="60" cy="60" r="50" fill="none" stroke="var(--border)" strokeWidth="10" strokeLinecap="round" />
            <circle
              cx="60"
              cy="60"
              r="50"
              fill="none"
              stroke={level.stroke}
              strokeWidth="10"
              strokeLinecap="round"
              strokeDasharray="314.16"
              strokeDashoffset={offset.toFixed(1)}
              style={{ transition: 'stroke-dashoffset 0.22s ease, stroke 0.22s ease' }}
            />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
            <span className="font-mono text-2xl font-extrabold tabular-nums">{sec}</span>
            <span className="text-xs text-[var(--muted)]">gap / msg</span>
          </div>
        </div>
      </div>
      <div className="space-y-2">
        <input
          type="range"
          min={500}
          max={8000}
          step={250}
          value={delayMs}
          disabled={disabled}
          onChange={(e) => onChange(Number(e.target.value))}
          onMouseUp={(e) => onCommit(Number((e.target as HTMLInputElement).value))}
          onTouchEnd={(e) => onCommit(Number((e.target as HTMLInputElement).value))}
          className="w-full accent-[var(--primary)] disabled:opacity-50"
        />
        <div className="flex justify-between font-mono text-xs text-[var(--muted)]">
          <span>0.5s fast</span>
          <span>3.0s ideal</span>
          <span>8.0s calm</span>
        </div>
      </div>
    </div>
  );
}
