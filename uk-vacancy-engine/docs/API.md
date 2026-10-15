# REST API reference (v1)

Base path: `/api/v1`. All responses are JSON. Public endpoints are read-only and need no authentication
in Milestone 1. API keys for Jobsage arrive in Milestone 5. Limit: 120 requests per minute per IP. Rate-limit headers follow the IETF draft-8 `RateLimit` format.

Errors always have this shape:

```json
{ "error": { "code": "invalid_request", "message": "Invalid query parameters", "details": [{ "path": "department.0", "message": "..." }] } }
```

| Status | `code` | When |
| --- | --- | --- |
| 400 | `invalid_request` | A query parameter is invalid or unknown |
| 404 | `not_found` | Unknown route or vacancy |
| 429 | `rate_limited` | Too many requests |
| 500 | `internal_error` | Unexpected failure (details are logged server-side only) |

## `GET /api/v1/vacancies`

Searches active, non-duplicate, unexpired vacancies.

| Parameter | Type | Description |
| --- | --- | --- |
| `q` | string ≤200 | Full-text keywords over title (highest weight), employer, skills, location and description. Supports `"quoted phrases"`, `or` and `-exclusion`. |
| `title` | string | Case-insensitive substring of the job title |
| `employer` | string | Case-insensitive substring of the employer name |
| `skills` | list | Vacancy must list **all** of these skills (case-insensitive), e.g. `skills=react,sql` |
| `location` | string | Case-insensitive substring of the location text (town or city) |
| `department` | list | Department slugs (see below). Any match. |
| `region` | list | UK region slugs (see `/filters`). Any match. |
| `employmentType` | list | `full_time`, `part_time`, `contract`, `temporary`, `apprenticeship` |
| `workArrangement` | list | `on_site`, `hybrid`, `remote` |
| `salaryMin` | integer | Annual GBP. The top of the vacancy's range must reach this. |
| `salaryMax` | integer | Annual GBP. The bottom of the vacancy's range must not exceed this. |
| `postedWithinDays` | 1–365 | Published within the last N days |
| `sample` | `include` (default), `exclude`, `only` | Controls fictional sample vacancies |
| `sort` | `relevance`, `newest`, `salary` | Default: `relevance` when `q` is set, otherwise `newest` |
| `page` | 1–1000 | Default 1 |
| `pageSize` | 1–50 | Default 20 |

Lists accept comma-separated values (`region=london,wales`) or repeated parameters.

Hourly and daily rates are annualised for salary filtering: hourly × 37.5 × 52, daily × 230.

**Department slugs:** `technology-it`, `healthcare`, `education`, `finance-accounting`,
`engineering-manufacturing`, `business-administration`, `sales-marketing`, `logistics-transport`,
`construction-trades`, `hospitality-retail`.

Response:

```json
{
  "data": [
    {
      "id": "c8875888-8d8d-4d17-bf82-c93cb3c14a05",
      "title": "Senior Software Engineer",
      "employer": { "name": "Brightbyte Software (Sample)" },
      "department": { "slug": "technology-it", "name": "Technology and IT" },
      "location": { "text": "London", "city": "London", "region": { "slug": "london", "name": "London" } },
      "salary": { "min": 61500, "max": 83500, "period": "year", "currency": "GBP", "annualMin": 61500, "annualMax": 83500 },
      "employmentType": "full_time",
      "workArrangement": "remote",
      "skills": ["TypeScript", "Node.js", "PostgreSQL", "AWS"],
      "isSample": true,
      "status": "active",
      "publishedAt": "2026-10-06T00:00:00.000Z",
      "expiresAt": "2026-11-03T00:00:00.000Z",
      "source": { "key": "sample", "name": "Sample data (fictional)", "attribution": "Fictional sample vacancy for testing. Not a real job.", "websiteUrl": null },
      "applyUrl": "https://example.com/sample-vacancies/sample-technology-it-0001",
      "sourceUrl": null,
      "snippet": "Brightbyte Software (Sample) is looking for a Senior Software Engineer to join its team in London."
    }
  ],
  "pagination": { "page": 1, "pageSize": 20, "total": 3, "totalPages": 1 }
}
```

(Example output from the fictional sample data set.)

## `GET /api/v1/vacancies/:id`

Returns `{ "data": Vacancy }` with the full `description` (plain text, paragraphs separated by blank lines),
`lastSeenAt` and `duplicateOf` in place of `snippet`. Expired vacancies are still returned (`status: "expired"`)
so old links keep working. Clients should hide the apply link for them.

## `GET /api/v1/departments`

`{ "data": [{ "slug": "healthcare", "name": "Healthcare", "activeCount": 200 }, ...] }`. Always returns all 10 departments.

## `GET /api/v1/filters`

Static filter options: `regions` (slug and name), `employmentTypes`, `workArrangements`, `postedWithinDays`.

## `GET /api/v1/stats`

`activeVacancies`, `activeSampleVacancies`, `activeRealVacancies`, `expiredVacancies`, `duplicateVacancies`, `totalStored`.

## `GET /health`

`{ "status": "ok" }` when the API can reach the database.
