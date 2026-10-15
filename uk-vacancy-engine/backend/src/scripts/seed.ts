import { parseArgs } from "node:util";
import { loadConfig } from "../config.js";
import { createPool } from "../db/pool.js";
import { migrate } from "../db/migrate.js";
import { ingest } from "../ingestion/ingest.js";
import { SampleProvider } from "../providers/sample/sampleProvider.js";

// Usage: npm run db:seed -- --per-department 200
const { values } = parseArgs({
  options: { "per-department": { type: "string", default: "30" }, seed: { type: "string", default: "42" } },
});
const perDepartment = Number(values["per-department"]);
const seed = Number(values.seed);

const db = createPool(loadConfig().DATABASE_URL);
try {
  await migrate(db);
  const summary = await ingest(db, new SampleProvider({ perDepartment, seed }));
  console.log(
    `Sample import ${summary.status}: fetched ${summary.fetched}, inserted ${summary.inserted}, ` +
      `updated ${summary.updated}, unchanged ${summary.unchanged}, expired ${summary.expired}, errors ${summary.errors}.`,
  );
  console.log("All imported vacancies are FICTIONAL sample data and are labelled as such.");
} finally {
  await db.end();
}
