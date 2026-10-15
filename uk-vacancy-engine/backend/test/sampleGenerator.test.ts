import { describe, expect, it } from "vitest";
import { DEPARTMENTS } from "../src/domain/departments.js";
import { dedupeHash, validateVacancy } from "../src/ingestion/normalize.js";
import { generateSampleVacancies, maxPerDepartment, SAMPLE_NOTICE } from "../src/providers/sample/generator.js";
import { SampleProvider } from "../src/providers/sample/sampleProvider.js";

const now = new Date("2026-06-01T12:00:00Z");

describe("sample vacancy generator", () => {
  const items = generateSampleVacancies({ perDepartment: 30, now });

  it("covers all 10 departments evenly", () => {
    for (const d of DEPARTMENTS) {
      expect(items.filter((i) => i.department === d.slug)).toHaveLength(30);
    }
    expect(items).toHaveLength(300);
  });

  it("labels every item as fictional", () => {
    for (const i of items) {
      expect(i.description.startsWith(SAMPLE_NOTICE)).toBe(true);
      expect(i.employer).toMatch(/\(Sample\)$/);
      expect(new URL(i.applyUrl).hostname).toBe("example.com");
    }
  });

  it("is deterministic for a given seed", () => {
    expect(generateSampleVacancies({ perDepartment: 30, now })).toEqual(items);
    expect(generateSampleVacancies({ perDepartment: 30, now, seed: 7 })).not.toEqual(items);
  });

  it("produces unique ids and no duplicate jobs", () => {
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    const provider = new SampleProvider({}, items);
    const hashes = items.map((i) => dedupeHash(validateVacancy(provider.normalize(i))));
    expect(new Set(hashes).size).toBe(items.length);
  });

  it("can generate 2,000+ vacancies for scale testing", () => {
    expect(maxPerDepartment()).toBeGreaterThanOrEqual(200);
    expect(generateSampleVacancies({ perDepartment: 200, now })).toHaveLength(2000);
  });

  it("only produces vacancies that pass validation and are still open", () => {
    const provider = new SampleProvider({}, items);
    for (const i of items) {
      const v = validateVacancy(provider.normalize(i));
      expect(v.expiresAt!.getTime()).toBeGreaterThan(now.getTime());
      expect(v.publishedAt.getTime()).toBeLessThanOrEqual(now.getTime());
    }
  });
});
