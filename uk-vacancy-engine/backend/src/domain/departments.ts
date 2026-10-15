/** The 10 departments every vacancy is classified into. Slugs are stable API identifiers. */
export const DEPARTMENTS = [
  { slug: "technology-it", name: "Technology and IT" },
  { slug: "healthcare", name: "Healthcare" },
  { slug: "education", name: "Education" },
  { slug: "finance-accounting", name: "Finance and Accounting" },
  { slug: "engineering-manufacturing", name: "Engineering and Manufacturing" },
  { slug: "business-administration", name: "Business and Administration" },
  { slug: "sales-marketing", name: "Sales and Marketing" },
  { slug: "logistics-transport", name: "Logistics and Transport" },
  { slug: "construction-trades", name: "Construction and Trades" },
  { slug: "hospitality-retail", name: "Hospitality and Retail" },
] as const;

export type DepartmentSlug = (typeof DEPARTMENTS)[number]["slug"];
export const DEPARTMENT_SLUGS = DEPARTMENTS.map((d) => d.slug) as [DepartmentSlug, ...DepartmentSlug[]];
