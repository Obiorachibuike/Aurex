import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/db";
import { orders, permissions, productQuestions, rolePermissions, roles, supportTickets, wholesaleApplications } from "@/db/schema";
import { PERMISSIONS, ROLE_KEYS, SYSTEM_ROLES } from "@/lib/auth/permissions";
import { hasPermission } from "@/services/auth";
import { getCustomerAgentQueue, getOrderAgentQueue, getSalesAgentQueue } from "@/services/agents";
import { makeProduct, makeUser, uniq } from "../helpers/fixtures";

async function insertOrder(overrides: Partial<typeof orders.$inferInsert> = {}) {
  const [order] = await db.insert(orders).values({
    number: uniq("ORD").toUpperCase(),
    accessTokenHash: "test-access-token-hash",
    email: "agent-order@example.com",
    phone: "+2348030000000",
    customerName: "Agent Order",
    subtotal: 1_000_000,
    total: 1_000_000,
    shippingAddress: { fullName: "Agent Order", phone: "08030000000", line1: "1 Store Road", city: "Lagos", state: "Lagos", country: "NG" },
    shippingMethod: { id: "manual", name: "Pickup", zone: "Lagos", provider: "manual", etaMinDays: 0, etaMaxDays: 0 },
    ...overrides,
  }).returning();
  return order!;
}

describe("agent roles and permissions", () => {
  it("registers the three agent roles with valid permissions", () => {
    const expected: Record<string, string> = {
      sales_agent: "agents.sales",
      order_agent: "agents.orders",
      customer_agent: "agents.customers",
    };
    for (const [key, workspace] of Object.entries(expected)) {
      const role = SYSTEM_ROLES[key as keyof typeof SYSTEM_ROLES];
      expect(role.isStaff).toBe(true);
      expect(ROLE_KEYS).toContain(key);
      expect(role.permissions).toContain(workspace);
      for (const permission of role.permissions) expect(PERMISSIONS[permission]).toBeTruthy();
    }
  });

  it("seeds agent roles with their workspace permissions and no others' workspaces", async () => {
    const rows = await db.select({ roleKey: roles.key, permKey: permissions.key })
      .from(roles)
      .innerJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
      .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
      .where(inArray(roles.key, ["sales_agent", "order_agent", "customer_agent"]));
    const byRole = new Map<string, Set<string>>();
    for (const row of rows) {
      if (!byRole.has(row.roleKey)) byRole.set(row.roleKey, new Set());
      byRole.get(row.roleKey)!.add(row.permKey);
    }
    expect(byRole.get("sales_agent")).toContain("agents.sales");
    expect(byRole.get("order_agent")).toContain("agents.orders");
    expect(byRole.get("customer_agent")).toContain("agents.customers");
    expect(byRole.get("sales_agent")!.has("agents.orders")).toBe(false);
    expect(byRole.get("order_agent")!.has("agents.customers")).toBe(false);
    expect(byRole.get("customer_agent")!.has("agents.sales")).toBe(false);
  });

  it("grants each agent role access to its own workspace only", async () => {
    const sales = await makeUser({ role: "sales_agent" });
    expect(hasPermission(sales, "agents.sales")).toBe(true);
    expect(hasPermission(sales, "agents.orders")).toBe(false);
    expect(hasPermission(sales, "agents.customers")).toBe(false);

    const order = await makeUser({ role: "order_agent" });
    expect(hasPermission(order, "agents.orders")).toBe(true);
    expect(hasPermission(order, "agents.sales")).toBe(false);
    expect(hasPermission(order, "agents.customers")).toBe(false);

    const customer = await makeUser({ role: "customer_agent" });
    expect(hasPermission(customer, "agents.customers")).toBe(true);
    expect(hasPermission(customer, "agents.sales")).toBe(false);
    expect(hasPermission(customer, "agents.orders")).toBe(false);
  });
});

describe("agent queues", () => {
  it("counts today's Naira sales and excludes cancelled and foreign-currency orders", async () => {
    const before = await getSalesAgentQueue();
    await insertOrder({ status: "PAID", paymentState: "PAID", total: 1_000_000, subtotal: 1_000_000 });
    await insertOrder({ status: "CANCELLED", total: 500_000, subtotal: 500_000 });
    await insertOrder({ status: "PAID", paymentState: "PAID", currency: "USD", total: 900_000, subtotal: 900_000 });
    const after = await getSalesAgentQueue();
    expect(after.todaySalesMinor - before.todaySalesMinor).toBe(1_000_000);
    expect(after.todayOrders - before.todayOrders).toBe(1);
  });

  it("surfaces low-stock variants for sales follow-up", async () => {
    const { variant } = await makeProduct({ stock: 3, name: `Low Stock Part ${uniq()}` });
    const q = await getSalesAgentQueue();
    expect(q.lowStockCount).toBeGreaterThan(0);
    expect(q.lowStock.some((row) => row.sku === variant.sku)).toBe(true);
  });

  it("queues paid orders for fulfilment, unpaid orders for payment follow-up and stale reservations", async () => {
    const fulfil = await insertOrder({ status: "PROCESSING", paymentState: "PAID" });
    const unpaid = await insertOrder({ status: "PENDING", paymentState: "UNPAID" });
    const held = await insertOrder({ status: "ON_HOLD", paymentState: "PAID" });
    const stale = await insertOrder({
      status: "AWAITING_PAYMENT",
      paymentState: "UNPAID",
      inventoryState: "RESERVED",
      reservationExpiresAt: new Date(Date.now() - 60_000),
    });
    const q = await getOrderAgentQueue();
    expect(q.toFulfil).toBeGreaterThanOrEqual(1);
    expect(q.fulfilNow.some((o) => o.id === fulfil.id)).toBe(true);
    expect(q.awaitingPaymentList.some((o) => o.id === unpaid.id)).toBe(true);
    expect(q.awaitingPaymentList.some((o) => o.id === stale.id)).toBe(true);
    expect(q.attention.some((o) => o.id === held.id)).toBe(true);
    expect(q.staleList.some((o) => o.id === stale.id)).toBe(true);
  });

  it("queues tickets, questions and wholesale applications for the customer agent", async () => {
    const [ticket] = await db.insert(supportTickets).values({
      number: uniq("TKT").toUpperCase(),
      subject: "Screen arrived cracked",
      message: "The replacement screen has a crack.",
      name: "Ada Obi",
      email: "ada-agent@example.com",
    }).returning();
    const { product } = await makeProduct({ name: `Question Part ${uniq()}` });
    const [question] = await db.insert(productQuestions).values({
      productId: product.id,
      authorName: "Ada Obi",
      question: "Does this fit the Tecno Spark 20?",
    }).returning();
    const applicant = await makeUser();
    const [application] = await db.insert(wholesaleApplications).values({
      userId: applicant.id,
      businessName: `Ada Phones ${uniq()}`,
      businessType: "Retail",
      phone: "+2348030000000",
      address: "1 Allen Avenue",
      state: "Lagos",
    }).returning();

    const q = await getCustomerAgentQueue();
    expect(q.openTickets).toBeGreaterThanOrEqual(1);
    expect(q.tickets.some((t) => t.id === ticket!.id)).toBe(true);
    expect(q.pendingQuestions).toBeGreaterThanOrEqual(1);
    expect(q.questions.some((row) => row.id === question!.id)).toBe(true);
    expect(q.wholesalePending).toBeGreaterThanOrEqual(1);
    expect(q.wholesaleApplications.some((row) => row.id === application!.id)).toBe(true);
    expect(q.newCustomers7d).toBeGreaterThanOrEqual(1);
  });
});
