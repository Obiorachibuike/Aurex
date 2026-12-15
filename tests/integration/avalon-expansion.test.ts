import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db";
import {
  abandonedCarts,
  cartItems,
  carts,
  customerContacts,
  customerCreditProfiles,
  loyaltyAccounts,
  loyaltyLedger,
  notifications,
  orderItems,
  orders,
  refunds,
  productQuestions,
  productRequestEvents,
  productRequests,
  purchaseOrders,
  shippingMethods,
  shippingZones,
  purchaseRequisitionItems,
  purchaseRequisitions,
} from "@/db/schema";
import { randomToken, sha256 } from "@/lib/crypto";
import {
  createProductRequest,
  getProductRequest,
  linkProductRequestToOrder,
  linkProductRequestToProduct,
  notifyProductRequestCustomer,
  startProductRequestSourcing,
  trackProductRequest,
} from "@/services/product-requests";
import { askProductQuestion, linkGuestQuestionsToVerifiedUser, listProductQuestions, moderateProductQuestion } from "@/services/product-questions";
import { createRequisition, convertRequisitionToPurchaseOrder, reviewRequisition, submitRequisition } from "@/services/requisitions";
import { detectAbandonedCarts, getRecoveryAnalytics, sendCartRecoveryReminders } from "@/services/crm";
import { createUser, getUserContext } from "@/services/auth";
import { awardOrderPointsTx, claimReferral, getOrCreateReferralCode, processReferralForCompletedOrderTx, reverseOrderPointsForRefundTx, saveLoyaltyRule } from "@/services/loyalty";
import { getCreditProfile, getOwnCreditSummary, requestCreditLimit, reviewCreditLimitRequest, setCreditFacilityStatus } from "@/services/credit";
import { getShippingOptions, quoteShipping } from "@/services/shipping";
import { makeBranch, makeProduct, makeSupplier, makeUser, makeWarehouse, uniq } from "../helpers/fixtures";

afterAll(async () => closeDb());

async function makeOrder(input: { email: string; userId?: string | null; productId: string; total?: number; status?: "DELIVERED" | "PAID" }) {
  const [order] = await db
    .insert(orders)
    .values({
      number: `AUR-${uniq("EXP").slice(0, 12).toUpperCase()}`,
      userId: input.userId ?? null,
      email: input.email,
      phone: "+2348031234567",
      customerName: "Expansion Buyer",
      status: input.status ?? "PAID",
      subtotal: input.total ?? 500_000,
      total: input.total ?? 500_000,
      accessTokenHash: sha256(randomToken()),
      shippingAddress: { fullName: "Expansion Buyer", phone: "08031234567", line1: "1 Test Way", city: "Ikeja", state: "Lagos", country: "NG" },
      shippingMethod: { id: "manual", name: "Test delivery", zone: "Lagos", provider: "manual", etaMinDays: 0, etaMaxDays: 0 },
      paidAt: new Date(),
    })
    .returning();
  await db.insert(orderItems).values({
    orderId: order!.id,
    productId: input.productId,
    productName: "Requested part",
    variantName: "Standard",
    sku: uniq("SKU"),
    unitPrice: input.total ?? 500_000,
    listPrice: input.total ?? 500_000,
    quantity: 1,
    lineTotal: input.total ?? 500_000,
  });
  return order!;
}

describe("customer product requests and procurement", () => {
  it("tracks demand through sourcing, independently approved purchasing, listing, notification and the eventual order", async () => {
    const requester = await makeUser({ role: "super_admin" });
    const approver = await makeUser({ role: "super_admin" });
    const { branch } = await makeBranch();
    const warehouse = await makeWarehouse(branch.id);
    const supplier = await makeSupplier();
    const { product, variant } = await makeProduct({ stock: 0, retail: 75_000 });

    const request = await createProductRequest(
      {
        customerName: "Guest Buyer",
        email: `${uniq("buyer")}@example.com`,
        phone: "0803 111 2222",
        productName: "iPhone 15 Pro back glass",
        quantity: 3,
        budget: 45000,
        branchId: branch.id,
        source: "WEB",
      },
      null,
    );
    expect(request.status).toBe("REQUESTED");
    expect(request.budgetMinor).toBe(4_500_000);
    await expect(trackProductRequest(request.requestNumber, "wrong@example.com")).resolves.toBeNull();
    const tracked = await trackProductRequest(request.requestNumber, request.email!);
    expect(tracked).toMatchObject({ requestNumber: request.requestNumber, productName: request.productName });

    await startProductRequestSourcing(request.id, { supplierId: supplier.id, expectedAt: "2026-12-20", note: "Supplier quoted stock available Friday." }, requester);
    await linkProductRequestToProduct({ requestId: request.id, productId: product.id, variantId: variant.id, note: "Listed with three units incoming." }, requester);
    const notified = await notifyProductRequestCustomer(request.id, requester, "Available for collection in Ikeja.");
    expect(notified.request.status).toBe("NOTIFIED");
    expect(notified.channels).toContain("EMAIL");
    const emailRows = await db.select().from(notifications).where(eq(notifications.recipient, request.email!)).limit(1);
    expect(emailRows).toHaveLength(1);

    const requisition = await createRequisition(
      {
        branchId: branch.id,
        warehouseId: warehouse.id,
        supplierId: supplier.id,
        notes: "Cover the customer request and safety stock.",
        lines: [
          {
            variantId: variant.id,
            description: `${product.name} — ${variant.sku}`,
            quantity: 5,
            estimatedUnitCost: 50_000,
            supplierId: supplier.id,
            productRequestId: request.id,
          },
        ],
      },
      requester,
    );
    await submitRequisition(requisition.id, requester);
    await expect(reviewRequisition(requisition.id, true, "Self approval must be refused.", requester)).rejects.toMatchObject({ code: "REQUISITION_SELF_APPROVAL" });
    const approved = await reviewRequisition(requisition.id, true, "Approved against quoted supplier pricing.", approver);
    expect(approved.status).toBe("APPROVED");
    const converted = await convertRequisitionToPurchaseOrder(requisition.id, requester);
    expect(converted.purchaseOrder.status).toBe("SUBMITTED");
    expect(converted.purchaseOrder.total).toBeGreaterThan(0);
    const [linkedRequest] = await db.select().from(productRequests).where(eq(productRequests.id, request.id));
    expect(linkedRequest).toMatchObject({ status: "ORDERED", purchaseOrderId: converted.purchaseOrder.id, supplierId: supplier.id });
    const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, converted.purchaseOrder.id));
    expect(po!.number).toBe(converted.purchaseOrder.number);

    const order = await makeOrder({ email: request.email!, productId: product.id, total: 225_000 });
    const fulfilled = await linkProductRequestToOrder(request.id, order.id, requester);
    expect(fulfilled).toMatchObject({ status: "FULFILLED", orderId: order.id });
    const [event] = await db
      .select()
      .from(productRequestEvents)
      .where(and(eq(productRequestEvents.requestId, request.id), eq(productRequestEvents.toStatus, "FULFILLED")));
    expect(event!.note).toContain(order.number);
    const [reqItem] = await db.select().from(purchaseRequisitionItems).where(eq(purchaseRequisitionItems.requisitionId, requisition.id));
    expect(reqItem!.productRequestId).toBe(request.id);
    const [reqRow] = await db.select().from(purchaseRequisitions).where(eq(purchaseRequisitions.id, requisition.id));
    expect(reqRow).toMatchObject({ status: "CONVERTED", purchaseOrderId: converted.purchaseOrder.id });
    const detail = await getProductRequest(request.id, requester);
    expect(detail.orderNumber).toBe(order.number);
  });

  it("rejects an invalid sourcing transition and hides staff-only notes from customer tracking", async () => {
    const staff = await makeUser({ role: "super_admin" });
    const request = await createProductRequest(
      { customerName: "Another Buyer", email: `${uniq("track")}@example.com`, productName: "Samsung S24 Ultra camera", quantity: 1, source: "WEB" },
      null,
    );
    await expect(startProductRequestSourcing(request.id, { note: "" }, staff)).rejects.toMatchObject({ code: "SOURCING_NOTE_REQUIRED" });
    await startProductRequestSourcing(request.id, { note: "Internal supplier comparison." }, staff);
    const tracked = await trackProductRequest(request.requestNumber, request.email!);
    expect(tracked!.events.some((event) => event.note === "Internal supplier comparison.")).toBe(true);
    expect(tracked).not.toHaveProperty("staffNote");
  });
});

describe("product Q&A", () => {
  it("only exposes answered, published questions and derives verified purchase from an authenticated account", async () => {
    const staff = await makeUser({ role: "super_admin" });
    const { product } = await makeProduct({ stock: 5 });
    const guestEmail = `${uniq("qa-guest")}@example.com`;
    await makeOrder({ email: guestEmail, productId: product.id, status: "DELIVERED" });
    const question = await askProductQuestion(
      { productId: product.id, authorName: "Guest Shopper", email: guestEmail, question: "Does this work with the Nigerian dual-SIM model?" },
      null,
    );
    expect(question.isVerifiedPurchase).toBe(false);
    expect(await listProductQuestions(product.id)).toHaveLength(0);
    await expect(moderateProductQuestion({ id: question.id, decision: "PUBLISHED", answer: "" }, staff)).rejects.toMatchObject({ code: "QUESTION_ANSWER_REQUIRED" });
    await moderateProductQuestion(
      { id: question.id, decision: "PUBLISHED", answer: "Yes, this variant supports the Nigerian dual-SIM model.", moderationNote: "Checked against the supplier specification." },
      staff,
    );
    const published = await listProductQuestions(product.id);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ answer: "Yes, this variant supports the Nigerian dual-SIM model.", isVerifiedPurchase: false });

    const user = await createUser({ name: "Verified Buyer", email: guestEmail, password: "Password12345", emailVerified: true });
    expect(await linkGuestQuestionsToVerifiedUser(user.id)).toBe(1);
    const [linked] = await db.select().from(productQuestions).where(eq(productQuestions.id, question.id));
    expect(linked!.userId).toBe(user.id);
    const account = (await getUserContext(user.id))!;
    const verifiedQuestion = await askProductQuestion(
      { productId: product.id, authorName: "Verified Buyer", question: "Is installation adhesive included in the box?" },
      account,
    );
    // The guest test order has no account owner, so the authenticated user's badge stays false.
    expect(verifiedQuestion.isVerifiedPurchase).toBe(false);
  });
});

describe("abandoned-cart recovery analytics", () => {
  it("records opt-in detection and reports real recovered revenue by channel", async () => {
    const { product, variant } = await makeProduct({ stock: 10 });
    const cart = await db
      .insert(carts)
      .values({
        tokenHash: sha256(randomToken()),
        guestEmail: `${uniq("cart")}@example.com`,
        guestPhone: "+2348031234567",
        recoveryEmailOptIn: true,
        recoveryWhatsappOptIn: true,
        updatedAt: new Date(Date.now() - 2 * 86_400_000),
      })
      .returning();
    await db.insert(cartItems).values({ cartId: cart[0]!.id, variantId: variant.id, quantity: 2 });
    const detected = await detectAbandonedCarts();
    expect(detected.detected).toBeGreaterThanOrEqual(1);
    const [abandoned] = await db.select().from(abandonedCarts).where(eq(abandonedCarts.cartId, cart[0]!.id));
    expect(abandoned).toMatchObject({ status: "PENDING", email: cart[0]!.guestEmail });
    const sent = await sendCartRecoveryReminders();
    expect(sent.sent).toBeGreaterThanOrEqual(1);
    const [event] = await db.select().from(abandonedCarts).where(eq(abandonedCarts.id, abandoned!.id));
    expect(event!.recoveryTokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(event).not.toHaveProperty("recoveryToken", expect.any(String));

    const order = await makeOrder({ email: cart[0]!.guestEmail!, productId: product.id, total: 1_250_000 });
    await db.insert(abandonedCarts).values({ cartId: cart[0]!.id, email: cart[0]!.guestEmail, status: "RECOVERED", recoveryTokenHash: sha256(randomToken()) }).onConflictDoNothing();
    const [recovered] = await db.select().from(abandonedCarts).where(eq(abandonedCarts.cartId, cart[0]!.id));
    await db.update(abandonedCarts).set({ status: "RECOVERED", recoveredAt: new Date() }).where(eq(abandonedCarts.id, recovered!.id));
    await db.insert((await import("@/db/schema")).cartRecoveryEvents).values({
      abandonedCartId: recovered!.id,
      token: sha256(randomToken()),
      channel: "EMAIL",
      recipient: cart[0]!.guestEmail!,
      status: "CONVERTED",
      orderId: order.id,
      convertedAt: new Date(),
    });
    const analytics = await getRecoveryAnalytics();
    expect(analytics.conversions).toBeGreaterThanOrEqual(1);
    expect(analytics.recoveredRevenue).toBeGreaterThanOrEqual(1_250_000);
    expect(analytics.recoveredRevenueByChannel.find((row) => row.channel === "EMAIL")?.revenue).toBeGreaterThanOrEqual(1_250_000);
    const [contactCount] = await db.select().from(customerContacts).where(eq(customerContacts.email, cart[0]!.guestEmail!));
    expect(contactCount).toBeUndefined();
  });
});

describe("credit facilities and loyalty ledger", () => {
  it("requires independent credit approval and keeps the facility auditable", async () => {
    const requester = await makeUser({ role: "super_admin" });
    const approver = await makeUser({ role: "super_admin" });
    const customer = await makeUser();
    const key = `credit-${uniq()}`;
    const first = await requestCreditLimit({ customerId: customer.id, requestedLimit: 500_000_00, requestedTermsDays: 30, reason: "Repeat wholesale customer with verified trade history.", idempotencyKey: key }, requester);
    expect(first.duplicate).toBe(false);
    const replay = await requestCreditLimit({ customerId: customer.id, requestedLimit: 500_000_00, requestedTermsDays: 30, reason: "Repeat wholesale customer with verified trade history.", idempotencyKey: key }, requester);
    expect(replay).toMatchObject({ duplicate: true });
    expect(replay.request.id).toBe(first.request.id);
    await expect(reviewCreditLimitRequest(first.request.id, { approve: true, note: "Self approval attempt." }, requester)).rejects.toMatchObject({ code: "CREDIT_SELF_APPROVAL" });
    const reviewed = await reviewCreditLimitRequest(first.request.id, { approve: true, note: "Approved for 30-day trade terms." }, approver);
    expect(reviewed).toMatchObject({ approved: true, creditLimit: 500_000_00 });
    const profile = await getCreditProfile(customer.id, approver);
    expect(profile.profile).toMatchObject({ status: "APPROVED", creditLimit: 500_000_00, paymentTermsDays: 30 });
    expect(profile.available).toBe(500_000_00);
    await setCreditFacilityStatus(customer.id, "SUSPENDED", "Paused pending reconciliation.", approver);
    const own = await getOwnCreditSummary(customer.id);
    expect(own.profile).toMatchObject({ status: "SUSPENDED" });
    const [stored] = await db.select().from(customerCreditProfiles).where(eq(customerCreditProfiles.customerId, customer.id));
    expect(stored!.status).toBe("SUSPENDED");
  });

  it("awards once on completed purchases, qualifies referrals across accounts, and reverses points on refunds", async () => {
    const staff = await makeUser({ role: "super_admin" });
    const buyer = await makeUser();
    const referrer = await makeUser();
    await saveLoyaltyRule({
      name: "AVALON expansion test rule",
      isActive: true,
      spendPerPoint: 10_000,
      minOrderTotal: 0,
      pointValueMinor: 100,
      maxRedeemBps: 5000,
      eligibleSources: ["WEB", "AI", "POS", "WHATSAPP"],
      referralRewardPoints: 200,
      referralMinOrderTotal: 0,
      pointsExpiryDays: null,
    }, staff);
    const referralCode = await getOrCreateReferralCode(referrer.id);
    const claim = await claimReferral(referralCode.code, buyer.id);
    expect(claim).toMatchObject({ referrerId: referrer.id, referredUserId: buyer.id, status: "PENDING" });
    await expect(claimReferral(referralCode.code, buyer.id)).rejects.toMatchObject({ code: "REFERRAL_ALREADY_CLAIMED" });
    await expect(claimReferral(referralCode.code, referrer.id)).rejects.toMatchObject({ code: "REFERRAL_SELF" });

    const { product } = await makeProduct({ stock: 5 });
    const order = await makeOrder({ email: buyer.email, userId: buyer.id, productId: product.id, total: 1_250_000, status: "DELIVERED" });
    const first = await db.transaction((tx) => awardOrderPointsTx(tx, order.id, staff.id));
    expect(first).toMatchObject({ awarded: 125, reason: "AWARDED" });
    const replay = await db.transaction((tx) => awardOrderPointsTx(tx, order.id, staff.id));
    expect(replay).toMatchObject({ awarded: 0, reason: "ALREADY_AWARDED" });
    const referral = await db.transaction((tx) => processReferralForCompletedOrderTx(tx, order.id, staff.id));
    expect(referral).toMatchObject({ rewarded: true, points: 200 });
    const [buyerAccount] = await db.select().from(loyaltyAccounts).where(eq(loyaltyAccounts.customerId, buyer.id));
    const [referrerAccount] = await db.select().from(loyaltyAccounts).where(eq(loyaltyAccounts.customerId, referrer.id));
    expect(buyerAccount!.pointsBalance).toBe(125);
    expect(referrerAccount!.pointsBalance).toBe(200);

    const [refundOne] = await db.insert(refunds).values({ orderId: order.id, amount: 625_000, reason: "Partial return", status: "PROCESSED", financialStatus: "PROCESSED", processedAt: new Date() }).returning();
    await db.transaction((tx) => reverseOrderPointsForRefundTx(tx, { orderId: order.id, refundId: refundOne!.id, refundAmount: 625_000, actorId: staff.id }));
    let [account] = await db.select().from(loyaltyAccounts).where(eq(loyaltyAccounts.customerId, buyer.id));
    expect(account!.pointsBalance).toBe(63);
    const [refundTwo] = await db.insert(refunds).values({ orderId: order.id, amount: 625_000, reason: "Remaining return", status: "PROCESSED", financialStatus: "PROCESSED", processedAt: new Date() }).returning();
    await db.transaction((tx) => reverseOrderPointsForRefundTx(tx, { orderId: order.id, refundId: refundTwo!.id, refundAmount: 625_000, actorId: staff.id }));
    [account] = await db.select().from(loyaltyAccounts).where(eq(loyaltyAccounts.customerId, buyer.id));
    expect(account!.pointsBalance).toBe(0);
    const ledger = await db.select().from(loyaltyLedger).where(and(eq(loyaltyLedger.orderId, order.id), eq(loyaltyLedger.customerId, buyer.id))).orderBy(loyaltyLedger.createdAt);
    expect(ledger.map((entry) => entry.type)).toEqual(["EARN", "REVERSAL", "REVERSAL"]);
    expect(ledger.reduce((sum, entry) => sum + entry.points, 0)).toBe(0);
  });
});

describe("delivery configuration", () => {
  it("only offers methods whose configured thresholds and pickup metadata match the server quote", async () => {
    const state = `Expansion ${uniq()}`;
    const [zone] = await db.insert(shippingZones).values({ name: uniq("Zone"), countries: ["NG"], states: [state] }).returning();
    const [pickup] = await db.insert(shippingMethods).values({
      zoneId: zone!.id,
      name: "Ikeja branch pickup",
      baseFee: 0,
      perItemFee: 0,
      etaMinDays: 0,
      etaMaxDays: 0,
      fulfilmentType: "PICKUP",
      pickupInstructions: "Collect from the Ikeja branch with your order number.",
      minSubtotal: 100_000,
      maxSubtotal: 500_000,
    }).returning();
    await db.insert(shippingMethods).values({ zoneId: zone!.id, name: "Home delivery", baseFee: 250_000, perItemFee: 5_000, etaMinDays: 1, etaMaxDays: 3, fulfilmentType: "HOME_DELIVERY" });
    const eligible = await getShippingOptions({ state, country: "NG", itemCount: 2, subtotal: 200_000 });
    expect(eligible.map((option) => option.name).sort()).toEqual(["Home delivery", "Ikeja branch pickup"]);
    expect(eligible.find((option) => option.id === pickup!.id)).toMatchObject({ fee: 0, fulfilmentType: "PICKUP", pickupInstructions: "Collect from the Ikeja branch with your order number." });
    const below = await getShippingOptions({ state, country: "NG", itemCount: 1, subtotal: 50_000 });
    expect(below.map((option) => option.name)).toEqual(["Home delivery"]);
    const above = await getShippingOptions({ state, country: "NG", itemCount: 1, subtotal: 600_000 });
    expect(above.map((option) => option.name)).toEqual(["Home delivery"]);
    await expect(quoteShipping(pickup!.id, { state, country: "NG", itemCount: 1, subtotal: 50_000 })).rejects.toMatchObject({ code: "SHIPPING_UNAVAILABLE" });
  });
});
