import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { customerContacts, orderItems, orders, productQuestions, products, users } from "@/db/schema";
import { AppError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { audit } from "./audit";
import { hasPermission, type SessionUser } from "./auth";
import { recordCustomerActivity } from "./crm-directory";

const cleanEmail = (value?: string | null) => {
  const email = (value ?? "").trim().toLowerCase();
  return email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
};

export const productQuestionSchema = z.object({
  productId: z.string().uuid(),
  authorName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254).optional().or(z.literal("")),
  question: z.string().trim().min(10).max(1500),
});

export const productAnswerSchema = z.object({
  id: z.string().uuid(),
  answer: z.string().trim().max(3000).optional().or(z.literal("")),
  decision: z.enum(["PUBLISHED", "REJECTED"]),
  moderationNote: z.string().trim().max(1000).optional().or(z.literal("")),
});

/** Only PUBLISHED questions and answers are exposed on the storefront. */
export async function listProductQuestions(productId: string, limit = 50) {
  return db
    .select({
      id: productQuestions.id,
      authorName: productQuestions.authorName,
      question: productQuestions.question,
      answer: productQuestions.answer,
      isVerifiedPurchase: productQuestions.isVerifiedPurchase,
      answeredAt: productQuestions.answeredAt,
      createdAt: productQuestions.createdAt,
    })
    .from(productQuestions)
    .where(and(eq(productQuestions.productId, productId), eq(productQuestions.status, "PUBLISHED")))
    .orderBy(desc(productQuestions.createdAt))
    .limit(Math.min(Math.max(limit, 1), 200));
}

export async function askProductQuestion(raw: unknown, actor: SessionUser | null = null) {
  const v = productQuestionSchema.parse(raw);
  const email = actor?.email ?? cleanEmail(v.email);
  if (!actor && !email) throw new AppError("Leave an email address so we can notify you when this question is answered.", "QUESTION_CONTACT_REQUIRED", 400);
  const [product] = await db.select({ id: products.id, name: products.name }).from(products).where(and(eq(products.id, v.productId), eq(products.status, "ACTIVE"), isNull(products.deletedAt))).limit(1);
  if (!product) throw new NotFoundError("Product not found.", "PRODUCT_NOT_FOUND");
  let verified = false;
  if (actor) {
    // The verified-purchase badge requires an authenticated account. Matching a typed
    // email address alone does not prove ownership or merge guest identities.
    const [purchase] = await db
      .select({ id: orderItems.id })
      .from(orderItems)
      .innerJoin(orders, eq(orders.id, orderItems.orderId))
      .where(and(eq(orders.userId, actor.id), eq(orderItems.productId, v.productId), and(isNotNull(orders.paidAt), sql`${orders.status} in ('PAID','PROCESSING','READY_FOR_DISPATCH','SHIPPED','DELIVERED','REFUNDED')`)))
      .limit(1);
    verified = Boolean(purchase);
  }
  const contact = email
    ? (await db.select({ id: customerContacts.id }).from(customerContacts).where(and(eq(customerContacts.status, "ACTIVE"), sql`lower(${customerContacts.email}) = ${email}`)).limit(1))[0]
    : null;
  const [row] = await db
    .insert(productQuestions)
    .values({
      productId: v.productId,
      userId: actor?.id ?? null,
      contactId: contact?.id ?? null,
      authorName: actor?.name ?? v.authorName,
      email,
      question: v.question,
      isVerifiedPurchase: verified,
    })
    .returning();
  await recordCustomerActivity({ contactId: row!.contactId, userId: row!.userId, type: "OTHER", title: `Question asked about ${product.name}`, description: v.question.slice(0, 500), entityType: "product_question", entityId: row!.id });
  await audit({ actorId: actor?.id ?? null, action: "product_question.ask", entityType: "product_question", entityId: row!.id, metadata: { productId: v.productId, verifiedPurchase: verified } });
  return row!;
}

export async function listQuestionsForModeration(actor: SessionUser, opts: { status?: string; limit?: number } = {}) {
  if (!hasPermission(actor, "marketing.manage") && !hasPermission(actor, "products.manage")) throw new ForbiddenError();
  return db
    .select({
      question: productQuestions,
      productName: products.name,
      productSlug: products.slug,
      userName: users.name,
    })
    .from(productQuestions)
    .innerJoin(products, eq(products.id, productQuestions.productId))
    .leftJoin(users, eq(users.id, productQuestions.userId))
    .where(opts.status && opts.status !== "ALL" ? eq(productQuestions.status, opts.status as never) : undefined)
    .orderBy(desc(productQuestions.createdAt))
    .limit(Math.min(Math.max(opts.limit ?? 200, 1), 500));
}

export async function moderateProductQuestion(raw: unknown, actor: SessionUser) {
  if (!hasPermission(actor, "marketing.manage") && !hasPermission(actor, "products.manage")) throw new ForbiddenError();
  const v = productAnswerSchema.parse(raw);
  const [row] = await db.select().from(productQuestions).where(eq(productQuestions.id, v.id)).limit(1);
  if (!row) throw new NotFoundError("Question not found.", "QUESTION_NOT_FOUND");
  if (v.decision === "PUBLISHED" && !v.answer?.trim()) throw new AppError("Write an answer before publishing this question.", "QUESTION_ANSWER_REQUIRED", 400);
  const [updated] = await db
    .update(productQuestions)
    .set({
      status: v.decision,
      answer: v.decision === "PUBLISHED" ? v.answer!.trim() : row.answer,
      answeredBy: v.decision === "PUBLISHED" ? actor.id : row.answeredBy,
      answeredAt: v.decision === "PUBLISHED" ? new Date() : row.answeredAt,
      moderatedBy: actor.id,
      moderatedAt: new Date(),
      moderationNote: v.moderationNote || null,
    })
    .where(eq(productQuestions.id, v.id))
    .returning();
  await audit({ actorId: actor.id, action: v.decision === "PUBLISHED" ? "product_question.publish" : "product_question.reject", entityType: "product_question", entityId: v.id, metadata: { productId: row.productId } });
  if (v.decision === "PUBLISHED") {
    await recordCustomerActivity({ contactId: row.contactId, userId: row.userId, type: "OTHER", title: "Your product question was answered", description: v.answer!.slice(0, 500), entityType: "product_question", entityId: row.id, actorId: actor.id });
  }
  return updated!;
}

export async function getPublishedQuestionCount(productId: string) {
  const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(productQuestions).where(and(eq(productQuestions.productId, productId), eq(productQuestions.status, "PUBLISHED")));
  return Number(row?.count ?? 0);
}

/** Matches a guest's question to an account only once that account's email is verified. */
export async function linkGuestQuestionsToVerifiedUser(userId: string) {
  const [user] = await db.select({ email: users.email, emailVerifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, userId)).limit(1);
  if (!user?.emailVerifiedAt) return 0;
  const email = user.email.toLowerCase();
  const updated = await db
    .update(productQuestions)
    .set({ userId })
    .where(and(isNull(productQuestions.userId), sql`lower(${productQuestions.email}) = ${email}`))
    .returning({ id: productQuestions.id });
  return updated.length;
}
