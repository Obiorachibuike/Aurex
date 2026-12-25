import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db";
import {
  cycleCountLines,
  documents,
  exchangeRates,
  locationStock,
  notifications,
  orderItems,
  orders,
  permissionChangeLogs,
  roleRestrictions,
  roles,
  shippingMethods,
  stockAvailabilityAlerts,
  whatsappConversations,
  whatsappMessages,
  whatsappWebhookEvents,
} from "@/db/schema";
import { convertMinor, convertMoney, formatLocalizedMoney, getLatestRate, recordManualRate } from "@/services/currency";
import { refreshConfiguredRates } from "@/services/currency-providers";
import {
  createDocument,
  createFinancialCorrection,
  documentShareToken,
  downloadDocument,
  getDocument,
  issueDocument,
  renderDocumentHtml,
  verifyDocumentShareToken,
} from "@/services/documents";
import {
  assignPickList,
  createAvailabilityAlert,
  createCycleCount,
  createPickList,
  createWarehouseLocation,
  createWarehouseZone,
  dispatchPickList,
  ensureVariantBarcode,
  getPickList,
  getReorderRecommendations,
  listWarehouseLayout,
  notifyAvailabilityAlerts,
  packPickList,
  pickItem,
  recordCycleCountLine,
  startCycleCount,
  submitCycleCount,
  upsertReorderRule,
} from "@/services/warehouse";
import {
  canSendWhatsApp,
  createWhatsAppAccount,
  listWhatsAppAccounts,
  processWhatsAppWebhook,
  setWhatsAppMarketingConsent,
  setWhatsAppOptOut,
  verifyWhatsAppSignature,
  verifyWhatsAppWebhookToken,
} from "@/services/whatsapp/service";
import { addCartItem, getOrCreateCart } from "@/services/cart";
import { createOrder } from "@/services/orders";
import { updateSetting } from "@/services/settings";
import { generateInventoryAdvice, generatePricingAdvice, generateSalesAdvice } from "@/services/ai/advisory";
import { generateBusinessHealthReport, generateCashFlowForecast, getBusinessHealth } from "@/services/ai/business-health";
import { assignStaffToBranch, getBranchScope } from "@/services/locations";
import { assertWarehouseAccess, assignWarehouseToUser, createCustomRole, getAccessScope, listRolesWithPermissions } from "@/services/rbac";
import { listWhatsAppConversations } from "@/services/whatsapp/service";
import { LAGOS_ADDRESS, makeBranch, makeProduct, makeUser, seedWarehouseStock, uniq, warehouseStockOf } from "../helpers/fixtures";

afterAll(async () => closeDb());

describe("international currency snapshots", () => {
  it("uses integer minor-unit conversion and manual FX overrides", async () => {
    expect(convertMinor(12_345, 1_250_000)).toBe(15_431);
    expect(formatLocalizedMoney(125_000, "USD", "en-US")).toContain("1,250");
    await recordManualRate({ baseCurrency: "USD", quoteCurrency: "GBP", rate: 0.8, note: "Test override" }, null);
    const converted = await convertMoney(100_00, "USD", "GBP");
    expect(converted).toMatchObject({ amount: 80_00, viaInverse: false, isOverride: true });
    expect(converted.ratePpm).toBe(800_000);
    const [stored] = await db
      .select()
      .from(exchangeRates)
      .where(and(eq(exchangeRates.baseCurrency, "USD"), eq(exchangeRates.quoteCurrency, "GBP"), eq(exchangeRates.source, "MANUAL")));
    expect(stored).toBeTruthy();
    expect(await getLatestRate("USD", "USD")).toMatchObject({ ratePpm: 1_000_000, provider: "identity" });
    // The cron refresh is a no-op for the default manual provider and never calls a network API.
    expect(await refreshConfiguredRates(null)).toMatchObject({ provider: "manual", saved: 0, skipped: 0 });
  });

  it("captures charged and base currency snapshots on an international checkout", async () => {
    await updateSetting("international", { baseCurrency: "NGN", enabledCurrencies: ["NGN", "USD"], internationalCheckoutEnabled: true });
    await recordManualRate({ baseCurrency: "NGN", quoteCurrency: "USD", rate: 0.001 }, null);
    const { variant } = await makeProduct({ stock: 5, retail: 1_000_000, cost: 400_000 });
    const { cart } = await getOrCreateCart({ guestToken: null });
    await addCartItem(cart.id, variant.id, 1);
    const [method] = await db.select().from(shippingMethods).where(eq(shippingMethods.name, "Lagos Standard Delivery"));
    const result = await createOrder({
      cartId: cart.id,
      user: null,
      contact: { name: "Ada Obi", email: `${uniq("intl")}@example.com`, phone: "08031234567" },
      address: LAGOS_ADDRESS,
      shippingMethodId: method!.id,
      currency: "USD",
      locale: "en-US",
      country: "NG",
    });
    expect(result.order).toMatchObject({
      currency: "USD",
      baseCurrency: "NGN",
      exchangeRatePpm: 1_000,
      subtotal: 1_000,
      shippingTotal: 250,
      total: 1_250,
      baseSubtotal: 1_000_000,
      baseTotal: 1_250_000,
      locale: "en-US",
      countryCode: "NG",
    });
    const [item] = await db.select({ charged: orderItems.unitPrice, base: orderItems.baseUnitPrice, cost: orderItems.baseUnitCost }).from(orderItems).where(eq(orderItems.orderId, result.order.id));
    expect(item).toEqual({ charged: 1_000, base: 1_000_000, cost: 400_000 });
  });

  it("resolves inverse rates when a direct pair has not been entered", async () => {
    await recordManualRate({ baseCurrency: "USD", quoteCurrency: "GBP", rate: 0.8 }, null);
    const converted = await convertMoney(100_00, "GBP", "USD");
    expect(converted.viaInverse).toBe(true);
    expect(converted.amount).toBeGreaterThan(0);
    expect(converted.ratePpm).toBeGreaterThan(0);
  });
});

describe("warehouse locations, pick lists and availability", () => {
  it("creates bins, scans a product, and completes pick/pack/dispatch with location audit trails", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const { warehouse } = await makeBranch();
    const zone = await createWarehouseZone({ warehouseId: warehouse.id, name: "Picking zone", code: uniq("Z").slice(0, 8), type: "PICKING" }, admin);
    const location = await createWarehouseLocation({
      warehouseId: warehouse.id,
      zoneId: zone.id,
      name: "Aisle A / Bin 01",
      code: uniq("A1").slice(0, 10),
      aisle: "A",
      rack: "01",
      shelf: "01",
      bin: "01",
    }, admin);
    const { variant, product } = await makeProduct({ stock: 10, retail: 25_000 });
    const barcode = await ensureVariantBarcode(variant.id, admin);
    await seedWarehouseStock(warehouse.id, variant.id, 5);
    await db.insert(locationStock).values({ warehouseId: warehouse.id, locationId: location.id, variantId: variant.id, onHand: 5 });

    const [order] = await db.insert(orders).values({
      number: uniq("ORD").toUpperCase(),
      accessTokenHash: "test-access-token-hash",
      email: "warehouse-order@example.com",
      phone: "+2348030000000",
      customerName: "Warehouse Order",
      status: "PROCESSING",
      paymentState: "PAID",
      subtotal: 50_000,
      total: 50_000,
      shippingAddress: { fullName: "Warehouse Order", phone: "08030000000", line1: "1 Store Road", city: "Lagos", state: "Lagos", country: "NG" },
      shippingMethod: { id: "manual", name: "Pickup", zone: "Lagos", provider: "manual", etaMinDays: 0, etaMaxDays: 0 },
    }).returning();
    await db.insert(orderItems).values({
      orderId: order!.id,
      variantId: variant.id,
      productId: product.id,
      productName: product.name,
      variantName: "Default",
      sku: variant.sku,
      unitPrice: 25_000,
      listPrice: 25_000,
      quantity: 2,
      lineTotal: 50_000,
    });

    const list = await createPickList({ orderId: order!.id, warehouseId: warehouse.id, assignedTo: admin.id }, admin);
    expect(list.status).toBe("PENDING");
    const customer = await makeUser();
    await expect(getPickList(list.id, customer)).rejects.toMatchObject({ status: 403 });
    await expect(listWarehouseLayout(customer)).rejects.toMatchObject({ status: 403 });
    await assignPickList(list.id, admin.id, admin);
    const picked = await getPickList(list.id, admin);
    const updated = await pickItem({ pickListId: list.id, itemId: picked.items[0]!.id, barcode: barcode.code, locationId: location.id, quantity: 2 }, admin);
    expect(updated).toMatchObject({ pickedQuantity: 2, status: "PICKED", locationId: location.id });
    expect((await packPickList(list.id, admin)).status).toBe("PACKED");
    expect((await dispatchPickList(list.id, admin, { carrier: "Test Carrier", trackingNumber: "TRACK-1" })).status).toBe("DISPATCHED");
    expect(await warehouseStockOf(warehouse.id, variant.id)).toMatchObject({ onHand: 3 });
    const [binStock] = await db.select().from(locationStock).where(and(eq(locationStock.locationId, location.id), eq(locationStock.variantId, variant.id)));
    expect(binStock!.onHand).toBe(3);
    const layout = await listWarehouseLayout(admin);
    expect(layout.find((row) => row.id === warehouse.id)).toMatchObject({ zones: 1, locations: 1 });
  });

  it("schedules and reconciles a cycle count, and produces reorder recommendations", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const { warehouse } = await makeBranch();
    const { variant } = await makeProduct({ stock: 4 });
    await seedWarehouseStock(warehouse.id, variant.id, 4);
    await upsertReorderRule({ variantId: variant.id, warehouseId: warehouse.id, reorderPoint: 10, safetyStock: 2, reorderQuantity: 20, leadTimeDays: 7 }, admin);
    const recommendations = await getReorderRecommendations(100, admin);
    expect(recommendations.find((row) => row.variantId === variant.id)).toMatchObject({ shouldReorder: true, suggestedQuantity: 26 });

    const count = await createCycleCount({
      warehouseId: warehouse.id,
      type: "SCHEDULED",
      variantIds: [variant.id],
      scheduledAt: new Date(Date.now() + 86_400_000).toISOString(),
      note: "Tomorrow's count",
    }, admin);
    expect(count.status).toBe("DRAFT");
    const started = await startCycleCount(count.id, admin);
    expect(started.status).toBe("COUNTING");
    const lines = await db.select().from(cycleCountLines).where(eq(cycleCountLines.cycleCountId, count.id));
    expect(lines).toHaveLength(1);
    await recordCycleCountLine({ cycleCountId: count.id, lineId: lines[0]!.id, countedQuantity: 3, reason: "One unit missing" }, admin);
    const submitted = await submitCycleCount(count.id, admin);
    expect(submitted.status).toBe("PENDING_APPROVAL");
  });

  it("notifies availability subscribers once stock is available", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const { variant } = await makeProduct({ stock: 2 });
    const email = `${uniq("alert")}@example.com`;
    const alert = await createAvailabilityAlert({ variantId: variant.id, email });
    expect((await notifyAvailabilityAlerts(variant.id, admin)).notified).toBe(1);
    const [updated] = await db.select().from(stockAvailabilityAlerts).where(eq(stockAvailabilityAlerts.id, alert.id));
    expect(updated).toMatchObject({ status: "NOTIFIED" });
    const rows = await db.select().from(notifications).where(eq(notifications.recipient, email));
    expect(rows.some((row) => row.template === "availability_alert")).toBe(true);
    expect(await notifyAvailabilityAlerts(variant.id, admin)).toEqual({ notified: 0 });
  });
});

describe("document workflow", () => {
  it("renders an A4 invoice preview with the persistent AVALON watermark and print control", () => {
    const html = renderDocumentHtml({ title: "Tax invoice", currency: "NGN", lines: [{ description: "Screen", quantity: 2, amount: 20_000 }] }, "AVL-000001");
    expect(html).toContain("AVALON");
    expect(html).toContain("window.print()");
    expect(html).toContain("@page{size:A4");
    expect(html).toContain("Screen");
  });
  it("issues immutable documents, creates corrections and validates signed share links", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const staff = await makeUser({ role: "warehouse_staff" });
    const doc = await createDocument({
      type: "INVOICE",
      title: "Test invoice",
      currency: "NGN",
      amount: 125_000,
      snapshot: {
        title: "Tax invoice",
        currency: "NGN",
        locale: "en-NG",
        lines: [{ description: "Replacement screen", quantity: 1, unitAmount: 125_000, amount: 125_000 }],
        total: 125_000,
      },
    }, admin.id);
    expect(doc.number).toMatch(/^AVL-\d{6}$/);
    const loaded = await getDocument(doc.id, admin);
    expect(loaded.versions[0]).toMatchObject({ version: 1, mimeType: "text/html" });
    const invoicePdf = await downloadDocument(doc.id, admin);
    expect(invoicePdf.mimeType).toBe("application/pdf");
    expect(invoicePdf.bytes.subarray(0, 8).toString()).toBe("%PDF-1.4");
    expect(invoicePdf.bytes.toString("latin1")).toContain("AVALON");
    const token = documentShareToken(doc.id);
    expect(verifyDocumentShareToken(doc.id, token)).toBe(true);
    expect(verifyDocumentShareToken(doc.id, `${token}x`)).toBe(false);
    const correction = await createFinancialCorrection({ originalDocumentId: doc.id, type: "CREDIT_NOTE", amount: 25_000, reason: "Returned item" }, admin);
    expect(correction.number).toMatch(/^CN-/);
    const [original] = await db.select().from(documents).where(eq(documents.id, doc.id));
    expect(original!.status).toBe("ISSUED");

    const draft = await createDocument({ type: "INVOICE", title: "Draft preview", currency: "NGN", issue: false, snapshot: { title: "Draft preview", currency: "NGN", lines: [] } }, admin.id);
    expect(draft.number).toMatch(/^DRAFT-/);
    const issuedDraft = await issueDocument(draft.id, admin);
    expect(issuedDraft.number).toBe("AVL-000002");

    await expect(getDocument(doc.id, staff)).resolves.toBeTruthy();
    await expect(createDocument({ type: "INVOICE", title: "Not allowed", snapshot: { title: "x", currency: "NGN", lines: [] } }, staff.id)).rejects.toMatchObject({ status: 403 });
  });
});

describe("WhatsApp consent and webhook verification", () => {
  it("stores accounts without exposing tokens and enforces marketing consent", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const phone = `1555${String(Date.now()).slice(-7)}`;
    const phoneNumberId = uniq("phone-id");
    const account = await createWhatsAppAccount({
      name: "AVALON test line",
      phoneNumberId,
      webhookVerifyToken: "test-verify-token",
      accessToken: "secret-access-token",
      appSecret: "test-app-secret",
      autoReply: true,
    }, admin.id);
    const accounts = await listWhatsAppAccounts();
    const stored = accounts.find((row) => row.id === account.id)!;
    expect(stored).toMatchObject({ hasAccessToken: true, hasAppSecret: true });
    expect(stored).not.toHaveProperty("accessToken");
    expect(stored).not.toHaveProperty("accessTokenEncrypted");
    expect(await verifyWhatsAppWebhookToken("subscribe", "test-verify-token")).toBe(true);
    expect(await verifyWhatsAppWebhookToken("subscribe", "wrong-token")).toBe(false);

    const body = JSON.stringify({ object: "whatsapp_business_account" });
    const signature = `sha256=${createHmac("sha256", "test-app-secret").update(body).digest("hex")}`;
    expect(verifyWhatsAppSignature(body, signature, "test-app-secret")).toBe(true);
    expect(verifyWhatsAppSignature(body, signature, "wrong-secret")).toBe(false);

    const webhook = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ id: "waba", changes: [{ field: "messages", value: { metadata: { phone_number_id: phoneNumberId }, statuses: [{ id: uniq("wamid"), status: "sent", timestamp: String(Math.floor(Date.now() / 1000)) }] } }] }],
    });
    const webhookSignature = `sha256=${createHmac("sha256", "test-app-secret").update(webhook).digest("hex")}`;
    expect(await processWhatsAppWebhook(webhook, "sha256=invalid")).toMatchObject({ received: false, error: "Invalid signature" });
    const first = await processWhatsAppWebhook(webhook, webhookSignature);
    expect(first.received).toBe(true);
    expect(first.eventKey).toBeTruthy();
    const replay = await processWhatsAppWebhook(webhook, webhookSignature);
    expect(replay.eventKey).toBe(first.eventKey);
    const storedEvents = await db.select().from(whatsappWebhookEvents).where(eq(whatsappWebhookEvents.eventKey, first.eventKey!));
    expect(storedEvents).toHaveLength(1);

    expect(await canSendWhatsApp(phone, "MARKETING")).toMatchObject({ allowed: false });
    await setWhatsAppMarketingConsent(phone, true, "CHECKOUT");
    expect(await canSendWhatsApp(phone, "MARKETING")).toMatchObject({ allowed: true });
    await setWhatsAppOptOut(phone, true, "INBOUND");
    expect(await canSendWhatsApp(phone, "SERVICE")).toMatchObject({ allowed: false });
  });
});

describe("operator analytics and granular permissions", () => {
  it("runs advisory queries and resolves role user counts", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const { variant } = await makeProduct({ stock: 12, retail: 50_000 });
    expect(variant.id).toBeTruthy();

    const inventoryAdvice = await generateInventoryAdvice({}, admin);
    expect(Array.isArray(inventoryAdvice.recommendations)).toBe(true);
    const pricingAdvice = await generatePricingAdvice(admin, 5);
    expect(Array.isArray(pricingAdvice.recommendations)).toBe(true);
    const salesAdvice = await generateSalesAdvice({}, admin);
    expect(salesAdvice).toBeTruthy();
    const health = await generateBusinessHealthReport({ days: 30 }, admin);
    expect(health.insight.id).toBeTruthy();
    expect(health.report.baseCurrency).toBe("NGN");
    const cashFlow = await generateCashFlowForecast({ horizonDays: 30, sampleDays: 90 }, admin);
    expect(cashFlow.insight.id).toBeTruthy();
    expect(cashFlow.forecast.baseCurrency).toBe("NGN");

    const roles = await listRolesWithPermissions();
    expect(roles.find((role) => role.key === "super_admin")?.userCount).toBeGreaterThanOrEqual(1);
  });

  it("limits branch-scoped executive health to the assigned branch", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const manager = await makeUser({ role: "branch_manager" });
    const first = await makeBranch();
    const second = await makeBranch();
    await assignStaffToBranch(first.branch.id, manager.id, "MANAGER", admin.id);
    const now = new Date();
    await db.insert(orders).values([
      {
        number: uniq("BHA").toUpperCase(), accessTokenHash: "bh-a", email: "bh-a@example.com", phone: "+2348030000001", customerName: "Branch A",
        status: "PAID", paymentState: "PAID", paidAt: now, branchId: first.branch.id, subtotal: 1_000_000, total: 1_000_000, baseSubtotal: 1_000_000, baseTotal: 1_000_000,
        shippingAddress: { fullName: "Branch A", phone: "08030000001", line1: "1 A Street", city: "Lagos", state: "Lagos", country: "NG" },
        shippingMethod: { id: "manual", name: "Pickup", zone: "Lagos", provider: "manual", etaMinDays: 0, etaMaxDays: 0 },
      },
      {
        number: uniq("BHB").toUpperCase(), accessTokenHash: "bh-b", email: "bh-b@example.com", phone: "+2348030000002", customerName: "Branch B",
        status: "PAID", paymentState: "PAID", paidAt: now, branchId: second.branch.id, subtotal: 9_000_000, total: 9_000_000, baseSubtotal: 9_000_000, baseTotal: 9_000_000,
        shippingAddress: { fullName: "Branch B", phone: "08030000002", line1: "2 B Street", city: "Lagos", state: "Lagos", country: "NG" },
        shippingMethod: { id: "manual", name: "Pickup", zone: "Lagos", provider: "manual", etaMinDays: 0, etaMaxDays: 0 },
      },
    ]);
    const report = await getBusinessHealth({ from: new Date(now.getTime() - 60_000), to: new Date(now.getTime() + 60_000) }, await getBranchScope(manager));
    expect(report.metrics.revenue).toBe(1_000_000);
    expect(report.metrics.orderCount).toBe(1);
  });

  it("enforces custom-role administration and explicit warehouse scope", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const staff = await makeUser({ role: "warehouse_staff" });
    await expect(createCustomRole({ name: "No access", permissions: ["orders.view"] }, staff)).rejects.toMatchObject({ status: 403 });

    const role = await createCustomRole({ name: uniq("Custom role"), key: uniq("custom").replace(/-/g, "_"), permissions: ["orders.view", "warehouses.view"] }, admin);
    try {
      const roles = await listRolesWithPermissions();
      expect(roles.find((row) => row.id === role.id)?.permissions.sort()).toEqual(["orders.view", "warehouses.view"]);
    } finally {
      await db.delete(permissionChangeLogs).where(eq(permissionChangeLogs.roleId, role.id));
      await db.delete(roleRestrictions).where(eq(roleRestrictions.roleId, role.id));
      await db.delete(roles).where(eq(roles.id, role.id));
    }

    const first = await makeBranch();
    const second = await makeBranch();
    await assignWarehouseToUser(staff.id, first.warehouse.id, "LOCAL", admin);
    const scope = await getAccessScope(staff);
    expect(scope.unrestricted).toBe(false);
    expect(scope.warehouseIds).toEqual([first.warehouse.id]);
    await expect(assertWarehouseAccess(staff, first.warehouse.id)).resolves.toBeUndefined();
    await expect(assertWarehouseAccess(staff, second.warehouse.id)).rejects.toMatchObject({ code: "WAREHOUSE_ACCESS_DENIED" });
  });

  it("returns the latest WhatsApp conversation message with the correct outer reference", async () => {
    const account = await createWhatsAppAccount({
      name: "Conversation test",
      phoneNumberId: uniq("phone-id"),
      webhookVerifyToken: "conversation-verify-token",
      appSecret: "conversation-secret",
    }, null);
    const [conversation] = await db.insert(whatsappConversations).values({ accountId: account.id, phone: `+1555${String(Date.now()).slice(-7)}`, status: "OPEN", lastMessageAt: new Date() }).returning();
    await db.insert(whatsappMessages).values({ conversationId: conversation!.id, accountId: account.id, direction: "INBOUND", body: "Latest message", status: "RECEIVED" });
    const rows = await listWhatsAppConversations({ limit: 10 });
    expect(rows.find((row) => row.id === conversation!.id)?.lastMessage).toBe("Latest message");
  });
});
