import type { NormalizedVacancy } from "../src/domain/types.js";
import type { ProviderPage, SourceDefinition, VacancyProvider } from "../src/providers/types.js";

/** Test-only provider: serves a fixed list of already-normalised items, in pages. */
export class FakeProvider implements VacancyProvider<NormalizedVacancy> {
  fullSnapshot = true;
  failOnPage: number | null = null;

  constructor(
    readonly source: SourceDefinition,
    public items: NormalizedVacancy[],
    private readonly pageSize = 2,
  ) {}

  async fetchPage(cursor: string | null): Promise<ProviderPage<NormalizedVacancy>> {
    const offset = cursor ? Number(cursor) : 0;
    if (this.failOnPage !== null && offset / this.pageSize === this.failOnPage) {
      throw new Error("Upstream returned HTTP 503");
    }
    const next = offset + this.pageSize;
    return { items: this.items.slice(offset, next), nextCursor: next < this.items.length ? String(next) : null, apiCalls: 1 };
  }

  normalize(raw: NormalizedVacancy) {
    return raw;
  }

  rawId(raw: NormalizedVacancy) {
    return raw.externalId;
  }
}

export const sourceA: SourceDefinition = {
  key: "test-a",
  name: "Test Source A",
  websiteUrl: "https://a.example.com",
  attributionText: "Jobs by Test Source A",
  isSample: false,
};

export const sourceB: SourceDefinition = { ...sourceA, key: "test-b", name: "Test Source B", attributionText: "Jobs by Test Source B" };

let n = 0;
export function vacancy(overrides: Partial<NormalizedVacancy> = {}): NormalizedVacancy {
  n++;
  return {
    externalId: `ext-${n}`,
    title: `Role ${n}`,
    description: "A real-looking test description.",
    employerName: "Test Employer Ltd",
    department: "technology-it",
    locationText: "Manchester",
    city: "Manchester",
    region: "north-west",
    salaryMin: 30000,
    salaryMax: 40000,
    salaryPeriod: "year",
    employmentType: "full_time",
    workArrangement: "hybrid",
    skills: ["TypeScript"],
    applyUrl: `https://a.example.com/jobs/${n}`,
    sourceUrl: `https://a.example.com/jobs/${n}`,
    publishedAt: new Date("2026-05-20T09:00:00Z"),
    expiresAt: null,
    ...overrides,
  };
}
