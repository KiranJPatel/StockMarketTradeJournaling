import { Pool } from "pg";

/**
 * apps/workflows talks to Postgres via `pg` directly rather than a
 * generated Prisma Client. Two reasons, not one:
 *
 * 1. apps/core and apps/workflows are independently deployable
 *    (architecture doc §22) — a generated Prisma Client living inside
 *    apps/core's build output isn't something apps/workflows should
 *    depend on across a deployment boundary, and generating a SECOND
 *    Prisma Client from the same schema for this app would mean two
 *    clients that can silently drift out of sync with each other and
 *    with the DB, plus it hits the exact same "prisma generate needs
 *    binaries.prisma.sh" constraint documented in apps/core's README for
 *    no real benefit here.
 * 2. The activity tier's query surface is small and fixed (read a broker
 *    connection, write a sync run, upsert trades, resolve an
 *    adjustment) — exactly the case where a thin typed query layer over
 *    `pg` is less machinery than an ORM, not more.
 *
 * If this query surface grows substantially, revisit — that's a
 * legitimate point to introduce a shared `packages/database` package
 * both apps generate against, rather than manually maintaining SQL here.
 */

let pool: Pool | null = null;

export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  await pool?.end();
  pool = null;
}
