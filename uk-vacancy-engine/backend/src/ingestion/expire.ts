import type { Db } from "../db/pool.js";

/** Vacancies from real sources that no sync has seen for this long are treated as closed. */
export const DEFAULT_STALE_DAYS = 14;

/**
 * Marks vacancies expired when their closing date has passed, or when a non-sample
 * source has not listed them for `staleDays`. Returns how many rows changed.
 */
export async function expireVacancies(db: Db, now: Date = new Date(), staleDays = DEFAULT_STALE_DAYS): Promise<number> {
  const res = await db.query(
    `UPDATE vacancies v SET status = 'expired', expired_at = $1, updated_at = $1
     FROM sources s
     WHERE v.source_id = s.id AND v.status = 'active'
       AND (
         (v.expires_at IS NOT NULL AND v.expires_at <= $1)
         OR (NOT s.is_sample AND v.last_seen_at < $1 - make_interval(days => $2))
       )`,
    [now, staleDays],
  );
  return res.rowCount ?? 0;
}

/**
 * When a canonical vacancy expires, its duplicates must not disappear with it.
 * Detach duplicates whose canonical row is no longer active, then pick the earliest
 * remaining active row in each dedupe group as the new canonical.
 */
export async function relinkDuplicates(db: Db): Promise<void> {
  await db.query(
    `UPDATE vacancies v SET duplicate_of = NULL
     FROM vacancies c
     WHERE v.duplicate_of = c.id AND c.status <> 'active' AND v.status = 'active'`,
  );
  await db.query(
    `WITH ranked AS (
       SELECT id, first_value(id) OVER (PARTITION BY dedupe_hash ORDER BY first_seen_at, id) AS canonical_id
       FROM vacancies WHERE status = 'active' AND duplicate_of IS NULL
     )
     UPDATE vacancies v SET duplicate_of = r.canonical_id
     FROM ranked r
     WHERE v.id = r.id AND r.canonical_id <> r.id`,
  );
}
