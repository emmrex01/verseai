import { loadConfig } from "../config.js";
import { createPool } from "../db/pool.js";
import { migrate } from "../db/migrate.js";

const config = loadConfig();
const db = createPool(config.DATABASE_URL);
try {
  const ran = await migrate(db);
  console.log(ran.length ? `Applied migrations: ${ran.join(", ")}` : "Database schema is up to date.");
} finally {
  await db.end();
}
