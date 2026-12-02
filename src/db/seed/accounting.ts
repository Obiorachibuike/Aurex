import { eq, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/db";
import { chartOfAccounts, expenseCategories, storeSettings, taxRates } from "@/db/schema";

/**
 * Default chart of accounts. Codes follow a conventional 1xxx–7xxx layout so an accountant can
 * recognise them immediately. `isSystem` rows are created by the seed and should not be deleted;
 * businesses add their own accounts on top.
 *
 * Money is integer minor units (kobo), so every journal line is exact integer arithmetic.
 */
export const CHART_OF_ACCOUNTS_SEED = [
  { code: "1000", name: "Cash on Hand", type: "ASSET", subtype: "Current assets", normalBalance: "DEBIT", description: "Physical cash in branch drawers." },
  { code: "1010", name: "Bank — Paystack", type: "ASSET", subtype: "Current assets", normalBalance: "DEBIT", description: "Settlements held with Paystack." },
  { code: "1020", name: "Bank — Flutterwave", type: "ASSET", subtype: "Current assets", normalBalance: "DEBIT", description: "Settlements held with Flutterwave." },
  { code: "1030", name: "Bank — Other", type: "ASSET", subtype: "Current assets", normalBalance: "DEBIT", description: "Other business bank accounts." },
  { code: "1100", name: "Inventory", type: "ASSET", subtype: "Current assets", normalBalance: "DEBIT", description: "Stock valued at weighted-average cost." },
  { code: "1200", name: "Accounts Receivable", type: "ASSET", subtype: "Current assets", normalBalance: "DEBIT", description: "Amounts customers owe on credit sales." },
  { code: "1300", name: "VAT Input (Recoverable)", type: "ASSET", subtype: "Current assets", normalBalance: "DEBIT", description: "VAT paid to suppliers, recoverable from FIRS." },
  { code: "2000", name: "Accounts Payable", type: "LIABILITY", subtype: "Current liabilities", normalBalance: "CREDIT", description: "Amounts owed to suppliers." },
  { code: "2100", name: "VAT Output (Payable)", type: "LIABILITY", subtype: "Current liabilities", normalBalance: "CREDIT", description: "VAT charged to customers, payable to FIRS." },
  { code: "2200", name: "Withholding Tax Payable", type: "LIABILITY", subtype: "Current liabilities", normalBalance: "CREDIT", description: "WHT deducted from supplier payments." },
  { code: "3000", name: "Owner's Equity", type: "EQUITY", subtype: "Equity", normalBalance: "CREDIT", description: "Capital contributed by the owners." },
  { code: "3100", name: "Retained Earnings", type: "EQUITY", subtype: "Equity", normalBalance: "CREDIT", description: "Accumulated profits kept in the business." },
  { code: "4000", name: "Sales Revenue", type: "REVENUE", subtype: "Operating revenue", normalBalance: "CREDIT", description: "Retail and POS sales, net of discounts." },
  { code: "4100", name: "Wholesale Sales Revenue", type: "REVENUE", subtype: "Operating revenue", normalBalance: "CREDIT", description: "Approved wholesale account sales." },
  { code: "4200", name: "Shipping Income", type: "REVENUE", subtype: "Operating revenue", normalBalance: "CREDIT", description: "Delivery fees charged to customers." },
  { code: "4900", name: "Other Income", type: "REVENUE", subtype: "Non-operating revenue", normalBalance: "CREDIT", description: "Income that is not from selling stock." },
  { code: "5000", name: "Cost of Goods Sold", type: "EXPENSE", subtype: "Cost of sales", normalBalance: "DEBIT", description: "Weighted-average cost of stock sold." },
  { code: "5100", name: "Inventory Adjustments & Shrinkage", type: "EXPENSE", subtype: "Cost of sales", normalBalance: "DEBIT", description: "Damaged, lost or written-off stock." },
  { code: "6000", name: "Rent", type: "EXPENSE", subtype: "Operating expenses", normalBalance: "DEBIT" },
  { code: "6010", name: "Salaries & Wages", type: "EXPENSE", subtype: "Operating expenses", normalBalance: "DEBIT" },
  { code: "6020", name: "Utilities", type: "EXPENSE", subtype: "Operating expenses", normalBalance: "DEBIT" },
  { code: "6030", name: "Transport & Logistics", type: "EXPENSE", subtype: "Operating expenses", normalBalance: "DEBIT" },
  { code: "6040", name: "Marketing & Advertising", type: "EXPENSE", subtype: "Operating expenses", normalBalance: "DEBIT" },
  { code: "6050", name: "Bank & Payment Fees", type: "EXPENSE", subtype: "Operating expenses", normalBalance: "DEBIT" },
  { code: "6060", name: "Repairs & Maintenance", type: "EXPENSE", subtype: "Operating expenses", normalBalance: "DEBIT" },
  { code: "6070", name: "Internet & Software", type: "EXPENSE", subtype: "Operating expenses", normalBalance: "DEBIT" },
  { code: "6080", name: "Professional Fees", type: "EXPENSE", subtype: "Operating expenses", normalBalance: "DEBIT" },
  { code: "6900", name: "Sundry Expenses", type: "EXPENSE", subtype: "Operating expenses", normalBalance: "DEBIT" },
] as const;

export const EXPENSE_CATEGORY_SEED = [
  { code: "RENT", name: "Rent", kind: "EXPENSE", account: "6000" },
  { code: "SALARIES", name: "Salaries & wages", kind: "EXPENSE", account: "6010" },
  { code: "UTILITIES", name: "Utilities (power, water)", kind: "EXPENSE", account: "6020" },
  { code: "TRANSPORT", name: "Transport & logistics", kind: "EXPENSE", account: "6030" },
  { code: "MARKETING", name: "Marketing & advertising", kind: "EXPENSE", account: "6040" },
  { code: "BANK_FEES", name: "Bank & payment fees", kind: "EXPENSE", account: "6050" },
  { code: "REPAIRS", name: "Repairs & maintenance", kind: "EXPENSE", account: "6060" },
  { code: "SOFTWARE", name: "Internet & software", kind: "EXPENSE", account: "6070" },
  { code: "PROFESSIONAL", name: "Professional fees", kind: "EXPENSE", account: "6080" },
  { code: "SUNDRY", name: "Sundry expenses", kind: "EXPENSE", account: "6900" },
  { code: "OTHER_INCOME", name: "Other income", kind: "INCOME", account: "4900" },
] as const;

/** Nigerian VAT at 7.5%, configurable with effective dates in Admin › Finance › Tax rates. */
export const DEFAULT_TAX_RATES = [
  { code: "VAT", name: "Nigerian VAT", rateBps: 750, pricesIncludeTax: true, isDefault: true },
] as const;

/** Idempotent: safe to run on every deploy. Never overwrites edits made in the admin dashboard. */
export async function seedAccounting(db: Db | DbOrTx): Promise<void> {
  for (const a of CHART_OF_ACCOUNTS_SEED) {
    await db
      .insert(chartOfAccounts)
      .values({ ...a, isSystem: true })
      .onConflictDoNothing({ target: chartOfAccounts.code });
  }
  const accounts = await db.select({ id: chartOfAccounts.id, code: chartOfAccounts.code }).from(chartOfAccounts);
  for (const c of EXPENSE_CATEGORY_SEED) {
    const accountId = accounts.find((a) => a.code === c.account)?.id ?? null;
    await db
      .insert(expenseCategories)
      .values({ code: c.code, name: c.name, kind: c.kind, accountId })
      .onConflictDoNothing({ target: expenseCategories.code });
  }
  for (const t of DEFAULT_TAX_RATES) {
    await db.insert(taxRates).values({ ...t, isActive: true }).onConflictDoNothing({ target: taxRates.code });
  }
  // Keep the store's configured tax rate in sync with the default tax-rate row so existing
  // checkout maths keeps working while the configurable rate becomes the source of truth.
  const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(taxRates);
  if (n > 0) {
    const [def] = await db.select().from(taxRates).where(sql`${taxRates.isDefault} = true and ${taxRates.isActive} = true`).limit(1);
    if (def) {
      const [existing] = await db.select().from(storeSettings).where(eq(storeSettings.key, "tax")).limit(1);
      if (!existing) {
        await db.insert(storeSettings).values({
          key: "tax",
          value: { ratePercent: def.rateBps / 100, pricesIncludeTax: def.pricesIncludeTax, label: def.name },
        });
      }
    }
  }
}
