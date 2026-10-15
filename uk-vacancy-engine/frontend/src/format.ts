import type { Vacancy } from "./api/types";

const gbp = (n: number, period: string) =>
  new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
    maximumFractionDigits: period === "hour" ? 2 : 0,
    minimumFractionDigits: period === "hour" ? 2 : 0,
  }).format(n);

const PERIOD_LABEL: Record<string, string> = { year: "per year", day: "per day", hour: "per hour" };

export function formatSalary(salary: Vacancy["salary"]): string {
  if (!salary || (salary.min === null && salary.max === null)) return "Salary not specified";
  const { min, max, period } = salary;
  const range =
    min !== null && max !== null && min !== max
      ? `${gbp(min, period)} – ${gbp(max, period)}`
      : gbp((min ?? max)!, period);
  return `${range} ${PERIOD_LABEL[period] ?? ""}`.trim();
}

export const LABELS: Record<string, string> = {
  full_time: "Full-time",
  part_time: "Part-time",
  contract: "Contract",
  temporary: "Temporary",
  apprenticeship: "Apprenticeship",
  on_site: "On-site",
  hybrid: "Hybrid",
  remote: "Remote",
};

export const label = (value: string | null) => (value ? (LABELS[value] ?? value) : "");

/** "Today", "Yesterday", "3 days ago", or a date for older posts. */
export function formatPosted(iso: string, now: Date = new Date()): string {
  const days = Math.floor((now.getTime() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return "Posted today";
  if (days === 1) return "Posted yesterday";
  if (days < 30) return `Posted ${days} days ago`;
  return `Posted ${new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
}

/** "Leeds, Yorkshire and the Humber"; avoids "London, London". */
export function formatLocation(location: Vacancy["location"]): string {
  const region = location.region?.name;
  return region && !location.text.toLowerCase().includes(region.toLowerCase()) ? `${location.text}, ${region}` : location.text;
}
