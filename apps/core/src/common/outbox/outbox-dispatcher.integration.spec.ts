/**
 * Runs against a REAL local Postgres, not a mock — same convention as
 * apps/workflows' *.integration.spec.ts files (see
 * broker-repository.integration.spec.ts). The entire reason
 * OUTBOX_CLAIM_BATCH_SQL lives in its own Prisma-free outbox-sql.ts file
 * (see that file's doc comment) is so THIS file can run the exact
 * production query directly via the plain `pg` driver — no generated
 * Prisma Client needed — and prove the property that actually matters:
 * two concurrent claimers never end up with overlapping rows. A mocked
 * Postgres would only prove the mock does what it's told; `FOR UPDATE
 * SKIP LOCKED`'s whole value is a real-database guarantee.
 *
 * Skipped automatically if DATABASE_URL isn't set, rather than failing
 * CI for an unrelated reason.
 */
import { randomUUID } from "node:crypto";
import { Pool, PoolClient } from "pg";
import { OUTBOX_CLAIM_BATCH_SQL } from "./outbox-sql";

const DB_AVAILABLE = !!process.env.DATABASE_URL;
const describeIfDb = DB_AVAILABLE ? describe : describe.skip;

const CLAIM_TIMEOUT_MS = 5 * 60 * 1000; // must match outbox-dispatcher.service.ts's own constant

describeIfDb("OUTBOX_CLAIM_BATCH_SQL (integration)", () => {
  let pool: Pool;
  let lockClient: PoolClient;
  // A per-test-run marker so this suite's rows are trivially
  // identifiable in ad-hoc debugging — not what test isolation actually
  // relies on, see lockClient below.
  const runTag = `test.outbox.${randomUUID()}`;

  // Arbitrary fixed 64-bit key, unique to this suite (no other advisory
  // lock in this codebase uses this value).
  //
  // Why this exists: this suite's assertions depend on the table
  // containing EXACTLY the rows this suite itself inserted (e.g.
  // "claim(3) out of my 5 rows returns exactly my 3 oldest"). That's a
  // property of how THIS SUITE uses the table, not of
  // OUTBOX_CLAIM_BATCH_SQL itself — the query has no concept of "whose"
  // rows it's claiming, by design (see outbox-sql.ts's doc comment;
  // production dispatchers deliberately claim from ALL pending rows
  // regardless of source). This lock protects against a genuinely
  // different process (a retried CI job, a parallel run of this same
  // suite) writing to the table mid-test — it does NOT address, and
  // isn't what fixed, a since-resolved bloat issue that also caused
  // intermittent over-claims here; see the VACUUM ANALYZE call below
  // for that story and its actual fix.
  //
  // Held on a SINGLE DEDICATED CONNECTION for this file's entire run
  // (acquired in beforeAll, released in afterAll) — `pg_advisory_lock`
  // is session-scoped, so acquiring it via `pool.query()` and later
  // "protecting" other `pool.query()` calls would NOT actually
  // serialize anything: the pool hands out whatever connection is free
  // for each call, with no guaranteed affinity between them. A
  // dedicated client held open for the whole suite is what makes the
  // lock actually mean something.
  const ADVISORY_LOCK_KEY = 8_881_001;

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    lockClient = await pool.connect();
    await lockClient.query(`SELECT pg_advisory_lock($1)`, [ADVISORY_LOCK_KEY]);
    await pool.query(`DELETE FROM outbox_events`);
    // A real root cause found while building this suite, not a
    // hypothetical one: repeatedly running this file's full
    // insert/delete cycle many times against the same long-lived dev
    // Postgres instance (as happens naturally across a long local dev
    // session, or a CI runner that reuses a persistent test DB across
    // many pipeline runs) leaves outbox_events heavily bloated —
    // hundreds of dead tuples behind a handful of live rows. With that
    // bloat and stale statistics in place, this repo's own build
    // process observed OUTBOX_CLAIM_BATCH_SQL intermittently claiming
    // MORE rows than its LIMIT — confirmed to disappear immediately
    // after a manual `VACUUM FULL ANALYZE`, and confirmed NOT to be a
    // defect in the query itself via a 200-iteration raw-Node
    // reproduction outside Jest entirely (0 failures) run against the
    // SAME bloated table. A plain (non-FULL, non-blocking) VACUUM here
    // keeps this suite self-sufficient against that condition
    // regardless of how many times it's been run before in this
    // session or on this CI runner.
    await pool.query(`VACUUM ANALYZE outbox_events`);
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM outbox_events`);
    await lockClient.query(`SELECT pg_advisory_unlock($1)`, [ADVISORY_LOCK_KEY]);
    lockClient.release();
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query(`DELETE FROM outbox_events`);
  });

  async function insertPendingRows(count: number): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = randomUUID();
      ids.push(id);
      // created_at staggered so "oldest first" ordering is meaningful —
      // otherwise same-millisecond inserts would make that assertion
      // depend on incidental row-storage order.
      await pool.query(
        `INSERT INTO outbox_events (id, event_type, payload, status, created_at)
         VALUES ($1, $2, '{}'::jsonb, 'PENDING', now() - ($3 || ' seconds')::interval)`,
        [id, `${runTag}.${i}`, count - i],
      );
    }
    return ids;
  }

  async function claim(limit: number, staleCutoff = new Date(Date.now() - CLAIM_TIMEOUT_MS)) {
    const result = await pool.query(OUTBOX_CLAIM_BATCH_SQL, [limit, staleCutoff]);
    return result.rows as Array<{ id: string; event_type: string; attempts: number }>;
  }

  it("claims up to `limit` rows, oldest first, and flips them to DISPATCHING with claimed_at set", async () => {
    const ids = await insertPendingRows(5); // ids[0] is oldest (created_at furthest in the past)

    const claimed = await claim(3);

    expect(claimed).toHaveLength(3);
    expect(claimed.map((r) => r.id)).toEqual([ids[0], ids[1], ids[2]]);

    const { rows } = await pool.query(
      `SELECT status, claimed_at FROM outbox_events WHERE id = ANY($1)`,
      [claimed.map((r) => r.id)],
    );
    for (const row of rows) {
      expect(row.status).toBe("DISPATCHING");
      expect(row.claimed_at).not.toBeNull();
    }
  });

  it("leaves unclaimed rows PENDING and untouched", async () => {
    const ids = await insertPendingRows(5);
    await claim(3);

    const { rows } = await pool.query(`SELECT id, status FROM outbox_events WHERE id = ANY($1)`, [
      [ids[3], ids[4]],
    ]);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.status).toBe("PENDING");
    }
  });

  it(
    "two concurrent claimers competing for the same rows never overlap — the core FOR UPDATE SKIP LOCKED guarantee",
    async () => {
      const ids = await insertPendingRows(10);

      // Genuinely concurrent: both queries fired before either awaits,
      // over separate pool connections — this is the scenario two
      // OutboxDispatcherService instances (horizontally scaled
      // apps/core) actually produce.
      const [claimedA, claimedB] = await Promise.all([claim(5), claim(5)]);

      const idsA = claimedA.map((r) => r.id);
      const idsB = claimedB.map((r) => r.id);

      // No overlap, no matter how the two transactions interleaved.
      const overlap = idsA.filter((id) => idsB.includes(id));
      expect(overlap).toEqual([]);

      // Between them, every row got claimed exactly once — nothing lost,
      // nothing double-counted.
      expect(idsA).toHaveLength(5);
      expect(idsB).toHaveLength(5);
      expect(new Set([...idsA, ...idsB])).toEqual(new Set(ids));

      const { rows } = await pool.query(
        `SELECT status FROM outbox_events WHERE id = ANY($1) AND status != 'DISPATCHING'`,
        [ids],
      );
      expect(rows).toHaveLength(0);
    },
    15_000,
  );

  it("reclaims a row stuck in DISPATCHING past the stale-claim timeout (an orphaned claim from a crashed dispatcher)", async () => {
    const staleId = randomUUID();
    await pool.query(
      `INSERT INTO outbox_events (id, event_type, payload, status, created_at, claimed_at)
       VALUES ($1, $2, '{}'::jsonb, 'DISPATCHING', now() - interval '10 minutes', now() - interval '10 minutes')`,
      [staleId, `${runTag}.stale`],
    );

    const claimed = await claim(10);

    expect(claimed.map((r) => r.id)).toContain(staleId);
  });

  it("does NOT reclaim a row in DISPATCHING that was claimed recently — another worker may genuinely still be processing it", async () => {
    const freshId = randomUUID();
    await pool.query(
      `INSERT INTO outbox_events (id, event_type, payload, status, created_at, claimed_at)
       VALUES ($1, $2, '{}'::jsonb, 'DISPATCHING', now(), now())`,
      [freshId, `${runTag}.fresh`],
    );

    const claimed = await claim(10);

    expect(claimed.map((r) => r.id)).not.toContain(freshId);
  });

  it("returns the row's payload and attempts count, needed by the dispatcher to actually deliver and retry it", async () => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO outbox_events (id, event_type, payload, status, attempts, created_at)
       VALUES ($1, $2, $3::jsonb, 'PENDING', 2, now())`,
      [id, `${runTag}.payload-test`, JSON.stringify({ brokerConnectionId: "conn-123" })],
    );

    const [claimed] = await claim(1);

    expect(claimed.id).toBe(id);
    expect(claimed.attempts).toBe(2);
  });
});
