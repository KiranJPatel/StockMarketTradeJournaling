/**
 * Kept in its own file, separate from outbox-dispatcher.service.ts,
 * specifically so it has no dependency on PrismaService (and therefore
 * no dependency on the generated Prisma Client) — that's what lets
 * outbox-dispatcher.integration.spec.ts import this exact constant and
 * run it directly against a real Postgres via the plain `pg` driver,
 * proving the real concurrency guarantee (`FOR UPDATE SKIP LOCKED`)
 * rather than only asserting against a mock. See
 * OutboxDispatcherService's class doc comment for the full picture.
 *
 * $1 = limit, $2 = stale-claim cutoff timestamp.
 */
export const OUTBOX_CLAIM_BATCH_SQL = `
  UPDATE outbox_events
  SET status = 'DISPATCHING', claimed_at = now()
  WHERE id IN (
    SELECT id FROM outbox_events
    WHERE status = 'PENDING'
       OR (status = 'DISPATCHING' AND claimed_at < $2::timestamptz)
    ORDER BY created_at ASC
    LIMIT $1::int
    FOR UPDATE SKIP LOCKED
  )
  RETURNING id, event_type, payload, attempts
`;
