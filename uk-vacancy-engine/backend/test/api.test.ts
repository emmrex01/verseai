import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/api/app.js";
import { ingest } from "../src/ingestion/ingest.js";
import { SampleProvider } from "../src/providers/sample/sampleProvider.js";
import { createTestPool, resetData } from "./helpers.js";
import { FakeProvider, sourceA, vacancy } from "./fakeProvider.js";

const db = createTestPool();
const app = createApp(db, { corsOrigins: ["http://localhost:5173"], rateLimitPerMinute: 10_000 });
const now = new Date();
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);

beforeAll(async () => {
  await resetData(db);
  await ingest(db, new SampleProvider({ perDepartment: 20, now }), { now });
  // A few hand-built "real-source" vacancies with known properties for precise filter assertions.
  await ingest(
    db,
    new FakeProvider(sourceA, [
      vacancy({
        externalId: "kw-1", title: "Quantum Widget Engineer", employerName: "Zephyrine Robotics",
        skills: ["Rust", "Embedded C"], city: "Leeds", locationText: "Leeds, West Yorkshire", region: "yorkshire-humber",
        department: "engineering-manufacturing", salaryMin: 70000, salaryMax: 90000, workArrangement: "remote",
        employmentType: "contract", publishedAt: daysAgo(1),
      }),
      vacancy({
        externalId: "kw-2", title: "Quantum Widget Tester", employerName: "Zephyrine Robotics",
        skills: ["Rust"], city: "Cardiff", locationText: "Cardiff", region: "wales",
        department: "engineering-manufacturing", salaryMin: 15, salaryMax: 18, salaryPeriod: "hour",
        workArrangement: "on_site", employmentType: "part_time", publishedAt: daysAgo(20),
      }),
      vacancy({ externalId: "old", title: "Closed Quantum Role", expiresAt: daysAgo(1), publishedAt: daysAgo(40) }),
    ]),
    { now },
  );
});
afterAll(() => db.end());

const search = (query: Record<string, string | number>) => request(app).get("/api/v1/vacancies").query(query);

describe("GET /api/v1/vacancies", () => {
  it("returns paginated active vacancies, newest first", async () => {
    const res = await search({ pageSize: 5 });
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(5);
    expect(res.body.pagination).toEqual({ page: 1, pageSize: 5, total: 202, totalPages: 41 });
    const dates = res.body.data.map((v: { publishedAt: string }) => v.publishedAt);
    expect([...dates].sort().reverse()).toEqual(dates);
  });

  it("never returns expired vacancies", async () => {
    const res = await search({ q: "closed quantum" });
    expect(res.body.data).toHaveLength(0);
  });

  it("searches by keyword across title, employer and skills", async () => {
    expect((await search({ q: "quantum widget" })).body.pagination.total).toBe(2);
    expect((await search({ q: "zephyrine" })).body.pagination.total).toBe(2);
    expect((await search({ q: "embedded" })).body.data.map((v: { title: string }) => v.title)).toEqual(["Quantum Widget Engineer"]);
  });

  it("filters by title, employer and required skills", async () => {
    expect((await search({ title: "widget tester" })).body.pagination.total).toBe(1);
    expect((await search({ employer: "zephyrine" })).body.pagination.total).toBe(2);
    expect((await search({ skills: "rust,embedded c" })).body.pagination.total).toBe(1);
    expect((await search({ skills: "RUST" })).body.pagination.total).toBe(2);
  });

  it("treats LIKE wildcards in user input literally", async () => {
    expect((await search({ employer: "%" })).body.pagination.total).toBe(0);
  });

  it("filters by department and region", async () => {
    const res = await search({ department: "healthcare", pageSize: 50 });
    expect(res.body.pagination.total).toBe(20);
    expect(res.body.data.every((v: { department: { slug: string } }) => v.department.slug === "healthcare")).toBe(true);
    const wales = await search({ region: "wales", employer: "zephyrine" });
    expect(wales.body.data.map((v: { title: string }) => v.title)).toEqual(["Quantum Widget Tester"]);
  });

  it("filters by annualised salary, employment type, arrangement and date", async () => {
    // 18/hour * 37.5 * 52 = 35,100 a year
    expect((await search({ employer: "zephyrine", salaryMin: 35000 })).body.pagination.total).toBe(2);
    expect((await search({ employer: "zephyrine", salaryMin: 36000 })).body.pagination.total).toBe(1);
    expect((await search({ employer: "zephyrine", salaryMax: 40000 })).body.pagination.total).toBe(1);
    expect((await search({ employer: "zephyrine", employmentType: "contract" })).body.pagination.total).toBe(1);
    expect((await search({ employer: "zephyrine", workArrangement: "remote,hybrid" })).body.pagination.total).toBe(1);
    expect((await search({ employer: "zephyrine", postedWithinDays: 7 })).body.pagination.total).toBe(1);
  });

  it("can exclude or isolate sample data", async () => {
    expect((await search({ sample: "exclude" })).body.pagination.total).toBe(2);
    const only = await search({ sample: "only", pageSize: 50 });
    expect(only.body.pagination.total).toBe(200);
    expect(only.body.data.every((v: { isSample: boolean }) => v.isSample)).toBe(true);
  });

  it("includes source attribution and an application link", async () => {
    const v = (await search({ sample: "only", pageSize: 1 })).body.data[0];
    expect(v.source).toMatchObject({ key: "sample", attribution: expect.stringMatching(/not a real job/i) });
    expect(v.applyUrl).toMatch(/^https:\/\/example\.com\//);
    expect(v.snippet).not.toMatch(/^SAMPLE VACANCY/);
  });

  it("rejects invalid filters with a 400", async () => {
    const bad: Record<string, string | number>[] = [
      { department: "astrology" },
      { salaryMin: "lots" },
      { pageSize: 500 },
      { salaryMin: 5, salaryMax: 1 },
      { evil: "1" },
    ];
    for (const query of bad) {
      const res = await search(query);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("invalid_request");
    }
  });

  it("reports the true total on a page past the end", async () => {
    const res = await search({ page: 999, pageSize: 50 });
    expect(res.body.data).toHaveLength(0);
    expect(res.body.pagination.total).toBe(202);
  });
});

describe("GET /api/v1/vacancies/:id", () => {
  it("returns the full vacancy", async () => {
    const id = (await search({ title: "widget engineer" })).body.data[0].id;
    const res = await request(app).get(`/api/v1/vacancies/${id}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id,
      title: "Quantum Widget Engineer",
      description: expect.any(String),
      source: { name: "Test Source A", attribution: "Jobs by Test Source A" },
      salary: { min: 70000, max: 90000, period: "year", currency: "GBP" },
    });
  });

  it("returns 404 for unknown or malformed ids", async () => {
    expect((await request(app).get("/api/v1/vacancies/00000000-0000-0000-0000-000000000000")).status).toBe(404);
    expect((await request(app).get("/api/v1/vacancies/'; DROP TABLE vacancies;--")).status).toBe(404);
  });
});

describe("meta endpoints", () => {
  it("lists all 10 departments with active counts", async () => {
    const res = await request(app).get("/api/v1/departments");
    expect(res.body.data).toHaveLength(10);
    const eng = res.body.data.find((d: { slug: string }) => d.slug === "engineering-manufacturing");
    expect(eng.activeCount).toBe(22);
  });

  it("reports stats separating sample from real vacancies", async () => {
    const res = await request(app).get("/api/v1/stats");
    expect(res.body.data).toMatchObject({ activeVacancies: 202, activeSampleVacancies: 200, activeRealVacancies: 2, expiredVacancies: 1 });
  });

  it("serves health and security headers", async () => {
    const res = await request(app).get("/health");
    expect(res.body).toEqual({ status: "ok" });
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("returns JSON 404 for unknown routes", async () => {
    const res = await request(app).get("/api/v1/nope");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("not_found");
  });
});

describe("rate limiting", () => {
  it("returns 429 once the per-minute limit is exceeded", async () => {
    const limited = createApp(db, { corsOrigins: [], rateLimitPerMinute: 2 });
    await request(limited).get("/api/v1/departments");
    await request(limited).get("/api/v1/departments");
    const res = await request(limited).get("/api/v1/departments");
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe("rate_limited");
  });
});
