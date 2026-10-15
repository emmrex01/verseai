import { Router } from "express";
import type { Db } from "../../db/pool.js";
import { UK_REGIONS } from "../../domain/regions.js";
import { EMPLOYMENT_TYPES, WORK_ARRANGEMENTS } from "../../domain/types.js";
import { getStats, listDepartmentsWithCounts } from "../../repositories/vacancyRepository.js";

export function metaRouter(db: Db): Router {
  const router = Router();

  router.get("/departments", async (_req, res) => {
    res.json({ data: await listDepartmentsWithCounts(db) });
  });

  /** Static filter options so clients don't hard-code them. */
  router.get("/filters", (_req, res) => {
    res.json({
      data: {
        regions: UK_REGIONS,
        employmentTypes: EMPLOYMENT_TYPES,
        workArrangements: WORK_ARRANGEMENTS,
        postedWithinDays: [1, 3, 7, 14, 30],
      },
    });
  });

  router.get("/stats", async (_req, res) => {
    res.json({ data: await getStats(db) });
  });

  return router;
}
