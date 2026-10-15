import type { NormalizedVacancy } from "../domain/types.js";

export interface SourceDefinition {
  key: string;
  name: string;
  websiteUrl: string | null;
  /** Shown on every vacancy from this source, e.g. "Jobs by Adzuna". */
  attributionText: string;
  /** True for fabricated test data. Every vacancy from the source is labelled as sample. */
  isSample: boolean;
}

export interface ProviderPage<Raw> {
  items: Raw[];
  /** Opaque cursor for the next page, or null when the provider has no more results. */
  nextCursor: string | null;
  /** How many upstream API calls this page cost (for quota tracking). */
  apiCalls: number;
}

/**
 * Contract every job source implements. The ingestion pipeline is provider-agnostic:
 * it pages through `fetchPage`, turns each raw item into a NormalizedVacancy with
 * `normalize`, then validates, de-duplicates and stores it.
 */
export interface VacancyProvider<Raw = unknown> {
  source: SourceDefinition;
  /**
   * True when a complete run returns every currently-active vacancy for this source,
   * so vacancies not seen in that run can safely be expired.
   */
  fullSnapshot: boolean;
  fetchPage(cursor: string | null): Promise<ProviderPage<Raw>>;
  /** Maps a raw item; may throw for malformed items (recorded as import errors). */
  normalize(raw: Raw): NormalizedVacancy;
  /** Best-effort id for error reporting when normalize fails. */
  rawId(raw: Raw): string | null;
}
