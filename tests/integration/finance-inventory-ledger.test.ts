import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db";
import {
  customerAccountBalances,
  customerLedgerAllocations,
  customerLedgerEntries,
  customerReturnItems,
  customerReturns,
  inventory,
  inventoryMovements,
  inventoryOpeningBalances,
  orderItems,
  orders,
  payments,
  refunds,
  warehouseStock,
} from "@/db/schema";
import {
  allocatePayment,
  ensureOrderChargeTx,
  getCustomerFinancialOverview,
  getCustomerOpenCharges,
  getStatement,
  postCreditOrAdjustment,
  postRefundFinancialsTx,
  reconcileCustomerAccounts,
  recordCustomerPayment,
  reverseLedgerEntry,
} from "@/services/customer-finance";
import {
  applyNetworkMovementTx,
  getProductActivity,
  reconcileInventory,
  seedOpeningMovementTx,
} from "@/services/inventory-ledger";
import { decideRefund } from "@/services/orders";
import {
  approveCustomerReturn,
  createCustomerReturn,
  receiveCustomerReturn,
  restockCustomerReturn,
} from "@/services/returns";
import { makeBranch, makeProduct, makeUser, seedWarehouseStock, uniq } from "../helpers/fixtures";

afterAll(async () => closeDb());

async function makeOrder(customerId: string, total: number) {
  const [order] = await db.insert(orders).values({
    userId: customerId,
    source: "WEB",
    status: "PENDING",
    number: `AUR-${uniq().toUpperCase()}`,
    currency: "NGN",
    baseCurrency: "NGN",
    subtotal: total,
    total,
    baseTotal: total,
    customerName: "Ledger Customer",
    email: `${uniq("buyer")}@example.com`,
    phone: "+2348031234567",
    accessTokenHash: crypto.randomUUID(),
    shippingAddress: { fullName: "Ledger Customer", phone: "08031234567", line1: "12 Allen Avenue", city: "Ikeja", state: "Lagos", country: "NG" },
    shippingMethod: { id: "pickup", name: "Pickup", zone: "Lagos", provider: "In-store", etaMinDays: 0, etaMaxDays: 0 },
  }).returning();
  return order!;
}

async function balance(customerId: string) {
  const [row] = await db.select().from(customerAccountBalances).where(eq(customerAccountBalances.customerId, customerId));
  return row!;
}

async function refundOrder(order: typeof orders.$inferSelect, amount: number) {
  const [refund] = await db.insert(refunds).values({
    orderId: order.id,
    amount,
    reason: "Returned goods",
    status: "APPROVED",
    financialStatus: "PROCESSED",
  }).returning();
  await db.transaction((tx) => postRefundFinancialsTx(tx, { refund: refund!, order, actorId: null }));
  return refund!;
}

/** A paid order with one sold line and the matching network stock deduction. */
async function paidOrderWithItem(customerId: string, variantId: string, productId: string, productName: string, sku: string, quantity: number, unitPrice: number) {
  const total = quantity * unitPrice;
  const order = await makeOrder(customerId, total);
  const [item] = await db.insert(orderItems).values({
    orderId: order.id,
    variantId,
    productId,
    productName,
    variantName: "Standard",
    sku,
    unitPrice,
    listPrice: unitPrice,
    quantity,
    lineTotal: total,
  }).returning();
  await db.update(orders).set({ status: "PAID", paidAt: new Date(), inventoryState: "COMMITTED" }).where(eq(orders.id, order.id));
  await db.update(inventory).set({ onHand: sql`${inventory.onHand} - ${quantity}` }).where(eq(inventory.variantId, variantId));
  const [payment] = await db.insert(payments).values({
    orderId: order.id,
    paymentMethod: "CASH",
    reference: `CASH-${uniq()}`,
    amount: total,
    status: "SUCCESS",
    paidAt: new Date(),
    verifiedAt: new Date(),
    expiresAt: new Date(Date.now() + 3_600_000),
  }).returning();
  return { order: { ...order, status: "PAID" as const, inventoryState: "COMMITTED" as const }, item: item!, payment: payment! };
}

async function returnableStock(variantId: string, warehouseId: string) {
  const [network] = await db.select().from(inventory).where(eq(inventory.variantId, variantId));
  const [physical] = await db.select().from(warehouseStock).where(and(eq(warehouseStock.warehouseId, warehouseId), eq(warehouseStock.variantId, variantId)));
  return { network: network!.onHand, physical: physical!.onHand };
}

describe("unified customer financial ledger", () => {
  it("charges once, allocates receipts, survives replay, and reconciles the balance cache", async () => {
    const customer = await makeUser();
    const manager = await makeUser({ role: "super_admin" });
    const order = await makeOrder(customer.id, 100_000);

    const charge = await db.transaction((tx) => ensureOrderChargeTx(tx, order, { actorId: manager.id }));
    const replayCharge = await db.transaction((tx) => ensureOrderChargeTx(tx, order, { actorId: manager.id }));
    expect(replayCharge!.id).toBe(charge!.id);
    expect(await balance(customer.id)).toMatchObject({ currentBalance: 100_000, totalCharges: 100_000 });

    const input = {
      customerId: customer.id,
      orderId: order.id,
      amount: 40_000,
      method: "BANK_TRANSFER",
      reference: `RCP-${uniq()}`,
      autoAllocate: true,
      idempotencyKey: `receipt:${uniq()}`,
    };
    const receipt = await recordCustomerPayment(input, manager, { unrestricted: true, branchIds: [] });
    expect(receipt.duplicate).toBe(false);
    expect(receipt.allocations).toHaveLength(1);
    const replay = await recordCustomerPayment(input, manager, { unrestricted: true, branchIds: [] });
    expect(replay.duplicate).toBe(true);
    expect(replay.payment.id).toBe(receipt.payment.id);

    const after = await balance(customer.id);
    expect(after).toMatchObject({ currentBalance: 60_000, totalPayments: 40_000, unallocatedPayments: 0 });
    const allocations = await db.select().from(customerLedgerAllocations).where(eq(customerLedgerAllocations.customerId, customer.id));
    expect(allocations).toHaveLength(1);
    expect(allocations[0]).toMatchObject({ kind: "PAYMENT_TO_INVOICE", amount: 40_000 });
    await expect(db.update(customerLedgerEntries).set({ description: "rewritten" }).where(eq(customerLedgerEntries.id, charge!.id))).rejects.toThrow();

    const [reconciled] = await reconcileCustomerAccounts(manager.id, { customerId: customer.id });
    expect(reconciled).toMatchObject({ status: "MATCH", expectedBalance: 60_000, cachedBalance: 60_000 });

    const overview = await getCustomerFinancialOverview(customer.id, { unrestricted: true, branchIds: [] });
    expect(overview.account).toMatchObject({ currentBalance: 60_000, outstanding: 60_000 });
    const statement = await getStatement(customer.id, {
      from: new Date(Date.now() - 86_400_000),
      to: new Date(Date.now() + 86_400_000),
    });
    expect(statement.opening).toBe(0);
    expect(statement.closing).toBe(60_000);
    expect(statement.entries.map((entry) => entry.type)).toEqual(expect.arrayContaining(["CHARGE", "PAYMENT", "PAYMENT_ALLOCATION"]));
  });

  it("keeps the accounting balanced when a paid order is refunded", async () => {
    const customer = await makeUser();
    const manager = await makeUser({ role: "super_admin" });
    const order = await makeOrder(customer.id, 100_000);
    await recordCustomerPayment({
      customerId: customer.id,
      orderId: order.id,
      amount: 100_000,
      method: "CASH",
      autoAllocate: true,
      idempotencyKey: `receipt:${uniq()}`,
    }, manager, { unrestricted: true, branchIds: [] });
    expect((await balance(customer.id)).currentBalance).toBe(0);

    const refund = await refundOrder(order, 40_000);
    const entries = await db.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.refundId, refund.id)).orderBy(asc(customerLedgerEntries.occurredAt));
    // Sale cancellation and cash repayment are separate facts even when they net to zero.
    expect(entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "CREDIT", credit: 40_000, debit: 0 }),
      expect.objectContaining({ type: "REFUND", debit: 40_000, credit: 0 }),
    ]));
    expect((await balance(customer.id)).currentBalance).toBe(0);

    const paymentRefund = await db.select().from(customerLedgerAllocations).where(and(
      eq(customerLedgerAllocations.customerId, customer.id),
      eq(customerLedgerAllocations.kind, "PAYMENT_REFUND"),
    ));
    expect(paymentRefund).toHaveLength(1);
    expect(paymentRefund[0]).toMatchObject({ amount: 40_000 });
  });

  it("refunds a partially paid order from released funds and a credit note", async () => {
    const customer = await makeUser();
    const manager = await makeUser({ role: "super_admin" });
    const order = await makeOrder(customer.id, 100_000);
    await recordCustomerPayment({
      customerId: customer.id,
      orderId: order.id,
      amount: 50_000,
      method: "BANK_TRANSFER",
      autoAllocate: true,
      idempotencyKey: `receipt:${uniq()}`,
    }, manager, { unrestricted: true, branchIds: [] });
    const refund = await refundOrder(order, 80_000);
    const entries = await db.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.refundId, refund.id));
    expect(entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "CREDIT", credit: 80_000 }),
      expect.objectContaining({ type: "REFUND", debit: 50_000 }),
    ]));
    expect(await balance(customer.id)).toMatchObject({ currentBalance: 20_000, unallocatedPayments: 0, creditBalance: 0 });
  });

  it("refunds an overpayment without issuing an unnecessary credit note", async () => {
    const customer = await makeUser();
    const manager = await makeUser({ role: "super_admin" });
    const order = await makeOrder(customer.id, 100_000);
    await recordCustomerPayment({
      customerId: customer.id,
      orderId: order.id,
      amount: 150_000,
      method: "BANK_TRANSFER",
      autoAllocate: true,
      idempotencyKey: `receipt:${uniq()}`,
    }, manager, { unrestricted: true, branchIds: [] });
    expect((await balance(customer.id)).currentBalance).toBe(-50_000);
    const refund = await refundOrder(order, 40_000);
    const entries = await db.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.refundId, refund.id));
    expect(entries.find((entry) => entry.type === "CREDIT")).toBeUndefined();
    expect(entries.find((entry) => entry.type === "REFUND")).toMatchObject({ debit: 40_000 });
    expect(await balance(customer.id)).toMatchObject({ currentBalance: -10_000, unallocatedPayments: 10_000, creditBalance: 0 });
  });

  it("does not turn an unpaid-order refund into a new receivable", async () => {
    const customer = await makeUser();
    const order = await makeOrder(customer.id, 100_000);
    const refund = await refundOrder(order, 40_000);
    const entries = await db.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.refundId, refund.id));
    expect(entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "CREDIT", credit: 40_000 }),
      expect.objectContaining({ type: "REFUND", debit: 0, credit: 0 }),
    ]));
    expect(await balance(customer.id)).toMatchObject({ currentBalance: 60_000, creditBalance: 0 });
  });

  it("keeps allocation request keys distinct when one key extends another", async () => {
    const customer = await makeUser();
    const manager = await makeUser({ role: "super_admin" });
    const firstOrder = await makeOrder(customer.id, 100_000);
    const secondOrder = await makeOrder(customer.id, 50_000);
    await db.transaction((tx) => ensureOrderChargeTx(tx, firstOrder, { actorId: manager.id }));
    await db.transaction((tx) => ensureOrderChargeTx(tx, secondOrder, { actorId: manager.id }));
    const payment = await recordCustomerPayment({
      customerId: customer.id,
      amount: 100_000,
      method: "BANK_TRANSFER",
      autoAllocate: false,
      idempotencyKey: `receipt:${uniq()}`,
    }, manager, { unrestricted: true, branchIds: [] });
    const charges = await db.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.customerId, customer.id));
    const firstCharge = charges.find((entry) => entry.orderId === firstOrder.id)!;
    const secondCharge = charges.find((entry) => entry.orderId === secondOrder.id)!;

    const first = await allocatePayment({
      paymentId: payment.payment.id,
      allocations: [{ chargeEntryId: firstCharge.id, amount: 20_000 }],
      idempotencyKey: "abcdefgh",
    }, manager, { unrestricted: true, branchIds: [] });
    expect(first.duplicate).toBe(false);
    const second = await allocatePayment({
      paymentId: payment.payment.id,
      allocations: [{ chargeEntryId: secondCharge.id, amount: 10_000 }],
      idempotencyKey: "abcdefgh:xyz",
    }, manager, { unrestricted: true, branchIds: [] });
    expect(second.duplicate).toBe(false);
    const replay = await allocatePayment({
      paymentId: payment.payment.id,
      allocations: [{ chargeEntryId: firstCharge.id, amount: 20_000 }],
      idempotencyKey: "abcdefgh",
    }, manager, { unrestricted: true, branchIds: [] });
    expect(replay.duplicate).toBe(true);
    const rows = await db.select().from(customerLedgerAllocations).where(eq(customerLedgerAllocations.customerId, customer.id));
    expect(rows).toHaveLength(2);
    expect(rows.reduce((sum, row) => sum + row.amount, 0)).toBe(30_000);
  });

  it("does not make a reversed payment available again", async () => {
    const customer = await makeUser();
    const manager = await makeUser({ role: "super_admin" });
    const order = await makeOrder(customer.id, 100_000);
    const payment = await recordCustomerPayment({
      customerId: customer.id,
      orderId: order.id,
      amount: 40_000,
      method: "CASH",
      autoAllocate: true,
      idempotencyKey: `receipt:${uniq()}`,
    }, manager, { unrestricted: true, branchIds: [] });
    await reverseLedgerEntry(payment.entry!.id, { reason: "Duplicate receipt", idempotencyKey: `reverse:${uniq()}` }, manager, { unrestricted: true, branchIds: [] });

    const overview = await getCustomerFinancialOverview(customer.id, { unrestricted: true, branchIds: [] });
    expect(overview.payments.find((row) => row.id === payment.payment.id)?.available).toBe(0);
    const otherOrder = await makeOrder(customer.id, 25_000);
    const otherCharge = await db.transaction((tx) => ensureOrderChargeTx(tx, otherOrder, { actorId: manager.id }));
    await expect(allocatePayment({
      paymentId: payment.payment.id,
      allocations: [{ chargeEntryId: otherCharge!.id, amount: 1_000 }],
      idempotencyKey: `alloc:${uniq()}`,
    }, manager, { unrestricted: true, branchIds: [] })).rejects.toMatchObject({ code: "ALLOCATION_EXCEEDS_PAYMENT" });
    expect(await balance(customer.id)).toMatchObject({ unallocatedPayments: 0, currentBalance: 125_000 });
  });

  it("replays a credit allocation without duplicating it", async () => {
    const customer = await makeUser();
    const manager = await makeUser({ role: "super_admin" });
    const order = await makeOrder(customer.id, 100_000);
    const charge = await db.transaction((tx) => ensureOrderChargeTx(tx, order, { actorId: manager.id }));
    const input = {
      customerId: customer.id,
      kind: "CREDIT",
      amount: 15_000,
      reason: "Goodwill credit",
      chargeEntryId: charge!.id,
      idempotencyKey: `credit:${uniq()}`,
    };
    const first = await postCreditOrAdjustment(input, manager, { unrestricted: true, branchIds: [] });
    const replay = await postCreditOrAdjustment(input, manager, { unrestricted: true, branchIds: [] });
    expect(replay.duplicate).toBe(true);
    expect(replay.allocation!.id).toBe(first.allocation!.id);
    const rows = await db.select().from(customerLedgerAllocations).where(eq(customerLedgerAllocations.targetEntryId, charge!.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: 15_000, kind: "CREDIT_TO_INVOICE" });
  });

  it("applies opening customer credit to an invoice and reverses both sides", async () => {
    const customer = await makeUser();
    const manager = await makeUser({ role: "super_admin" });
    const { branch } = await makeBranch();
    const order = await makeOrder(customer.id, 100_000);
    const branchOrder = { ...order, branchId: branch.id };
    const charge = await db.transaction((tx) => ensureOrderChargeTx(tx, branchOrder, { actorId: manager.id }));
    const posted = await postCreditOrAdjustment({
      customerId: customer.id,
      kind: "OPENING_BALANCE_CREDIT",
      amount: 30_000,
      reason: "Opening credit brought forward",
      chargeEntryId: charge!.id,
      branchId: branch.id,
      idempotencyKey: `opening-credit:${uniq()}`,
    }, manager, { unrestricted: true, branchIds: [] });
    expect(posted.allocation).toMatchObject({ amount: 30_000, kind: "CREDIT_TO_INVOICE" });
    expect(await balance(customer.id)).toMatchObject({ currentBalance: 70_000, creditBalance: 0, unallocatedPayments: 0 });
    const open = await getCustomerOpenCharges(customer.id);
    expect(open.find((entry) => entry.id === charge!.id)).toMatchObject({ outstanding: 70_000 });

    await reverseLedgerEntry(posted.entry.id, { reason: "Opening credit corrected", idempotencyKey: `opening-credit-reversal:${uniq()}` }, manager, { unrestricted: true, branchIds: [] });
    expect(await balance(customer.id)).toMatchObject({ currentBalance: 100_000, creditBalance: 0, unallocatedPayments: 0 });
    const reopened = await getCustomerOpenCharges(customer.id);
    expect(reopened.find((entry) => entry.id === charge!.id)).toMatchObject({ outstanding: 100_000 });
  });

  it("does not let a branch-scoped adjustment target another branch's order or invoice", async () => {
    const customer = await makeUser();
    const manager = await makeUser({ role: "super_admin" });
    const { branch: branchA } = await makeBranch();
    const { branch: branchB } = await makeBranch();
    const order = await makeOrder(customer.id, 50_000);
    await db.update(orders).set({ branchId: branchA.id }).where(eq(orders.id, order.id));
    const branchOrder = { ...order, branchId: branchA.id };
    const charge = await db.transaction((tx) => ensureOrderChargeTx(tx, branchOrder, { actorId: manager.id }));
    const scopeB = { unrestricted: false, branchIds: [branchB.id] };
    await expect(postCreditOrAdjustment({
      customerId: customer.id,
      kind: "CREDIT",
      amount: 5_000,
      reason: "Cross-branch allocation attempt",
      chargeEntryId: charge!.id,
      branchId: branchB.id,
      idempotencyKey: `cross-branch-charge:${uniq()}`,
    }, manager, scopeB)).rejects.toMatchObject({ code: "BRANCH_ACCESS_DENIED" });
    await expect(postCreditOrAdjustment({
      customerId: customer.id,
      kind: "ADJUSTMENT_DEBIT",
      amount: 5_000,
      reason: "Cross-branch order attempt",
      orderId: order.id,
      branchId: branchB.id,
      idempotencyKey: `cross-branch-order:${uniq()}`,
    }, manager, scopeB)).rejects.toMatchObject({ code: "BRANCH_ACCESS_DENIED" });
  });
});

describe("physical returns stay separate from money", () => {
  it("restocks only after receiving and never posts a customer ledger entry by itself", async () => {
    const customer = await makeUser();
    const manager = await makeUser({ role: "super_admin" });
    const { branch, warehouse } = await makeBranch();
    const { product, variant } = await makeProduct({ stock: 3, retail: 50_000 });
    await seedWarehouseStock(warehouse.id, variant.id, 3);
    const order = await makeOrder(customer.id, 100_000);
    const [item] = await db.insert(orderItems).values({
      orderId: order.id,
      variantId: variant.id,
      productId: product.id,
      productName: product.name,
      variantName: "Standard",
      sku: variant.sku,
      unitPrice: 50_000,
      listPrice: 50_000,
      quantity: 2,
      lineTotal: 100_000,
    }).returning();
    const created = await createCustomerReturn({
      orderId: order.id,
      warehouseId: warehouse.id,
      reason: "Customer returned the parts",
      lines: [{ orderItemId: item!.id, quantity: 2, restock: true, condition: "UNOPENED" }],
    }, manager, { unrestricted: true, branchIds: [] });
    await approveCustomerReturn(created.id, manager, { unrestricted: true, branchIds: [] });
    const [returnItem] = await db.select().from(customerReturnItems).where(eq(customerReturnItems.returnId, created.id));

    // Approval and physical receipt are operational events only — no money, no sellable stock.
    await receiveCustomerReturn(created.id, { lines: [{ itemId: returnItem!.id, received: 2, damaged: 0 }] }, manager, { unrestricted: true, branchIds: [] });
    expect(await db.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.customerId, customer.id))).toHaveLength(0);
    let [network] = await db.select().from(inventory).where(eq(inventory.variantId, variant.id));
    let [physical] = await db.select().from(warehouseStock).where(and(eq(warehouseStock.warehouseId, warehouse.id), eq(warehouseStock.variantId, variant.id)));
    expect(network).toMatchObject({ onHand: 3 });
    expect(physical).toMatchObject({ onHand: 3, damaged: 0 });

    await restockCustomerReturn(created.id, manager, { unrestricted: true, branchIds: [] });
    [network] = await db.select().from(inventory).where(eq(inventory.variantId, variant.id));
    [physical] = await db.select().from(warehouseStock).where(and(eq(warehouseStock.warehouseId, warehouse.id), eq(warehouseStock.variantId, variant.id)));
    expect(network).toMatchObject({ onHand: 5 });
    expect(physical).toMatchObject({ onHand: 5, damaged: 0 });
    const movements = await db.select().from(inventoryMovements).where(and(
      eq(inventoryMovements.referenceType, "CUSTOMER_RETURN"),
      eq(inventoryMovements.referenceId, created.id),
    ));
    expect(movements).toHaveLength(1);
    expect(movements[0]).toMatchObject({ type: "RETURN", quantity: 2, physicalQuantity: 2, branchId: branch.id, warehouseId: warehouse.id });
    expect(await db.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.customerId, customer.id))).toHaveLength(0);
  });

  it("refuses to restock a return until every line has been physically received", async () => {
    const customer = await makeUser();
    const manager = await makeUser({ role: "super_admin" });
    const { warehouse } = await makeBranch();
    const { product, variant } = await makeProduct({ stock: 3, retail: 50_000 });
    await seedWarehouseStock(warehouse.id, variant.id, 3);
    const order = await makeOrder(customer.id, 100_000);
    const [item] = await db.insert(orderItems).values({
      orderId: order.id,
      variantId: variant.id,
      productId: product.id,
      productName: product.name,
      variantName: "Standard",
      sku: variant.sku,
      unitPrice: 50_000,
      listPrice: 50_000,
      quantity: 3,
      lineTotal: 150_000,
    }).returning();
    const created = await createCustomerReturn({
      orderId: order.id,
      warehouseId: warehouse.id,
      reason: "Partial delivery came back",
      lines: [{ orderItemId: item!.id, quantity: 3, restock: true, condition: "UNOPENED" }],
    }, manager, { unrestricted: true, branchIds: [] });
    await approveCustomerReturn(created.id, manager, { unrestricted: true, branchIds: [] });
    const [returnItem] = await db.select().from(customerReturnItems).where(eq(customerReturnItems.returnId, created.id));
    await receiveCustomerReturn(created.id, { lines: [{ itemId: returnItem!.id, received: 1, damaged: 0 }] }, manager, { unrestricted: true, branchIds: [] });

    await expect(restockCustomerReturn(created.id, manager, { unrestricted: true, branchIds: [] })).rejects.toMatchObject({ code: "RETURN_RECEIPT_INCOMPLETE" });
    const [network] = await db.select().from(inventory).where(eq(inventory.variantId, variant.id));
    const [physical] = await db.select().from(warehouseStock).where(and(eq(warehouseStock.warehouseId, warehouse.id), eq(warehouseStock.variantId, variant.id)));
    expect(network).toMatchObject({ onHand: 3 });
    expect(physical).toMatchObject({ onHand: 3 });
  });
});

describe("immutable inventory history and reconciliation", () => {
  it("deduplicates movements with the same idempotency key and keeps before/after evidence", async () => {
    const { variant } = await makeProduct({ stock: 10 });
    const actor = await makeUser({ role: "super_admin" });
    const key = `test-movement:${uniq()}`;
    const first = await db.transaction((tx) => applyNetworkMovementTx(tx, {
      variantId: variant.id,
      type: "RECEIVE",
      quantity: 5,
      idempotencyKey: key,
      actorId: actor.id,
      note: "Delivery note DN-1",
      transactionRef: "PO:test",
    }));
    const replay = await db.transaction((tx) => applyNetworkMovementTx(tx, {
      variantId: variant.id,
      type: "RECEIVE",
      quantity: 5,
      idempotencyKey: key,
      actorId: actor.id,
      note: "Delivery note DN-1",
      transactionRef: "PO:test",
    }));
    expect(first).toMatchObject({ inserted: true, before: 10, after: 15 });
    expect(replay).toMatchObject({ inserted: false, id: first.id });
    const [stock] = await db.select().from(inventory).where(eq(inventory.variantId, variant.id));
    expect(stock).toMatchObject({ onHand: 15 });
    const movements = await db.select().from(inventoryMovements).where(eq(inventoryMovements.idempotencyKey, key));
    expect(movements).toHaveLength(1);
    expect(movements[0]).toMatchObject({ beforeQuantity: 10, afterQuantity: 15, productName: expect.any(String), sku: expect.any(String) });
    expect((await getProductActivity(variant.id)).some((row) => row.id === first.id)).toBe(true);
    await expect(db.update(inventoryMovements).set({ note: "rewritten" }).where(eq(inventoryMovements.id, first.id))).rejects.toThrow();
    await expect(db.delete(inventoryMovements).where(eq(inventoryMovements.id, first.id))).rejects.toThrow();
  });

  it("seeds a reconcilable opening position and refuses silent negative stock", async () => {
    const { variant } = await makeProduct({ stock: 10 });
    const actor = await makeUser({ role: "super_admin" });
    const opening = await db.transaction((tx) => seedOpeningMovementTx(tx, {
      variantId: variant.id,
      quantity: 10,
      actorId: actor.id,
      source: "TEST_OPENING",
    }));
    expect(opening.inserted).toBe(true);
    const replay = await db.transaction((tx) => seedOpeningMovementTx(tx, {
      variantId: variant.id,
      quantity: 10,
      actorId: actor.id,
      source: "TEST_OPENING",
    }));
    expect(replay.inserted).toBe(false);
    const snapshots = await db.select().from(inventoryOpeningBalances).where(eq(inventoryOpeningBalances.variantId, variant.id));
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({ quantity: 10, warehouseId: null });
    const result = await reconcileInventory(actor.id);
    expect(result.items.find((item) => item.variantId === variant.id)).toMatchObject({
      openingQuantity: 10,
      movementQuantity: 0,
      expectedQuantity: 10,
      actualQuantity: 10,
      difference: 0,
      status: "MATCH",
    });
    await expect(db.transaction((tx) => applyNetworkMovementTx(tx, {
      variantId: variant.id,
      type: "SALE",
      quantity: -11,
      physicalQuantity: -11,
      idempotencyKey: `too-much:${uniq()}`,
      actorId: actor.id,
    }))).rejects.toMatchObject({ code: "INVENTORY_NEGATIVE_STOCK" });
    const [stock] = await db.select().from(inventory).where(eq(inventory.variantId, variant.id));
    expect(stock).toMatchObject({ onHand: 10 });
  });

  it("repairs a drifted cached counter once, without the correction becoming a new discrepancy", async () => {
    const { variant } = await makeProduct({ stock: 10 });
    const actor = await makeUser({ role: "super_admin" });
    await db.transaction((tx) => seedOpeningMovementTx(tx, { variantId: variant.id, quantity: 10, actorId: actor.id }));
    await db.update(inventory).set({ onHand: 7 }).where(eq(inventory.variantId, variant.id));

    const repaired = await reconcileInventory(actor.id, { repair: true, variantId: variant.id });
    expect(repaired.items.find((item) => item.variantId === variant.id)).toMatchObject({
      expectedQuantity: 10,
      actualQuantity: 7,
      difference: -3,
      status: "DISCREPANCY",
    });
    const [stock] = await db.select().from(inventory).where(eq(inventory.variantId, variant.id));
    expect(stock).toMatchObject({ onHand: 10 });

    const second = await reconcileInventory(actor.id, { repair: true, variantId: variant.id });
    expect(second.items.find((item) => item.variantId === variant.id)).toMatchObject({
      expectedQuantity: 10,
      actualQuantity: 10,
      movementQuantity: 0,
      difference: 0,
      status: "MATCH",
    });
    const corrections = await db.select().from(inventoryMovements).where(and(
      eq(inventoryMovements.variantId, variant.id),
      eq(inventoryMovements.referenceType, "INVENTORY_RECONCILIATION"),
    ));
    expect(corrections).toHaveLength(1);
    expect(corrections[0]).toMatchObject({ quantity: 3, type: "CORRECTION" });
  });

  it("reconciles warehouse opening stock without changing network sellable stock on repair", async () => {
    const { branch, warehouse } = await makeBranch();
    const { variant } = await makeProduct({ stock: 0 });
    await seedWarehouseStock(warehouse.id, variant.id, 7);
    const actor = await makeUser({ role: "super_admin" });
    await db.transaction((tx) => seedOpeningMovementTx(tx, {
      variantId: variant.id,
      warehouseId: warehouse.id,
      branchId: branch.id,
      quantity: 7,
      actorId: actor.id,
    }));
    // Physical stock diverges only at the branch; network sellable stock must remain untouched.
    await db.update(inventory).set({ onHand: 0 }).where(eq(inventory.variantId, variant.id));
    // Network sellable stock is intentionally different from branch physical stock.
    await db.update(inventory).set({ onHand: 0 }).where(eq(inventory.variantId, variant.id));
    const result = await reconcileInventory(actor.id, { branchId: branch.id, repair: true });
    const item = result.items.find((row) => row.variantId === variant.id);
    expect(item).toMatchObject({ openingQuantity: 7, movementQuantity: 0, actualQuantity: 7, expectedQuantity: 7, status: "MATCH" });
    const [network] = await db.select().from(inventory).where(eq(inventory.variantId, variant.id));
    expect(network!.onHand).toBe(0);
    const phantom = await db.select({ total: sql<number>`count(*)::int` }).from(inventoryMovements).where(and(
      eq(inventoryMovements.variantId, variant.id),
      eq(inventoryMovements.type, "OPENING_BALANCE"),
      eq(inventoryMovements.branchId, branch.id),
    ));
    expect(Number(phantom[0]?.total)).toBe(1);

    // Drift at the branch is corrected in place and must not alter network sellable stock.
    await db.update(warehouseStock).set({ onHand: 4 }).where(and(eq(warehouseStock.warehouseId, warehouse.id), eq(warehouseStock.variantId, variant.id)));
    const repaired = await reconcileInventory(actor.id, { branchId: branch.id, repair: true });
    expect(repaired.items.find((row) => row.variantId === variant.id)).toMatchObject({
      expectedQuantity: 7,
      actualQuantity: 4,
      difference: -3,
      status: "DISCREPANCY",
    });
    const [physical] = await db.select().from(warehouseStock).where(and(eq(warehouseStock.warehouseId, warehouse.id), eq(warehouseStock.variantId, variant.id)));
    expect(physical).toMatchObject({ onHand: 7 });
    const [networkAfter] = await db.select().from(inventory).where(eq(inventory.variantId, variant.id));
    expect(networkAfter!.onHand).toBe(0);
    const second = await reconcileInventory(actor.id, { branchId: branch.id, repair: true });
    expect(second.items.find((row) => row.variantId === variant.id)).toMatchObject({ expectedQuantity: 7, actualQuantity: 7, movementQuantity: 0, status: "MATCH" });
  });
});


describe("one-time return and refund restocking", () => {
  it("does not restore sellable stock again when a physical return is restocked after its refund", async () => {
    const customer = await makeUser();
    const manager = await makeUser({ role: "super_admin" });
    const { branch, warehouse } = await makeBranch();
    const { product, variant } = await makeProduct({ stock: 5, retail: 50_000 });
    await seedWarehouseStock(warehouse.id, variant.id, 5);
    const { order, item } = await paidOrderWithItem(customer.id, variant.id, product.id, product.name, variant.sku, 2, 50_000);

    const created = await createCustomerReturn({
      orderId: order.id,
      warehouseId: warehouse.id,
      reason: "Customer returned the parts",
      lines: [{ orderItemId: item.id, quantity: 2, restock: true, condition: "UNOPENED" }],
    }, manager, { unrestricted: true, branchIds: [] });
    await approveCustomerReturn(created.id, manager, { unrestricted: true, branchIds: [] });
    const [returnItem] = await db.select().from(customerReturnItems).where(eq(customerReturnItems.returnId, created.id));
    await receiveCustomerReturn(created.id, { lines: [{ itemId: returnItem!.id, received: 2, damaged: 0 }] }, manager, { unrestricted: true, branchIds: [] });

    const [refund] = await db.insert(refunds).values({
      orderId: order.id,
      amount: order.total,
      reason: "Refund with restock",
      status: "REQUESTED",
    }).returning();
    await decideRefund(refund!.id, manager, { approve: true, restock: true });

    // The refund restored sellable stock; the later physical restock may only add warehouse stock.
    const restocked = await restockCustomerReturn(created.id, manager, { unrestricted: true, branchIds: [] });
    expect(restocked).toMatchObject({ stockMode: "PHYSICAL_ONLY", status: "RESTOCKED" });
    expect(await returnableStock(variant.id, warehouse.id)).toEqual({ network: 5, physical: 7 });
    const returnMovements = await db.select().from(inventoryMovements).where(and(
      eq(inventoryMovements.referenceType, "CUSTOMER_RETURN"),
      eq(inventoryMovements.referenceId, created.id),
    ));
    expect(returnMovements).toHaveLength(1);
    expect(returnMovements[0]).toMatchObject({ quantity: 0, physicalQuantity: 2, warehouseId: warehouse.id, branchId: branch.id });
  });

  it("allows the physical return to be recorded after a refund without restoring sellable stock twice", async () => {
    const customer = await makeUser();
    const manager = await makeUser({ role: "super_admin" });
    const { warehouse } = await makeBranch();
    const { product, variant } = await makeProduct({ stock: 5, retail: 50_000 });
    await seedWarehouseStock(warehouse.id, variant.id, 5);
    const { order, item } = await paidOrderWithItem(customer.id, variant.id, product.id, product.name, variant.sku, 2, 50_000);

    const [refund] = await db.insert(refunds).values({
      orderId: order.id,
      amount: order.total,
      reason: "Refund and restock before physical receipt",
      status: "REQUESTED",
    }).returning();
    await decideRefund(refund!.id, manager, { approve: true, restock: true });
    expect(await returnableStock(variant.id, warehouse.id)).toEqual({ network: 5, physical: 5 });

    // The refund's automatic restock record must not consume the physical return quantity.
    const created = await createCustomerReturn({
      orderId: order.id,
      refundId: refund!.id,
      warehouseId: warehouse.id,
      reason: "Goods arrived after the refund",
      lines: [{ orderItemId: item.id, quantity: 2, restock: true, condition: "UNOPENED" }],
    }, manager, { unrestricted: true, branchIds: [] });
    await approveCustomerReturn(created.id, manager, { unrestricted: true, branchIds: [] });
    const [returnItem] = await db.select().from(customerReturnItems).where(eq(customerReturnItems.returnId, created.id));
    await receiveCustomerReturn(created.id, { lines: [{ itemId: returnItem!.id, received: 2, damaged: 0 }] }, manager, { unrestricted: true, branchIds: [] });
    const restocked = await restockCustomerReturn(created.id, manager, { unrestricted: true, branchIds: [] });

    expect(restocked).toMatchObject({ stockMode: "PHYSICAL_ONLY", status: "RESTOCKED" });
    expect(await returnableStock(variant.id, warehouse.id)).toEqual({ network: 5, physical: 7 });
  });

  it("does not restore sellable stock again when the refund follows the physical return", async () => {
    const customer = await makeUser();
    const manager = await makeUser({ role: "super_admin" });
    const { warehouse } = await makeBranch();
    const { product, variant } = await makeProduct({ stock: 5, retail: 50_000 });
    await seedWarehouseStock(warehouse.id, variant.id, 5);
    const { order, item } = await paidOrderWithItem(customer.id, variant.id, product.id, product.name, variant.sku, 2, 50_000);

    const created = await createCustomerReturn({
      orderId: order.id,
      warehouseId: warehouse.id,
      reason: "Customer returned the parts",
      lines: [{ orderItemId: item.id, quantity: 2, restock: true, condition: "UNOPENED" }],
    }, manager, { unrestricted: true, branchIds: [] });
    await approveCustomerReturn(created.id, manager, { unrestricted: true, branchIds: [] });
    const [returnItem] = await db.select().from(customerReturnItems).where(eq(customerReturnItems.returnId, created.id));
    await receiveCustomerReturn(created.id, { lines: [{ itemId: returnItem!.id, received: 2, damaged: 0 }] }, manager, { unrestricted: true, branchIds: [] });
    await restockCustomerReturn(created.id, manager, { unrestricted: true, branchIds: [] });
    expect(await returnableStock(variant.id, warehouse.id)).toEqual({ network: 5, physical: 7 });

    const [refund] = await db.insert(refunds).values({
      orderId: order.id,
      amount: order.total,
      reason: "Refund after physical restock",
      status: "REQUESTED",
    }).returning();
    await decideRefund(refund!.id, manager, { approve: true, restock: true });

    expect(await returnableStock(variant.id, warehouse.id)).toEqual({ network: 5, physical: 7 });
    const orderReturns = await db.select().from(customerReturns).where(eq(customerReturns.orderId, order.id));
    expect(orderReturns).toHaveLength(1);
    expect(orderReturns[0]).toMatchObject({ id: created.id, refundId: refund!.id, stockMode: "FULL" });
    const networkRestores = await db
      .select({ quantity: sql<number>`coalesce(sum(${inventoryMovements.quantity}), 0)::int` })
      .from(inventoryMovements)
      .where(and(eq(inventoryMovements.orderId, order.id), eq(inventoryMovements.type, "RETURN")));
    expect(networkRestores[0]!.quantity).toBe(2);
  });
});
