import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db";
import { journalEntries, orders } from "@/db/schema";
import {
  approveFinancialTransaction,
  balanceSheet,
  getCashPosition,
  getPayablesSummary,
  getReceivablesSummary,
  incomeStatement,
  listJournalEntries,
  recordFinancialTransaction,
  recordReceivablePayment,
  reverseJournalEntry,
  trialBalance,
} from "@/services/accounting";
import { recordSupplierInvoice, recordSupplierPayment } from "@/services/procurement";
import { checkoutPos } from "@/services/pos";
import { makeProduct, makeSupplier, makeUser, uniq } from "../helpers/fixtures";

afterAll(async () => closeDb());

const range = () => ({ from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000) });

describe("double-entry accounting", () => {
  it("posts a balanced journal entry for a POS cash sale and keeps debits equal to credits", async () => {
    // Statements cover the whole ledger, so the sale's effect is measured as a movement, not a total.
    const pnlBefore = await incomeStatement(range());
    const { variant } = await makeProduct({ stock: 5, retail: 12_500 });
    const cashier = await makeUser({ role: "cashier" });
    const sale = await checkoutPos({ idempotencyKey: crypto.randomUUID(), lines: [{ variantId: variant.id, quantity: 2 }] }, cashier.id, cashier.name);

    const entries = await db.select().from(journalEntries).where(eq(journalEntries.sourceId, sale.id));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ sourceType: "ORDER", status: "POSTED", totalDebit: entries[0]!.totalCredit });
    expect(Number(entries[0]!.totalDebit)).toBe(sale.total);

    const tb = await trialBalance(range());
    expect(tb.totals.debit).toBe(tb.totals.credit);

    const pnl = await incomeStatement(range());
    expect(pnl.balanced).toBe(true);
    // Revenue is recognised net of output VAT: only the net leg moves gross revenue.
    expect(pnl.grossRevenue - pnlBefore.grossRevenue).toBe(sale.subtotal - sale.taxTotal);
    expect(pnl.vatCollected - pnlBefore.vatCollected).toBe(sale.taxTotal);

    const bs = await balanceSheet(range());
    expect(bs.balanced).toBe(true);
  });

  it("is replay-safe: a duplicate post for the same source is ignored, not double-counted", async () => {
    const { variant } = await makeProduct({ stock: 3, retail: 5_000 });
    const cashier = await makeUser({ role: "cashier" });
    const key = crypto.randomUUID();
    const sale = await checkoutPos({ idempotencyKey: key, lines: [{ variantId: variant.id, quantity: 1 }] }, cashier.id, cashier.name);
    // Replaying the checkout returns the stored receipt and must not add a second journal entry.
    const replay = await checkoutPos({ idempotencyKey: key, lines: [{ variantId: variant.id, quantity: 1 }] }, cashier.id, cashier.name);
    expect(replay.replayed).toBe(true);
    const entries = await db.select().from(journalEntries).where(eq(journalEntries.sourceId, sale.id));
    expect(entries).toHaveLength(1);
  });

  it("corrects by reversal, never by editing a posted entry", async () => {
    const supplier = await makeSupplier();
    const invoice = await recordSupplierInvoice({ supplierId: supplier.id, number: `INV-${uniq()}`, subtotal: 300 }, null);
    const before = await db.select().from(journalEntries).where(eq(journalEntries.sourceId, invoice.id));
    expect(before).toHaveLength(1);
    const originalId = before[0]!.id;
    const originalDebit = before[0]!.totalDebit;

    const reversal = await reverseJournalEntry(originalId, null, "Entered against the wrong supplier");
    expect(reversal.reversalOfId).toBe(originalId);
    expect(reversal.totalDebit).toBe(originalDebit);

    const [original] = await db.select().from(journalEntries).where(eq(journalEntries.id, originalId));
    expect(original!.status).toBe("REVERSED");
    // The original lines are untouched — the correction is a separate entry.
    expect(original!.totalDebit).toBe(originalDebit);

    const all = await db.select().from(journalEntries).where(and(eq(journalEntries.reversalOfId, originalId)));
    expect(all).toHaveLength(1);

    const tb = await trialBalance(range());
    expect(tb.totals.debit).toBe(tb.totals.credit);
  });

  it("tracks a customer balance from real orders and reduces it with a recorded payment", async () => {
    const customer = await makeUser();
    // Create an unpaid order directly so the receivable is provable.
    const [order] = await db
      .insert(orders)
      .values({
        userId: customer.id,
        source: "WEB",
        status: "PENDING",
        number: `AUR-${uniq().toUpperCase()}`,
        currency: "NGN",
        subtotal: 60_000,
        total: 60_000,
        customerName: customer.name,
        email: customer.email,
        phone: "+2348031234567",
        accessTokenHash: crypto.randomUUID(),
        shippingAddress: { fullName: customer.name, phone: "08031234567", line1: "12 Allen Avenue", city: "Ikeja", state: "Lagos", country: "NG" },
        shippingMethod: { id: "pickup", name: "Pickup", zone: "Lagos", provider: "In-store", etaMinDays: 0, etaMaxDays: 0 },
      })
      .returning();
    expect(order!.total).toBe(60_000);

    const before = await getReceivablesSummary();
    const account = before.accounts.find((a) => a.customerId === customer.id);
    expect(account?.outstanding).toBe(60_000);
    const outstandingBefore = before.outstanding;

    const payment = await recordReceivablePayment({ customerId: customer.id, amount: 250, method: "BANK_TRANSFER", reference: `RCP-${uniq()}` }, null);
    expect(payment.amount).toBe(25_000);

    const after = await getReceivablesSummary();
    expect(after.accounts.find((a) => a.customerId === customer.id)?.outstanding).toBe(35_000);
    expect(after.outstanding).toBe(outstandingBefore - 25_000);

    // A duplicate reference is refused rather than silently double-counted.
    await expect(recordReceivablePayment({ customerId: customer.id, amount: 1, method: "CASH", reference: payment.reference }, null)).rejects.toMatchObject({
      code: "RECEIVABLE_REFERENCE_DUPLICATE",
    });
  });

  it("records expenses and only posts them to the ledger once approved", async () => {
    const pending = await recordFinancialTransaction(
      { kind: "EXPENSE", amount: 150, categoryCode: "RENT", paymentMethod: "BANK_TRANSFER", description: "Shop rent for the month", occurredOn: new Date().toISOString().slice(0, 10) },
      null,
    );
    const entriesBefore = await db.select().from(journalEntries).where(eq(journalEntries.sourceId, pending.id));
    expect(pending.status).toBe("PENDING");
    expect(entriesBefore).toHaveLength(0);

    const approved = await approveFinancialTransaction(pending.id, true, null);
    expect(approved.status).toBe("APPROVED");
    const entriesAfter = await db.select().from(journalEntries).where(eq(journalEntries.sourceId, pending.id));
    expect(entriesAfter).toHaveLength(1);
    expect(entriesAfter[0]!.totalDebit).toBe(entriesAfter[0]!.totalCredit);

    const rejected = await recordFinancialTransaction(
      { kind: "EXPENSE", amount: 40, categoryCode: "UTILITIES", paymentMethod: "CASH", description: "Generator fuel", occurredOn: new Date().toISOString().slice(0, 10) },
      null,
    );
    const afterReject = await approveFinancialTransaction(rejected.id, false, null);
    expect(afterReject.status).toBe("REJECTED");
    expect(await db.select().from(journalEntries).where(eq(journalEntries.sourceId, rejected.id))).toHaveLength(0);

    const tb = await trialBalance(range());
    expect(tb.totals.debit).toBe(tb.totals.credit);
    const cash = await getCashPosition();
    expect(typeof cash.total).toBe("number");
  });

  it("keeps payables consistent between the invoice ledger and the supplier summary", async () => {
    const supplier = await makeSupplier();
    const invoice = await recordSupplierInvoice({ supplierId: supplier.id, number: `INV-${uniq()}`, subtotal: 200, taxPercent: 0 }, null);
    const summary = await getPayablesSummary();
    const account = summary.accounts.find((a) => a.supplierId === supplier.id);
    expect(account?.outstanding).toBe(20_000);

    await recordSupplierPayment({ supplierId: supplier.id, invoiceId: invoice.id, amount: 200, method: "BANK_TRANSFER", reference: `PAY-${uniq()}` }, null);
    const cleared = await getPayablesSummary();
    expect(cleared.accounts.find((a) => a.supplierId === supplier.id)).toBeUndefined();

    const entries = await listJournalEntries(range(), 500);
    expect(entries.every((e) => e.totalDebit === e.totalCredit)).toBe(true);
  });

  it("reports a trial balance whose debits and credits agree after mixed activity", async () => {
    const { variant } = await makeProduct({ stock: 2, retail: 7_500 });
    const cashier = await makeUser({ role: "cashier" });
    await checkoutPos({ idempotencyKey: crypto.randomUUID(), lines: [{ variantId: variant.id, quantity: 1 }] }, cashier.id, cashier.name);

    const tb = await trialBalance(range());
    expect(tb.totals.debit).toBe(tb.totals.credit);
    expect(tb.lines.length).toBeGreaterThan(0);
    expect(tb.lines.every((l) => Number.isFinite(l.balance))).toBe(true);
  });
});

