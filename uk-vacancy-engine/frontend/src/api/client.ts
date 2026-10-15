import type { Department, FilterOptions, SearchResponse, Vacancy } from "./types";

const BASE = import.meta.env.VITE_API_BASE_URL ?? "";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { signal, headers: { Accept: "application/json" } });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      if (body?.error?.message) message = body.error.message;
    } catch {
      // non-JSON error body
    }
    throw new ApiError(res.status, message);
  }
  return res.json() as Promise<T>;
}

/** Search params the backend understands. The UI keeps these in the page URL. */
export const SEARCH_KEYS = [
  "q", "title", "employer", "skills", "location", "department", "region", "salaryMin",
  "employmentType", "workArrangement", "postedWithinDays", "sample", "sort", "page",
] as const;

/** Copies only known, non-empty keys so stray URL params never reach the API. */
export function toApiQuery(params: URLSearchParams): string {
  const out = new URLSearchParams();
  for (const key of SEARCH_KEYS) {
    const value = params.get(key)?.trim();
    if (value) out.set(key, value);
  }
  return out.toString();
}

export const api = {
  search: (params: URLSearchParams, signal?: AbortSignal) => {
    const qs = toApiQuery(params);
    return get<SearchResponse>(`/api/v1/vacancies${qs ? `?${qs}` : ""}`, signal);
  },
  vacancy: (id: string, signal?: AbortSignal) =>
    get<{ data: Vacancy }>(`/api/v1/vacancies/${encodeURIComponent(id)}`, signal).then((r) => r.data),
  departments: (signal?: AbortSignal) => get<{ data: Department[] }>("/api/v1/departments", signal).then((r) => r.data),
  filters: (signal?: AbortSignal) => get<{ data: FilterOptions }>("/api/v1/filters", signal).then((r) => r.data),
};
