import { describe, expect, it } from "vitest";
import {
  annualise,
  dedupeHash,
  normalizeEmployerName,
  normalizeSkills,
  stripHtml,
  validateVacancy,
} from "../src/ingestion/normalize.js";
import type { NormalizedVacancy } from "../src/domain/types.js";

const base: NormalizedVacancy = {
  externalId: "x-1",
  title: "Software Engineer",
  description: "Build things.",
  employerName: "Acme Ltd",
  department: "technology-it",
  locationText: "Leeds",
  city: "Leeds",
  region: "yorkshire-humber",
  salaryMin: 40000,
  salaryMax: 50000,
  salaryPeriod: "year",
  employmentType: "full_time",
  workArrangement: "hybrid",
  skills: ["TypeScript"],
  applyUrl: "https://example.com/apply",
  sourceUrl: null,
  publishedAt: new Date("2026-01-01T00:00:00Z"),
  expiresAt: null,
};

describe("annualise", () => {
  it("converts hourly and daily rates using UK working-time assumptions", () => {
    expect(annualise(50000, "year")).toBe(50000);
    expect(annualise(20, "hour")).toBe(39000); // 20 * 37.5 * 52
    expect(annualise(500, "day")).toBe(115000); // 500 * 230
    expect(annualise(null, "year")).toBeNull();
  });
});

describe("normalisation helpers", () => {
  it("ignores company suffixes and punctuation in employer names", () => {
    expect(normalizeEmployerName("ACME Ltd.")).toBe(normalizeEmployerName("Acme Limited"));
    expect(normalizeEmployerName("Smith & Jones PLC")).toBe("smith and jones");
  });

  it("de-duplicates skills case-insensitively", () => {
    expect(normalizeSkills(["React", " react ", "Node.js"])).toEqual({ skills: ["React", "Node.js"], keys: ["react", "node.js"] });
  });

  it("strips HTML from descriptions", () => {
    expect(stripHtml("<p>Hello <b>world</b></p><script>x</script>&amp; more")).toBe("Hello world\n\nx& more");
  });

  it("gives the same dedupe hash for the same job written differently", () => {
    const a = dedupeHash(base);
    const b = dedupeHash({ ...base, title: "  software ENGINEER ", employerName: "ACME Limited" });
    expect(a).toBe(b);
    expect(dedupeHash({ ...base, city: "York" })).not.toBe(a);
  });
});

describe("validateVacancy", () => {
  it("accepts a valid vacancy", () => {
    expect(validateVacancy(base).title).toBe("Software Engineer");
  });

  it("rejects non-http apply links", () => {
    expect(() => validateVacancy({ ...base, applyUrl: "javascript:alert(1)" })).toThrow(/applyUrl/);
  });

  it("rejects inverted salary ranges and salaries without a period", () => {
    expect(() => validateVacancy({ ...base, salaryMin: 60000 })).toThrow(/salaryMin/);
    expect(() => validateVacancy({ ...base, salaryPeriod: null })).toThrow(/salaryPeriod/);
  });

  it("rejects unknown departments", () => {
    expect(() => validateVacancy({ ...base, department: "astrology" as never })).toThrow(/department/);
  });
});
