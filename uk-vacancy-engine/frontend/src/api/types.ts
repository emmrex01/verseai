export interface Vacancy {
  id: string;
  title: string;
  employer: { name: string };
  department: { slug: string; name: string };
  location: { text: string; city: string | null; region: { slug: string; name: string } | null };
  salary: {
    min: number | null;
    max: number | null;
    period: "year" | "day" | "hour";
    currency: "GBP";
    annualMin: number | null;
    annualMax: number | null;
  } | null;
  employmentType: string | null;
  workArrangement: string | null;
  skills: string[];
  isSample: boolean;
  status: string;
  publishedAt: string;
  expiresAt: string | null;
  source: { key: string; name: string; attribution: string; websiteUrl: string | null };
  applyUrl: string;
  sourceUrl: string | null;
  snippet?: string;
  description?: string;
}

export interface SearchResponse {
  data: Vacancy[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}

export interface Department {
  slug: string;
  name: string;
  activeCount: number;
}

export interface FilterOptions {
  regions: { slug: string; name: string }[];
  employmentTypes: string[];
  workArrangements: string[];
  postedWithinDays: number[];
}
