import { createApp } from "./api/app.js";
import { loadConfig } from "./config.js";
import { createPool } from "./db/pool.js";

const config = loadConfig();
const db = createPool(config.DATABASE_URL);
const app = createApp(db, { corsOrigins: config.CORS_ORIGINS.split(",").map((o) => o.trim()) });

const server = app.listen(config.PORT, () => {
  console.log(`UK Vacancy Engine API listening on http://localhost:${config.PORT}`);
});

const shutdown = () => {
  server.close(() => void db.end().then(() => process.exit(0)));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
