import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { ingest } from "../src/ingestion/ingest.js";
import { expireVacancies } from "../src/ingestion/expire.js";
import { SampleProvider } from "../src/providers/sample/sampleProvider.js";
import { createTestPool, resetData } from "./helpers.js";
import { FakeProvider, sourceA, sourceB, vacancy } from "./fakeProvider.js";

const db = createTestPool();
const now = new Date("2026-06-01T12:00:00Z");
const later = (days: number) => new Date(now.getTime() + days * 86_400_000);

beforeEach(() => resetData(db));
afterAll(() => db.end());

const count = async (where = "TRUE") =>
  (await db.query(`SELECT count(*) AS n FROM vacancies WHERE ${where}`)).rows[0].n as number;

describe("ingest", () => {
  it("imports the sample data set across all departments and records the run", async () => {
    const s = await ingest(db, new SampleProvider({ perDepartment: 10, now }), { now });
    expect(s).toMatchObject({ status: "succeeded", fetched: 100, inserted: 100, errors: 0, complete: true });
    expect(await count("is_sample")).toBe(100);
    const depts = await db.query("SELECT count(DISTINCT department_id) AS n FROM vacancies");
    expect(depts.rows[0].n).toBe(10);
    const run = await db.query("SELECT status, inserted_count FROM import_runs WHERE id = $1", [s.runId]);
    expect(run.rows[0]).toEqual({ status: "succeeded", inserted_count: 100 });
  });

  it("does not create duplicates when the same feed is imported twice", async () => {
    const provider = new FakeProvider(sourceA, [vacancy(), vacancy(), vacancy()]);
    await ingest(db, provider, { now });
    const second = await ingest(db, provider, { now: later(1) });
    expect(second).toMatchObject({ inserted: 0, unchanged: 3, updated: 0 });
    expect(await count()).toBe(3);
  });

  it("updates a vacancy whose content changed", async () => {
    const v = vacancy();
    const provider = new FakeProvider(sourceA, [v]);
    await ingest(db, provider, { now });
    provider.items = [{ ...v, salaryMax: 45000 }];
    const s = await ingest(db, provider, { now: later(1) });
    expect(s.updated).toBe(1);
    const row = await db.query("SELECT salary_max, salary_annual_max FROM vacancies");
    expect(row.rows[0]).toEqual({ salary_max: 45000, salary_annual_max: 45000 });
  });

  it("flags the same job from a second source as a duplicate", async () => {
    const job = vacancy({ title: "Data Analyst", employerName: "Acme Ltd" });
    await ingest(db, new FakeProvider(sourceA, [job]), { now });
    const s = await ingest(
      db,
      new FakeProvider(sourceB, [{ ...job, externalId: "b-1", title: "data analyst", employerName: "ACME Limited" }]),
      { now },
    );
    expect(s).toMatchObject({ inserted: 1, duplicates: 1 });
    expect(await count("duplicate_of IS NULL")).toBe(1);
  });

  it("promotes a duplicate when the original expires", async () => {
    const job = vacancy();
    await ingest(db, new FakeProvider(sourceA, [{ ...job, expiresAt: later(2) }]), { now });
    await ingest(db, new FakeProvider(sourceB, [{ ...job, externalId: "b-1" }]), { now });
    expect(await count("duplicate_of IS NULL AND status = 'active'")).toBe(1);

    await ingest(db, new FakeProvider(sourceB, [{ ...job, externalId: "b-1" }]), { now: later(3) });
    const visible = await db.query(
      "SELECT v.external_id FROM vacancies v WHERE status = 'active' AND duplicate_of IS NULL",
    );
    expect(visible.rows).toEqual([{ external_id: "b-1" }]);
  });

  it("expires vacancies missing from a complete snapshot", async () => {
    const [a, b] = [vacancy(), vacancy()];
    const provider = new FakeProvider(sourceA, [a, b]);
    await ingest(db, provider, { now });
    provider.items = [a];
    const s = await ingest(db, provider, { now: later(1) });
    expect(s.expired).toBe(1);
    expect(await count("status = 'expired'")).toBe(1);
  });

  it("does not expire anything after a run truncated by the page limit", async () => {
    const items = [vacancy(), vacancy(), vacancy(), vacancy()];
    const provider = new FakeProvider(sourceA, items, 2);
    await ingest(db, provider, { now });
    const s = await ingest(db, provider, { now: later(1), maxPages: 1 });
    expect(s).toMatchObject({ complete: false, expired: 0, apiCalls: 1 });
    expect(await count("status = 'active'")).toBe(4);
  });

  it("expires vacancies past their closing date and reactivates relisted ones", async () => {
    const v = vacancy({ expiresAt: later(5) });
    const provider = new FakeProvider(sourceA, [v]);
    await ingest(db, provider, { now });
    expect(await expireVacancies(db, later(6))).toBe(1);
    provider.items = [{ ...v, expiresAt: later(30) }];
    await ingest(db, provider, { now: later(7) });
    expect(await count("status = 'active' AND expired_at IS NULL")).toBe(1);
  });

  it("expires real-source vacancies not seen recently, but never sample ones", async () => {
    await ingest(db, new FakeProvider(sourceA, [vacancy()]), { now });
    await ingest(db, new SampleProvider({ perDepartment: 1, now }), { now });
    // Sample vacancies close 7+ days after `now`, so day 5 isolates the staleness rule.
    expect(await expireVacancies(db, later(5), 3)).toBe(1);
    expect(await count("status = 'active' AND is_sample")).toBe(10);
  });

  it("records invalid items as errors without stopping the run", async () => {
    const provider = new FakeProvider(sourceA, [vacancy(), vacancy({ applyUrl: "not a url" }), vacancy()]);
    const s = await ingest(db, provider, { now });
    expect(s).toMatchObject({ status: "partial", inserted: 2, errors: 1 });
    const errors = await db.query("SELECT message FROM import_errors");
    expect(errors.rows[0].message).toMatch(/applyUrl/);
  });

  it("marks the run failed when the provider throws, keeping what was imported", async () => {
    const provider = new FakeProvider(sourceA, [vacancy(), vacancy(), vacancy()], 2);
    await ingest(db, provider, { now });
    provider.failOnPage = 1;
    const s = await ingest(db, provider, { now: later(1) });
    expect(s.status).toBe("failed");
    const run = await db.query("SELECT error_message FROM import_runs WHERE id = $1", [s.runId]);
    expect(run.rows[0].error_message).toMatch(/503/);
    expect(await count("status = 'active'")).toBe(3);
  });
});
