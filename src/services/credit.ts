import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import {
  customerAccountBalances,
  customerCreditLimitRequests,
  customerCreditProfiles,
  customerLedgerEntries,
  users,
} from "@/db/schema";
import { env } from "@/lib/env";
import { AppError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { hmacHex, randomToken, safeEqual } from "@/lib/crypto";
import { audit } from "./audit";
import { recordCustomerActivity } from "./crm-directory";
import { hasPermission, type SessionUser } from "./auth";
import { queueNotification } from "./notifications";
import { formatMoney } from "@/lib/utils";
import { getFinanceBranchScope, getStatement } from "./customer-finance";
import { type BranchScope } from "./locations";

const money = z.number().int().min(1).max(1_000_000_000_000);

export const creditLimitRequestSchema = z.object({
  customerId: z.string().uuid(),
  requestedLimit: money,
  requestedTermsDays: z.number().int().min(0).max(180).default(0),
  reason: z.string().trim().min(5).max(1000),
  idempotencyKey: z.string().trim().min(8).max(180),
});

export function canUseCredit(profile: typeof customerCreditProfiles.$inferSelect | null | undefined): boolean {
  return Boolean(profile && profile.status === "APPROVED" && profile.creditLimit > 0);
}

async function assertCustomerBranchAccess(customerId: string, scope: BranchScope) {
  if (scope.unrestricted) return;
  const [row] = await db.select({ id: customerLedgerEntries.id }).from(customerLedgerEntries)
    .where(and(eq(customerLedgerEntries.customerId, customerId), scope.branchIds.length ? sql`(${customerLedgerEntries.branchId} in (${sql.join(scope.branchIds.map((id) => sql`${id}::uuid`), sql`, `)}) or ${customerLedgerEntries.branchId} is null)` : sql`${customerLedgerEntries.branchId} is null`))
    .limit(1);
  if (!row) throw new ForbiddenError("This customer has no records in your assigned branch.", "BRANCH_ACCESS_DENIED");
}

/** Customer-facing own-account view. The route must pass the authenticated user's own id. */
export async function getOwnCreditSummary(userId: string) {
  const [profile, account, requests, ledger] = await Promise.all([
    db.select().from(customerCreditProfiles).where(eq(customerCreditProfiles.customerId, userId)).limit(1),
    db.select().from(customerAccountBalances).where(eq(customerAccountBalances.customerId, userId)).limit(1),
    db.select().from(customerCreditLimitRequests).where(eq(customerCreditLimitRequests.customerId, userId)).orderBy(desc(customerCreditLimitRequests.createdAt)).limit(10),
    db.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.customerId, userId)).orderBy(desc(customerLedgerEntries.occurredAt)).limit(100),
  ]);
  const facility = profile[0] ?? null;
  const balance = account[0] ?? null;
  return {
    profile: facility,
    account: balance,
    requests,
    ledger,
    outstanding: Math.max(0, balance?.currentBalance ?? 0),
    available: facility?.status === "APPROVED" ? Math.max(0, facility.creditLimit - Math.max(0, balance?.currentBalance ?? 0)) : 0,
  };
}

export async function getCreditProfile(customerId: string, actor: SessionUser) {
  if (!hasPermission(actor, "customer_finance.view") && !hasPermission(actor, "customers.view")) throw new ForbiddenError();
  const scope = await getFinanceBranchScope(actor);
  await assertCustomerBranchAccess(customerId, scope);
  const [profile] = await db.select().from(customerCreditProfiles).where(eq(customerCreditProfiles.customerId, customerId)).limit(1);
  const [account] = await db.select().from(customerAccountBalances).where(eq(customerAccountBalances.customerId, customerId)).limit(1);
  const requests = await db.select().from(customerCreditLimitRequests).where(eq(customerCreditLimitRequests.customerId, customerId)).orderBy(desc(customerCreditLimitRequests.createdAt)).limit(20);
  return {
    profile: profile ?? null,
    account: account ?? null,
    outstanding: Math.max(0, account?.currentBalance ?? 0),
    available: profile && profile.status === "APPROVED" ? Math.max(0, profile.creditLimit - Math.max(0, account?.currentBalance ?? 0)) : 0,
    requests,
    scope,
  };
}

export async function listCreditEligibleCustomers(actor: SessionUser) {
  if (!hasPermission(actor, "customer_finance.view") && !hasPermission(actor, "customers.view")) throw new ForbiddenError();
  return db.select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(sql`${users.deletedAt} is null and exists (select 1 from roles where roles.id = ${users.roleId} and roles.is_staff = false)`)
    .orderBy(users.name)
    .limit(1000);
}

export async function listCreditOverview(actor: SessionUser) {
  if (!hasPermission(actor, "customer_finance.view") && !hasPermission(actor, "customers.view")) throw new ForbiddenError();
  const scope = await getFinanceBranchScope(actor);
  const profiles = await db.select({ profile: customerCreditProfiles, customerName: users.name, email: users.email })
    .from(customerCreditProfiles)
    .innerJoin(users, eq(users.id, customerCreditProfiles.customerId))
    .orderBy(desc(customerCreditProfiles.updatedAt))
    .limit(500);
  const balances = await db.select().from(customerAccountBalances).limit(5000);
  const balanceMap = new Map(balances.map((row) => [row.customerId, row]));
  const visible = [];
  for (const row of profiles) {
    if (!scope.unrestricted) {
      const [entry] = await db.select({ id: customerLedgerEntries.id }).from(customerLedgerEntries)
        .where(and(eq(customerLedgerEntries.customerId, row.profile.customerId), scope.branchIds.length ? sql`(${customerLedgerEntries.branchId} in (${sql.join(scope.branchIds.map((id) => sql`${id}::uuid`), sql`, `)}) or ${customerLedgerEntries.branchId} is null)` : sql`${customerLedgerEntries.branchId} is null`))
        .limit(1);
      if (!entry) continue;
    }
    const account = balanceMap.get(row.profile.customerId);
    const outstanding = Math.max(0, account?.currentBalance ?? 0);
    visible.push({ ...row, account: account ?? null, outstanding, available: Math.max(0, row.profile.creditLimit - outstanding) });
  }
  const pendingRows = await db.select({ request: customerCreditLimitRequests, customerName: users.name, email: users.email })
    .from(customerCreditLimitRequests)
    .innerJoin(users, eq(users.id, customerCreditLimitRequests.customerId))
    .where(eq(customerCreditLimitRequests.status, "PENDING"))
    .orderBy(desc(customerCreditLimitRequests.createdAt))
    .limit(100);
  // Branch-scoped staff must not see pending limits for customers outside their branch.
  const visibleCustomerIds = new Set(visible.map((row) => row.profile.customerId));
  const pending = scope.unrestricted ? pendingRows : pendingRows.filter((row) => visibleCustomerIds.has(row.request.customerId));
  return { profiles: visible, pending, scope };
}

export async function requestCreditLimit(raw: unknown, actor: SessionUser) {
  if (!hasPermission(actor, "customer_finance.manage") && !hasPermission(actor, "customers.manage")) throw new ForbiddenError();
  const input = creditLimitRequestSchema.parse(raw);
  const scope = await getFinanceBranchScope(actor);
  await assertCustomerBranchAccess(input.customerId, scope);
  const [customer] = await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, input.customerId)).limit(1);
  if (!customer) throw new NotFoundError("Customer not found.", "CUSTOMER_NOT_FOUND");
  const result = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(customerCreditLimitRequests).where(eq(customerCreditLimitRequests.idempotencyKey, input.idempotencyKey)).limit(1);
    if (existing) return { request: existing, duplicate: true };
    const [profile] = await tx.select().from(customerCreditProfiles).where(eq(customerCreditProfiles.customerId, input.customerId)).for("update").limit(1);
    const [request] = await tx.insert(customerCreditLimitRequests).values({
      customerId: input.customerId,
      currentLimit: profile?.creditLimit ?? 0,
      requestedLimit: input.requestedLimit,
      requestedTermsDays: input.requestedTermsDays,
      reason: input.reason,
      requestedBy: actor.id,
      idempotencyKey: input.idempotencyKey,
    }).returning();
    await tx.insert(customerCreditProfiles).values({
      customerId: input.customerId,
      status: profile?.status ?? "PENDING",
      creditLimit: profile?.creditLimit ?? 0,
      paymentTermsDays: profile?.paymentTermsDays ?? input.requestedTermsDays,
      updatedAt: new Date(),
    }).onConflictDoNothing();
    await recordCustomerActivity({ userId: input.customerId, type: "CREDIT", title: "Credit limit requested", description: input.reason, entityType: "customer_credit_limit_request", entityId: request!.id, actorId: actor.id, metadata: { currentLimit: profile?.creditLimit ?? 0, requestedLimit: input.requestedLimit, termsDays: input.requestedTermsDays } }, tx);
    await audit({ actorId: actor.id, action: "credit.limit_requested", entityType: "customer_credit_limit_request", entityId: request!.id, metadata: { customerId: input.customerId, currentLimit: profile?.creditLimit ?? 0, requestedLimit: input.requestedLimit, termsDays: input.requestedTermsDays } }, tx);
    return { request: request!, duplicate: false };
  });
  return result;
}

export async function reviewCreditLimitRequest(id: string, decision: { approve: boolean; note: string }, actor: SessionUser) {
  if (!hasPermission(actor, "customer_finance.manage") && !hasPermission(actor, "customers.manage")) throw new ForbiddenError();
  const note = decision.note.trim();
  if (note.length < 3) throw new AppError("Add a decision note for the credit file.", "CREDIT_DECISION_NOTE_REQUIRED", 400);
  const scope = await getFinanceBranchScope(actor);
  return db.transaction(async (tx) => {
    const [request] = await tx.select().from(customerCreditLimitRequests).where(eq(customerCreditLimitRequests.id, id)).for("update").limit(1);
    if (!request) throw new NotFoundError("Credit request not found.", "CREDIT_REQUEST_NOT_FOUND");
    if (request.status !== "PENDING") throw new AppError("This credit request has already been reviewed.", "CREDIT_REQUEST_REVIEWED", 409);
    if (request.requestedBy === actor.id) {
      throw new ForbiddenError("A second authorised staff member must review your own credit request.", "CREDIT_SELF_APPROVAL");
    }
    await assertCustomerBranchAccess(request.customerId, scope);
    await tx.update(customerCreditLimitRequests).set({ status: decision.approve ? "APPROVED" : "REJECTED", reviewedBy: actor.id, reviewedAt: new Date(), decisionNote: note }).where(eq(customerCreditLimitRequests.id, id));
    const [profile] = await tx.select().from(customerCreditProfiles).where(eq(customerCreditProfiles.customerId, request.customerId)).for("update").limit(1);
    if (decision.approve) {
      if (profile) {
        await tx.update(customerCreditProfiles).set({ status: "APPROVED", creditLimit: request.requestedLimit, paymentTermsDays: request.requestedTermsDays, approvedBy: actor.id, approvedAt: new Date(), riskNote: note, updatedAt: new Date() }).where(eq(customerCreditProfiles.customerId, request.customerId));
      } else {
        await tx.insert(customerCreditProfiles).values({ customerId: request.customerId, status: "APPROVED", creditLimit: request.requestedLimit, paymentTermsDays: request.requestedTermsDays, approvedBy: actor.id, approvedAt: new Date(), riskNote: note, updatedAt: new Date() });
      }
    } else if (profile?.status === "PENDING") {
      await tx.update(customerCreditProfiles).set({ status: "DISABLED", riskNote: note, updatedAt: new Date() }).where(eq(customerCreditProfiles.customerId, request.customerId));
    }
    await recordCustomerActivity({ userId: request.customerId, type: "CREDIT", title: decision.approve ? "Credit limit approved" : "Credit limit request rejected", description: note, entityType: "customer_credit_limit_request", entityId: id, actorId: actor.id, metadata: { requestedLimit: request.requestedLimit, approvedLimit: decision.approve ? request.requestedLimit : null } }, tx);
    await audit({ actorId: actor.id, action: decision.approve ? "credit.limit_approved" : "credit.limit_rejected", entityType: "customer_credit_limit_request", entityId: id, metadata: { customerId: request.customerId, approvedLimit: decision.approve ? request.requestedLimit : null, note } }, tx);
    return { approved: decision.approve, customerId: request.customerId, creditLimit: decision.approve ? request.requestedLimit : profile?.creditLimit ?? 0 };
  });
}

export async function setCreditFacilityStatus(customerId: string, status: "SUSPENDED" | "APPROVED" | "DISABLED", note: string, actor: SessionUser) {
  if (!hasPermission(actor, "customer_finance.manage")) throw new ForbiddenError();
  if (note.trim().length < 3) throw new AppError("Add a reason for changing the credit facility.", "CREDIT_STATUS_NOTE_REQUIRED", 400);
  const scope = await getFinanceBranchScope(actor);
  await assertCustomerBranchAccess(customerId, scope);
  return db.transaction(async (tx) => {
    const [profile] = await tx.select().from(customerCreditProfiles).where(eq(customerCreditProfiles.customerId, customerId)).for("update").limit(1);
    if (!profile) throw new NotFoundError("No credit facility exists for this customer.", "CREDIT_PROFILE_NOT_FOUND");
    if (status === "APPROVED" && profile.creditLimit <= 0) throw new AppError("Approve a positive credit limit before enabling the facility.", "CREDIT_LIMIT_REQUIRED", 409);
    await tx.update(customerCreditProfiles).set({ status, riskNote: note.trim(), approvedBy: status === "APPROVED" ? actor.id : profile.approvedBy, approvedAt: status === "APPROVED" ? new Date() : profile.approvedAt, updatedAt: new Date() }).where(eq(customerCreditProfiles.customerId, customerId));
    await recordCustomerActivity({ userId: customerId, type: "CREDIT", title: `Credit facility ${status.toLowerCase()}`, description: note.trim(), entityType: "customer_credit_profile", entityId: customerId, actorId: actor.id, metadata: { status } }, tx);
    await audit({ actorId: actor.id, action: `credit.facility_${status.toLowerCase()}`, entityType: "customer_credit_profile", entityId: customerId, metadata: { status, note: note.trim() } }, tx);
    return { status };
  });
}

function statementToken(customerId: string, expiresAt: number) {
  return `${expiresAt}.${hmacHex("sha256", env.authSecret, `customer-statement:${customerId}:${expiresAt}`)}`;
}

export async function createStatementShareToken(customerId: string, ttlSeconds = 7 * 86400): Promise<string> {
  return statementToken(customerId, Math.floor(Date.now() / 1000) + ttlSeconds);
}

export function verifyStatementShareToken(customerId: string, token: string): boolean {
  const [expiresRaw, signature] = token.split(".");
  const expires = Number(expiresRaw);
  if (!Number.isInteger(expires) || expires < Math.floor(Date.now() / 1000) || !signature) return false;
  return safeEqual(signature, hmacHex("sha256", env.authSecret, `customer-statement:${customerId}:${expires}`));
}

export async function shareCustomerStatement(customerId: string, channel: "EMAIL" | "WHATSAPP", actor: SessionUser) {
  if (!hasPermission(actor, "customer_finance.export")) throw new ForbiddenError();
  const scope = await getFinanceBranchScope(actor);
  const statement = await getStatement(customerId, { scope });
  const [customer] = await db.select({ name: users.name, email: users.email, phone: users.phone }).from(users).where(eq(users.id, customerId)).limit(1);
  if (!customer) throw new NotFoundError("Customer not found.", "CUSTOMER_NOT_FOUND");
  const recipient = channel === "EMAIL" ? customer.email : customer.phone;
  if (!recipient) throw new AppError(`This customer has no ${channel === "EMAIL" ? "email address" : "phone number"} on file.`, "STATEMENT_RECIPIENT_MISSING", 409);
  const token = await createStatementShareToken(customerId);
  const url = `${env.appUrl}/api/customer-statements/${customerId}?token=${encodeURIComponent(token)}`;
  if (channel === "EMAIL") {
    await queueNotification({
      template: "crm_message",
      recipient,
      userId: customerId,
      payload: {
        name: customer.name,
        subject: "Your AVALON account statement",
        message: `Your statement for account ${statement.account.accountNumber} is ready. Closing balance: ${formatMoney(statement.closing, statement.currency)}. The secure link expires in 7 days.`,
        url,
        ctaLabel: "View secure statement",
      },
      dedupeKey: `statement:${customerId}:${token.slice(0, 12)}`,
    });
  } else {
    const { canSendWhatsApp, ensureWhatsAppConversationForPhone, phoneForStorage, sendConversationMessage } = await import("./whatsapp/service");
    const { resolveWhatsAppAccount } = await import("./whatsapp/config");
    const allowed = await canSendWhatsApp(recipient, "SERVICE");
    if (!allowed.allowed) throw new AppError(allowed.reason ?? "WhatsApp service messaging is not currently allowed.", "WHATSAPP_NOT_ALLOWED", 409);
    const account = await resolveWhatsAppAccount();
    if (!account) throw new AppError("WhatsApp is not configured. Add a WhatsApp account before sharing statements.", "WHATSAPP_NOT_CONFIGURED", 409);
    const phone = phoneForStorage(recipient);
    const conversation = await ensureWhatsAppConversationForPhone({ accountId: account.id, phone, contactName: customer.name, customerId });
    await sendConversationMessage({ conversationId: conversation.id, kind: "SERVICE", body: `Your AVALON statement is ready. Closing balance: ${formatMoney(statement.closing, statement.currency)}. Secure link (expires in 7 days): ${url}`, payload: { customerId, statement: true } });
  }
  await audit({ actorId: actor.id, action: "credit.statement_shared", entityType: "customer", entityId: customerId, metadata: { channel, closingBalance: statement.closing, currency: statement.currency } });
  return { sent: true, channel, expiresInDays: 7 };
}

export async function statementForShare(customerId: string, token: string) {
  if (!verifyStatementShareToken(customerId, token)) throw new ForbiddenError("This statement link is invalid or has expired.", "STATEMENT_LINK_INVALID");
  return getStatement(customerId, { scope: { unrestricted: true, branchIds: [] } });
}

export function creditDueDays(profile: { paymentTermsDays: number } | null | undefined, from = new Date()): Date | null {
  if (!profile || profile.paymentTermsDays <= 0) return null;
  return new Date(from.getTime() + profile.paymentTermsDays * 86_400_000);
}

export async function linkCreditProfileToAccount(customerId: string, conn: DbOrTx = db) {
  const [profile] = await conn.select().from(customerCreditProfiles).where(eq(customerCreditProfiles.customerId, customerId)).limit(1);
  return profile ?? null;
}

export async function generateCreditNumber(conn: DbOrTx = db): Promise<string> {
  const result = await conn.execute(sql`select 'CR-' || to_char(now(), 'YYYYMMDD') || '-' || upper(substr(md5(random()::text), 1, 6)) as number`);
  const rows = (result as unknown as { rows?: { number: string }[] }).rows ?? (result as unknown as { number: string }[]);
  return rows[0]?.number ?? `CR-${Date.now()}-${randomToken(3).toUpperCase()}`;
}
