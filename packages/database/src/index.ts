import pg from "pg";
import { env } from "@rci/shared";

// BIGINT ids come back as strings by default; our ids fit safely in JS numbers.
pg.types.setTypeParser(20, (v) => Number(v));
// NUMERIC -> number (scores/confidence are small, bounded values)
pg.types.setTypeParser(1700, (v) => Number(v));

let pool: pg.Pool | undefined;
export function db(): pg.Pool {
  if (!pool) pool = new pg.Pool({ connectionString: env().DATABASE_URL, max: 10 });
  return pool;
}

export type Queryable = pg.Pool | pg.PoolClient;

export async function tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function closeDb() {
  await pool?.end();
  pool = undefined;
}
