import { STATUS_LABELS } from '../format';
import type { RecentSearch } from '../storage';

interface Props {
  items: RecentSearch[];
  activeId?: string;
  disabled: boolean;
  onOpen: (searchId: string) => void;
  onClear: () => void;
}

export function RecentSearches({ items, activeId, disabled, onOpen, onClear }: Props) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="recent-heading" className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-center justify-between">
        <h2 id="recent-heading" className="text-sm font-semibold text-slate-700">
          Recent searches on this device
        </h2>
        <button type="button" onClick={onClear} className="text-xs font-medium text-slate-500 underline underline-offset-2 hover:text-slate-700">
          Clear
        </button>
      </div>
      <ul className="mt-3 divide-y divide-slate-100">
        {items.map((item) => (
          <li key={item.searchId}>
            <button
              type="button"
              disabled={disabled || item.searchId === activeId}
              onClick={() => onOpen(item.searchId)}
              className="flex w-full items-center justify-between gap-3 py-2.5 text-left text-sm hover:bg-slate-50 disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent"
            >
              <span className="break-all font-mono text-slate-800">{item.applicationNumber}</span>
              <span className="shrink-0 text-xs text-slate-500">{STATUS_LABELS[item.status]}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
