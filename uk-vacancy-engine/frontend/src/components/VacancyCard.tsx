import { Link } from "react-router-dom";
import type { Vacancy } from "../api/types";
import { formatLocation, formatPosted, formatSalary, label } from "../format";
import { SampleBadge } from "./SampleBadge";

export function VacancyCard({ vacancy: v }: { vacancy: Vacancy }) {
  return (
    <article className="card" aria-labelledby={`title-${v.id}`}>
      <div className="card-head">
        <h2 id={`title-${v.id}`}>
          <Link to={`/jobs/${v.id}`}>{v.title}</Link>
        </h2>
        {v.isSample && <SampleBadge />}
      </div>
      <p className="employer">
        {v.employer.name} · {formatLocation(v.location)}
      </p>
      <p className="meta">
        <span>{formatSalary(v.salary)}</span>
        {v.employmentType && <span>{label(v.employmentType)}</span>}
        {v.workArrangement && <span>{label(v.workArrangement)}</span>}
        <span>{v.department.name}</span>
      </p>
      {v.snippet && <p className="snippet">{v.snippet}</p>}
      {v.skills.length > 0 && (
        <ul className="skills" aria-label="Skills">
          {v.skills.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      )}
      <p className="card-foot">
        {formatPosted(v.publishedAt)} · Source: {v.source.name}
      </p>
    </article>
  );
}
