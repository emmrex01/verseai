import cors from "cors";
import express from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import type { Db } from "../db/pool.js";
import { errorHandler, notFound } from "./errors.js";
import { metaRouter } from "./routes/meta.js";
import { vacanciesRouter } from "./routes/vacancies.js";

export interface AppOptions {
  corsOrigins: string[];
  /** Requests per minute per IP on the public API. */
  rateLimitPerMinute?: number;
}

export function createApp(db: Db, opts: AppOptions) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.set("query parser", "extended");
  app.use(helmet());
  app.use(cors({ origin: opts.corsOrigins, methods: ["GET"] }));
  app.use(express.json({ limit: "100kb" }));

  app.get("/health", async (_req, res) => {
    await db.query("SELECT 1");
    res.json({ status: "ok" });
  });

  const api = express.Router();
  api.use(
    rateLimit({
      windowMs: 60_000,
      limit: opts.rateLimitPerMinute ?? 120,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      message: { error: { code: "rate_limited", message: "Too many requests, please slow down" } },
    }),
  );
  api.use("/vacancies", vacanciesRouter(db));
  api.use("/", metaRouter(db));
  app.use("/api/v1", api);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
