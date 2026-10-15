import type { DepartmentSlug } from "./departments.js";
import type { RegionSlug } from "./regions.js";

export const EMPLOYMENT_TYPES = ["full_time", "part_time", "contract", "temporary", "apprenticeship"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export const WORK_ARRANGEMENTS = ["on_site", "hybrid", "remote"] as const;
export type WorkArrangement = (typeof WORK_ARRANGEMENTS)[number];

export const SALARY_PERIODS = ["year", "day", "hour"] as const;
export type SalaryPeriod = (typeof SALARY_PERIODS)[number];

/**
 * A vacancy after a provider's raw payload has been normalised.
 * This is the only shape the ingestion pipeline writes to the database,
 * so every provider (sample, Adzuna, ...) must produce it.
 */
export interface NormalizedVacancy {
  externalId: string;
  title: string;
  description: string;
  employerName: string;
  department: DepartmentSlug;
  locationText: string;
  city: string | null;
  region: RegionSlug | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryPeriod: SalaryPeriod | null;
  employmentType: EmploymentType | null;
  workArrangement: WorkArrangement | null;
  skills: string[];
  applyUrl: string;
  sourceUrl: string | null;
  publishedAt: Date;
  expiresAt: Date | null;
}
