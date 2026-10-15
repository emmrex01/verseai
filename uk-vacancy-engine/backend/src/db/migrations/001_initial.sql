-- Milestone 1 schema: normalised vacancies, sources, employers, import history.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE departments (
  id   SMALLSERIAL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE
);

-- Where vacancies come from. `is_sample` sources hold fabricated test data
-- and every vacancy they produce is flagged as sample too.
CREATE TABLE sources (
  id               SERIAL PRIMARY KEY,
  key              TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  website_url      TEXT,
  attribution_text TEXT NOT NULL,
  is_sample        BOOLEAN NOT NULL DEFAULT FALSE,
  enabled          BOOLEAN NOT NULL DEFAULT TRUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE employers (
  id              SERIAL PRIMARY KEY,
  name            TEXT NOT NULL,
  normalized_name TEXT NOT NULL UNIQUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE vacancies (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id          INTEGER NOT NULL REFERENCES sources(id),
  external_id        TEXT NOT NULL,
  -- Hash of normalised title + employer + location; detects the same job from different sources.
  dedupe_hash        TEXT NOT NULL,
  -- Set when this row duplicates an earlier active vacancy from another source. Hidden from search.
  duplicate_of       UUID REFERENCES vacancies(id) ON DELETE SET NULL,
  -- Hash of the normalised content; lets re-imports skip unchanged rows.
  content_hash       TEXT NOT NULL,
  title              TEXT NOT NULL,
  description        TEXT NOT NULL,
  employer_id        INTEGER NOT NULL REFERENCES employers(id),
  department_id      SMALLINT NOT NULL REFERENCES departments(id),
  location_text      TEXT NOT NULL,
  city               TEXT,
  region             TEXT,
  salary_min         NUMERIC(12, 2),
  salary_max         NUMERIC(12, 2),
  salary_period      TEXT CHECK (salary_period IN ('year', 'day', 'hour')),
  -- Annualised GBP figures used for salary filtering and sorting.
  salary_annual_min  NUMERIC(12, 2),
  salary_annual_max  NUMERIC(12, 2),
  employment_type    TEXT CHECK (employment_type IN ('full_time', 'part_time', 'contract', 'temporary', 'apprenticeship')),
  work_arrangement   TEXT CHECK (work_arrangement IN ('on_site', 'hybrid', 'remote')),
  skills             TEXT[] NOT NULL DEFAULT '{}',
  skill_keys         TEXT[] NOT NULL DEFAULT '{}',
  apply_url          TEXT NOT NULL,
  source_url         TEXT,
  is_sample          BOOLEAN NOT NULL,
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired')),
  published_at       TIMESTAMPTZ NOT NULL,
  expires_at         TIMESTAMPTZ,
  first_seen_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  expired_at         TIMESTAMPTZ,
  search_vector      TSVECTOR,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source_id, external_id)
);

CREATE INDEX vacancies_search_idx       ON vacancies USING GIN (search_vector);
CREATE INDEX vacancies_skill_keys_idx   ON vacancies USING GIN (skill_keys);
CREATE INDEX vacancies_active_dept_idx  ON vacancies (department_id, published_at DESC) WHERE status = 'active' AND duplicate_of IS NULL;
CREATE INDEX vacancies_active_pub_idx   ON vacancies (published_at DESC) WHERE status = 'active' AND duplicate_of IS NULL;
CREATE INDEX vacancies_region_idx       ON vacancies (region) WHERE status = 'active';
CREATE INDEX vacancies_dedupe_idx       ON vacancies (dedupe_hash) WHERE status = 'active';
CREATE INDEX vacancies_expiry_idx       ON vacancies (expires_at) WHERE status = 'active';
CREATE INDEX vacancies_employer_idx     ON vacancies (employer_id);

-- Keep the full-text search vector in sync. Title weighs most, then employer and skills.
CREATE FUNCTION vacancies_search_vector_update() RETURNS trigger AS $$
DECLARE
  employer_name TEXT;
BEGIN
  SELECT name INTO employer_name FROM employers WHERE id = NEW.employer_id;
  NEW.search_vector :=
    setweight(to_tsvector('english', coalesce(NEW.title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(employer_name, '')), 'B') ||
    setweight(to_tsvector('english', array_to_string(NEW.skills, ' ')), 'B') ||
    setweight(to_tsvector('english', coalesce(NEW.location_text, '')), 'C') ||
    setweight(to_tsvector('english', coalesce(NEW.description, '')), 'D');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER vacancies_search_vector_trg
  BEFORE INSERT OR UPDATE OF title, description, skills, location_text, employer_id ON vacancies
  FOR EACH ROW EXECUTE FUNCTION vacancies_search_vector_update();

-- One row per provider synchronisation run.
CREATE TABLE import_runs (
  id              SERIAL PRIMARY KEY,
  source_id       INTEGER NOT NULL REFERENCES sources(id),
  status          TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'partial', 'failed')),
  started_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at     TIMESTAMPTZ,
  fetched_count   INTEGER NOT NULL DEFAULT 0,
  inserted_count  INTEGER NOT NULL DEFAULT 0,
  updated_count   INTEGER NOT NULL DEFAULT 0,
  unchanged_count INTEGER NOT NULL DEFAULT 0,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  error_count     INTEGER NOT NULL DEFAULT 0,
  api_calls       INTEGER NOT NULL DEFAULT 0,
  error_message   TEXT
);

CREATE INDEX import_runs_source_idx ON import_runs (source_id, started_at DESC);

-- Per-item failures inside a run (bad payloads, validation errors).
CREATE TABLE import_errors (
  id          SERIAL PRIMARY KEY,
  run_id      INTEGER NOT NULL REFERENCES import_runs(id) ON DELETE CASCADE,
  external_id TEXT,
  message     TEXT NOT NULL,
  payload     JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
