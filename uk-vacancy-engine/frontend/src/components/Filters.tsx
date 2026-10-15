import { useEffect, useState, type FormEvent } from "react";
import type { Department, FilterOptions } from "../api/types";
import { label } from "../format";

interface Props {
  params: URLSearchParams;
  departments: Department[];
  options: FilterOptions | null;
  onChange: (next: URLSearchParams) => void;
}

const TEXT_FIELDS = [
  { key: "title", label: "Job title", placeholder: "e.g. Nurse" },
  { key: "employer", label: "Employer", placeholder: "e.g. NHS" },
  { key: "skills", label: "Skills (comma separated)", placeholder: "e.g. React, SQL" },
  { key: "location", label: "Town or city", placeholder: "e.g. Leeds" },
] as const;

/** Search form. Text inputs apply on submit; dropdowns apply immediately. */
export function Filters({ params, departments, options, onChange }: Props) {
  const [text, setText] = useState<Record<string, string>>({});

  useEffect(() => {
    setText(Object.fromEntries(["q", ...TEXT_FIELDS.map((f) => f.key)].map((k) => [k, params.get(k) ?? ""])));
  }, [params]);

  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v.trim()) next.set(k, v.trim());
      else next.delete(k);
    }
    next.delete("page");
    onChange(next);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    update(text);
  };

  const select = (key: string, labelText: string, choices: { value: string; label: string }[], anyLabel = "Any") => (
    <label className="field">
      <span>{labelText}</span>
      <select value={params.get(key) ?? ""} onChange={(e) => update({ [key]: e.target.value })}>
        <option value="">{anyLabel}</option>
        {choices.map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <form className="filters" onSubmit={submit} role="search" aria-label="Search vacancies">
      <label className="field field-wide">
        <span>Keywords</span>
        <input
          type="search"
          value={text.q ?? ""}
          onChange={(e) => setText({ ...text, q: e.target.value })}
          placeholder="Job title, employer, skill or keyword"
        />
      </label>
      {TEXT_FIELDS.map((f) => (
        <label className="field" key={f.key}>
          <span>{f.label}</span>
          <input
            value={text[f.key] ?? ""}
            onChange={(e) => setText({ ...text, [f.key]: e.target.value })}
            placeholder={f.placeholder}
          />
        </label>
      ))}
      <button type="submit" className="primary">
        Search
      </button>

      {select(
        "department",
        "Department",
        departments.map((d) => ({ value: d.slug, label: `${d.name} (${d.activeCount})` })),
        "All departments",
      )}
      {select("region", "UK region", (options?.regions ?? []).map((r) => ({ value: r.slug, label: r.name })), "Anywhere in the UK")}
      {select(
        "salaryMin",
        "Minimum salary (annual)",
        [20000, 30000, 40000, 50000, 60000, 80000, 100000].map((n) => ({ value: String(n), label: `£${n.toLocaleString("en-GB")}+` })),
      )}
      {select("employmentType", "Employment type", (options?.employmentTypes ?? []).map((t) => ({ value: t, label: label(t) })))}
      {select("workArrangement", "Work arrangement", (options?.workArrangements ?? []).map((t) => ({ value: t, label: label(t) })))}
      {select(
        "postedWithinDays",
        "Date posted",
        (options?.postedWithinDays ?? []).map((d) => ({ value: String(d), label: d === 1 ? "Last 24 hours" : `Last ${d} days` })),
        "Any time",
      )}
      {select(
        "sample",
        "Sample data",
        [
          { value: "exclude", label: "Hide sample vacancies" },
          { value: "only", label: "Only sample vacancies" },
        ],
        "Show sample vacancies",
      )}
      {select(
        "sort",
        "Sort by",
        [
          { value: "relevance", label: "Relevance" },
          { value: "newest", label: "Newest" },
          { value: "salary", label: "Highest salary" },
        ],
        "Default",
      )}
      <button type="button" className="link" onClick={() => onChange(new URLSearchParams())}>
        Clear all filters
      </button>
    </form>
  );
}
