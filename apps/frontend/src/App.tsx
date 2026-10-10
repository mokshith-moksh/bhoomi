import type { CreateSearchInput, SearchStatusResponse } from '@bhoomojini/shared';
import { useCallback, useEffect, useState } from 'react';
import { RecentSearches } from './components/RecentSearches';
import { SearchForm } from './components/SearchForm';
import { StatusPanel } from './components/StatusPanel';
import { API_CONFIGURED } from './config';
import { clearRecent, loadRecent, readSearchIdFromUrl, rememberSearch, writeSearchIdToUrl, type RecentSearch } from './storage';
import { useSearch } from './useSearch';

export function App() {
  const [recent, setRecent] = useState<RecentSearch[]>(() => loadRecent());

  const onUpdate = useCallback((search: SearchStatusResponse) => {
    writeSearchIdToUrl(search.searchId);
    setRecent(rememberSearch(search));
  }, []);

  const { state, start, resume, cancel, reset } = useSearch(onUpdate);
  const { phase, search, error, notice, cancelling } = state;
  const busy = phase === 'submitting' || phase === 'watching';

  // A refreshed page (or a shared link) carries the search id in the address bar.
  useEffect(() => {
    const id = readSearchIdFromUrl();
    if (id) resume(id);
  }, [resume]);

  const submit = (input: CreateSearchInput) => void start(input);

  const startOver = () => {
    writeSearchIdToUrl(null);
    reset();
  };

  return (
    <div className="min-h-dvh">
      <header className="bg-brand-800 text-white">
        <div className="mx-auto max-w-2xl px-4 py-6 sm:py-8">
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Bhoomojini Surveyor Lookup</h1>
          <p className="mt-1.5 text-sm text-brand-100 sm:text-base">
            Enter an application number to find the surveyor it was allotted to.
          </p>
        </div>
      </header>

      <main className="mx-auto max-w-2xl space-y-5 px-4 py-6">
        {!API_CONFIGURED && (
          <p role="alert" className="rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-900">
            This site is not configured yet: <code>VITE_API_BASE_URL</code> is missing. Set it in the hosting settings and redeploy.
          </p>
        )}

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <SearchForm busy={busy} current={search?.query ?? null} serverErrors={error?.fields} onSubmit={submit} />
        </section>

        {notice && (
          <p role="status" data-testid="notice" className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
            {notice}
          </p>
        )}

        {phase === 'submitting' && !notice && (
          <p role="status" className="px-1 text-sm text-slate-600">
            Starting the search…
          </p>
        )}

        {error && (
          <div role="alert" data-testid="error" className="rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-900">
            <p>{error.message}</p>
            {error.resumableId && (
              <button
                type="button"
                onClick={() => resume(error.resumableId!)}
                className="mt-3 rounded-lg bg-red-700 px-3.5 py-2 text-sm font-semibold text-white hover:bg-red-800"
              >
                Check again
              </button>
            )}
          </div>
        )}

        {search && (
          <StatusPanel
            search={search}
            cancelling={cancelling}
            onCancel={() => void cancel()}
            onRetry={() => submit(search.query)}
            onNew={startOver}
          />
        )}

        <RecentSearches
          items={recent}
          activeId={search?.searchId}
          disabled={busy}
          onOpen={resume}
          onClear={() => {
            clearRecent();
            setRecent([]);
          }}
        />
      </main>

      <footer className="mx-auto max-w-2xl px-4 pb-10 text-xs leading-relaxed text-slate-500">
        Results come from the public Karnataka Bhoomojini reports for the district, taluk and dates you choose. This is
        an unofficial lookup tool; confirm important details with the survey office.
      </footer>
    </div>
  );
}
