import { useEffect, useRef, useState } from 'react';
import { CornerDownLeft, Search } from 'lucide-react';

export interface CmdAction {
  label: string;
  group: string;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  actions,
}: {
  open: boolean;
  onClose: () => void;
  actions: CmdAction[];
}) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  if (!open) return null;

  const filtered = actions.filter(
    (a) =>
      a.label.toLowerCase().includes(query.toLowerCase()) ||
      a.group.toLowerCase().includes(query.toLowerCase())
  );
  const safeIdx = Math.min(activeIdx, Math.max(0, filtered.length - 1));

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-20">
      <div className="fixed inset-0 bg-black/70 backdrop-blur-[2px]" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="panel modal-enter relative z-10 w-full max-w-lg overflow-hidden rounded-xl"
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-[var(--muted)]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && filtered[safeIdx]) {
                e.preventDefault();
                onClose();
                filtered[safeIdx].run();
              }
            }}
            placeholder="Jump to a page or run an action..."
            className="w-full bg-transparent text-sm text-[var(--fg)] placeholder:text-[#5b5b66] focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-[var(--border-strong)] bg-[var(--elevated)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--muted)] hover:text-[var(--fg)]"
          >
            ESC
          </button>
        </div>
        <div className="max-h-72 overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-[var(--muted)]">
              No matching commands.
            </div>
          ) : (
            filtered.map((a, idx) => (
              <button
                key={`${a.group}-${a.label}`}
                type="button"
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => {
                  onClose();
                  a.run();
                }}
                className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-xs transition ${
                  idx === safeIdx
                    ? 'bg-[var(--accent-soft)] text-[var(--fg)]'
                    : 'text-[var(--fg-secondary)]'
                }`}
              >
                <span className="truncate font-medium">{a.label}</span>
                <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] text-[var(--muted)]">
                  <span>{a.group}</span>
                  {idx === safeIdx && <CornerDownLeft className="h-3 w-3 text-[var(--accent-text)]" />}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
