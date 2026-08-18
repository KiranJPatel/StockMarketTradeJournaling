import { randomUUID } from "node:crypto";
import { getPool } from "../infra/db";
import * as repo from "../infra/broker-repository";

/**
 * These run against a REAL local Postgres (see docker-compose.yml /
 * apps/core's migrations) — not mocked. The repository layer is raw SQL
 * with none of Prisma's compile-time column-name/type checking, so
 * "does this query actually work against the real schema" is the whole
 * point of testing it at all; a mocked pg client would only prove the
 * mock does what we told it to.
 *
 * Requires DATABASE_URL pointed at a Postgres with both Phase 1 and
 * Phase 2 migrations applied. Skipped automatically if unset (e.g. in an
 * environment with no local DB), rather than failing CI for an
 * unrelated reason.
 */
const DB_AVAILABLE = !!process.env.DATABASE_URL;
const describeIfDb = DB_AVAILABLE ? describe : describe.skip;

describeIfDb("broker-repository (integration)", () => {
  let userId: string;

  beforeEach(async () => {
    userId = randomUUID();
    await getPool().query(
      `INSERT INTO users (id, email, password_hash, display_name, updated_at)
       VALUES ($1, $2, 'x', 'Test User', now())`,
      [userId, `${userId}@test.com`],
    );
  });

  afterEach(async () => {
    // Cascades are RESTRICT in the schema, so clean up children first.
    await getPool().query(`DELETE FROM sync_runs WHERE user_id = $1`, [userId]);
    await getPool().query(`DELETE FROM trades WHERE user_id = $1`, [userId]);
    await getPool().query(`DELETE FROM broker_connections WHERE user_id = $1`, [userId]);
    await getPool().query(`DELETE FROM users WHERE id = $1`, [userId]);
  });

  afterAll(async () => {
    await getPool().end();
  });

  async function makeConnection(): Promise<string> {
    const id = randomUUID();
    await getPool().query(
      `INSERT INTO broker_connections
         (id, user_id, broker, status, encrypted_access_token, access_token_iv,
          access_token_auth_tag, wrapped_data_key, kms_key_id, updated_at)
       VALUES ($1, $2, 'ZERODHA', 'ACTIVE', $3, $4, $5, $6, 'test-key', now())`,
      [
        id,
        userId,
        Buffer.from("ciphertext"),
        Buffer.from("iv-bytes-12b"),
        Buffer.from("authtag-16-bytes"),
        Buffer.from("wrapped-data-key"),
      ],
    );
    return id;
  }

  it("getBrokerConnection round-trips encrypted byte fields exactly", async () => {
    const connectionId = await makeConnection();
    const row = await repo.getBrokerConnection(connectionId);

    expect(row).not.toBeNull();
    expect(row!.status).toBe("ACTIVE");
    expect(row!.encryptedAccessToken.equals(Buffer.from("ciphertext"))).toBe(true);
    expect(row!.kmsKeyId).toBe("test-key");
  });

  it("getBrokerConnection returns null for a nonexistent id", async () => {
    expect(await repo.getBrokerConnection(randomUUID())).toBeNull();
  });

  it("createSyncRun is idempotent for the same workflowId (ON CONFLICT DO NOTHING)", async () => {
    const connectionId = await makeConnection();
    const workflowId = `wf-${randomUUID()}`;

    const first = await repo.createSyncRun({ brokerConnectionId: connectionId, userId, workflowId });
    const second = await repo.createSyncRun({ brokerConnectionId: connectionId, userId, workflowId });

    expect(first).toBe(second); // same row returned both times, not a duplicate

    const count = await getPool().query(`SELECT count(*) FROM sync_runs WHERE workflow_id = $1`, [
      workflowId,
    ]);
    expect(Number(count.rows[0].count)).toBe(1);
  });

  it("finalizeSyncRun updates status and counts, leaving unspecified counts untouched", async () => {
    const connectionId = await makeConnection();
    const workflowId = `wf-${randomUUID()}`;
    const syncRunId = await repo.createSyncRun({ brokerConnectionId: connectionId, userId, workflowId });

    await repo.finalizeSyncRun({ syncRunId, status: "SUCCEEDED", tradesFetched: 5, tradesInserted: 3 });

    const result = await getPool().query(
      `SELECT status, trades_fetched, trades_inserted, trades_updated, trades_skipped FROM sync_runs WHERE id = $1`,
      [syncRunId],
    );
    expect(result.rows[0]).toMatchObject({
      status: "SUCCEEDED",
      trades_fetched: 5,
      trades_inserted: 3,
      trades_updated: 0, // COALESCE preserved the default, wasn't nulled out
      trades_skipped: 0,
    });
  });

  it("insertBrokerTrade then getExistingTradesForMatch finds it with correct numeric types", async () => {
    const connectionId = await makeConnection();
    await repo.insertBrokerTrade({
      userId,
      brokerConnectionId: connectionId,
      externalTradeId: "ext-1",
      symbol: "INFY",
      segment: "EQUITY_DELIVERY",
      side: "BUY",
      quantity: 10,
      price: 1587.45,
      tradedAt: "2026-03-14T09:15:00.000Z",
    });

    const matches = await repo.getExistingTradesForMatch(
      userId,
      new Date("2026-03-01T00:00:00Z"),
      new Date("2026-03-31T00:00:00Z"),
    );

    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      symbol: "INFY",
      side: "BUY",
      quantity: 10, // a real number, not the string pg would return for NUMERIC by default
      price: 1587.45,
      externalTradeId: "ext-1",
    });
    expect(typeof matches[0].quantity).toBe("number");
    expect(typeof matches[0].price).toBe("number");
  });

  it("claimTradeAsBrokerSynced updates an existing manual trade in place, preserving its id", async () => {
    const connectionId = await makeConnection();
    const tradeId = randomUUID();
    await getPool().query(
      `INSERT INTO trades (id, user_id, symbol, segment, side, quantity, price, traded_at, source, updated_at)
       VALUES ($1, $2, 'TCS', 'EQUITY_DELIVERY', 'BUY', 5, 3800, now(), 'MANUAL', now())`,
      [tradeId, userId],
    );

    await repo.claimTradeAsBrokerSynced({
      tradeId,
      userId,
      brokerConnectionId: connectionId,
      externalTradeId: "ext-claim-1",
      quantity: 5,
      price: 3799.5, // broker's more precise fill price
    });

    const result = await getPool().query(
      `SELECT id, source, external_trade_id, broker_connection_id, price FROM trades WHERE id = $1`,
      [tradeId],
    );
    expect(result.rows[0].id).toBe(tradeId); // same row, not a new insert
    expect(result.rows[0].source).toBe("BROKER_SYNC");
    expect(result.rows[0].external_trade_id).toBe("ext-claim-1");
    expect(Number(result.rows[0].price)).toBe(3799.5);
  });

  it("markConnectionSynced sets last_synced_at", async () => {
    const connectionId = await makeConnection();
    await repo.markConnectionSynced(connectionId);
    const result = await getPool().query(`SELECT last_synced_at FROM broker_connections WHERE id = $1`, [
      connectionId,
    ]);
    expect(result.rows[0].last_synced_at).not.toBeNull();
  });

  it("recordAuditLog writes a row that cannot subsequently be updated (DB trigger)", async () => {
    await repo.recordAuditLog({
      userId,
      action: "broker_sync.completed",
      entityType: "BrokerConnection",
      entityId: randomUUID(),
      metadata: { inserted: 3 },
    });

    const result = await getPool().query(`SELECT id, metadata FROM audit_log WHERE user_id = $1`, [
      userId,
    ]);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].metadata).toEqual({ inserted: 3 });

    await expect(
      getPool().query(`UPDATE audit_log SET action = 'tampered' WHERE id = $1`, [result.rows[0].id]),
    ).rejects.toThrow(/immutable/);

    await getPool().query(`DELETE FROM audit_log WHERE user_id = $1`, [userId]).catch(() => {
      // Expected to also fail (immutability blocks DELETE too) — this is
      // just cleanup best-effort, not itself an assertion.
    });
  });
});
