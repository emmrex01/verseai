import type pg from "pg";
import type { Db } from "../db/pool.js";
import type { NormalizedVacancy } from "../domain/types.js";
import type { SourceDefinition, VacancyProvider } from "../providers/types.js";
import { annualise, contentHash, dedupeHash, normalizeEmployerName, normalizeSkills, validateVacancy } from "./normalize.js";
import { expireVacancies, relinkDuplicates } from "./expire.js";

export interface IngestOptions {
  /** Stop after this many pages (protects API quotas). A truncated run never expires unseen rows. */
  maxPages?: number;
  now?: Date;
}

export interface IngestSummary {
  runId: number;
  status: "succeeded" | "partial" | "failed";
  fetched: number;
  inserted: number;
  updated: number;
  unchanged: number;
  duplicates: number;
  errors: number;
  expired: number;
  apiCalls: number;
  complete: boolean;
}

/** Creates or updates the `sources` row for a provider and returns its id. */
export async function ensureSource(db: Db | pg.PoolClient, source: SourceDefinition): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO sources (key, name, website_url, attribution_text, is_sample)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, website_url = EXCLUDED.website_url,
       attribution_text = EXCLUDED.attribution_text, is_sample = EXCLUDED.is_sample
     RETURNING id`,
    [source.key, source.name, source.websiteUrl, source.attributionText, source.isSample],
  );
  return rows[0]!.id;
}

/** Runs one synchronisation of a provider into the database and records it in import_runs. */
export async function ingest(db: Db, provider: VacancyProvider<unknown>, opts: IngestOptions = {}): Promise<IngestSummary> {
  const now = opts.now ?? new Date();
  const maxPages = opts.maxPages ?? Number.POSITIVE_INFINITY;
  const sourceId = await ensureSource(db, provider.source);
  const departmentIds = await loadDepartmentIds(db);
  const { rows } = await db.query<{ id: number }>(
    "INSERT INTO import_runs (source_id, started_at) VALUES ($1, $2) RETURNING id",
    [sourceId, now],
  );
  const runId = rows[0]!.id;
  const s: IngestSummary = {
    runId, status: "succeeded", fetched: 0, inserted: 0, updated: 0, unchanged: 0,
    duplicates: 0, errors: 0, expired: 0, apiCalls: 0, complete: false,
  };

  let fatal: Error | null = null;
  try {
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await provider.fetchPage(cursor);
      pages++;
      s.apiCalls += page.apiCalls;
      s.fetched += page.items.length;
      for (const raw of page.items) {
        let vacancy: NormalizedVacancy;
        try {
          vacancy = validateVacancy(provider.normalize(raw));
        } catch (err) {
          await recordError(db, runId, provider.rawId(raw), (err as Error).message, raw);
          s.errors++;
          continue;
        }
        try {
          const outcome = await upsertVacancy(db, sourceId, provider.source.isSample, departmentIds, vacancy, now);
          s[outcome]++;
          if (outcome === "inserted" && (await isDuplicate(db, sourceId, vacancy.externalId))) s.duplicates++;
        } catch (err) {
          await recordError(db, runId, vacancy.externalId, (err as Error).message, raw);
          s.errors++;
        }
      }
      cursor = page.nextCursor;
    } while (cursor !== null && pages < maxPages);
    s.complete = cursor === null;

    // Only a complete listing proves that unseen vacancies were withdrawn.
    if (s.complete && provider.fullSnapshot) {
      const res = await db.query(
        `UPDATE vacancies SET status = 'expired', expired_at = $2, updated_at = $2
         WHERE source_id = $1 AND status = 'active' AND last_seen_at < $2`,
        [sourceId, now],
      );
      s.expired += res.rowCount ?? 0;
    }
    s.expired += await expireVacancies(db, now);
    await relinkDuplicates(db);
  } catch (err) {
    fatal = err as Error;
  }

  s.status = fatal ? "failed" : s.errors > 0 ? "partial" : "succeeded";
  await db.query(
    `UPDATE import_runs SET status = $2, finished_at = now(), fetched_count = $3, inserted_count = $4,
       updated_count = $5, unchanged_count = $6, duplicate_count = $7, error_count = $8, api_calls = $9,
       error_message = $10
     WHERE id = $1`,
    [runId, s.status, s.fetched, s.inserted, s.updated, s.unchanged, s.duplicates, s.errors, s.apiCalls, fatal?.message ?? null],
  );
  return s;
}

async function loadDepartmentIds(db: Db): Promise<Map<string, number>> {
  const { rows } = await db.query<{ id: number; slug: string }>("SELECT id, slug FROM departments");
  return new Map(rows.map((r) => [r.slug, r.id]));
}

async function recordError(db: Db, runId: number, externalId: string | null, message: string, payload: unknown) {
  await db.query("INSERT INTO import_errors (run_id, external_id, message, payload) VALUES ($1, $2, $3, $4)", [
    runId,
    externalId,
    message.slice(0, 2000),
    JSON.stringify(payload ?? null),
  ]);
}

async function isDuplicate(db: Db, sourceId: number, externalId: string): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT 1 FROM vacancies WHERE source_id = $1 AND external_id = $2 AND duplicate_of IS NOT NULL",
    [sourceId, externalId],
  );
  return rows.length > 0;
}

type UpsertOutcome = "inserted" | "updated" | "unchanged";

async function upsertVacancy(
  db: Db,
  sourceId: number,
  isSample: boolean,
  departmentIds: Map<string, number>,
  v: NormalizedVacancy,
  now: Date,
): Promise<UpsertOutcome> {
  const departmentId = departmentIds.get(v.department);
  if (departmentId === undefined) throw new Error(`Unknown department ${v.department}`);
  const hash = contentHash(v);
  const dHash = dedupeHash(v);
  const { keys: skillKeys } = normalizeSkills(v.skills);
  const stillOpen = v.expiresAt === null || v.expiresAt > now;

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const employerId = await ensureEmployer(client, v.employerName);
    const existing = await client.query<{ id: string; content_hash: string; status: string }>(
      "SELECT id, content_hash, status FROM vacancies WHERE source_id = $1 AND external_id = $2 FOR UPDATE",
      [sourceId, v.externalId],
    );
    const row = existing.rows[0];
    let outcome: UpsertOutcome;

    if (row && row.content_hash === hash) {
      // Seen again with identical content: just refresh liveness.
      await client.query(
        `UPDATE vacancies SET last_seen_at = $2,
           status = CASE WHEN $3::boolean THEN 'active' ELSE status END,
           expired_at = CASE WHEN $3::boolean THEN NULL ELSE expired_at END
         WHERE id = $1`,
        [row.id, now, stillOpen],
      );
      outcome = "unchanged";
    } else {
      const fields = [
        dHash, hash, v.title, v.description, employerId, departmentId, v.locationText, v.city, v.region,
        v.salaryMin, v.salaryMax, v.salaryPeriod, annualise(v.salaryMin, v.salaryPeriod),
        annualise(v.salaryMax, v.salaryPeriod), v.employmentType, v.workArrangement, v.skills, skillKeys,
        v.applyUrl, v.sourceUrl, v.publishedAt, v.expiresAt, stillOpen ? "active" : "expired", now,
      ];
      if (row) {
        await client.query(
          `UPDATE vacancies SET dedupe_hash = $2, content_hash = $3, title = $4, description = $5,
             employer_id = $6, department_id = $7, location_text = $8, city = $9, region = $10,
             salary_min = $11, salary_max = $12, salary_period = $13, salary_annual_min = $14,
             salary_annual_max = $15, employment_type = $16, work_arrangement = $17, skills = $18,
             skill_keys = $19, apply_url = $20, source_url = $21, published_at = $22, expires_at = $23,
             status = $24, expired_at = CASE WHEN $24 = 'expired' THEN coalesce(expired_at, $25) ELSE NULL END,
             last_seen_at = $25, updated_at = $25
           WHERE id = $1`,
          [row.id, ...fields],
        );
        outcome = "updated";
      } else {
        const canonical = await client.query<{ id: string }>(
          `SELECT id FROM vacancies WHERE dedupe_hash = $1 AND status = 'active' AND duplicate_of IS NULL
           ORDER BY first_seen_at, id LIMIT 1`,
          [dHash],
        );
        await client.query(
          `INSERT INTO vacancies (source_id, external_id, is_sample, duplicate_of, dedupe_hash, content_hash,
             title, description, employer_id, department_id, location_text, city, region, salary_min,
             salary_max, salary_period, salary_annual_min, salary_annual_max, employment_type,
             work_arrangement, skills, skill_keys, apply_url, source_url, published_at, expires_at, status,
             first_seen_at, last_seen_at, created_at, updated_at, expired_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
             $21, $22, $23, $24, $25, $26, $27, $28, $28, $28, $28, CASE WHEN $27 = 'expired' THEN $28::timestamptz END)`,
          [sourceId, v.externalId, isSample, canonical.rows[0]?.id ?? null, ...fields],
        );
        outcome = "inserted";
      }
    }
    await client.query("COMMIT");
    return outcome;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function ensureEmployer(client: pg.PoolClient, name: string): Promise<number> {
  const normalized = normalizeEmployerName(name) || name.toLowerCase();
  const { rows } = await client.query<{ id: number }>(
    `INSERT INTO employers (name, normalized_name) VALUES ($1, $2)
     ON CONFLICT (normalized_name) DO UPDATE SET name = employers.name
     RETURNING id`,
    [name.trim(), normalized],
  );
  return rows[0]!.id;
}
