import type { NormalizedVacancy } from "../../domain/types.js";
import type { ProviderPage, VacancyProvider } from "../types.js";
import { generateSampleVacancies, type GenerateOptions, type SampleRawVacancy } from "./generator.js";

export const SAMPLE_SOURCE = {
  key: "sample",
  name: "Sample data (fictional)",
  websiteUrl: null,
  attributionText: "Fictional sample vacancy for testing. Not a real job.",
  isSample: true,
} as const;

/**
 * A provider backed by the in-memory sample generator. It goes through exactly the same
 * paging -> normalise -> validate -> upsert pipeline as a real API provider will.
 */
export class SampleProvider implements VacancyProvider<SampleRawVacancy> {
  readonly source = SAMPLE_SOURCE;
  readonly fullSnapshot = true;
  private readonly items: SampleRawVacancy[];
  private readonly pageSize: number;

  constructor(opts: GenerateOptions & { pageSize?: number } = {}, items?: SampleRawVacancy[]) {
    this.items = items ?? generateSampleVacancies(opts);
    this.pageSize = opts.pageSize ?? 100;
  }

  async fetchPage(cursor: string | null): Promise<ProviderPage<SampleRawVacancy>> {
    const offset = cursor ? Number(cursor) : 0;
    const items = this.items.slice(offset, offset + this.pageSize);
    const next = offset + this.pageSize;
    return { items, nextCursor: next < this.items.length ? String(next) : null, apiCalls: 0 };
  }

  normalize(raw: SampleRawVacancy): NormalizedVacancy {
    return {
      externalId: raw.id,
      title: raw.title,
      description: raw.description,
      employerName: raw.employer,
      department: raw.department,
      locationText: raw.city,
      city: raw.city,
      region: raw.region,
      salaryMin: raw.salaryMin,
      salaryMax: raw.salaryMax,
      salaryPeriod: raw.salaryPeriod,
      employmentType: raw.employmentType,
      workArrangement: raw.workArrangement,
      skills: raw.skills,
      applyUrl: raw.applyUrl,
      sourceUrl: null,
      publishedAt: new Date(raw.publishedAt),
      expiresAt: new Date(raw.expiresAt),
    };
  }

  rawId(raw: SampleRawVacancy): string | null {
    return typeof raw?.id === "string" ? raw.id : null;
  }
}
