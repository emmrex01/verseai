import { Router } from "express";
import type { Db } from "../../db/pool.js";
import { getVacancy, searchVacancies } from "../../repositories/vacancyRepository.js";
import { HttpError } from "../errors.js";
import { searchQuerySchema, uuidSchema } from "../validation.js";

export function vacanciesRouter(db: Db): Router {
  const router = Router();

  router.get("/", async (req, res) => {
    const f = searchQuerySchema.parse(req.query);
    const result = await searchVacancies(db, {
      q: f.q,
      title: f.title,
      employer: f.employer,
      location: f.location,
      skills: f.skills,
      departments: f.department,
      regions: f.region,
      employmentTypes: f.employmentType,
      workArrangements: f.workArrangement,
      salaryMin: f.salaryMin,
      salaryMax: f.salaryMax,
      postedWithinDays: f.postedWithinDays,
      sample: f.sample,
      sort: f.sort,
      page: f.page,
      pageSize: f.pageSize,
    });
    res.json(result);
  });

  router.get("/:id", async (req, res) => {
    const id = uuidSchema.safeParse(req.params.id);
    if (!id.success) throw new HttpError(404, "not_found", "Vacancy not found");
    const vacancy = await getVacancy(db, id.data);
    if (!vacancy) throw new HttpError(404, "not_found", "Vacancy not found");
    res.json({ data: vacancy });
  });

  return router;
}
