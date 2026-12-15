import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import {
  customerContacts,
  customerIdentityLinks,
  customerImportBatches,
  customerImportRows,
  customerTimelineEvents,
  orders,
  roles,
  users,
  whatsappConversations,
} from "@/db/schema";
import { AppError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { escapeLike } from "@/lib/utils";
import { audit } from "./audit";
import { hasPermission, type SessionUser } from "./auth";

const cleanEmail = (value?: string | null) => {
  const email = value?.trim().toLowerCase() ?? "";
  return email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
};
const cleanPhone = (value?: string | null) => {
  const phone = value?.trim() ?? "";
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  return `+${digits}`;
};

export const customerContactSchema = z.object({
  name: z.string().trim().min(2).max(160),
  email: z.string().trim().email().max(254).optional().or(z.literal("")),
  phone: z.string().trim().max(40).optional().or(z.literal("")),
  whatsappPhone: z.string().trim().max(40).optional().or(z.literal("")),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
  marketingOptIn: z.boolean().default(false),
  whatsappOptIn: z.boolean().default(false),
});

export async function recordCustomerActivity(input: {
  contactId?: string | null;
  userId?: string | null;
  type: typeof customerTimelineEvents.$inferInsert.type;
  title: string;
  description?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  branchId?: string | null;
  actorId?: string | null;
  metadata?: Record<string, unknown>;
  occurredAt?: Date;
}, conn: DbOrTx = db) {
  if (!input.contactId && !input.userId) return null;
  const [row] = await conn.insert(customerTimelineEvents).values({
    contactId: input.contactId ?? null,
    userId: input.userId ?? null,
    type: input.type,
    title: input.title.slice(0, 240),
    description: input.description?.slice(0, 2000) ?? null,
    entityType: input.entityType ?? null,
    entityId: input.entityId ?? null,
    branchId: input.branchId ?? null,
    actorId: input.actorId ?? null,
    metadata: input.metadata ?? {},
    occurredAt: input.occurredAt ?? new Date(),
  }).returning();
  return row ?? null;
}

export async function recordCustomerActivityForIdentity(input: {
  userId?: string | null;
  email?: string | null;
  phone?: string | null;
  type: typeof customerTimelineEvents.$inferInsert.type;
  title: string;
  description?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  branchId?: string | null;
  actorId?: string | null;
  metadata?: Record<string, unknown>;
  occurredAt?: Date;
}, conn: DbOrTx = db) {
  const email = cleanEmail(input.email);
  const phone = cleanPhone(input.phone);
  const [contact] = await conn.select({ id: customerContacts.id }).from(customerContacts).where(and(
    eq(customerContacts.status, "ACTIVE"),
    or(
      input.userId ? eq(customerContacts.userId, input.userId) : undefined,
      email ? sql`lower(${customerContacts.email}) = ${email}` : undefined,
      phone ? eq(customerContacts.phone, phone) : undefined,
    ),
  )).limit(1);
  return recordCustomerActivity({ ...input, contactId: contact?.id ?? null, userId: input.userId ?? null }, conn);
}

export async function createCustomerContact(raw: unknown, actor: SessionUser) {
  if (!hasPermission(actor, "customers.manage") && !hasPermission(actor, "customers.create")) throw new ForbiddenError();
  const v = customerContactSchema.parse(raw);
  const email = cleanEmail(v.email);
  const phone = cleanPhone(v.phone);
  const whatsappPhone = cleanPhone(v.whatsappPhone) ?? phone;
  if (!email && !phone) throw new AppError("Add at least a valid email address or phone number.", "CONTACT_CHANNEL_REQUIRED", 400);
  const [existing] = await db.select().from(customerContacts).where(and(
    eq(customerContacts.status, "ACTIVE"),
    or(email ? sql`lower(${customerContacts.email}) = ${email}` : undefined, phone ? eq(customerContacts.phone, phone) : undefined),
  )).limit(1);
  if (existing) throw new AppError("An active contact already uses that email or phone. Review the existing contact instead of creating a duplicate.", "CONTACT_DUPLICATE", 409);
  const [row] = await db.insert(customerContacts).values({
    name: v.name,
    email,
    phone,
    whatsappPhone,
    source: "MANUAL",
    tags: [...new Set(v.tags.map((tag) => tag.trim()).filter(Boolean))],
    notes: v.notes || null,
    marketingOptIn: v.marketingOptIn,
    whatsappOptIn: v.whatsappOptIn,
  }).returning();
  await recordCustomerActivity({ contactId: row!.id, type: "NOTE", title: "Contact created", actorId: actor.id });
  await audit({ actorId: actor.id, action: "crm.contact_created", entityType: "customer_contact", entityId: row!.id, metadata: { source: "MANUAL" } });
  return row!;
}

async function ensureRegisteredContactTx(conn: DbOrTx, userId: string) {
  const [user] = await conn.select({
    id: users.id,
    name: users.name,
    email: users.email,
    phone: users.phone,
    emailVerifiedAt: users.emailVerifiedAt,
    marketingOptIn: sql<boolean>`coalesce((select marketing_opt_in from customer_profiles where user_id = ${userId}), false)`,
    whatsappOptIn: sql<boolean>`coalesce((select whatsapp_opt_in from customer_profiles where user_id = ${userId}), false)`,
  }).from(users).innerJoin(roles, eq(roles.id, users.roleId)).where(and(eq(users.id, userId), eq(roles.isStaff, false), isNull(users.deletedAt))).limit(1);
  if (!user) return null;
  const [existing] = await conn.select().from(customerContacts).where(eq(customerContacts.userId, userId)).limit(1);
  if (existing) {
    await conn.update(customerContacts).set({
      name: user.name,
      email: cleanEmail(user.email) ?? existing.email,
      phone: cleanPhone(user.phone) ?? existing.phone,
      emailVerifiedAt: user.emailVerifiedAt ?? existing.emailVerifiedAt,
      marketingOptIn: user.marketingOptIn,
      whatsappOptIn: user.whatsappOptIn,
      lastSeenAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(customerContacts.id, existing.id));
    return existing.id;
  }
  const [row] = await conn.insert(customerContacts).values({
    userId: user.id,
    name: user.name,
    email: cleanEmail(user.email),
    phone: cleanPhone(user.phone),
    source: "REGISTERED",
    emailVerifiedAt: user.emailVerifiedAt,
    marketingOptIn: user.marketingOptIn,
    whatsappOptIn: user.whatsappOptIn,
  }).onConflictDoNothing().returning({ id: customerContacts.id });
  return row?.id ?? null;
}

/**
 * Imports real source rows into the contact directory. Existing guests and accounts are matched
 * by exact channel values for review, but are never automatically merged here.
 */
export async function syncCustomerDirectory(actor: SessionUser): Promise<{ contacts: number; guestOrders: number; conversations: number }> {
  if (!hasPermission(actor, "customers.manage")) throw new ForbiddenError();
  let contacts = 0;
  const customerRows = await db.select({ id: users.id }).from(users).innerJoin(roles, eq(roles.id, users.roleId)).where(and(eq(roles.isStaff, false), isNull(users.deletedAt))).limit(10_000);
  for (const row of customerRows) {
    const id = await db.transaction((tx) => ensureRegisteredContactTx(tx, row.id));
    if (id) contacts++;
  }

  const guestOrders = await db.execute(sql`
    select lower(email) as email, max(customer_name) as name, max(phone) as phone, min(created_at) as first_seen, max(created_at) as last_seen
    from orders
    where user_id is null and email is not null and email not like '%.invalid'
    group by lower(email)
    order by max(created_at) desc
    limit 5000
  `);
  const guestRows = ((guestOrders as unknown as { rows?: Record<string, unknown>[] }).rows ?? (guestOrders as unknown as Record<string, unknown>[])) as { email: string; name: string; phone: string; first_seen: Date; last_seen: Date }[];
  for (const guest of guestRows) {
    const email = cleanEmail(guest.email);
    if (!email) continue;
    const [existing] = await db.select().from(customerContacts).where(and(eq(customerContacts.status, "ACTIVE"), sql`lower(${customerContacts.email}) = ${email}`)).limit(1);
    if (existing) {
      await db.update(customerContacts).set({ phone: cleanPhone(guest.phone) ?? existing.phone, lastSeenAt: new Date(guest.last_seen), updatedAt: new Date() }).where(eq(customerContacts.id, existing.id));
    } else {
      await db.insert(customerContacts).values({ name: guest.name || "Guest customer", email, phone: cleanPhone(guest.phone), source: "GUEST_ORDER", firstSeenAt: new Date(guest.first_seen), lastSeenAt: new Date(guest.last_seen) });
    }
    contacts++;
  }

  const conversations = await db.select().from(whatsappConversations).orderBy(desc(whatsappConversations.lastMessageAt)).limit(5000);
  for (const conversation of conversations) {
    const phone = cleanPhone(conversation.phone);
    if (!phone) continue;
    if (conversation.customerId) await ensureRegisteredContactTx(db, conversation.customerId);
    const [existing] = await db.select().from(customerContacts).where(and(eq(customerContacts.status, "ACTIVE"), or(eq(customerContacts.whatsappPhone, phone), eq(customerContacts.phone, phone)))).limit(1);
    if (existing) {
      await db.update(customerContacts).set({ whatsappPhone: phone, name: conversation.contactName || existing.name, userId: conversation.customerId ?? existing.userId, lastSeenAt: conversation.lastMessageAt ?? existing.lastSeenAt, updatedAt: new Date() }).where(eq(customerContacts.id, existing.id));
    } else {
      await db.insert(customerContacts).values({ userId: conversation.customerId, name: conversation.contactName || phone, phone, whatsappPhone: phone, source: "WHATSAPP", firstSeenAt: conversation.createdAt, lastSeenAt: conversation.lastMessageAt ?? conversation.createdAt });
    }
    contacts++;
  }
  await audit({ actorId: actor.id, action: "crm.directory_synced", entityType: "customer_contact", entityId: null, metadata: { customerRows: customerRows.length, guestOrders: guestRows.length, conversations: conversations.length } });
  return { contacts, guestOrders: guestRows.length, conversations: conversations.length };
}

export type ContactFilters = { q?: string; source?: string; status?: string; page?: number; pageSize?: number };
export async function listCustomerContacts(filters: ContactFilters = {}) {
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(10, filters.pageSize ?? 30));
  const q = filters.q?.trim();
  const like = q ? `%${escapeLike(q)}%` : null;
  const where = and(
    filters.status ? eq(customerContacts.status, filters.status as "ACTIVE" | "MERGED" | "ARCHIVED") : eq(customerContacts.status, "ACTIVE"),
    filters.source ? eq(customerContacts.source, filters.source as "REGISTERED" | "GUEST_ORDER" | "WHATSAPP" | "IMPORT" | "MANUAL") : undefined,
    like ? or(ilike(customerContacts.name, like), ilike(customerContacts.email, like), ilike(customerContacts.phone, like), ilike(customerContacts.whatsappPhone, like)) : undefined,
  );
  const [rows, total] = await Promise.all([
    db.select().from(customerContacts).where(where).orderBy(desc(customerContacts.lastSeenAt), asc(customerContacts.name)).limit(pageSize).offset((page - 1) * pageSize),
    db.select({ n: sql<number>`count(*)::int` }).from(customerContacts).where(where),
  ]);
  const userIds = rows.map((row) => row.userId).filter((id): id is string => Boolean(id));
  const emails = [...new Set(rows.map((row) => row.email?.toLowerCase()).filter((email): email is string => Boolean(email)))];
  const [metrics, guestMetrics] = await Promise.all([
    userIds.length ? db.select({ userId: sql<string>`user_id`, orderCount: sql<number>`count(*)::int`, spent: sql<number>`coalesce(sum(coalesce(base_total, total)),0)::bigint` }).from(orders).where(and(inArray(orders.userId, userIds), sql`${orders.paidAt} is not null`, sql`${orders.status} not in ('CANCELLED','REFUNDED')`)).groupBy(sql`user_id`) : [],
    emails.length ? db.select({ email: sql<string>`lower(email)`, orderCount: sql<number>`count(*)::int`, spent: sql<number>`coalesce(sum(coalesce(base_total, total)),0)::bigint` }).from(orders).where(and(isNull(orders.userId), inArray(sql`lower(email)`, emails), sql`${orders.paidAt} is not null`, sql`${orders.status} not in ('CANCELLED','REFUNDED')`)).groupBy(sql`lower(email)`) : [],
  ]);
  const metricMap = new Map(metrics.map((row) => [row.userId, { orderCount: Number(row.orderCount), spent: Number(row.spent) }]));
  const guestMap = new Map(guestMetrics.map((row) => [row.email, { orderCount: Number(row.orderCount), spent: Number(row.spent) }]));
  return {
    rows: rows.map((row) => {
      const account = metricMap.get(row.userId ?? "");
      const guest = guestMap.get(row.email?.toLowerCase() ?? "");
      return {
        ...row,
        orders: (account?.orderCount ?? 0) + (guest?.orderCount ?? 0),
        lifetimeValue: (account?.spent ?? 0) + (guest?.spent ?? 0),
      };
    }),
    total: Number(total[0]?.n ?? 0),
    page,
    pageSize,
    pageCount: Math.max(1, Math.ceil(Number(total[0]?.n ?? 0) / pageSize)),
  };
}

export async function getCustomerContact(id: string) {
  const [contact] = await db.select().from(customerContacts).where(eq(customerContacts.id, id)).limit(1);
  if (!contact) throw new NotFoundError("Contact not found.", "CONTACT_NOT_FOUND");
  const userOrders = contact.userId ? await db.select({ id: orders.id, number: orders.number, status: orders.status, source: orders.source, total: orders.total, baseTotal: orders.baseTotal, currency: orders.currency, baseCurrency: orders.baseCurrency, createdAt: orders.createdAt }).from(orders).where(eq(orders.userId, contact.userId)).orderBy(desc(orders.createdAt)).limit(100) : [];
  const guestOrders = contact.email ? await db.select({ id: orders.id, number: orders.number, status: orders.status, source: orders.source, total: orders.total, baseTotal: orders.baseTotal, currency: orders.currency, baseCurrency: orders.baseCurrency, createdAt: orders.createdAt }).from(orders).where(and(isNull(orders.userId), sql`lower(${orders.email}) = ${contact.email.toLowerCase()}`)).orderBy(desc(orders.createdAt)).limit(100) : [];
  const events = await db.select().from(customerTimelineEvents).where(or(eq(customerTimelineEvents.contactId, id), contact.userId ? eq(customerTimelineEvents.userId, contact.userId) : undefined)).orderBy(desc(customerTimelineEvents.occurredAt)).limit(250);
  const links = await db.select().from(customerIdentityLinks).where(or(eq(customerIdentityLinks.primaryContactId, id), eq(customerIdentityLinks.secondaryContactId, id))).orderBy(desc(customerIdentityLinks.createdAt)).limit(30);
  const paid = [...userOrders, ...guestOrders].filter((order) => !["CANCELLED", "REFUNDED"].includes(order.status));
  return {
    contact,
    orders: [...userOrders, ...guestOrders].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    timeline: events,
    identityLinks: links,
    lifetimeValue: paid.reduce((sum, order) => sum + (order.baseTotal ?? order.total), 0),
  };
}

export async function detectIdentityCandidates(actor: SessionUser) {
  if (!hasPermission(actor, "customers.manage")) throw new ForbiddenError();
  const contacts = await db.select().from(customerContacts).where(eq(customerContacts.status, "ACTIVE")).limit(10_000);
  let created = 0;
  const seen = new Set<string>();
  for (let i = 0; i < contacts.length; i++) {
    const a = contacts[i]!;
    for (let j = i + 1; j < contacts.length; j++) {
      const b = contacts[j]!;
      if (a.userId && b.userId) continue; // two account identities are never merged by the CRM
      const emailMatch = !!a.email && !!b.email && a.email.toLowerCase() === b.email.toLowerCase();
      const phoneMatch = !!a.phone && !!b.phone && a.phone === b.phone;
      if (!emailMatch && !phoneMatch) continue;
      const pair = [a.id, b.id].sort().join(":");
      if (seen.has(pair)) continue;
      seen.add(pair);
      const verified = emailMatch && ((a.emailVerifiedAt && a.userId) || (b.emailVerifiedAt && b.userId));
      const confidenceBps = verified ? 9500 : emailMatch ? 7500 : 6500;
      const reason = emailMatch ? `Same email address (${a.email})` : `Same phone number (${a.phone})`;
      const inserted = await db.insert(customerIdentityLinks).values({
        primaryContactId: a.userId ? a.id : b.id,
        secondaryContactId: a.userId ? b.id : a.id,
        confidenceBps,
        reason,
        evidence: { emailMatch, phoneMatch, verifiedEmail: Boolean(verified), automaticMerge: false },
        requestedBy: actor.id,
      }).onConflictDoNothing().returning({ id: customerIdentityLinks.id });
      if (inserted.length) created++;
    }
  }
  await audit({ actorId: actor.id, action: "crm.identity_candidates_detected", entityType: "customer_identity_link", entityId: null, metadata: { candidates: created } });
  return { candidates: created };
}

export async function reviewIdentityLink(id: string, approve: boolean, note: string, actor: SessionUser) {
  if (!hasPermission(actor, "customers.manage")) throw new ForbiddenError();
  const cleanNote = note.trim();
  if (cleanNote.length < 3) throw new AppError("Record a short review note.", "IDENTITY_REVIEW_NOTE_REQUIRED", 400);
  return db.transaction(async (tx) => {
    const [link] = await tx.select().from(customerIdentityLinks).where(eq(customerIdentityLinks.id, id)).for("update").limit(1);
    if (!link) throw new NotFoundError("Identity candidate not found.", "IDENTITY_LINK_NOT_FOUND");
    if (link.status !== "PENDING") throw new AppError("This identity candidate has already been reviewed.", "IDENTITY_LINK_REVIEWED", 409);
    const [primary] = await tx.select().from(customerContacts).where(eq(customerContacts.id, link.primaryContactId)).for("update").limit(1);
    const [secondary] = await tx.select().from(customerContacts).where(eq(customerContacts.id, link.secondaryContactId)).for("update").limit(1);
    if (!primary || !secondary) throw new NotFoundError("One of the contacts no longer exists.", "CONTACT_NOT_FOUND");
    if (approve && primary.userId && secondary.userId && primary.userId !== secondary.userId) {
      throw new AppError("Two different registered accounts cannot be merged by the CRM.", "IDENTITY_TWO_ACCOUNTS", 409);
    }
    await tx.update(customerIdentityLinks).set({ status: approve ? "APPROVED" : "REJECTED", reviewedBy: actor.id, reviewedAt: new Date(), decisionNote: cleanNote }).where(eq(customerIdentityLinks.id, id));
    if (approve) {
      // Merge directory records only after a named staff member reviews the evidence. Unverified
      // guest orders are not reassigned to an account here; verified conversion handles that path.
      await tx.update(customerContacts).set({
        status: "MERGED",
        mergedIntoId: primary.id,
        updatedAt: new Date(),
      }).where(eq(customerContacts.id, secondary.id));
      await tx.update(customerContacts).set({
        name: primary.name || secondary.name,
        email: primary.email ?? secondary.email,
        phone: primary.phone ?? secondary.phone,
        whatsappPhone: primary.whatsappPhone ?? secondary.whatsappPhone,
        tags: sql`(select array(select distinct unnest(${customerContacts.tags} || ${secondary.tags})))`,
        lastSeenAt: primary.lastSeenAt > secondary.lastSeenAt ? primary.lastSeenAt : secondary.lastSeenAt,
        updatedAt: new Date(),
      }).where(eq(customerContacts.id, primary.id));
      await tx.update(customerTimelineEvents).set({ contactId: primary.id }).where(eq(customerTimelineEvents.contactId, secondary.id));
      await recordCustomerActivity({ contactId: primary.id, userId: primary.userId, type: "IDENTITY", title: "Duplicate contact merged after review", description: cleanNote, entityType: "customer_identity_link", entityId: id, actorId: actor.id, metadata: { mergedContactId: secondary.id } }, tx);
    }
    await audit({ actorId: actor.id, action: approve ? "crm.identity_merged" : "crm.identity_rejected", entityType: "customer_identity_link", entityId: id, metadata: { primaryContactId: link.primaryContactId, secondaryContactId: link.secondaryContactId, note: cleanNote } }, tx);
    return { approved: approve };
  });
}

export function parseCustomerCsv(text: string): Record<string, string>[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) return [];
  const parseLine = (line: string) => {
    const out: string[] = [];
    let current = "";
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (ch === '"' && line[i + 1] === '"') { current += '"'; i++; }
      else if (ch === '"') quoted = !quoted;
      else if (ch === "," && !quoted) { out.push(current.trim()); current = ""; }
      else current += ch;
    }
    out.push(current.trim());
    return out;
  };
  const headers = parseLine(lines[0]!).map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, "_"));
  return lines.slice(1).map((line) => Object.fromEntries(parseLine(line).map((value, index) => [headers[index] ?? `column_${index}`, value])));
}

export async function importCustomerContacts(fileName: string, csv: string, actor: SessionUser) {
  if (!hasPermission(actor, "customers.manage") && !hasPermission(actor, "customers.create")) throw new ForbiddenError();
  const rows = parseCustomerCsv(csv).slice(0, 5000);
  if (!rows.length) throw new AppError("The CSV has no data rows.", "IMPORT_EMPTY", 400);
  const [batch] = await db.insert(customerImportBatches).values({ fileName: fileName.slice(0, 240) || "customers.csv", totalRows: rows.length, createdBy: actor.id }).returning();
  let created = 0;
  let skipped = 0;
  let errors = 0;
  for (const [index, payload] of rows.entries()) {
    const name = String(payload.name ?? payload.full_name ?? "").trim();
    const email = cleanEmail(String(payload.email ?? ""));
    const phone = cleanPhone(String(payload.phone ?? payload.mobile ?? ""));
    if (name.length < 2 || (!email && !phone)) {
      await db.insert(customerImportRows).values({ batchId: batch!.id, rowNumber: index + 2, payload, status: "ERROR", error: name.length < 2 ? "Name is required." : "A valid email or phone is required." });
      errors++;
      continue;
    }
    const [existing] = await db.select({ id: customerContacts.id }).from(customerContacts).where(or(email ? sql`lower(${customerContacts.email}) = ${email}` : undefined, phone ? eq(customerContacts.phone, phone) : undefined)).limit(1);
    if (existing) {
      await db.insert(customerImportRows).values({ batchId: batch!.id, rowNumber: index + 2, payload, status: "SKIPPED", error: "Matching email or phone already exists.", contactId: existing.id });
      skipped++;
      continue;
    }
    const tags = String(payload.tags ?? "").split(/[|;]/).map((tag) => tag.trim()).filter(Boolean).slice(0, 20);
    const marketing = ["1", "true", "yes", "subscribed"].includes(String(payload.marketing_opt_in ?? payload.marketing ?? "").toLowerCase());
    const [contact] = await db.insert(customerContacts).values({ name, email, phone, whatsappPhone: cleanPhone(String(payload.whatsapp ?? "")) ?? phone, source: "IMPORT", tags, marketingOptIn: marketing, whatsappOptIn: marketing && !!phone, notes: String(payload.notes ?? "").slice(0, 2000) || null }).returning();
    await db.insert(customerImportRows).values({ batchId: batch!.id, rowNumber: index + 2, payload, status: "CREATED", contactId: contact!.id });
    await recordCustomerActivity({ contactId: contact!.id, type: "IMPORT", title: "Imported from customer CSV", actorId: actor.id, metadata: { batchId: batch!.id, row: index + 2 } });
    created++;
  }
  await db.update(customerImportBatches).set({ status: errors === rows.length ? "FAILED" : "COMPLETED", createdRows: created, skippedRows: skipped, errorRows: errors, completedAt: new Date() }).where(eq(customerImportBatches.id, batch!.id));
  await audit({ actorId: actor.id, action: "crm.contacts_imported", entityType: "customer_import_batch", entityId: batch!.id, metadata: { rows: rows.length, created, skipped, errors } });
  return { batchId: batch!.id, total: rows.length, created, skipped, errors };
}

export async function listCustomerImportBatches(limit = 30) {
  return db.select().from(customerImportBatches).orderBy(desc(customerImportBatches.createdAt)).limit(limit);
}

export async function exportCustomerContactsCsv(actor: SessionUser): Promise<string> {
  if (!hasPermission(actor, "customers.view") && !hasPermission(actor, "customers.export")) throw new ForbiddenError();
  const rows = await db.select().from(customerContacts).where(eq(customerContacts.status, "ACTIVE")).orderBy(asc(customerContacts.name)).limit(20_000);
  const columns = ["name", "email", "phone", "whatsappPhone", "source", "tags", "marketingOptIn", "whatsappOptIn", "createdAt"] as const;
  const escape = (value: unknown) => {
    const text = String(value ?? "");
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [columns.join(","), ...rows.map((row) => columns.map((column) => escape(column === "tags" ? row.tags.join(";") : column === "createdAt" ? row.createdAt.toISOString() : row[column])).join(","))].join("\n");
}

/** Links only guest orders whose email belongs to an already verified account email. */
export async function linkVerifiedGuestOrders(userId: string, actorId: string | null = null): Promise<{ linked: number; contactId: string | null }> {
  return db.transaction(async (tx) => {
    const [user] = await tx.select({ id: users.id, email: users.email, emailVerifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, userId)).for("update").limit(1);
    if (!user) throw new NotFoundError("Account not found.", "USER_NOT_FOUND");
    if (!user.emailVerifiedAt) return { linked: 0, contactId: null };
    const contactId = await ensureRegisteredContactTx(tx, userId);
    const updated = await tx.update(orders).set({ userId, updatedAt: new Date() }).where(and(isNull(orders.userId), sql`lower(${orders.email}) = ${user.email.toLowerCase()}`)).returning({ id: orders.id });
    if (updated.length) await recordCustomerActivity({ contactId, userId, type: "IDENTITY", title: "Guest order history linked", description: `${updated.length} order(s) matched the verified account email.`, entityType: "user", entityId: userId, actorId, metadata: { orderIds: updated.map((row) => row.id), verifiedEmail: user.email } }, tx);
    await audit({ actorId, action: "crm.guest_orders_linked", entityType: "user", entityId: userId, metadata: { linked: updated.length, verifiedEmail: user.email } }, tx);
    return { linked: updated.length, contactId };
  });
}
