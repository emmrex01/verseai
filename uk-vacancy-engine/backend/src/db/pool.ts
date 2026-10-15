import pg from "pg";

// Return NUMERIC columns as JS numbers (salary values fit comfortably in a double).
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
// Return COUNT(*) (int8) as numbers.
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

export type Db = pg.Pool;

export function createPool(connectionString: string): Db {
  return new pg.Pool({ connectionString, max: 10 });
}
