import type { Db } from "../db/pool.js";
import type { DepartmentSlug } from "../domain/departments.js";
import type { RegionSlug } from "../domain/regions.js";
import type { EmploymentType, WorkArrangement } from "../domain/types.js";
import { UK_REGIONS } from "../domain/regions.js";

export interface VacancySearch {
  q?: string;
  title?: string;
  employer?: string;
  skills?: string[];
  location?: string;
  departments?: DepartmentSlug[];
  regions?: RegionSlug[];
  employmentTypes?: EmploymentType[];
  workArrangements?: WorkArrangement[];
  /** Annual GBP. Matches vacancies whose top of range reaches at least this. */
  salaryMin?: number;
  /** Annual GBP. Matches vacancies whose bottom of range is at most this. */
  salaryMax?: number;
  postedWithinDays?: number;
  sample?: "include" | "exclude" | "only";
  sort?: "relevance" | "newest" | "salary";
  page: number;
  pageSize: number;
}

const regionName = new Map<string, string>(UK_REGIONS.map((r) => [r.slug, r.name]));

/** Escapes LIKE wildcards in user input. */
const likeEscape = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const SELECT_COLUMNS = `
  v.id, v.title, v.description, v.location_text, v.city, v.region,
  v.salary_min, v.salary_max, v.salary_period, v.salary_annual_min, v.salary_annual_max,
  v.employment_type, v.work_arrangement, v.skills, v.apply_url, v.source_url, v.is_sample,
  v.status, v.published_at, v.expires_at, v.last_seen_at,
  e.name AS employer_name, d.slug AS department_slug, d.name AS department_name,
  s.key AS source_key, s.name AS source_name, s.attribution_text, s.website_url AS source_website`;

const FROM = `
  FROM vacancies v
  JOIN employers e ON e.id = v.employer_id
  JOIN departments d ON d.id = v.department_id
  JOIN sources s ON s.id = v.source_id`;

type Row = Record<string, any>;

function toDto(r: Row, opts: { full: boolean }) {
  const description: string = r.description;
  return {
    id: r.id as string,
    title: r.title as string,
    employer: { name: r.employer_name as string },
    department: { slug: r.department_slug as string, name: r.department_name as string },
    location: {
      text: r.location_text as string,
      city: r.city as string | null,
      region: r.region ? { slug: r.region as string, name: regionName.get(r.region) ?? r.region } : null,
    },
    salary:
      r.salary_min === null && r.salary_max === null
        ? null
        : {
            min: r.salary_min as number | null,
            max: r.salary_max as number | null,
            period: r.salary_period as string,
            currency: "GBP",
            annualMin: r.salary_annual_min as number | null,
            annualMax: r.salary_annual_max as number | null,
          },
    employmentType: r.employment_type as string | null,
    workArrangement: r.work_arrangement as string | null,
    skills: r.skills as string[],
    isSample: r.is_sample as boolean,
    status: r.status as string,
    publishedAt: (r.published_at as Date).toISOString(),
    expiresAt: r.expires_at ? (r.expires_at as Date).toISOString() : null,
    source: {
      key: r.source_key as string,
      name: r.source_name as string,
      attribution: r.attribution_text as string,
      websiteUrl: r.source_website as string | null,
    },
    applyUrl: r.apply_url as string,
    sourceUrl: r.source_url as string | null,
    ...(opts.full
      ? { description, lastSeenAt: (r.last_seen_at as Date).toISOString() }
      : { snippet: snippet(description) }),
  };
}

export type VacancySummary = ReturnType<typeof toDto>;

/** First ~240 characters of the description, skipping the sample notice paragraph. */
function snippet(description: string): string {
  const paragraphs = description.split(/\n\n+/);
  const body = paragraphs.find((p) => !p.startsWith("SAMPLE VACANCY:")) ?? paragraphs[0] ?? "";
  return body.length > 240 ? `${body.slice(0, 237).trimEnd()}...` : body;
}

export async function searchVacancies(db: Db, f: VacancySearch, now: Date = new Date()) {
  const where: string[] = [
    "v.status = 'active'",
    "v.duplicate_of IS NULL",
    "s.enabled",
  ];
  const params: unknown[] = [];
  const p = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  where.push(`(v.expires_at IS NULL OR v.expires_at > ${p(now)})`);

  let rank = "NULL::real";
  const q = f.q?.trim();
  if (q) {
    const tsq = `websearch_to_tsquery('english', ${p(q)})`;
    where.push(`v.search_vector @@ ${tsq}`);
    rank = `ts_rank_cd(v.search_vector, ${tsq})`;
  }
  if (f.title?.trim()) where.push(`v.title ILIKE ${p(likeEscape(f.title.trim()))}`);
  if (f.employer?.trim()) where.push(`e.name ILIKE ${p(likeEscape(f.employer.trim()))}`);
  if (f.location?.trim()) where.push(`v.location_text ILIKE ${p(likeEscape(f.location.trim()))}`);
  if (f.skills?.length) where.push(`v.skill_keys @> ${p(f.skills.map((s) => s.trim().toLowerCase()))}::text[]`);
  if (f.departments?.length) where.push(`d.slug = ANY(${p(f.departments)}::text[])`);
  if (f.regions?.length) where.push(`v.region = ANY(${p(f.regions)}::text[])`);
  if (f.employmentTypes?.length) where.push(`v.employment_type = ANY(${p(f.employmentTypes)}::text[])`);
  if (f.workArrangements?.length) where.push(`v.work_arrangement = ANY(${p(f.workArrangements)}::text[])`);
  if (f.salaryMin !== undefined) where.push(`coalesce(v.salary_annual_max, v.salary_annual_min) >= ${p(f.salaryMin)}`);
  if (f.salaryMax !== undefined) where.push(`coalesce(v.salary_annual_min, v.salary_annual_max) <= ${p(f.salaryMax)}`);
  if (f.postedWithinDays !== undefined) {
    where.push(`v.published_at >= ${p(now)}::timestamptz - make_interval(days => ${p(f.postedWithinDays)})`);
  }
  if (f.sample === "exclude") where.push("NOT v.is_sample");
  if (f.sample === "only") where.push("v.is_sample");

  const sort = f.sort ?? (q ? "relevance" : "newest");
  const orderBy =
    sort === "relevance" && q
      ? "rank DESC, v.published_at DESC, v.id"
      : sort === "salary"
        ? "v.salary_annual_max DESC NULLS LAST, v.published_at DESC, v.id"
        : "v.published_at DESC, v.id";

  const limit = p(f.pageSize);
  const offset = p((f.page - 1) * f.pageSize);
  const { rows } = await db.query(
    `SELECT ${SELECT_COLUMNS}, ${rank} AS rank, count(*) OVER () AS total_count
     ${FROM}
     WHERE ${where.join(" AND ")}
     ORDER BY ${orderBy}
     LIMIT ${limit} OFFSET ${offset}`,
    params,
  );

  let total = rows[0]?.total_count ?? 0;
  if (rows.length === 0 && f.page > 1) {
    // Page past the end: still report the real total.
    const c = await db.query(`SELECT count(*) AS n ${FROM} WHERE ${where.join(" AND ")}`, params.slice(0, -2));
    total = c.rows[0].n;
  }
  return {
    data: rows.map((r) => toDto(r, { full: false })),
    pagination: { page: f.page, pageSize: f.pageSize, total, totalPages: Math.ceil(total / f.pageSize) },
  };
}

export async function getVacancy(db: Db, id: string) {
  const { rows } = await db.query(
    `SELECT ${SELECT_COLUMNS}, v.duplicate_of ${FROM} WHERE v.id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return { ...toDto(row, { full: true }), duplicateOf: row.duplicate_of as string | null };
}

/** Departments with their count of searchable (active, non-duplicate) vacancies. */
export async function listDepartmentsWithCounts(db: Db, now: Date = new Date()) {
  const { rows } = await db.query(
    `SELECT d.slug, d.name, count(v.id) AS active_count
     FROM departments d
     LEFT JOIN vacancies v ON v.department_id = d.id AND v.status = 'active' AND v.duplicate_of IS NULL
       AND (v.expires_at IS NULL OR v.expires_at > $1)
     GROUP BY d.id ORDER BY d.id`,
    [now],
  );
  return rows.map((r) => ({ slug: r.slug as string, name: r.name as string, activeCount: r.active_count as number }));
}

export async function getStats(db: Db, now: Date = new Date()) {
  const { rows } = await db.query(
    `SELECT
       count(*) FILTER (WHERE status = 'active' AND duplicate_of IS NULL AND (expires_at IS NULL OR expires_at > $1)) AS active,
       count(*) FILTER (WHERE status = 'active' AND duplicate_of IS NULL AND (expires_at IS NULL OR expires_at > $1) AND is_sample) AS active_sample,
       count(*) FILTER (WHERE status = 'expired') AS expired,
       count(*) FILTER (WHERE duplicate_of IS NOT NULL) AS duplicates,
       count(*) AS total
     FROM vacancies`,
    [now],
  );
  const r = rows[0];
  return {
    activeVacancies: r.active as number,
    activeSampleVacancies: r.active_sample as number,
    activeRealVacancies: (r.active as number) - (r.active_sample as number),
    expiredVacancies: r.expired as number,
    duplicateVacancies: r.duplicates as number,
    totalStored: r.total as number,
  };
}
