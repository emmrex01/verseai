# UK Vacancy Engine

A standalone UK job aggregation platform. It collects vacancies from authorised job APIs, normalises and
de-duplicates them in PostgreSQL, expires closed listings, and serves them through a REST API and a React
search interface. It is independent of Jobsage. Jobsage can integrate with it later through the REST API.

> **Milestone 1 status.** The application currently contains **fictional sample vacancies only**. Every
> sample is flagged `isSample: true` in the API, names a fictional employer ending in "(Sample)", links to
> `example.com`, and is labelled "Sample – not a real job" in the UI. No real vacancies, API responses or
> credentials are included.

## Architecture

```
uk-vacancy-engine/
├── backend/                     Node.js + TypeScript + Express API
│   ├── src/
│   │   ├── config.ts            Environment variables (validated with zod)
│   │   ├── server.ts            HTTP server entry point
│   │   ├── db/                  PostgreSQL pool, migration runner, SQL migrations
│   │   ├── domain/              Departments, UK regions, shared types
│   │   ├── providers/           Provider integration layer
│   │   │   ├── types.ts         VacancyProvider contract every source implements
│   │   │   └── sample/          Fictional sample-data provider (catalogue + generator)
│   │   ├── ingestion/           normalise → validate → de-duplicate → upsert → expire
│   │   ├── repositories/        SQL queries for search, detail, counts
│   │   ├── api/                 Express app, routes, validation, error handling
│   │   └── scripts/             migrate and seed CLIs
│   └── test/                    Unit + integration tests (run against a real PostgreSQL test DB)
├── frontend/                    React + TypeScript + Vite
│   ├── src/                     Search page, vacancy detail page, API client
│   └── test/                    Component tests (jsdom, mocked API)
├── docs/API.md                  REST API reference
├── docker-compose.yml           Local PostgreSQL 16
└── .devcontainer/               One-click GitHub Codespaces environment (Node 22 + PostgreSQL 16)
```

**Data flow.** A provider pages through its source (`fetchPage`) and maps each raw item to a
`NormalizedVacancy` (`normalize`). The ingestion pipeline validates it, strips HTML, annualises salaries,
computes a dedupe hash (title + employer + location) and a content hash, and upserts it. Each run is
recorded in `import_runs`; bad items go to `import_errors` without stopping the run. The sample provider
runs through exactly this pipeline, so the Adzuna provider (Milestone 2) only has to implement the
`VacancyProvider` interface.

**Duplicate prevention.**
- Same source, same listing: unique `(source_id, external_id)` means re-imports update rather than insert.
- Same job from another source (or reposted): matching `dedupe_hash` sets `duplicate_of`; duplicates are
  hidden from search. If the original expires, the duplicate is promoted.
- Unchanged listings are detected by `content_hash` and only get `last_seen_at` refreshed.

**Expiry.** A vacancy is expired when its closing date passes, when a *complete* sync of a full-snapshot
source no longer lists it, or when a real source has not listed it for 14 days. A sync cut short by the
page limit never expires anything.

**No AI costs.** Search uses PostgreSQL full-text search (`tsvector` + GIN index). Classification and
matching will be rule-based. Nothing calls a paid AI API.

## Database schema (Milestone 1)

| Table | Purpose |
| --- | --- |
| `departments` | The 10 departments (synced from `src/domain/departments.ts`) |
| `sources` | Job sources, attribution text, `is_sample` flag, enabled flag |
| `employers` | Employers, unique by normalised name |
| `vacancies` | Normalised vacancies: salary (raw + annualised), type, arrangement, skills, region, status, dates, search vector |
| `import_runs` | One row per sync: counts, API calls, status, error message |
| `import_errors` | Per-item failures with the raw payload |
| `schema_migrations` | Applied migration files |

Full DDL: `backend/src/db/migrations/001_initial.sql`.

## Running it

You need **Node.js 20+** and **PostgreSQL 14+** (16 recommended). Choose one option.

### Option A: GitHub Codespaces (easiest from a browser, nothing to install)

1. Open the repository on GitHub, switch to the branch that contains this folder, then choose
   **Code → Codespaces → Create codespace**. The `.devcontainer` config starts Node 22 and PostgreSQL 16
   and runs `npm install`.
   *The devcontainer expects this project at the repository root. If it is still inside another
   repository, move it into its own repository first (see "Moving to its own repository" below).*
2. In the Codespace terminal:
   ```bash
   npm run db:migrate
   npm run db:seed                 # 300 sample vacancies (30 per department)
   npm run dev:backend             # terminal 1: API on port 4000
   npm run dev:frontend            # terminal 2: UI on port 5173
   ```
3. Open the forwarded port 5173.

The Codespaces setup has not been tested yet. The same commands were run in a Linux container with Node 22 and PostgreSQL 16.

### Option B: your own computer with Docker

```bash
cd uk-vacancy-engine
docker compose up -d                 # PostgreSQL on localhost:5432 (creates vacancy_engine and vacancy_engine_test)
cp .env.example backend/.env
npm install
npm run db:migrate
npm run db:seed
npm run dev:backend                  # http://localhost:4000
npm run dev:frontend                 # http://localhost:5173 (in a second terminal)
```

### Option C: your own computer with PostgreSQL already installed

Create two databases (`vacancy_engine` and `vacancy_engine_test`). Copy `.env.example` to `backend/.env`,
edit the connection strings, then follow Option B from `npm install`.

### Seeding options

```bash
npm run db:seed                                  # 30 per department = 300 vacancies
npm run db:seed -- --per-department 200          # 2,000 vacancies (scale testing)
npm run db:seed -- --seed 7                      # a different deterministic data set
```

The sample source is a full snapshot. Re-seeding with a smaller number expires the extra sample rows.
Re-seeding on the same day with the same options reports every row as `unchanged`.

## Tests and checks

The backend tests run against a real PostgreSQL database named by `TEST_DATABASE_URL`. **That database is
wiped on every run**, so it must not be the same as `DATABASE_URL`. The tests refuse to run if the two match.

```bash
npm test               # backend (unit + API integration) and frontend component tests
npm run typecheck      # TypeScript, both packages
npm run build          # production builds (backend → backend/dist, frontend → frontend/dist)
```

Coverage:
- **Normalisation:** salary annualisation, employer and skill normalisation, HTML stripping, dedupe hashing, validation (rejects `javascript:` links, inverted salaries, unknown departments)
- **Sample data:** all 10 departments, labelling, determinism, uniqueness, 2,000-row generation
- **Ingestion:** insert, idempotent re-import, updates, cross-source duplicates, duplicate promotion, snapshot expiry, truncated runs, closing-date expiry and reactivation, staleness, per-item errors, provider failure
- **API:** keyword, title, employer and skill search, all filters, sample include/exclude, pagination, attribution, 400 validation, 404s, LIKE-wildcard escaping, security headers, rate limiting
- **UI:** result rendering with sample labels, filters sent to the API, URL-driven state, error state, detail page attribution and apply link, HTML not rendered, closed vacancies, not-found

## Security controls in place

- Parameterised SQL everywhere. User text in `ILIKE` is wildcard-escaped.
- Strict zod validation of every query parameter. Unknown parameters are rejected.
- `helmet` security headers, CORS allow-list (`CORS_ORIGINS`), GET-only CORS, per-IP rate limit (120/min).
- Errors return a consistent JSON shape without stack traces.
- Provider descriptions are stored as plain text and rendered as text, never as HTML. Apply URLs must be http(s).
- External links open with `rel="noopener noreferrer nofollow"`.
- No credentials in the repository. `.env` is git-ignored.

## Deploying (outline, not yet tried)

Any Node host with managed PostgreSQL works (for example Render, Railway, Fly.io, or Azure App Service with
Azure Database for PostgreSQL). Build with `npm run build`. Run `npm run db:migrate` on deploy. Start the API
with `npm start -w backend`. Serve `frontend/dist` as static files, either with `VITE_API_BASE_URL` set to the
API's URL at build time or behind the same domain with `/api` routed to the backend. Full, tested deployment
instructions are planned for Milestone 6.

## Moving to its own repository

This folder was committed inside another repository's working branch only to keep it safe. It does not
depend on anything outside this folder. To give it its own history:

```bash
git subtree split --prefix=uk-vacancy-engine -b uk-vacancy-engine-only
git push git@github.com:<you>/uk-vacancy-engine.git uk-vacancy-engine-only:main
```

## Known limitations (Milestone 1)

- Only sample data. No real provider is connected yet.
- No admin dashboard, user accounts, saved jobs, applications or matching yet.
- Location filtering uses UK region plus a free-text town match. There is no radius or postcode search.
- Cross-source de-duplication is exact after normalisation. Re-titled duplicates ("Sr." vs "Senior") are not caught.
- Search uses English stemming. Short or unusual terms may need the title, employer or skills fields.
- The in-memory rate limiter is per process. Use a shared store if several API instances run.
- No ESLint config yet. Checks are TypeScript and tests.

## Roadmap

| Milestone | Scope |
| --- | --- |
| **1 (this)** | Structure, schema, sample data, ingestion pipeline, search API, search UI, tests |
| **2** | Adzuna provider (credentials via env, category→department mapping, quota-aware paging, retries/backoff, attribution), sync CLI, recorded-fixture tests |
| 3 | Scheduler (cron worker with per-source quotas and locking), admin dashboard (live counts, source health, import history, errors), admin auth |
| 4 | User accounts, profiles, explainable rule-based match percentages |
| 5 | Saved jobs, application tracking, OpenAPI spec, API keys for Jobsage |
| 6 | Hardening, end-to-end tests, CI, tested deployment guide |
