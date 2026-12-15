"use server";

import { revalidatePath } from "next/cache";
import { bool, optStr, runAction, str, type ActionState } from "@/lib/action";
import { requireAnyPermission, requirePermission } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import {
  approveFinancialTransaction,
  recordFinancialTransaction,
  recordReceivablePayment,
  reverseJournalEntry,
  upsertAccount,
  upsertExpenseCategory,
  upsertTaxRate,
} from "@/services/accounting";
import {
  adjustStockWithAudit,
  approveTransfer,
  cancelTransfer,
  createTransfer,
  dispatchTransfer,
  receiveTransfer,
  runInventoryValuation,
} from "@/services/stock-ops";
import {
  assignStaffToBranch,
  createBranch,
  createWarehouseDetailed,
  setBranchActive,
  setWarehouseActive,
  unassignStaffFromBranch,
  updateBranch,
} from "@/services/locations";
import {
  approvePurchaseOrder,
  cancelPurchaseOrder,
  createPurchaseOrder,
  createSupplier,
  linkSupplierProduct,
  matchSupplierInvoice,
  receiveGoods,
  recordSupplierInvoice,
  recordSupplierPayment,
  setSupplierActive,
  submitPurchaseOrder,
  updateSupplier,
} from "@/services/procurement";
import { closeShift, openShift, recordCashMovement } from "@/services/pos-shifts";
import { detectAnomalies, generateBusinessReport, generateInventoryForecasts, generateSalesForecast, resolveAnomalyFlag, type ReportKind } from "@/services/analytics";
import { getBranchScope } from "@/services/locations";
import { generateBusinessHealthReport, generateCashFlowForecast } from "@/services/ai/business-health";
import { formatMoney } from "@/lib/utils";

/**
 * Server actions for the ERP modules (branches, warehouses, transfers, procurement, finance, POS
 * shifts). Every action checks the permission on the server; hiding a button in the UI is never
 * the authorization mechanism.
 */

type S = ActionState;

function json(fd: FormData, key = "payload"): Record<string, unknown> {
  try {
    return JSON.parse(str(fd, key)) as Record<string, unknown>;
  } catch {
    throw new AppError("The form could not be read. Please reload the page and try again.", "FORM_PAYLOAD_INVALID", 400);
  }
}

function revalidateAll(...paths: string[]) {
  for (const p of paths) revalidatePath(p);
}

/* ─────────────────────────────── Branches ─────────────────────────────── */

export async function createBranchAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("branches.manage");
      const row = await createBranch(json(fd), actor.id);
      revalidateAll("/admin/branches", "/admin/warehouses");
      return { message: `Branch ${row.name} created.`, data: row };
    },
    { scope: "branch.create", audience: "admin" },
  );
}

export async function updateBranchAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("branches.manage");
      const id = str(fd, "id");
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError("Select the branch to update.", "BRANCH_ID_REQUIRED", 400);
      const row = await updateBranch(id, json(fd), actor.id);
      revalidateAll("/admin/branches");
      return { message: "Branch updated.", data: row };
    },
    { scope: "branch.update", audience: "admin" },
  );
}

export async function setBranchActiveAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("branches.manage");
      const row = await setBranchActive(str(fd, "id"), bool(fd, "isActive"), actor.id);
      revalidateAll("/admin/branches");
      return { message: row.isActive ? "Branch reactivated." : "Branch deactivated.", data: row };
    },
    { scope: "branch.active", audience: "admin" },
  );
}

export async function assignStaffAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("branches.manage");
      const scope = str(fd, "scope") === "MANAGER" ? "MANAGER" : "LOCAL";
      await assignStaffToBranch(str(fd, "branchId"), str(fd, "userId"), scope, actor.id);
      revalidateAll("/admin/branches", "/admin/staff");
      return { message: "Staff member assigned to the branch." };
    },
    { scope: "branch.assign", audience: "admin" },
  );
}

export async function unassignStaffAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("branches.manage");
      await unassignStaffFromBranch(str(fd, "branchId"), str(fd, "userId"), actor.id);
      revalidateAll("/admin/branches", "/admin/staff");
      return { message: "Staff member removed from the branch." };
    },
    { scope: "branch.unassign", audience: "admin" },
  );
}

export async function createWarehouseAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("branches.manage");
      const row = await createWarehouseDetailed(json(fd), actor.id);
      revalidateAll("/admin/warehouses", "/admin/branches", "/admin/transfers");
      return { message: `Warehouse ${row.name} created.`, data: row };
    },
    { scope: "warehouse.create", audience: "admin" },
  );
}

export async function setWarehouseActiveAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("branches.manage");
      const row = await setWarehouseActive(str(fd, "id"), bool(fd, "isActive"), actor.id);
      revalidateAll("/admin/warehouses");
      return { message: row.isActive ? "Warehouse reactivated." : "Warehouse deactivated.", data: row };
    },
    { scope: "warehouse.active", audience: "admin" },
  );
}

/* ─────────────────────────────── Stock transfers ─────────────────────────────── */

export async function createTransferAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("inventory.transfer");
      const row = await createTransfer(json(fd), actor.id);
      revalidateAll("/admin/transfers");
      return { message: `Transfer ${row.reference} created.`, data: row };
    },
    { scope: "transfer.create", audience: "admin" },
  );
}

export async function decideTransferAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("procurement.approve");
      const approve = str(fd, "decision") === "approve";
      const row = await approveTransfer(str(fd, "id"), actor.id, approve, optStr(fd, "reason"));
      revalidateAll("/admin/transfers");
      return { message: approve ? "Transfer approved." : "Transfer rejected.", data: row };
    },
    { scope: "transfer.approve", audience: "admin" },
  );
}

export async function dispatchTransferAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("inventory.transfer");
      const row = await dispatchTransfer(str(fd, "id"), actor.id);
      revalidateAll("/admin/transfers", "/admin/inventory");
      return { message: `Transfer ${row.reference} dispatched.`, data: row };
    },
    { scope: "transfer.dispatch", audience: "admin" },
  );
}

export async function receiveTransferAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("inventory.transfer");
      const result = await receiveTransfer(str(fd, "id"), json(fd), actor.id);
      revalidateAll("/admin/transfers", "/admin/inventory");
      return {
        message:
          result.outstandingUnits > 0
            ? `Partially received: ${result.receivedUnits} unit(s) in, ${result.damagedUnits} damaged, ${result.outstandingUnits} still outstanding.`
            : `Transfer received: ${result.receivedUnits} unit(s) in, ${result.damagedUnits} damaged.`,
        data: result,
      };
    },
    { scope: "transfer.receive", audience: "admin" },
  );
}

export async function cancelTransferAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("inventory.transfer");
      await cancelTransfer(str(fd, "id"), actor.id, optStr(fd, "reason"));
      revalidateAll("/admin/transfers");
      return { message: "Transfer cancelled." };
    },
    { scope: "transfer.cancel", audience: "admin" },
  );
}

export async function adjustStockAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("inventory.manage");
      const row = await adjustStockWithAudit(json(fd), actor.id);
      revalidateAll("/admin/inventory", "/admin/adjustments");
      return { message: `Stock adjusted: ${row.previousQuantity} → ${row.newQuantity}.`, data: row };
    },
    { scope: "stock.adjust", audience: "admin" },
  );
}

export async function runValuationAction(): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("inventory.manage");
      const result = await runInventoryValuation(actor.id);
      revalidateAll("/admin/inventory");
      return { message: `Valuation complete: ${result.totals.totalUnits} unit(s) at ₦${(result.totals.totalCost / 100).toLocaleString("en-NG")} cost value.`, data: result.totals };
    },
    { scope: "inventory.valuation", audience: "admin" },
  );
}

/* ─────────────────────────────── Procurement ─────────────────────────────── */

export async function createSupplierAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("procurement.manage");
      const row = await createSupplier(json(fd), actor.id);
      revalidateAll("/admin/suppliers");
      return { message: `Supplier ${row.name} created.`, data: row };
    },
    { scope: "supplier.create", audience: "admin" },
  );
}

export async function updateSupplierAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("procurement.manage");
      const row = await updateSupplier(str(fd, "id"), json(fd), actor.id);
      revalidateAll("/admin/suppliers");
      return { message: "Supplier updated.", data: row };
    },
    { scope: "supplier.update", audience: "admin" },
  );
}

export async function setSupplierActiveAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("procurement.manage");
      const row = await setSupplierActive(str(fd, "id"), bool(fd, "isActive"), actor.id);
      revalidateAll("/admin/suppliers");
      return { message: row.isActive ? "Supplier reactivated." : "Supplier deactivated.", data: row };
    },
    { scope: "supplier.active", audience: "admin" },
  );
}

export async function linkSupplierProductAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("procurement.manage");
      await linkSupplierProduct(json(fd), actor.id);
      revalidateAll("/admin/suppliers");
      return { message: "Supplier product link saved." };
    },
    { scope: "supplier_product.link", audience: "admin" },
  );
}

export async function createPurchaseOrderAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("procurement.manage");
      const row = await createPurchaseOrder(json(fd), actor.id);
      revalidateAll("/admin/purchase-orders", "/admin/suppliers");
      return { message: `Purchase order ${row.number} saved.`, data: row };
    },
    { scope: "purchase_order.create", audience: "admin" },
  );
}

export async function submitPurchaseOrderAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("procurement.manage");
      const row = await submitPurchaseOrder(str(fd, "id"), actor.id);
      revalidateAll("/admin/purchase-orders");
      return { message: `Purchase order ${row.number} submitted for approval.`, data: row };
    },
    { scope: "purchase_order.submit", audience: "admin" },
  );
}

export async function decidePurchaseOrderAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("procurement.approve");
      const approve = str(fd, "decision") === "approve";
      const row = await approvePurchaseOrder(str(fd, "id"), actor.id, approve, optStr(fd, "reason"));
      revalidateAll("/admin/purchase-orders");
      return { message: approve ? `Purchase order ${row.number} approved.` : `Purchase order ${row.number} rejected.`, data: row };
    },
    { scope: "purchase_order.approve", audience: "admin" },
  );
}

export async function cancelPurchaseOrderAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("procurement.manage");
      await cancelPurchaseOrder(str(fd, "id"), actor.id, optStr(fd, "reason"));
      revalidateAll("/admin/purchase-orders");
      return { message: "Purchase order cancelled." };
    },
    { scope: "purchase_order.cancel", audience: "admin" },
  );
}

export async function receiveGoodsAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("goods.receive");
      const result = await receiveGoods(json(fd), actor.id);
      revalidateAll("/admin/receiving", "/admin/purchase-orders", "/admin/inventory", "/admin/supplier-invoices", "/admin/finance");
      return { message: `GRN ${result.grn.number} posted: ${result.receivedUnits} unit(s) received, ${result.damagedUnits} damaged.`, data: result };
    },
    { scope: "grn.post", audience: "admin" },
  );
}

export async function recordSupplierInvoiceAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("finance.manage");
      const row = await recordSupplierInvoice(json(fd), actor.id);
      revalidateAll("/admin/supplier-invoices", "/admin/finance");
      return { message: `Supplier invoice ${row.number} recorded.`, data: row };
    },
    { scope: "supplier_invoice.record", audience: "admin" },
  );
}

export async function matchSupplierInvoiceAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("finance.manage");
      const row = await matchSupplierInvoice(str(fd, "id"), actor.id);
      revalidateAll("/admin/supplier-invoices", "/admin/finance");
      return { message: `Invoice ${row.number} match: ${row.matchStatus.toLowerCase().replace(/_/g, " ")}.`, data: row };
    },
    { scope: "supplier_invoice.match", audience: "admin" },
  );
}

export async function overrideSupplierInvoiceMatchAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requireAnyPermission("finance.manage", "procurement.approve");
      const note = str(fd, "note");
      const row = await matchSupplierInvoice(str(fd, "id"), actor.id, { override: true, note });
      revalidateAll("/admin/supplier-invoices", "/admin/finance");
      return { message: `Invoice ${row.number} variance override recorded.`, data: row };
    },
    { scope: "supplier_invoice.match_override", audience: "admin" },
  );
}

export async function recordSupplierPaymentAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("finance.manage");
      const row = await recordSupplierPayment(json(fd), actor.id);
      revalidateAll("/admin/supplier-invoices", "/admin/finance", "/admin/ledger");
      return { message: `Supplier payment ${row.reference} recorded.`, data: row };
    },
    { scope: "supplier_payment.record", audience: "admin" },
  );
}

/* ─────────────────────────────── Finance ─────────────────────────────── */

export async function upsertAccountAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("finance.manage");
      const row = await upsertAccount(json(fd), actor.id);
      revalidateAll("/admin/ledger", "/admin/finance");
      return { message: `Account ${row.code} ${row.name} saved.`, data: row };
    },
    { scope: "account.upsert", audience: "admin" },
  );
}

export async function upsertExpenseCategoryAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("finance.manage");
      const row = await upsertExpenseCategory(json(fd), actor.id);
      revalidateAll("/admin/finance", "/admin/ledger");
      return { message: `Category ${row.name} saved.`, data: row };
    },
    { scope: "expense_category.upsert", audience: "admin" },
  );
}

export async function upsertTaxRateAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("settings.manage");
      const row = await upsertTaxRate(json(fd), actor.id);
      revalidateAll("/admin/finance", "/admin/settings");
      return { message: `Tax rate ${row.name} saved (${row.rateBps / 100}%).`, data: row };
    },
    { scope: "tax_rate.upsert", audience: "admin" },
  );
}

export async function recordFinancialTransactionAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("finance.manage");
      const row = await recordFinancialTransaction(json(fd), actor.id);
      revalidateAll("/admin/finance", "/admin/ledger");
      return { message: `${row.kind === "EXPENSE" ? "Expense" : "Income"} recorded${row.status === "APPROVED" ? " and posted to the ledger" : " (pending approval)"}.`, data: row };
    },
    { scope: "financial_tx.record", audience: "admin" },
  );
}

export async function approveFinancialTransactionAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("finance.manage");
      const approve = str(fd, "decision") === "approve";
      const row = await approveFinancialTransaction(str(fd, "id"), approve, actor.id);
      revalidateAll("/admin/finance", "/admin/ledger");
      return { message: approve ? "Record approved and posted to the ledger." : "Record rejected — nothing was posted.", data: row };
    },
    { scope: "financial_tx.approve", audience: "admin" },
  );
}

export async function reverseJournalEntryAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("finance.manage");
      const reason = str(fd, "reason");
      const row = await reverseJournalEntry(str(fd, "id"), actor.id, reason);
      revalidateAll("/admin/ledger", "/admin/finance");
      return { message: `Reversal entry ${row.number} posted.`, data: row };
    },
    { scope: "journal.reverse", audience: "admin" },
  );
}

export async function recordReceivablePaymentAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("finance.manage");
      const row = await recordReceivablePayment(json(fd), actor.id);
      revalidateAll("/admin/receivables", "/admin/finance", "/admin/ledger");
      return { message: `Customer payment ${row.reference} recorded.`, data: row };
    },
    { scope: "receivable.payment", audience: "admin" },
  );
}

/* ─────────────────────────────── POS shifts ─────────────────────────────── */

export async function openShiftAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("pos.shift");
      const row = await openShift(json(fd), actor.id);
      revalidateAll("/admin/pos", "/admin/shifts");
      return { message: "Shift opened.", data: row };
    },
    { scope: "pos.shift.open", audience: "admin" },
  );
}

export async function recordCashMovementAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("pos.shift");
      const row = await recordCashMovement(json(fd), actor.id);
      revalidateAll("/admin/pos", "/admin/shifts");
      return { message: `${row.type === "PAY_IN" ? "Cash added to" : "Cash removed from"} the drawer.`, data: row };
    },
    { scope: "pos.cash.movement", audience: "admin" },
  );
}

export async function closeShiftAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("pos.shift");
      const row = await closeShift(json(fd), actor.id);
      revalidateAll("/admin/pos", "/admin/shifts");
      const diff = (row.discrepancy ?? 0) / 100;
      return {
        message: diff === 0 ? "Shift closed — the drawer balanced exactly." : `Shift closed with a variance of ₦${diff.toFixed(2)}.`,
        data: row,
      };
    },
    { scope: "pos.shift.close", audience: "admin" },
  );
}

/* ─────────────────────────── AI business intelligence ─────────────────────────── */

/** Builds a reporting window in the business timezone from a "last N days" input. */
function windowFromDays(raw: unknown, fallback = 30) {
  const parsed = Number(raw);
  const days = Number.isFinite(parsed) && parsed >= 1 && parsed <= 365 ? Math.round(parsed) : fallback;
  const to = new Date();
  return { days, range: { from: new Date(to.getTime() - days * 86_400_000), to, branchId: null } };
}

const REPORT_KINDS: ReportKind[] = ["DAILY_SUMMARY", "WEEKLY_REPORT", "MONTHLY_SUMMARY", "INVENTORY", "PROCUREMENT", "BRANCH_COMPARISON"];

export async function generateInventoryForecastsAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("ai.analyst");
      const result = await generateInventoryForecasts(json(fd), actor.id);
      revalidateAll("/admin/insights");
      return {
        message:
          result.atRiskCount > 0
            ? `${result.atRiskCount} product(s) may stock out within ${result.horizonDays} days. Recommendations are advisory until a purchase order is approved.`
            : `No product is projected to stock out within ${result.horizonDays} days on the last ${result.sampleDays} days of sales.`,
        data: { atRisk: result.atRiskCount },
      };
    },
    { scope: "analytics.inventory_forecast", audience: "admin" },
  );
}

export async function generateSalesForecastAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("ai.analyst");
      const scope = await getBranchScope(actor);
      const result = await generateSalesForecast(json(fd), actor.id, scope);
      revalidateAll("/admin/insights");
      return {
        message: `Projected ${formatMoney(Number(result.expectedRevenue ?? 0), result.baseCurrency)} over the next ${result.horizonDays} days (${result.confidence} confidence). This is a projection, not a commitment.`,
        data: { confidence: result.confidence, baseCurrency: result.baseCurrency },
      };
    },
    { scope: "analytics.sales_forecast", audience: "admin" },
  );
}

export async function detectAnomaliesAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("ai.analyst");
      const { days, range } = windowFromDays(json(fd).days);
      const result = await detectAnomalies(range, actor.id);
      revalidateAll("/admin/insights");
      return {
        message: result.findings.length
          ? `${result.findings.length} pattern(s) over the last ${days} days are worth a human look. Nothing here is a finding of wrongdoing.`
          : `No unusual patterns found over the last ${days} days.`,
        data: { findings: result.findings.length },
      };
    },
    { scope: "analytics.anomaly_scan", audience: "admin" },
  );
}

export async function generateBusinessReportAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("ai.analyst");
      const input = json(fd);
      const kind = REPORT_KINDS.includes(String(input.kind) as ReportKind) ? (String(input.kind) as ReportKind) : "DAILY_SUMMARY";
      const { range } = windowFromDays(input.days);
      const scope = await getBranchScope(actor);
      const report = await generateBusinessReport(kind, range, actor.id, scope);
      revalidateAll("/admin/insights");
      return { message: `${report.title} generated from posted records.`, data: { id: report.id } };
    },
    { scope: "analytics.business_report", audience: "admin" },
  );
}

export async function resolveAnomalyAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("ai.analyst");
      const input = json(fd);
      const status = input.status === "DISMISSED" ? "DISMISSED" : "REVIEWED";
      await resolveAnomalyFlag(String(input.id ?? ""), status, actor.id);
      revalidateAll("/admin/insights");
      return { message: status === "DISMISSED" ? "Flag dismissed." : "Flag marked as reviewed." };
    },
    { scope: "analytics.anomaly_resolve", audience: "admin" },
  );
}

/* ─────────────────────────── Executive intelligence ─────────────────────────── */

export async function generateBusinessHealthAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requireAnyPermission("ai.manage", "ai.analyst", "ai.view", "finance.view");
      const input = json(fd);
      const days = Number(input.days);
      const result = await generateBusinessHealthReport({ days: Number.isFinite(days) ? days : 30 }, actor);
      revalidateAll("/admin/insights", "/admin/advisory", "/admin/analyst");
      return {
        message: `Business health ${result.report.grade === "INSUFFICIENT_DATA" ? "has insufficient sales data" : `is ${result.report.grade} (${result.report.score}/100)`}. ${result.recommendationsCreated} new recommendation(s), ${result.recommendationsUpdated} updated.`,
        data: { insightId: result.insight.id, score: result.report.score, grade: result.report.grade },
      };
    },
    { scope: "analytics.business_health", audience: "admin" },
  );
}

export async function generateCashFlowForecastAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requireAnyPermission("ai.manage", "ai.analyst", "finance.view", "finance.manage");
      const input = json(fd);
      const result = await generateCashFlowForecast({ horizonDays: input.horizonDays, sampleDays: input.sampleDays }, actor);
      revalidateAll("/admin/insights", "/admin/finance", "/admin/analyst");
      return {
        message: `Projected ${result.forecast.baseCurrency} net cash movement ${(result.forecast.projectedNet / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })} over ${result.forecast.horizonDays} days (${result.forecast.confidence} confidence). This is not a liquidity guarantee.`,
        data: { insightId: result.insight.id, confidence: result.forecast.confidence },
      };
    },
    { scope: "analytics.cash_flow_forecast", audience: "admin" },
  );
}
