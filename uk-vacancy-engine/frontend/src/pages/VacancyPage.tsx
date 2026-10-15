import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, ApiError } from "../api/client";
import type { Vacancy } from "../api/types";
import { SampleBadge } from "../components/SampleBadge";
import { formatLocation, formatPosted, formatSalary, label } from "../format";

export function VacancyPage() {
  const { id = "" } = useParams();
  const [vacancy, setVacancy] = useState<Vacancy | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    setVacancy(null);
    setError(null);
    api
      .vacancy(id, ctrl.signal)
      .then(setVacancy)
      .catch((e: Error) => {
        if (e.name === "AbortError") return;
        setError(e instanceof ApiError && e.status === 404 ? "This vacancy could not be found." : e.message);
      });
    return () => ctrl.abort();
  }, [id]);

  if (error) {
    return (
      <div className="detail">
        <p role="alert" className="error">{error}</p>
        <Link to="/">Back to search</Link>
      </div>
    );
  }
  if (!vacancy) return <p>Loading vacancy…</p>;
  const v = vacancy;
  const closed = v.status !== "active" || (v.expiresAt !== null && new Date(v.expiresAt) <= new Date());

  return (
    <article className="detail">
      <Link to="/">← Back to search</Link>
      {v.isSample && (
        <p className="notice notice-strong" role="note">
          This is a <strong>fictional sample vacancy</strong> for testing. It is not a real job and the employer does not exist.
        </p>
      )}
      <header>
        <h1>{v.title}</h1>
        {v.isSample && <SampleBadge />}
        <p className="employer">
          {v.employer.name} · {formatLocation(v.location)}
        </p>
      </header>
      <dl className="facts">
        <dt>Salary</dt>
        <dd>{formatSalary(v.salary)}</dd>
        <dt>Department</dt>
        <dd>{v.department.name}</dd>
        {v.employmentType && (
          <>
            <dt>Employment type</dt>
            <dd>{label(v.employmentType)}</dd>
          </>
        )}
        {v.workArrangement && (
          <>
            <dt>Work arrangement</dt>
            <dd>{label(v.workArrangement)}</dd>
          </>
        )}
        <dt>Posted</dt>
        <dd>{formatPosted(v.publishedAt).replace(/^Posted /, "")}</dd>
        {v.expiresAt && (
          <>
            <dt>Closing date</dt>
            <dd>{new Date(v.expiresAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}</dd>
          </>
        )}
      </dl>
      {v.skills.length > 0 && (
        <ul className="skills" aria-label="Skills">
          {v.skills.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      )}
      {/* Descriptions are rendered as plain text, never as HTML. */}
      <div className="description">
        {(v.description ?? "").split(/\n\n+/).map((para, i) => (
          <p key={i}>{para}</p>
        ))}
      </div>
      <section className="apply">
        {closed ? (
          <p>This vacancy has closed.</p>
        ) : (
          <a className="primary button" href={v.applyUrl} target="_blank" rel="noopener noreferrer nofollow">
            {v.isSample ? "Open sample application link" : "Apply on source website"}
          </a>
        )}
        <p className="attribution">
          Source: {v.source.websiteUrl ? <a href={v.source.websiteUrl} target="_blank" rel="noopener noreferrer">{v.source.name}</a> : v.source.name}
          {" · "}
          {v.source.attribution}
          {v.sourceUrl && (
            <>
              {" · "}
              <a href={v.sourceUrl} target="_blank" rel="noopener noreferrer nofollow">View original listing</a>
            </>
          )}
        </p>
      </section>
    </article>
  );
}
