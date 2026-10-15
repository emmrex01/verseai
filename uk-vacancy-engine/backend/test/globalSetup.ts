import { migrate } from "../src/db/migrate.js";
import { createTestPool, testDatabaseUrl } from "./helpers.js";

/** Rebuilds the test database schema from the migrations once per test run. */
export default async function setup() {
  const url = testDatabaseUrl();
  if (process.env.DATABASE_URL && url === process.env.DATABASE_URL) {
    throw new Error("TEST_DATABASE_URL must differ from DATABASE_URL: tests drop every table.");
  }
  const db = createTestPool();
  try {
    await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(db);
  } finally {
    await db.end();
  }
}
