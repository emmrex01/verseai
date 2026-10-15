import { z } from "zod";
import { DEPARTMENT_SLUGS } from "../domain/departments.js";
import { REGION_SLUGS } from "../domain/regions.js";
import { EMPLOYMENT_TYPES, WORK_ARRANGEMENTS } from "../domain/types.js";

/** Accepts `a,b` or repeated `?x=a&x=b` query params and returns a de-duplicated list. */
const list = <T extends z.ZodType<string, string>>(item: T) =>
  z
    .union([z.string(), z.array(z.string())])
    .transform((v) => [...new Set((Array.isArray(v) ? v : [v]).flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean))])
    .pipe(z.array(item).max(20));

const text = z.string().trim().max(200);

export const searchQuerySchema = z
  .object({
    q: text.optional(),
    title: text.optional(),
    employer: text.optional(),
    location: text.optional(),
    skills: list(z.string().max(80)).optional(),
    department: list(z.enum(DEPARTMENT_SLUGS)).optional(),
    region: list(z.enum(REGION_SLUGS)).optional(),
    employmentType: list(z.enum(EMPLOYMENT_TYPES)).optional(),
    workArrangement: list(z.enum(WORK_ARRANGEMENTS)).optional(),
    salaryMin: z.coerce.number().int().min(0).max(10_000_000).optional(),
    salaryMax: z.coerce.number().int().min(0).max(10_000_000).optional(),
    postedWithinDays: z.coerce.number().int().min(1).max(365).optional(),
    sample: z.enum(["include", "exclude", "only"]).default("include"),
    sort: z.enum(["relevance", "newest", "salary"]).optional(),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict()
  .refine((v) => v.salaryMin === undefined || v.salaryMax === undefined || v.salaryMin <= v.salaryMax, {
    message: "salaryMin must not exceed salaryMax",
    path: ["salaryMin"],
  });

export const uuidSchema = z.string().uuid();
