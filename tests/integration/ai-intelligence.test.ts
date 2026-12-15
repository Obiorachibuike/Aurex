import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db";
import {
  customerCreditProfiles,
  customerLedgerEntries,
  orderItems,
  orders,
  purchaseOrders,
  supplierProducts,
} from "@/db/schema";
import { randomToken, sha256 } from "@/lib/crypto";
import { ANALYST_TOOLS, analystToolSpecs, executeAnalystTool } from "@/services/ai/analyst";
import { getCreditExposure, getCustomerInsight, getPurchasingRecommendations } from "@/services/ai/intelligence";
import { getUserContext } from "@/services/auth";
import { getOrCreateCustomerAccount } from "@/services/customer-finance";
import { assignStaffToBranch, getBranchScope } from "@/services/locations";
import { makeBranch, makeProduct, makeSupplier, makeUser, uniq } from "../helpers/fixtures";

afterAll(async () => closeDb());

async function makeOrder(input: {
  userId: string;
  email: string;
  branchId: string;
  variantId: string;
  productId: string;
  productName: string;
  sku: string;
  total: number;
}) {
  const [order] = await db
    .insert(orders)
    .values({
      number: `AUR-${uniq("AI").slice(0, 14).toUpperCase()}`,
      userId: input.userId,
      email: input.email,
      phone: "+2348031234567",
      customerName: "AI Insight Buyer",
      status: "PAID",
      source: "WEB",
      subtotal: input.total,
      total: input.total,
      baseSubtotal: input.total,
      baseTotal: input.total,
      branchId: input.branchId,
      accessTokenHash: sha256(randomToken()),
      shippingAddress: { fullName: "AI Insight Buyer", phone: "08031234567", line1: "1 Test Way", city: "Ikeja", state: "Lagos", country: "NG" },
      shippingMethod: { id: "manual", name: "Test delivery", zone: "Lagos", provider: "manual", etaMinDays: 0, etaMaxDays: 0 },
      paidAt: new Date(),
    })
    .returning();
  await db.insert(orderItems).values({
    orderId: order!.id,
    productId: input.productId,
    variantId: input.variantId,
    productName: input.productName,
    variantName: "Standard",
    sku: input.sku,
    unitPrice: input.total,
    baseUnitPrice: input.total,
    listPrice: input.total,
    quantity: 1,
    lineTotal: input.total,
  });
  return order!;
}

async function makeLedgerCharge(input: { customerId: string; branchId: string; amount: number; dueAt: Date }) {
  const [row] = await db
    .insert(customerLedgerEntries)
    .values({
      entryNumber: uniq("CLE").toUpperCase(),
      customerId: input.customerId,
      branchId: input.branchId,
      type: "CHARGE",
      transactionRef: uniq("charge"),
      sourceType: "TEST",
      sourceId: uniq("source"),
      debit: input.amount,
      credit: 0,
      balanceAfter: input.amount,
      description: "Integration test credit charge",
      idempotencyKey: uniq("idem"),
      occurredAt: new Date(),
      dueAt: input.dueAt,
    })
    .returning();
  return row!;
}

describe("secured AI business intelligence", () => {
  it("keeps customer insight within the assigned branch and exposes evidence and freshness", async () => {
    const branchA = await makeBranch({ name: "AI Branch A" });
    const branchB = await makeBranch({ name: "AI Branch B" });
    const { product, variant } = await makeProduct({ stock: 5, retail: 250_000 });
    const customerA = await makeUser();
    const customerB = await makeUser();
    await makeOrder({ userId: customerA.id, email: customerA.email, branchId: branchA.branch.id, variantId: variant.id, productId: product.id, productName: product.name, sku: variant.sku, total: 125_000 });
    await makeOrder({ userId: customerB.id, email: customerB.email, branchId: branchB.branch.id, variantId: variant.id, productId: product.id, productName: product.name, sku: variant.sku, total: 999_000 });

    const staff = await makeUser({ role: "branch_manager" });
    await assignStaffToBranch(branchA.branch.id, staff.id, "MANAGER", null);
    const actor = (await getUserContext(staff.id))!;
    const scope = await getBranchScope(actor);

    const portfolio = await getCustomerInsight({ branchId: branchA.branch.id }, actor);
    expect(portfolio.mode).toBe("PORTFOLIO");
    if (portfolio.mode !== "PORTFOLIO") throw new Error("Expected portfolio insight");
    expect(portfolio.metrics.revenue).toBe(125_000);
    expect(portfolio.topCustomers.map((row) => row.customerId)).toContain(customerA.id);
    expect(portfolio.topCustomers.map((row) => row.customerId)).not.toContain(customerB.id);
    expect(portfolio.dataSources).toContain("orders");
    expect(Date.parse(portfolio.freshness)).not.toBeNaN();
    expect(portfolio.evidence.length).toBeGreaterThan(0);

    const one = await getCustomerInsight({ customerId: customerA.id, branchId: branchA.branch.id }, actor);
    expect(one.mode).toBe("CUSTOMER");
    if (one.mode !== "CUSTOMER") throw new Error("Expected customer insight");
    expect(one.metrics.revenue).toBe(125_000);
    expect(one.favouriteProducts[0]).toMatchObject({ productName: product.name, units: 1 });

    await expect(getCustomerInsight({ customerId: customerB.id, branchId: branchB.branch.id }, actor)).rejects.toMatchObject({ code: "BRANCH_ACCESS_DENIED" });

    const toolResult = await executeAnalystTool("get_customer_insight", { branchId: branchA.branch.id }, { user: actor, scope }, null);
    expect(toolResult.ok).toBe(true);
    const narrated = ANALYST_TOOLS.get_customer_insight.narrate!(toolResult.data);
    expect(narrated).toContain("Customer insight");
    expect(narrated).toContain("Sources:");
  });

  it("recomputes credit exposure only from ledger entries visible to the branch", async () => {
    const branchA = await makeBranch({ name: "Credit AI A" });
    const branchB = await makeBranch({ name: "Credit AI B" });
    const customer = await makeUser();
    await getOrCreateCustomerAccount(customer.id);
    await db.insert(customerCreditProfiles).values({ customerId: customer.id, status: "APPROVED", creditLimit: 1_000_000, paymentTermsDays: 30 });
    await makeLedgerCharge({ customerId: customer.id, branchId: branchA.branch.id, amount: 400_000, dueAt: new Date(Date.now() - 45 * 86_400_000) });
    await makeLedgerCharge({ customerId: customer.id, branchId: branchB.branch.id, amount: 700_000, dueAt: new Date(Date.now() - 5 * 86_400_000) });

    const staff = await makeUser({ role: "branch_manager" });
    await assignStaffToBranch(branchA.branch.id, staff.id, "MANAGER", null);
    const actor = (await getUserContext(staff.id))!;

    const exposure = await getCreditExposure({ branchId: branchA.branch.id }, actor);
    expect(exposure.metrics.totalOutstanding).toBe(400_000);
    expect(exposure.metrics.totalOverdue).toBe(400_000);
    expect(exposure.metrics.approvedCreditLimit).toBe(1_000_000);
    expect(exposure.metrics.overLimitAccounts).toBe(0);
    expect(exposure.aging.days31To60).toBe(400_000);
    expect(exposure.accounts).toHaveLength(1);
    expect(exposure.accounts[0]).toMatchObject({ customerId: customer.id, outstanding: 400_000 });
    expect(exposure.nextAuthorisedAction).toContain("Credit-limit changes");
  });

  it("recommends purchasing from real demand without creating a purchase order", async () => {
    const branch = await makeBranch({ name: "Buying AI" });
    const supplier = await makeSupplier();
    const { product, variant } = await makeProduct({ stock: 0, retail: 500_000, cost: 300_000 });
    await db.insert(supplierProducts).values({ supplierId: supplier.id, variantId: variant.id, unitCost: 290_000, currency: "NGN", leadTimeDays: 5, isPreferred: true });
    const customer = await makeUser();
    await makeOrder({ userId: customer.id, email: customer.email, branchId: branch.branch.id, variantId: variant.id, productId: product.id, productName: product.name, sku: variant.sku, total: 500_000 });

    const staff = await makeUser({ role: "branch_manager" });
    await assignStaffToBranch(branch.branch.id, staff.id, "MANAGER", null);
    const actor = (await getUserContext(staff.id))!;
    const [before] = await db.select({ n: purchaseOrders.id }).from(purchaseOrders).limit(1);
    const result = await getPurchasingRecommendations({ branchId: branch.branch.id, days: 30, limit: 10 }, actor);
    const [after] = await db.select({ n: purchaseOrders.id }).from(purchaseOrders).limit(1);
    expect(before?.n ?? null).toBe(after?.n ?? null);
    const recommendation = result.recommendations.find((row) => row.variantId === variant.id);
    expect(recommendation).toBeTruthy();
    expect(recommendation!.suggestedQuantity).toBeGreaterThan(0);
    expect(recommendation!.supplier).toMatchObject({ id: supplier.id });
    expect(recommendation!.evidence.join(" ")).toContain("1 unit(s) sold");
    expect(recommendation!.nextAuthorisedAction).toContain("approver");
    expect(result.advisory).toBe(true);
    expect(result.dataSources).toContain("inventory");
    expect(result.nextAuthorisedAction).toContain("procurement.approve");

    const names = analystToolSpecs().map((tool) => tool.function.name);
    expect(names).toEqual(expect.arrayContaining(["get_customer_insight", "get_credit_exposure", "get_purchasing_recommendations"]));
  });
});
