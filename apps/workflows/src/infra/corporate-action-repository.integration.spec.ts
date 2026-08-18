import { randomUUID } from "node:crypto";
import { getPool } from "../infra/db";
import * as repo from "../infra/corporate-action-repository";

const DB_AVAILABLE = !!process.env.DATABASE_URL;
const describeIfDb = DB_AVAILABLE ? describe : describe.skip;

describeIfDb("corporate-action-repository (integration)", () => {
  let userId: string;
  let otherUserId: string;

  beforeEach(async () => {
    userId = randomUUID();
    otherUserId = randomUUID();
    await getPool().query(
      `INSERT INTO users (id, email, password_hash, display_name, updated_at)
       VALUES ($1, $2, 'x', 'A', now()), ($3, $4, 'x', 'B', now())`,
      [userId, `${userId}@test.com`, otherUserId, `${otherUserId}@test.com`],
    );
  });

  afterEach(async () => {
    await getPool().query(`DELETE FROM corporate_action_adjustments WHERE user_id IN ($1, $2)`, [
      userId,
      otherUserId,
    ]);
    await getPool().query(`DELETE FROM corporate_actions WHERE symbol = 'TESTSYM'`);
    await getPool().query(`DELETE FROM trades WHERE user_id IN ($1, $2)`, [userId, otherUserId]);
    await getPool().query(`DELETE FROM users WHERE id IN ($1, $2)`, [userId, otherUserId]);
  });

  afterAll(async () => {
    await getPool().end();
  });

  async function makeCorporateAction(): Promise<string> {
    const id = randomUUID();
    await getPool().query(
      `INSERT INTO corporate_actions (id, symbol, action_type, ratio_from, ratio_to, ex_date)
       VALUES ($1, 'TESTSYM', 'SPLIT', 1, 2, '2026-06-01')`,
      [id],
    );
    return id;
  }

  async function makeTrade(owner: string, quantity: number, price: number): Promise<string> {
    const id = randomUUID();
    await getPool().query(
      `INSERT INTO trades (id, user_id, symbol, segment, side, quantity, price, traded_at, source, updated_at)
       VALUES ($1, $2, 'TESTSYM', 'EQUITY_DELIVERY', 'BUY', $3, $4, '2026-05-01', 'MANUAL', now())`,
      [id, owner, quantity, price],
    );
    return id;
  }

  it("getCorporateAction maps ratio fields correctly", async () => {
    const id = await makeCorporateAction();
    const action = await repo.getCorporateAction(id);
    expect(action).toMatchObject({ symbol: "TESTSYM", actionType: "SPLIT", ratioFrom: 1, ratioTo: 2 });
  });

  it("getAllTradesForSymbol returns trades across MULTIPLE users, not scoped to one", async () => {
    await makeTrade(userId, 10, 1000);
    await makeTrade(otherUserId, 5, 1000);

    const trades = await repo.getAllTradesForSymbol("TESTSYM");
    const owners = new Set(trades.map((t) => t.userId));
    expect(owners).toEqual(new Set([userId, otherUserId]));
  });

  it("createAdjustment is idempotent per (corporateActionId, tradeId)", async () => {
    const actionId = await makeCorporateAction();
    const tradeId = await makeTrade(userId, 10, 1000);

    const first = await repo.createAdjustment({
      corporateActionId: actionId,
      userId,
      tradeId,
      workflowId: "wf-1",
      proposedQuantity: 20,
      proposedPrice: 500,
    });
    const second = await repo.createAdjustment({
      corporateActionId: actionId,
      userId,
      tradeId,
      workflowId: "wf-1",
      proposedQuantity: 20,
      proposedPrice: 500,
    });

    expect(first).toBe(second);
    const count = await getPool().query(
      `SELECT count(*) FROM corporate_action_adjustments WHERE corporate_action_id = $1 AND trade_id = $2`,
      [actionId, tradeId],
    );
    expect(Number(count.rows[0].count)).toBe(1);
  });

  it("the composite FK rejects an adjustment whose user_id doesn't match the trade's real owner", async () => {
    const actionId = await makeCorporateAction();
    const tradeId = await makeTrade(userId, 10, 1000); // owned by userId

    await expect(
      repo.createAdjustment({
        corporateActionId: actionId,
        userId: otherUserId, // wrong owner
        tradeId,
        workflowId: "wf-1",
        proposedQuantity: 20,
        proposedPrice: 500,
      }),
    ).rejects.toThrow();
  });

  it("applyAdjustmentToTrade updates quantity and price on the correct trade only", async () => {
    const tradeId = await makeTrade(userId, 10, 1000);
    const untouchedTradeId = await makeTrade(userId, 7, 2000);

    await repo.applyAdjustmentToTrade({ tradeId, userId, quantity: 20, price: 500 });

    const changed = await getPool().query(`SELECT quantity, price FROM trades WHERE id = $1`, [tradeId]);
    expect(Number(changed.rows[0].quantity)).toBe(20);
    expect(Number(changed.rows[0].price)).toBe(500);

    const untouched = await getPool().query(`SELECT quantity, price FROM trades WHERE id = $1`, [
      untouchedTradeId,
    ]);
    expect(Number(untouched.rows[0].quantity)).toBe(7);
    expect(Number(untouched.rows[0].price)).toBe(2000);
  });

  it("markAdjustmentStatus sets status and decided_at together", async () => {
    const actionId = await makeCorporateAction();
    const tradeId = await makeTrade(userId, 10, 1000);
    const adjustmentId = await repo.createAdjustment({
      corporateActionId: actionId,
      userId,
      tradeId,
      workflowId: "wf-1",
      proposedQuantity: 20,
      proposedPrice: 500,
    });

    await repo.markAdjustmentStatus(adjustmentId, "ACCEPTED");

    const result = await getPool().query(
      `SELECT status, decided_at FROM corporate_action_adjustments WHERE id = $1`,
      [adjustmentId],
    );
    expect(result.rows[0].status).toBe("ACCEPTED");
    expect(result.rows[0].decided_at).not.toBeNull();
  });

  it("getAdjustment returns null for a nonexistent id", async () => {
    expect(await repo.getAdjustment(randomUUID())).toBeNull();
  });
});
