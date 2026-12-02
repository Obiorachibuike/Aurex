import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db";
import { journalEntries, orders } from "@/db/schema";
import { toSyncBatch, type QueuedSale } from "@/lib/pos/offline-queue";
import { getOfflineCatalog, getOfflineQueueSummary, listOfflineTransactions, syncOfflineTransactions } from "@/services/pos-offline";
import { closeShift, getOpenShift, getShiftReport, openShift, recordCashMovement } from "@/services/pos-shifts";
import { executeAnalystTool, runAnalystTurn, type AnalystContext } from "@/services/ai/analyst";
import { assignStaffToBranch, getBranchScope, UNRESTRICTED_SCOPE } from "@/services/locations";
import { makeBranch, makeProduct, makeUser, stockOf, uniq } from "../helpers/fixtures";

afterAll(async () => closeDb());

const actorFor = (user: { id: string; name: string }) => ({ id: user.id, name: user.name, canDiscount: false });

/** A queued sale exactly as the browser register would build it, via the shared client helper. */
function queuedSale(variantId: string, opts: { quantity?: number; unitPrice?: number; discount?: number } = {}): QueuedSale {
  const quantity = opts.quantity ?? 1;
  const unitPrice = opts.unitPrice ?? 4_500;
  const subtotal = unitPrice * quantity;
  const discount = opts.discount ?? 0;
  return {
    idempotencyKey: crypto.randomUUID(),
    deviceKey: `pos-${uniq("dev")}`,
    clientCreatedAt: new Date().toISOString(),
    customerName: "Walk-in customer",
    note: "",
    lines: [{ variantId, sku: "TEST", name: "Test Part", quantity, unitPrice }],
    subtotal,
    discount,
    total: subtotal - discount,
    status: "PENDING",
    attempts: 0,
    lastError: null,
    orderNumber: null,
    warnings: [],
  };
}

describe("offline POS synchronisation", () => {
  it("posts an offline cash sale once — a replay never creates a second order or a second stock deduction", async () => {
    const cashier = await makeUser({ role: "cashier" });
    const { variant } = await makeProduct({ stock: 6, retail: 12_500 });
    const before = await stockOf(variant.id);

    const sale = queuedSale(variant.id, { quantity: 2, unitPrice: 12_500 });
    const batch = toSyncBatch([sale], { deviceKey: sale.deviceKey, deviceName: "Counter 1" });

    const first = await syncOfflineTransactions(batch, actorFor(cashier));
    expect(first.accepted).toBe(1);
    expect(first.failed).toBe(0);
    expect(first.results[0]).toMatchObject({ status: "SYNCED" });
    expect(first.results[0]!.orderNumber).toBeTruthy();
    expect(first.results[0]!.receipt?.total).toBe(25_000);

    const after = await stockOf(variant.id);
    expect(after.onHand).toBe(before.onHand - 2);

    // The sale produced a real order and a balanced journal entry, not just a queue record.
    const orderRows = await db.select().from(orders).where(eq(orders.posIdempotencyKey, sale.idempotencyKey));
    expect(orderRows).toHaveLength(1);
    const entries = await db.select().from(journalEntries).where(eq(journalEntries.sourceId, orderRows[0]!.id));
    expect(entries).toHaveLength(1);
    expect(entries[0]!.totalDebit).toBe(entries[0]!.totalCredit);

    // Replay the identical batch — a dropped response, a retry, a reconnected device.
    const replay = await syncOfflineTransactions(batch, actorFor(cashier));
    expect(replay.duplicates).toBe(1);
    expect(replay.accepted).toBe(0);
    expect(replay.results[0]!.status).toBe("DUPLICATE");
    expect(replay.results[0]!.orderNumber).toBe(first.results[0]!.orderNumber);

    expect(await db.select().from(orders).where(eq(orders.posIdempotencyKey, sale.idempotencyKey))).toHaveLength(1);
    expect((await stockOf(variant.id)).onHand).toBe(after.onHand);
    expect(await db.select().from(journalEntries).where(eq(journalEntries.sourceId, orderRows[0]!.id))).toHaveLength(1);
  });

  it("flags price drift for review instead of silently rewriting the sale", async () => {
    const cashier = await makeUser({ role: "cashier" });
    const { variant } = await makeProduct({ stock: 4, retail: 9_000 });
    // The till charged what its cached catalogue said; the server now prices it higher.
    const sale = queuedSale(variant.id, { quantity: 1, unitPrice: 7_500 });

    const outcome = await syncOfflineTransactions(toSyncBatch([sale], { deviceKey: sale.deviceKey }), actorFor(cashier));
    expect(outcome.conflicts).toBe(1);
    expect(outcome.results[0]!.status).toBe("CONFLICT");
    expect(outcome.results[0]!.orderNumber).toBeTruthy();
    expect(outcome.results[0]!.warnings.length).toBeGreaterThan(0);
    expect(outcome.results[0]!.warnings.join(" ")).toMatch(/price/i);

    const summary = await getOfflineQueueSummary();
    expect(summary.conflictCount).toBeGreaterThanOrEqual(1);
  });

  it("keeps a sale the server cannot accept in the queue rather than dropping it", async () => {
    const cashier = await makeUser({ role: "cashier" });
    const sale = queuedSale("99999999-9999-4999-8999-999999999999", { quantity: 1 });

    const outcome = await syncOfflineTransactions(toSyncBatch([sale], { deviceKey: sale.deviceKey }), actorFor(cashier));
    expect(outcome.failed).toBe(1);
    expect(outcome.accepted).toBe(0);
    expect(outcome.results[0]!.status).toBe("FAILED");
    expect(outcome.results[0]!.errorMessage).toBeTruthy();
    expect(outcome.results[0]!.errorMessage!.length).toBeGreaterThan(10);

    const stored = await listOfflineTransactions({ deviceKey: sale.deviceKey });
    expect(stored).toHaveLength(1);
    expect(stored[0]!.idempotencyKey).toBe(sale.idempotencyKey);
    expect(["FAILED", "PENDING"]).toContain(stored[0]!.status);
    expect(await db.select().from(orders).where(eq(orders.posIdempotencyKey, sale.idempotencyKey))).toHaveLength(0);
  });

  it("serves the catalogue a device caches for offline selling", async () => {
    const { variant } = await makeProduct({ stock: 3, retail: 6_000 });
    const catalog = await getOfflineCatalog({ limit: 5_000 });
    const cached = catalog.items.find((i) => i.variantId === variant.id);
    expect(cached).toBeDefined();
    expect(cached).toMatchObject({ price: 6_000, sku: variant.sku });
    expect(Number(cached!.available)).toBeGreaterThanOrEqual(3);
    expect(catalog.revision).toBeTruthy();
    expect(catalog.count).toBe(catalog.items.length);
  });
});

describe("cashier shift reconciliation", () => {
  it("expects opening cash plus sales and pay-ins, less refunds and pay-outs", async () => {
    const cashier = await makeUser({ role: "cashier" });
    const { variant } = await makeProduct({ stock: 5, retail: 10_000 });

    await expect(closeShift({ actualCash: 100 }, cashier.id)).rejects.toMatchObject({ code: "POS_SHIFT_NOT_OPEN" });
    await expect(recordCashMovement({ type: "PAY_OUT", amount: 10, reason: "Cleaning supplies" }, cashier.id)).rejects.toMatchObject({
      code: "POS_SHIFT_NOT_OPEN",
    });

    const shift = await openShift({ openingCash: 500, note: "Morning till" }, cashier.id);
    expect(shift.openingCash).toBe(50_000);
    await expect(openShift({ openingCash: 100 }, cashier.id)).rejects.toMatchObject({ code: "POS_SHIFT_ALREADY_OPEN" });

    await recordCashMovement({ type: "PAY_OUT", amount: 20, reason: "Courier pickup" }, cashier.id);
    await recordCashMovement({ type: "PAY_IN", amount: 50, reason: "Float top-up from head office" }, cashier.id);
    let open = await getOpenShift(cashier.id);
    expect(open!.expectedCash).toBe(50_000 - 2_000 + 5_000);

    // A cash sale synced from the offline queue belongs to the open drawer.
    const sale = queuedSale(variant.id, { quantity: 1, unitPrice: 10_000 });
    await syncOfflineTransactions(toSyncBatch([sale], { deviceKey: sale.deviceKey }), actorFor(cashier));
    open = await getOpenShift(cashier.id);
    expect(open!.cashSales).toBe(10_000);
    expect(open!.expectedCash).toBe(53_000 + 10_000);

    const closed = await closeShift({ actualCash: 600, note: "Counted at close" }, cashier.id);
    expect(closed.status).toBe("CLOSED");
    expect(closed.actualCash).toBe(60_000);
    expect(closed.discrepancy).toBe(60_000 - open!.expectedCash);

    const report = await getShiftReport(shift.id);
    expect(report.shift.status).toBe("CLOSED");
    expect(report.totals.payOuts).toBe(2_000);
    expect(report.totals.payIns).toBe(5_000);
    expect(report.totals.cashSales).toBe(10_000);
    expect(report.balanced).toBe(false);
    expect(report.movements.length).toBeGreaterThanOrEqual(3);

    await expect(closeShift({ actualCash: 100 }, cashier.id)).rejects.toMatchObject({ code: "POS_SHIFT_NOT_OPEN" });
  });
});

describe("AI business analyst authorisation", () => {
  it("refuses financial data to a role without the permission", async () => {
    const cashier = await makeUser({ role: "cashier" });
    const ctx: AnalystContext = { user: cashier, scope: UNRESTRICTED_SCOPE };

    const denied = await executeAnalystTool("get_revenue_summary", {}, ctx, null);
    expect(denied.status).toBe("DENIED");
    expect(denied.ok).toBe(false);
    expect(String((denied.data as { error?: string }).error)).toMatch(/finance\.view/);

    await expect(runAnalystTurn({ user: cashier, text: "How much revenue did I make today?" })).rejects.toMatchObject({
      code: "AI_ANALYST_FORBIDDEN",
    });
  });

  it("refuses an unknown tool and invalid arguments instead of guessing", async () => {
    const accountant = await makeUser({ role: "accountant" });
    const ctx: AnalystContext = { user: accountant, scope: UNRESTRICTED_SCOPE };

    expect((await executeAnalystTool("drop_all_tables", {}, ctx, null)).status).toBe("INVALID");
    const badRange = await executeAnalystTool("get_revenue_summary", { from: "not-a-date" }, ctx, null);
    expect(["INVALID", "ERROR"]).toContain(badRange.status);
  });

  it("keeps a branch manager inside the branches they are assigned to", async () => {
    const manager = await makeUser({ role: "branch_manager" });
    const { branch: mine } = await makeBranch();
    const { branch: theirs } = await makeBranch();
    await assignStaffToBranch(mine.id, manager.id, "MANAGER", null);

    const scope = await getBranchScope(manager);
    expect(scope.unrestricted).toBe(false);
    expect(scope.branchIds).toEqual([mine.id]);

    const ctx: AnalystContext = { user: manager, scope };
    const denied = await executeAnalystTool("get_branch_performance", { branchId: theirs.id }, ctx, null);
    expect(denied.status).toBe("DENIED");
    expect(String((denied.data as { error?: string }).error)).toMatch(/branch/i);

    const allowed = await executeAnalystTool("get_branch_performance", { branchId: mine.id }, ctx, null);
    expect(allowed.status).toBe("OK");
  });
});
