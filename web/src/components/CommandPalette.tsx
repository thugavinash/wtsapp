import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';

export interface CmdAction {
  label: string;
  hint: string;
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
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  if (!open) return null;
  const filtered = actions.filter((a) => a.label.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-20">
      <div className="fixed inset-0 bg-black/55 backdrop-blur-sm" onClick={onClose} />
      <div className="glass-dock relative z-10 w-full max-w-lg overflow-hidden rounded-2xl">
        <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-4 py-3">
          <Search className="h-4 w-4 text-[var(--muted)]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump anywhere or trigger an action..."
            className="w-full bg-transparent text-sm text-[var(--fg)] focus:outline-none"
          />
          <button
            onClick={onClose}
            className="rounded-md border border-[var(--border)] px-2 py-0.5 font-mono text-xs text-[var(--muted)]"
          >
            ESC
          </button>
        </div>
        <div className="max-h-72 space-y-1 overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-[var(--muted)]">No matching command.</div>
          ) : (
            filtered.map((a) => (
              <button
                key={a.label}
                onClick={() => {
                  onClose();
                  a.run();
                }}
                className="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-xs hover:bg-[var(--bg)]/80"
              >
                <span className="font-medium">{a.label}</span>
                <span className="rounded-full chip-dim px-2 py-0.5 font-mono">{a.hint}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
