import { createHash } from "node:crypto";
import { z } from "zod";
import { DEPARTMENT_SLUGS } from "../domain/departments.js";
import { REGION_SLUGS } from "../domain/regions.js";
import { EMPLOYMENT_TYPES, SALARY_PERIODS, WORK_ARRANGEMENTS, type NormalizedVacancy, type SalaryPeriod } from "../domain/types.js";

/** Standard UK assumptions used to annualise hourly and daily rates for filtering. */
export const HOURS_PER_YEAR = 37.5 * 52;
export const WORKING_DAYS_PER_YEAR = 230;

export function annualise(amount: number | null, period: SalaryPeriod | null): number | null {
  if (amount === null || period === null) return null;
  const factor = period === "year" ? 1 : period === "day" ? WORKING_DAYS_PER_YEAR : HOURS_PER_YEAR;
  return Math.round(amount * factor * 100) / 100;
}

const COMPANY_SUFFIXES = /\b(ltd|limited|plc|llp|llc|inc|group|uk|co)\b\.?/g;

/** Lower-cases, strips punctuation and collapses whitespace. */
export function normalizeText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9+#]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function normalizeEmployerName(name: string): string {
  return normalizeText(name).replace(COMPANY_SUFFIXES, " ").replace(/\s+/g, " ").trim();
}

/** De-duplicates skills case-insensitively, keeping the first spelling seen. */
export function normalizeSkills(skills: string[]): { skills: string[]; keys: string[] } {
  const seen = new Map<string, string>();
  for (const raw of skills) {
    const display = raw.trim().replace(/\s+/g, " ");
    const key = display.toLowerCase();
    if (display && !seen.has(key)) seen.set(key, display);
  }
  return { skills: [...seen.values()], keys: [...seen.keys()] };
}

/** Removes HTML tags/entities from provider descriptions; the UI renders plain text only. */
export function stripHtml(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Same job listed by two sources (or reposted) produces the same hash. */
export function dedupeHash(v: Pick<NormalizedVacancy, "title" | "employerName" | "city" | "locationText">): string {
  return sha256(
    [normalizeText(v.title), normalizeEmployerName(v.employerName), normalizeText(v.city ?? v.locationText)].join("|"),
  );
}

/** Changes whenever any stored field changes, so unchanged re-imports can be skipped. */
export function contentHash(v: NormalizedVacancy): string {
  return sha256(JSON.stringify({ ...v, publishedAt: v.publishedAt.toISOString(), expiresAt: v.expiresAt?.toISOString() ?? null }));
}

const httpUrl = z
  .string()
  .url()
  .refine((u) => /^https?:\/\//i.test(u), "must be an http(s) URL");

export const normalizedVacancySchema = z
  .object({
    externalId: z.string().trim().min(1).max(200),
    title: z.string().trim().min(2).max(300),
    description: z.string().trim().min(1).max(50_000),
    employerName: z.string().trim().min(1).max(300),
    department: z.enum(DEPARTMENT_SLUGS),
    locationText: z.string().trim().min(1).max(300),
    city: z.string().trim().min(1).max(120).nullable(),
    region: z.enum(REGION_SLUGS).nullable(),
    salaryMin: z.number().nonnegative().nullable(),
    salaryMax: z.number().nonnegative().nullable(),
    salaryPeriod: z.enum(SALARY_PERIODS).nullable(),
    employmentType: z.enum(EMPLOYMENT_TYPES).nullable(),
    workArrangement: z.enum(WORK_ARRANGEMENTS).nullable(),
    skills: z.array(z.string().trim().min(1).max(80)).max(50),
    applyUrl: httpUrl,
    sourceUrl: httpUrl.nullable(),
    publishedAt: z.date(),
    expiresAt: z.date().nullable(),
  })
  .refine((v) => v.salaryMin === null || v.salaryMax === null || v.salaryMin <= v.salaryMax, {
    message: "salaryMin must not exceed salaryMax",
    path: ["salaryMin"],
  })
  .refine((v) => (v.salaryMin === null && v.salaryMax === null) || v.salaryPeriod !== null, {
    message: "salaryPeriod is required when a salary is given",
    path: ["salaryPeriod"],
  });

/** Validates and tidies a provider's output. Throws a readable error for bad items. */
export function validateVacancy(input: NormalizedVacancy): NormalizedVacancy {
  const parsed = normalizedVacancySchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map((i) => `${i.path.join(".") || "vacancy"}: ${i.message}`).join("; "));
  }
  const v = parsed.data;
  return { ...v, description: stripHtml(v.description), skills: normalizeSkills(v.skills).skills };
}
