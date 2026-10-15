import { describe, expect, it } from "vitest";
import { toApiQuery } from "../src/api/client";
import { formatPosted, formatSalary } from "../src/format";

describe("formatSalary", () => {
  it("formats annual, daily and hourly ranges in GBP", () => {
    expect(formatSalary({ min: 30000, max: 40000, period: "year", currency: "GBP", annualMin: null, annualMax: null })).toBe(
      "£30,000 – £40,000 per year",
    );
    expect(formatSalary({ min: 450, max: 450, period: "day", currency: "GBP", annualMin: null, annualMax: null })).toBe("£450 per day");
    expect(formatSalary({ min: 11.5, max: 13, period: "hour", currency: "GBP", annualMin: null, annualMax: null })).toBe(
      "£11.50 – £13.00 per hour",
    );
    expect(formatSalary(null)).toBe("Salary not specified");
  });
});

describe("formatPosted", () => {
  const now = new Date("2026-06-10T12:00:00Z");
  it("uses relative wording for recent posts", () => {
    expect(formatPosted("2026-06-10T08:00:00Z", now)).toBe("Posted today");
    expect(formatPosted("2026-06-09T08:00:00Z", now)).toBe("Posted yesterday");
    expect(formatPosted("2026-06-03T08:00:00Z", now)).toBe("Posted 7 days ago");
  });
});

describe("toApiQuery", () => {
  it("keeps known non-empty params only", () => {
    expect(toApiQuery(new URLSearchParams("q=nurse&region=&utm_source=x&page=2"))).toBe("q=nurse&page=2");
  });
});

describe("formatLocation", () => {
  it("appends the region unless it repeats the location", async () => {
    const { formatLocation } = await import("../src/format");
    expect(formatLocation({ text: "Leeds", city: "Leeds", region: { slug: "yorkshire-humber", name: "Yorkshire and the Humber" } })).toBe(
      "Leeds, Yorkshire and the Humber",
    );
    expect(formatLocation({ text: "London", city: "London", region: { slug: "london", name: "London" } })).toBe("London");
  });
});
