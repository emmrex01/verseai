import { vi } from "vitest";
import type { Vacancy } from "../src/api/types";

/** Hand-written fixtures for UI tests only. Not real vacancies. */
export function makeVacancy(overrides: Partial<Vacancy> = {}): Vacancy {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    title: "Registered Nurse",
    employer: { name: "Riverside Community Health Trust (Sample)" },
    department: { slug: "healthcare", name: "Healthcare" },
    location: { text: "Leeds", city: "Leeds", region: { slug: "yorkshire-humber", name: "Yorkshire and the Humber" } },
    salary: { min: 28407, max: 34581, period: "year", currency: "GBP", annualMin: 28407, annualMax: 34581 },
    employmentType: "full_time",
    workArrangement: "on_site",
    skills: ["Patient Care"],
    isSample: true,
    status: "active",
    publishedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 10 * 86_400_000).toISOString(),
    source: { key: "sample", name: "Sample data (fictional)", attribution: "Fictional sample vacancy for testing. Not a real job.", websiteUrl: null },
    applyUrl: "https://example.com/sample-vacancies/sample-healthcare-0001",
    sourceUrl: null,
    snippet: "Riverside is looking for a Registered Nurse.",
    ...overrides,
  };
}

/** Stubs global fetch, routing by URL path. Records every requested URL. */
export function mockApi(routes: Record<string, (url: URL) => { status?: number; body: unknown }>) {
  const calls: URL[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    calls.push(url);
    const handler = routes[url.pathname];
    const { status = 200, body } = handler ? handler(url) : { status: 404, body: { error: { message: "Not found" } } };
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

export const metaRoutes = {
  "/api/v1/departments": () => ({ body: { data: [{ slug: "healthcare", name: "Healthcare", activeCount: 1 }] } }),
  "/api/v1/filters": () => ({
    body: {
      data: {
        regions: [{ slug: "london", name: "London" }],
        employmentTypes: ["full_time", "part_time"],
        workArrangements: ["remote"],
        postedWithinDays: [1, 7],
      },
    },
  }),
};
