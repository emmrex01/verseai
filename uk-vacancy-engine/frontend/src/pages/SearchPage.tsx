import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import type { Department, FilterOptions, SearchResponse } from "../api/types";
import { Filters } from "../components/Filters";
import { Pagination } from "../components/Pagination";
import { VacancyCard } from "../components/VacancyCard";

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const [result, setResult] = useState<SearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [options, setOptions] = useState<FilterOptions | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    api.departments(ctrl.signal).then(setDepartments).catch(() => undefined);
    api.filters(ctrl.signal).then(setOptions).catch(() => undefined);
    return () => ctrl.abort();
  }, []);

  const query = params.toString();
  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    api
      .search(new URLSearchParams(query), ctrl.signal)
      .then(setResult)
      .catch((e: Error) => {
        if (e.name !== "AbortError") setError(e.message);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [query]);

  const goToPage = (page: number) => {
    const next = new URLSearchParams(params);
    next.set("page", String(page));
    setParams(next);
    window.scrollTo?.({ top: 0 });
  };

  const hasSample = result?.data.some((v) => v.isSample);

  return (
    <div className="layout">
      <aside>
        <Filters params={params} departments={departments} options={options} onChange={setParams} />
      </aside>
      <section aria-live="polite" aria-busy={loading}>
        {error && (
          <p role="alert" className="error">
            Could not load vacancies: {error}
          </p>
        )}
        {result && (
          <>
            <p className="result-count">
              {result.pagination.total.toLocaleString("en-GB")} vacanc{result.pagination.total === 1 ? "y" : "ies"} found
            </p>
            {hasSample && (
              <p className="notice">
                Results include <strong>fictional sample vacancies</strong> used for testing. They are marked
                &ldquo;Sample – not a real job&rdquo;.
              </p>
            )}
            {result.data.length === 0 && !loading && <p>No vacancies match your search. Try removing a filter.</p>}
            {result.data.map((v) => (
              <VacancyCard key={v.id} vacancy={v} />
            ))}
            <Pagination page={result.pagination.page} totalPages={result.pagination.totalPages} onPage={goToPage} />
          </>
        )}
        {loading && !result && <p>Loading vacancies…</p>}
      </section>
    </div>
  );
}
