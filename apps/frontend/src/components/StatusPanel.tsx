import type { SearchStatusResponse } from '@bhoomojini/shared';
import { useState } from 'react';
import { formatElapsed, progressPercent, resultAsText, resultRows, STATUS_LABELS } from '../format';

interface Props {
  search: SearchStatusResponse;
  cancelling: boolean;
  onCancel: () => void;
  onRetry: () => void;
  onNew: () => void;
}

const TONE = {
  QUEUED: 'border-slate-200 bg-white',
  RUNNING: 'border-slate-200 bg-white',
  FOUND: 'border-emerald-300 bg-emerald-50',
  NOT_FOUND: 'border-slate-300 bg-white',
  SEARCH_INCOMPLETE: 'border-amber-400 bg-amber-50',
  CANCELLED: 'border-slate-300 bg-slate-100',
} as const;

const BADGE = {
  QUEUED: 'bg-slate-200 text-slate-800',
  RUNNING: 'bg-sky-100 text-sky-900',
  FOUND: 'bg-emerald-600 text-white',
  NOT_FOUND: 'bg-slate-700 text-white',
  SEARCH_INCOMPLETE: 'bg-amber-500 text-amber-950',
  CANCELLED: 'bg-slate-400 text-white',
} as const;

const secondaryButton =
  'rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 shadow-sm transition hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700 disabled:opacity-50';
const primaryButton =
  'rounded-lg bg-brand-700 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700';

function Progress({ search }: { search: SearchStatusResponse }) {
  const percent = progressPercent(search);
  const label =
    search.totalSurveyors === null
      ? 'Getting the list of surveyors…'
      : `Checked ${search.surveyorsChecked} of ${search.totalSurveyors} surveyors`;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span data-testid="progress-label" className="font-medium text-slate-800">
          {label}
        </span>
        {percent !== null && <span className="tabular-nums text-slate-600">{percent}%</span>}
      </div>
      <div
        role="progressbar"
        aria-label="Search progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-slate-200"
      >
        {percent === null ? (
          <div className="progress-indeterminate h-full w-2/5 rounded-full bg-brand-600" />
        ) : (
          <div className="h-full rounded-full bg-brand-600 transition-[width] duration-500" style={{ width: `${percent}%` }} />
        )}
      </div>
    </div>
  );
}

function Stats({ search }: { search: SearchStatusResponse }) {
  const items: Array<[string, string]> = [
    ['Surveyors checked', search.totalSurveyors === null ? '—' : `${search.surveyorsChecked} / ${search.totalSurveyors}`],
    ['Requests made', String(search.requestsMade)],
    ['From cache', String(search.cacheHits)],
    ['Time taken', formatElapsed(search.elapsedMs)],
  ];
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt className="text-xs text-slate-500">{label}</dt>
          <dd className="font-medium tabular-nums text-slate-800">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
    setTimeout(() => setState('idle'), 2500);
  };
  return (
    <button type="button" onClick={copy} className={primaryButton}>
      <span aria-live="polite">
        {state === 'copied' ? 'Copied ✓' : state === 'failed' ? 'Copy failed — select the text instead' : 'Copy result'}
      </span>
    </button>
  );
}

export function StatusPanel({ search, cancelling, onCancel, onRetry, onNew }: Props) {
  const { status, result } = search;
  const active = status === 'QUEUED' || status === 'RUNNING';

  return (
    <section
      aria-labelledby="status-heading"
      data-testid="status-panel"
      data-status={status}
      className={`rounded-2xl border p-5 shadow-sm sm:p-6 ${TONE[status]}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="status-heading" className="text-lg font-semibold text-slate-900">
          {status === 'FOUND' && 'Surveyor found'}
          {status === 'NOT_FOUND' && 'Application not found'}
          {status === 'SEARCH_INCOMPLETE' && 'Search could not be completed'}
          {status === 'CANCELLED' && 'Search cancelled'}
          {active && 'Search in progress'}
        </h2>
        <span className="flex items-center gap-2">
          {search.cached && (
            <span className="rounded-full bg-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700">Saved result</span>
          )}
          <span data-testid="status-badge" className={`rounded-full px-2.5 py-1 text-xs font-semibold ${BADGE[status]}`}>
            {STATUS_LABELS[status]}
          </span>
        </span>
      </div>

      <p className="mt-1 break-all font-mono text-sm text-slate-600">Application {search.query.applicationNumber}</p>

      <div aria-live="polite" className="mt-4 space-y-4">
        {active && (
          <>
            <Progress search={search} />
            <p className="text-sm text-slate-600">
              Surveyors are checked one at a time with a pause between requests, so this usually takes about a minute.
              You can leave this page open or come back later.
            </p>
          </>
        )}

        {status === 'FOUND' && result && (
          <>
            <div className="rounded-xl bg-white p-4 ring-1 ring-emerald-200">
              <p className="text-xs font-medium uppercase tracking-wide text-emerald-800">Allotted to surveyor</p>
              <p data-testid="surveyor-name" className="mt-0.5 break-all text-2xl font-bold text-slate-900">
                {result.surveyor}
              </p>
            </div>
            <dl className="divide-y divide-emerald-200/70 text-sm">
              {resultRows(result).map(([label, value]) => (
                <div key={label} className="flex justify-between gap-4 py-2">
                  <dt className="text-slate-600">{label}</dt>
                  <dd className="break-all text-right font-medium text-slate-900">{value}</dd>
                </div>
              ))}
            </dl>
          </>
        )}

        {status === 'NOT_FOUND' && <p className="text-sm text-slate-800">{search.message}</p>}

        {status === 'SEARCH_INCOMPLETE' && (
          <>
            <p className="text-sm font-semibold text-amber-950">
              This does not mean the application was not found. Not every surveyor could be checked.
            </p>
            <p className="text-sm text-amber-950">{search.message}</p>
          </>
        )}

        {status === 'CANCELLED' && (
          <p className="text-sm text-slate-700">The search was stopped before every surveyor was checked, so there is no answer yet.</p>
        )}

        <Stats search={search} />

        <div className="flex flex-wrap gap-3 pt-1">
          {active && (
            <button type="button" onClick={onCancel} disabled={cancelling} className={secondaryButton}>
              {cancelling ? 'Cancelling…' : 'Cancel search'}
            </button>
          )}
          {status === 'FOUND' && result && <CopyButton text={resultAsText(result)} />}
          {(status === 'SEARCH_INCOMPLETE' || status === 'CANCELLED') && (
            <button type="button" onClick={onRetry} className={primaryButton}>
              {status === 'SEARCH_INCOMPLETE' ? 'Try again' : 'Search again'}
            </button>
          )}
          {!active && (
            <button type="button" onClick={onNew} className={secondaryButton}>
              New search
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
