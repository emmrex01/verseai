/** UK ITL1 regions / nations used for location filtering. */
export const UK_REGIONS = [
  { slug: "london", name: "London" },
  { slug: "south-east", name: "South East" },
  { slug: "south-west", name: "South West" },
  { slug: "east-of-england", name: "East of England" },
  { slug: "west-midlands", name: "West Midlands" },
  { slug: "east-midlands", name: "East Midlands" },
  { slug: "yorkshire-humber", name: "Yorkshire and the Humber" },
  { slug: "north-west", name: "North West" },
  { slug: "north-east", name: "North East" },
  { slug: "wales", name: "Wales" },
  { slug: "scotland", name: "Scotland" },
  { slug: "northern-ireland", name: "Northern Ireland" },
] as const;

export type RegionSlug = (typeof UK_REGIONS)[number]["slug"];
export const REGION_SLUGS = UK_REGIONS.map((r) => r.slug) as [RegionSlug, ...RegionSlug[]];
