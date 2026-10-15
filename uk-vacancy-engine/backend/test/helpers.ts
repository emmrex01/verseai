import "dotenv/config";
import { createPool, type Db } from "../src/db/pool.js";

export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error("TEST_DATABASE_URL is not set. Point it at a disposable database; tests wipe it.");
  }
  return url;
}

export const createTestPool = (): Db => createPool(testDatabaseUrl());

/** Empties all data tables between tests (reference departments are kept). */
export async function resetData(db: Db): Promise<void> {
  await db.query("TRUNCATE import_errors, import_runs, vacancies, employers, sources RESTART IDENTITY CASCADE");
}
