import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db";
import { stockAdjustments, stockTransfers } from "@/db/schema";
import {
  adjustStockWithAudit,
  approveTransfer,
  cancelTransfer,
  createTransfer,
  dispatchTransfer,
  receiveTransfer,
  runInventoryValuation,
} from "@/services/stock-ops";
import { assignStaffToBranch, createBranch, getBranchScope, listWarehousesDetailed, listWarehouseStockOptions } from "@/services/locations";
import { makeBranch, makeProduct, makeUser, makeWarehouse, seedWarehouseStock, stockOf, uniq, warehouseStockOf } from "../helpers/fixtures";

afterAll(async () => closeDb());

describe("multi-branch stock operations", () => {
  it("moves units between warehouses without changing the network sellable figure", async () => {
    const { branch } = await makeBranch();
    const source = await makeWarehouse(branch.id);
    const destination = await makeWarehouse(branch.id);
    const { variant } = await makeProduct({ stock: 0, retail: 50_000 });
    await seedWarehouseStock(source.id, variant.id, 20, { unitCost: 30_000 });

    const transfer = await createTransfer(
      { fromWarehouseId: source.id, toWarehouseId: destination.id, lines: [{ variantId: variant.id, quantity: 8 }] },
      null,
    );
    expect(transfer.status).toBe("PENDING_APPROVAL");
    expect(transfer.reference).toMatch(/^TRF-/);
    // Nothing has moved yet.
    expect(await warehouseStockOf(source.id, variant.id)).toMatchObject({ onHand: 20 });
    expect(await warehouseStockOf(destination.id, variant.id)).toMatchObject({ onHand: 0 });

    await approveTransfer(transfer.id, null, true);
    const dispatched = await dispatchTransfer(transfer.id, null);
    expect(dispatched.status).toBe("IN_TRANSIT");
    // Stock leaves the source on dispatch, and the network figure does not change.
    expect(await warehouseStockOf(source.id, variant.id)).toMatchObject({ onHand: 12 });
    expect(await warehouseStockOf(destination.id, variant.id)).toMatchObject({ onHand: 0 });
    expect(await stockOf(variant.id)).toMatchObject({ onHand: 20 });

    const receipt = await receiveTransfer(transfer.id, { lines: [{ itemId: transfer.items[0]!.id, received: 6, damaged: 2 }] }, null);
    expect(receipt).toMatchObject({ receivedUnits: 6, damagedUnits: 2, outstandingUnits: 0 });
    expect(await warehouseStockOf(destination.id, variant.id)).toMatchObject({ onHand: 8, damaged: 2, available: 6 });
    // Damaged units never become sellable.
    expect(await stockOf(variant.id)).toMatchObject({ onHand: 18, available: 18 });

    const [row] = await db.select().from(stockTransfers).where(eq(stockTransfers.id, transfer.id));
    expect(row!.status).toBe("RECEIVED");
  });

  it("keeps uncounted units outstanding after a partial receipt", async () => {
    const { branch } = await makeBranch();
    const source = await makeWarehouse(branch.id);
    const destination = await makeWarehouse(branch.id);
    const { variant } = await makeProduct({ stock: 0, retail: 10_000 });
    await seedWarehouseStock(source.id, variant.id, 10);

    const transfer = await createTransfer({ fromWarehouseId: source.id, toWarehouseId: destination.id, lines: [{ variantId: variant.id, quantity: 10 }] }, null);
    await approveTransfer(transfer.id, null, true);
    await dispatchTransfer(transfer.id, null);
    const receipt = await receiveTransfer(transfer.id, { lines: [{ itemId: transfer.items[0]!.id, received: 4 }] }, null);
    expect(receipt.outstandingUnits).toBe(6);
    const [row] = await db.select().from(stockTransfers).where(eq(stockTransfers.id, transfer.id));
    expect(row!.status).toBe("PARTIALLY_RECEIVED");

    const second = await receiveTransfer(transfer.id, { lines: [{ itemId: transfer.items[0]!.id, received: 6 }] }, null);
    expect(second.outstandingUnits).toBe(0);
    const [closed] = await db.select().from(stockTransfers).where(eq(stockTransfers.id, transfer.id));
    expect(closed!.status).toBe("RECEIVED");
  });

  it("refuses a transfer from a location that does not have the stock", async () => {
    const { branch } = await makeBranch();
    const source = await makeWarehouse(branch.id);
    const destination = await makeWarehouse(branch.id);
    const { variant } = await makeProduct({ stock: 0 });
    await seedWarehouseStock(source.id, variant.id, 2);
    const transfer = await createTransfer({ fromWarehouseId: source.id, toWarehouseId: destination.id, lines: [{ variantId: variant.id, quantity: 5 }] }, null);
    await approveTransfer(transfer.id, null, true);
    await expect(dispatchTransfer(transfer.id, null)).rejects.toMatchObject({ code: "WAREHOUSE_INSUFFICIENT_STOCK" });
    // The failed dispatch did not move anything.
    expect(await warehouseStockOf(source.id, variant.id)).toMatchObject({ onHand: 2 });
  });

  it("rejects a transfer with a reason and cancels a draft without touching stock", async () => {
    const { branch } = await makeBranch();
    const source = await makeWarehouse(branch.id);
    const destination = await makeWarehouse(branch.id);
    const { variant } = await makeProduct({ stock: 0 });
    await seedWarehouseStock(source.id, variant.id, 5);

    const rejected = await createTransfer({ fromWarehouseId: source.id, toWarehouseId: destination.id, lines: [{ variantId: variant.id, quantity: 3 }] }, null);
    const afterReject = await approveTransfer(rejected.id, null, false, "Duplicate request");
    expect(afterReject.status).toBe("REJECTED");
    expect(afterReject.rejectedReason).toBe("Duplicate request");

    const cancelled = await createTransfer({ fromWarehouseId: source.id, toWarehouseId: destination.id, lines: [{ variantId: variant.id, quantity: 3 }] }, null);
    await cancelTransfer(cancelled.id, null, "No longer needed");
    expect(await warehouseStockOf(source.id, variant.id)).toMatchObject({ onHand: 5 });
  });

  it("records a stock adjustment with before/after quantities and forces damage negative", async () => {
    const { branch } = await makeBranch();
    const warehouse = await makeWarehouse(branch.id);
    const { variant } = await makeProduct({ stock: 0, retail: 20_000 });
    await seedWarehouseStock(warehouse.id, variant.id, 30);

    const correction = await adjustStockWithAudit(
      { variantId: variant.id, warehouseId: warehouse.id, type: "COUNT", quantityDelta: -4, reason: "Shelf count found four fewer units" },
      null,
    );
    expect(correction).toMatchObject({ previousQuantity: 30, newQuantity: 26, quantityDelta: -4 });

    // DAMAGE is stored as a reduction even when a positive number is typed.
    const damage = await adjustStockWithAudit({ variantId: variant.id, warehouseId: warehouse.id, type: "DAMAGE", quantityDelta: 3, reason: "Crushed in storage" }, null);
    expect(damage.quantityDelta).toBe(-3);
    expect(damage.newQuantity).toBe(23);
    expect(await warehouseStockOf(warehouse.id, variant.id)).toMatchObject({ onHand: 23 });

    const rows = await db.select().from(stockAdjustments).where(eq(stockAdjustments.variantId, variant.id));
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.actorId === null && r.reason.length >= 3)).toBe(true);
  });

  it("snapshots an inventory valuation without changing any quantity", async () => {
    const { branch } = await makeBranch();
    const warehouse = await makeWarehouse(branch.id);
    const { variant } = await makeProduct({ stock: 0, retail: 40_000 });
    await seedWarehouseStock(warehouse.id, variant.id, 7, { unitCost: 25_000 });

    const run = await runInventoryValuation(null);
    expect(run.totals.totalUnits).toBeGreaterThanOrEqual(7);
    expect(run.totals.totalCost).toBeGreaterThanOrEqual(7 * 25_000);
    expect(run.run.method).toBe("WEIGHTED_AVERAGE");
    expect(await warehouseStockOf(warehouse.id, variant.id)).toMatchObject({ onHand: 7 });
  });

  it("valuates a catalog whose money total exceeds the int4 ceiling", async () => {
    const { branch } = await makeBranch();
    const warehouse = await makeWarehouse(branch.id);
    const { variant } = await makeProduct({ stock: 0, retail: 40_000 });
    // 100,000 units at ₦400.00 = 4,000,000,000 minor units, past int4's 2,147,483,647.
    await seedWarehouseStock(warehouse.id, variant.id, 100_000, { unitCost: 25_000 });

    const run = await runInventoryValuation(null);
    expect(run.totals.totalRetail).toBeGreaterThanOrEqual(4_000_000_000);
    expect(run.totals.totalCost).toBeGreaterThanOrEqual(100_000 * 25_000);
    // The persisted run holds the same wide value, so the totals columns are not silently truncated.
    expect(run.run.totalRetail).toBe(run.totals.totalRetail);
    expect(run.run.totalCost).toBe(run.totals.totalCost);
  });

  it("restricts a staff member to the branches they are assigned to", async () => {
    const staff = await makeUser({ role: "cashier" });
    const { branch: mine } = await makeBranch();
    const { branch: theirs } = await makeBranch();
    await assignStaffToBranch(mine.id, staff.id, "LOCAL", null);

    const scope = await getBranchScope(staff);
    expect(scope.unrestricted).toBe(false);
    expect(scope.branchIds).toEqual([mine.id]);
    expect(scope.branchIds).not.toContain(theirs.id);

    // An unrestricted user (no assignment) still sees everything, so single-location installs are unaffected.
    const unassigned = await makeUser({ role: "cashier" });
    expect(await getBranchScope(unassigned)).toMatchObject({ unrestricted: true });

    const warehouses = await listWarehousesDetailed(scope);
    expect(warehouses.length).toBeGreaterThan(0);
    expect(warehouses.every((w) => w.branchId === mine.id)).toBe(true);

    const options = await listWarehouseStockOptions(warehouses[0]!.id);
    expect(Array.isArray(options)).toBe(true);
  });

  it("creates a default warehouse with every branch and rejects a duplicate branch code", async () => {
    const code = uniq("BR").replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 12);
    const branch = await createBranch({ name: `Dup test ${code}`, code, city: "Abuja" }, null);
    const warehouses = await listWarehousesDetailed();
    expect(warehouses.filter((w) => w.branchId === branch.id)).toHaveLength(1);
    await expect(createBranch({ name: "Another", code }, null)).rejects.toMatchObject({ code: "BRANCH_CODE_TAKEN" });
  });
});
