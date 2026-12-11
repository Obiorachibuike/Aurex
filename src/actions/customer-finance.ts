"use server";

import { revalidatePath } from "next/cache";
import { bool, kobo, optStr, runAction, str, uuidOrNull, type ActionState } from "@/lib/action";
import { requirePermission } from "@/lib/auth/session";
import {
  addCustomerNote,
  allocatePayment,
  getFinanceBranchScope,
  postCreditOrAdjustment,
  recordCustomerPayment,
  reconcileCustomerAccounts,
  reverseLedgerEntry,
} from "@/services/customer-finance";
import {
  approveCustomerReturn,
  createCustomerReturn,
  receiveCustomerReturn,
  rejectCustomerReturn,
  restockCustomerReturn,
} from "@/services/returns";
import { reconcileInventory } from "@/services/inventory-ledger";
import { randomToken } from "@/lib/crypto";

function key(fd: FormData) {
  return str(fd, "idempotencyKey") || `ui-${Date.now()}-${randomToken(12)}`;
}

export async function recordPaymentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("customer_finance.payments");
    const scope = await getFinanceBranchScope(actor);
    const amount = kobo(fd, "amount");
    if (amount === null || !Number.isFinite(amount)) throw new Error("Enter a valid payment amount.");
    const result = await recordCustomerPayment({
      customerId: str(fd, "customerId"),
      amount,
      method: str(fd, "method") || "BANK_TRANSFER",
      reference: optStr(fd, "reference"),
      paidAt: optStr(fd, "paidAt") ? new Date(str(fd, "paidAt")).toISOString() : undefined,
      note: optStr(fd, "note"),
      evidenceUrl: optStr(fd, "evidenceUrl"),
      branchId: uuidOrNull(fd, "branchId") ?? undefined,
      orderId: uuidOrNull(fd, "orderId") ?? undefined,
      autoAllocate: bool(fd, "autoAllocate"),
      idempotencyKey: key(fd),
    }, actor, scope);
    revalidatePath("/admin/finance/customers");
    revalidatePath(`/admin/finance/customers/${str(fd, "customerId")}`);
    return { message: `Receipt ${result.receipt.number} committed.`, data: result.receipt };
  }, { scope: "customer-finance.record-payment", audience: "admin" });
}

export async function allocatePaymentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("customer_finance.payments");
    const scope = await getFinanceBranchScope(actor);
    const amount = kobo(fd, "amount");
    if (amount === null || !Number.isFinite(amount)) throw new Error("Enter a valid allocation amount.");
    await allocatePayment({
      paymentId: str(fd, "paymentId"),
      allocations: [{ chargeEntryId: str(fd, "chargeEntryId"), amount }],
      reason: optStr(fd, "reason"),
      idempotencyKey: key(fd),
    }, actor, scope);
    revalidatePath(`/admin/finance/customers/${str(fd, "customerId")}`);
    return { message: "Payment allocated to invoice." };
  }, { scope: "customer-finance.allocate", audience: "admin" });
}

export async function creditAdjustmentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("customer_finance.manage");
    const scope = await getFinanceBranchScope(actor);
    const amount = kobo(fd, "amount");
    if (amount === null || !Number.isFinite(amount)) throw new Error("Enter a valid amount.");
    await postCreditOrAdjustment({
      customerId: str(fd, "customerId"),
      kind: str(fd, "kind") || "CREDIT",
      amount,
      reason: str(fd, "reason"),
      orderId: uuidOrNull(fd, "orderId") ?? undefined,
      chargeEntryId: uuidOrNull(fd, "chargeEntryId") ?? undefined,
      branchId: uuidOrNull(fd, "branchId") ?? undefined,
      idempotencyKey: key(fd),
    }, actor, scope);
    revalidatePath(`/admin/finance/customers/${str(fd, "customerId")}`);
    return { message: "Financial entry posted." };
  }, { scope: "customer-finance.adjustment", audience: "admin" });
}

export async function reverseEntryAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("customer_finance.refunds");
    const scope = await getFinanceBranchScope(actor);
    await reverseLedgerEntry(str(fd, "entryId"), { reason: str(fd, "reason"), idempotencyKey: key(fd) }, actor, scope);
    revalidatePath(`/admin/finance/customers/${str(fd, "customerId")}`);
    return { message: "Ledger entry reversed with an immutable reversal row." };
  }, { scope: "customer-finance.reverse", audience: "admin" });
}

export async function addCustomerNoteAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("customer_finance.manage");
    const scope = await getFinanceBranchScope(actor);
    await addCustomerNote({ customerId: str(fd, "customerId"), note: str(fd, "note"), branchId: uuidOrNull(fd, "branchId") ?? undefined }, actor, scope);
    revalidatePath(`/admin/finance/customers/${str(fd, "customerId")}`);
    return { message: "Note added." };
  }, { scope: "customer-finance.note", audience: "admin" });
}

export async function reconcileCustomersAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("customer_finance.reconcile");
    const scope = await getFinanceBranchScope(actor);
    const rows = await reconcileCustomerAccounts(actor.id, { repair: bool(fd, "repair"), customerId: uuidOrNull(fd, "customerId") ?? undefined, scope });
    revalidatePath("/admin/finance/customers");
    return { message: `Reconciliation complete: ${rows.filter((r) => r.status === "MATCH").length} matched, ${rows.filter((r) => r.status === "MISMATCH").length} mismatched, ${rows.filter((r) => r.status === "REPAIRED").length} repaired.` };
  }, { scope: "customer-finance.reconcile", audience: "admin" });
}

export async function createReturnAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("inventory.returns");
    const scope = await getFinanceBranchScope(actor);
    const orderId = str(fd, "orderId");
    const orderItemId = str(fd, "orderItemId");
    const quantity = Number(str(fd, "quantity") || 0);
    const result = await createCustomerReturn({
      orderId,
      reason: str(fd, "reason"),
      note: optStr(fd, "note"),
      refundId: uuidOrNull(fd, "refundId") ?? undefined,
      exchangeOrderId: uuidOrNull(fd, "exchangeOrderId") ?? undefined,
      warehouseId: uuidOrNull(fd, "warehouseId") ?? undefined,
      lines: [{ orderItemId, quantity, restock: bool(fd, "restock"), condition: str(fd, "condition") || "UNOPENED", note: optStr(fd, "lineNote") }],
    }, actor, scope);
    revalidatePath("/admin/returns");
    revalidatePath(`/admin/orders/${orderId}`);
    return { message: `Return ${result.number} created.` };
  }, { scope: "returns.create", audience: "admin" });
}

export async function approveReturnAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("inventory.returns");
    const scope = await getFinanceBranchScope(actor);
    await approveCustomerReturn(str(fd, "returnId"), actor, scope, optStr(fd, "note"));
    revalidatePath("/admin/returns");
    return { message: "Return approved." };
  }, { scope: "returns.approve", audience: "admin" });
}

export async function receiveReturnAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("inventory.returns");
    const scope = await getFinanceBranchScope(actor);
    const received = Number(str(fd, "received") || 0);
    const damaged = Number(str(fd, "damaged") || 0);
    await receiveCustomerReturn(str(fd, "returnId"), {
      lines: [{ itemId: str(fd, "itemId"), received, damaged }],
      note: optStr(fd, "note"),
    }, actor, scope);
    revalidatePath("/admin/returns");
    return { message: "Physical receipt recorded. Stock is unchanged until restocking is approved." };
  }, { scope: "returns.receive", audience: "admin" });
}

export async function restockReturnAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("inventory.returns");
    const scope = await getFinanceBranchScope(actor);
    const restocked = await restockCustomerReturn(str(fd, "returnId"), actor, scope);
    revalidatePath("/admin/returns");
    return {
      message: restocked.stockMode === "PHYSICAL_ONLY"
        ? "Physical goods recorded. Sellable stock was already restored by the refund."
        : "Received goods restocked.",
    };
  }, { scope: "returns.restock", audience: "admin" });
}

export async function rejectReturnAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("inventory.returns");
    const scope = await getFinanceBranchScope(actor);
    await rejectCustomerReturn(str(fd, "returnId"), actor, scope, str(fd, "reason"));
    revalidatePath("/admin/returns");
    return { message: "Return rejected." };
  }, { scope: "returns.reject", audience: "admin" });
}

export async function reconcileInventoryAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("inventory.reconcile");
    const scope = await getFinanceBranchScope(actor);
    if (!scope.unrestricted && !scope.branchIds.length) throw new Error("Your account is not assigned to a branch.");
    const branchTargets = scope.unrestricted ? [uuidOrNull(fd, "branchId")] : scope.branchIds;
    let variants = 0;
    let discrepancies = 0;
    let incomplete = 0;
    for (const branchId of branchTargets) {
      const result = await reconcileInventory(actor.id, { repair: bool(fd, "repair"), branchId });
      variants += result.items.length;
      discrepancies += result.run.discrepancyCount;
      incomplete += result.run.incompleteCount;
    }
    revalidatePath("/admin/inventory/reconciliation");
    return { message: `Checked ${variants} variants: ${discrepancies} discrepancies, ${incomplete} with incomplete history.` };
  }, { scope: "inventory.reconcile", audience: "admin" });
}
