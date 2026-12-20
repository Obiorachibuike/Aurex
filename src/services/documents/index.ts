import { and, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import {
  documentActivities,
  documents,
  documentVersions,
  orderItems,
  orders,
  users,
} from "@/db/schema";
import { env } from "@/lib/env";
import { AppError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { hmacHex, safeEqual, sha256 } from "@/lib/crypto";
import { createHash, randomUUID } from "node:crypto";

const sha256Bytes = (value: Buffer) => createHash("sha256").update(value).digest("hex");
import { formatLocalizedMoney } from "@/services/currency";
import { getUserContext, hasPermission, type SessionUser } from "@/services/auth";
import { audit } from "@/services/audit";
import { getSetting } from "@/services/settings";
import { createPdf, htmlEscape, type PdfTextLine } from "./pdf";

export const DOCUMENT_TYPES = ["INVOICE", "PURCHASE_ORDER", "RECEIPT", "CREDIT_NOTE", "DEBIT_NOTE", "DELIVERY_NOTE", "REFUND", "SUPPLIER_INVOICE", "TRANSFER", "WARRANTY", "AGREEMENT", "UPLOAD"] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];
const PREFIX: Record<DocumentType, string> = {
  INVOICE: "AVL", PURCHASE_ORDER: "PO", RECEIPT: "RCT", CREDIT_NOTE: "CN", DEBIT_NOTE: "DN", DELIVERY_NOTE: "DN",
  REFUND: "RFN", SUPPLIER_INVOICE: "SINV", TRANSFER: "TRF", WARRANTY: "WAR", AGREEMENT: "AGR", UPLOAD: "DOC",
};

export type DocumentLine = { description: string; quantity?: number; unitAmount?: number; amount?: number; detail?: string };
export type DocumentSnapshot = {
  title: string;
  number?: string;
  issuedAt?: string;
  dueAt?: string | null;
  currency: string;
  locale?: string;
  seller?: { name: string; legalName?: string; address?: string; email?: string; phone?: string; logoUrl?: string };
  customer?: { name?: string; email?: string; phone?: string; address?: string };
  supplier?: { name?: string; email?: string; phone?: string; address?: string };
  lines: DocumentLine[];
  subtotal?: number;
  discount?: number;
  shipping?: number;
  tax?: number;
  total?: number;
  notes?: string | null;
  references?: Record<string, string>;
};

export const documentCreateSchema = z.object({
  type: z.enum(DOCUMENT_TYPES),
  title: z.string().trim().min(2).max(200),
  category: z.string().trim().max(80).optional(),
  entityType: z.string().trim().max(60).optional(),
  entityId: z.string().trim().max(100).optional(),
  customerId: z.string().uuid().optional(),
  supplierId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  currency: z.string().trim().length(3).default("NGN"),
  amount: z.number().int().nonnegative().optional(),
  locale: z.string().trim().max(10).default("en-NG"),
  dueAt: z.string().datetime().optional(),
  validUntil: z.string().datetime().optional(),
  notes: z.string().trim().max(2000).optional(),
  issue: z.boolean().default(true),
  immutable: z.boolean().default(true),
  /** Supplementary invoices are extra issue documents (own AVL number) after an order changes. */
  supplementary: z.boolean().default(false),
  snapshot: z.record(z.string(), z.unknown()).optional(),
});

export const documentUploadSchema = z.object({
  title: z.string().trim().min(2).max(200),
  type: z.enum(DOCUMENT_TYPES).default("UPLOAD"),
  category: z.string().trim().max(80).optional(),
  entityType: z.string().trim().max(60).optional(),
  entityId: z.string().trim().max(100).optional(),
  customerId: z.string().uuid().optional(),
  supplierId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  notes: z.string().trim().max(2000).optional(),
});

function can(actor: SessionUser | null, action: "view" | "create" | "manage" | "approve" | "export"): boolean {
  if (!actor || !actor.isStaff) return false;
  if (hasPermission(actor, "admin.access") && (hasPermission(actor, `documents.${action}`) || hasPermission(actor, "documents.manage") || hasPermission(actor, "settings.manage"))) return true;
  // Compatibility with existing role grants; server-side checks still apply.
  if (action === "view" || action === "export") return hasPermission(actor, "finance.view") || hasPermission(actor, "orders.view") || hasPermission(actor, "procurement.manage");
  if (action === "create") return hasPermission(actor, "finance.manage") || hasPermission(actor, "orders.manage") || hasPermission(actor, "procurement.manage");
  if (action === "approve") return hasPermission(actor, "finance.manage") || hasPermission(actor, "payments.manage");
  return false;
}

export function assertDocumentAccess(actor: SessionUser | null, action: "view" | "create" | "manage" | "approve" | "export" = "view"): asserts actor is SessionUser {
  if (!actor) throw new ForbiddenError("Please sign in to access documents.");
  if (!can(actor, action)) throw new ForbiddenError("Your role does not include document access.", "DOCUMENT_FORBIDDEN");
}

async function nextDocumentNumber(tx: DbOrTx, type: DocumentType): Promise<string> {
  const prefix = PREFIX[type];
  const year = new Date().getUTCFullYear();
  const result = await tx.execute(sql`
    insert into document_sequences (type, prefix, year, next_number)
    values (${type}, ${prefix}, ${year}, 2)
    on conflict (type) do update set
      next_number = case when ${type} = 'INVOICE' or document_sequences.year = ${year} then document_sequences.next_number + 1 else 2 end,
      year = ${year},
      prefix = ${prefix},
      updated_at = now()
    returning next_number - 1 as sequence
  `);
  const rows = (result as unknown as { rows?: { sequence: number }[] }).rows ?? (result as unknown as { sequence: number }[]);
  const sequence = Number(rows?.[0]?.sequence ?? 1);
  return type === "INVOICE" ? `${prefix}-${String(sequence).padStart(6, "0")}` : `${prefix}-${year}-${String(sequence).padStart(6, "0")}`;
}

export function renderDocumentHtml(snapshot: DocumentSnapshot, number: string): string {
  const money = (amount: number) => formatLocalizedMoney(amount, snapshot.currency, snapshot.locale);
  const lines = snapshot.lines
    .map((line) => `<tr><td>${htmlEscape(line.description)}${line.detail ? `<small>${htmlEscape(line.detail)}</small>` : ""}</td><td>${line.quantity ?? ""}</td><td>${line.unitAmount != null ? money(line.unitAmount) : ""}</td><td>${line.amount != null ? money(line.amount) : ""}</td></tr>`)
    .join("");
  const party = snapshot.customer ?? snapshot.supplier;
  return `<!doctype html><html lang="${htmlEscape(snapshot.locale ?? "en")}"><head><meta charset="utf-8"><title>${htmlEscape(snapshot.title)} ${htmlEscape(number)}</title>
<style>body{font-family:Arial,sans-serif;color:#191919;max-width:820px;margin:32px auto;padding:0 20px;position:relative}body:before{content:'AVALON';position:fixed;z-index:-1;left:50%;top:48%;transform:translate(-50%,-50%) rotate(-28deg);font-size:88px;font-weight:700;letter-spacing:.16em;color:rgba(196,154,36,.075);pointer-events:none}@media print{body{max-width:none;margin:0}.print-control{display:none}@page{size:A4;margin:18mm}}header{display:flex;justify-content:space-between;border-bottom:3px solid #c8922a;padding-bottom:18px}h1{margin:0;color:#8a5d09}h2{font-size:16px}.muted{color:#666;font-size:12px}table{width:100%;border-collapse:collapse;margin-top:24px}th,td{text-align:left;padding:10px;border-bottom:1px solid #ddd;vertical-align:top}td:nth-child(n+2),th:nth-child(n+2){text-align:right}td small{display:block;color:#666}.totals{margin-left:auto;width:300px}.totals div{display:flex;justify-content:space-between;padding:5px 0}.grand{font-weight:bold;border-top:2px solid #191919;font-size:18px}footer{margin-top:36px;color:#666;font-size:12px}</style></head>
<body><button class="print-control" onclick="window.print()" style="float:right;margin-bottom:16px;padding:10px 16px;border:1px solid #D4AF37;background:#fff;cursor:pointer">Print invoice</button><header><div>${snapshot.seller?.logoUrl ? `<img src="${htmlEscape(snapshot.seller.logoUrl)}" alt="AVALON" style="max-width:180px;max-height:58px;object-fit:contain"/>` : "<h1>AVALON</h1>"}<div>${htmlEscape(snapshot.seller?.legalName ?? snapshot.seller?.name ?? "AVALON")}</div><div class="muted">${htmlEscape(snapshot.seller?.address ?? "")}</div></div><div><h2>${htmlEscape(snapshot.title)}</h2><div><strong>${htmlEscape(number)}</strong></div><div>${htmlEscape(snapshot.issuedAt ? new Date(snapshot.issuedAt).toLocaleDateString(snapshot.locale) : new Date().toLocaleDateString(snapshot.locale))}</div>${snapshot.dueAt ? `<div>Due: ${htmlEscape(new Date(snapshot.dueAt).toLocaleDateString(snapshot.locale))}</div>` : ""}</div></header>
${party ? `<section><h2>${snapshot.customer ? "Bill to" : "Supplier"}</h2><div>${htmlEscape(party.name ?? "")}</div><div>${htmlEscape(party.address ?? "")}</div><div>${htmlEscape(party.email ?? "")} ${htmlEscape(party.phone ?? "")}</div></section>` : ""}
<table><thead><tr><th>Description</th><th>Qty</th><th>Unit</th><th>Amount</th></tr></thead><tbody>${lines}</tbody></table>
<div class="totals">${snapshot.subtotal != null ? `<div><span>Subtotal</span><span>${money(snapshot.subtotal)}</span></div>` : ""}${snapshot.discount ? `<div><span>Discount</span><span>-${money(snapshot.discount)}</span></div>` : ""}${snapshot.shipping != null ? `<div><span>Delivery</span><span>${money(snapshot.shipping)}</span></div>` : ""}${snapshot.tax != null ? `<div><span>Tax</span><span>${money(snapshot.tax)}</span></div>` : ""}${snapshot.total != null ? `<div class="grand"><span>Total</span><span>${money(snapshot.total)}</span></div>` : ""}</div>
${snapshot.notes ? `<p>${htmlEscape(snapshot.notes)}</p>` : ""}<footer>Generated by AVALON. This document reflects the stored snapshot at issuance and is not recalculated when rates or catalogue prices change.</footer></body></html>`;
}

function pdfLines(snapshot: DocumentSnapshot, number: string): PdfTextLine[] {
  const money = (amount: number) => formatLocalizedMoney(amount, snapshot.currency, "en");
  const lines: PdfTextLine[] = [
    { text: "AVALON", size: 20, bold: true, gap: 8 },
    { text: `${snapshot.title} ${number}`, size: 14, bold: true },
    { text: `Issued: ${snapshot.issuedAt ?? new Date().toISOString()}` },
  ];
  const party = snapshot.customer ?? snapshot.supplier;
  if (party) lines.push({ text: `${snapshot.customer ? "Bill to" : "Supplier"}: ${party.name ?? ""}`, gap: 8 });
  for (const line of snapshot.lines) {
    lines.push({ text: `${line.description}${line.quantity != null ? ` x${line.quantity}` : ""} — ${money(line.amount ?? 0)}`, gap: 3 });
    if (line.detail) lines.push({ text: `  ${line.detail}`, size: 8, gap: 2 });
  }
  if (snapshot.subtotal != null) lines.push({ text: `Subtotal: ${money(snapshot.subtotal)}`, gap: 2 });
  if (snapshot.discount) lines.push({ text: `Discount: -${money(snapshot.discount)}`, gap: 2 });
  if (snapshot.shipping != null) lines.push({ text: `Delivery: ${money(snapshot.shipping)}`, gap: 2 });
  if (snapshot.tax != null) lines.push({ text: `Tax: ${money(snapshot.tax)}`, gap: 2 });
  if (snapshot.total != null) lines.push({ text: `Total: ${money(snapshot.total)}`, size: 13, bold: true, gap: 8 });
  if (snapshot.notes) lines.push({ text: `Notes: ${snapshot.notes}`, size: 9 });
  return lines;
}

function snapshotFromInput(raw: z.infer<typeof documentCreateSchema>): DocumentSnapshot {
  const supplied = (raw.snapshot ?? {}) as Partial<DocumentSnapshot>;
  return {
    title: supplied.title ?? raw.title,
    currency: raw.currency.toUpperCase(),
    locale: raw.locale,
    lines: supplied.lines ?? [],
    customer: supplied.customer,
    supplier: supplied.supplier,
    seller: supplied.seller,
    subtotal: supplied.subtotal,
    discount: supplied.discount,
    shipping: supplied.shipping,
    tax: supplied.tax,
    total: supplied.total ?? raw.amount,
    notes: supplied.notes ?? raw.notes,
    dueAt: supplied.dueAt ?? raw.dueAt,
    references: supplied.references,
  };
}

export async function createDocument(raw: unknown, actorId: string | null) {
  // Server actions already gate on documents.create; enforce it here too so internal
  // callers cannot create financial records for an unauthorised staff member.
  const actor = actorId ? await getUserContext(actorId) : null;
  assertDocumentAccess(actor, "create");
  const v = documentCreateSchema.parse(raw);
  const snapshot = snapshotFromInput(v);
  const number = await db.transaction(async (tx) => {
    const number = v.issue ? await nextDocumentNumber(tx, v.type) : `DRAFT-${randomUUID()}`;
    const issuedAt = v.issue ? new Date() : null;
    snapshot.number = v.issue ? number : "DRAFT / PREVIEW";
    snapshot.issuedAt = issuedAt?.toISOString();
    const html = renderDocumentHtml(snapshot, v.issue ? number : "DRAFT / PREVIEW");
    const text = [snapshot.title, number, ...snapshot.lines.map((l) => `${l.description}: ${l.amount ?? 0}`)].join("\n");
    const [doc] = await tx
      .insert(documents)
      .values({
        number,
        type: v.type,
        status: v.issue ? "ISSUED" : "DRAFT",
        title: v.title,
        category: v.category || null,
        entityType: v.entityType || null,
        entityId: v.entityId || null,
        customerId: v.customerId ?? null,
        supplierId: v.supplierId ?? null,
        branchId: v.branchId ?? null,
        currency: v.currency.toUpperCase(),
        amount: v.amount ?? snapshot.total ?? null,
        locale: v.locale,
        immutable: v.immutable,
        supplementary: v.supplementary,
        currentVersion: 1,
        issuedAt,
        issuedBy: v.issue ? actorId : null,
        dueAt: v.dueAt ? new Date(v.dueAt) : null,
        validUntil: v.validUntil ? new Date(v.validUntil) : null,
        notes: v.notes || null,
        createdBy: actorId,
      })
      .returning();
    await tx.insert(documentVersions).values({
      documentId: doc!.id,
      version: 1,
      fileName: `${number}.html`,
      mimeType: "text/html",
      contentSha256: sha256(html),
      renderedHtml: html,
      renderedText: text,
      snapshot: snapshot as unknown as Record<string, unknown>,
      createdBy: actorId,
    });
    await tx.insert(documentActivities).values({ documentId: doc!.id, action: v.issue ? "ISSUED" : "CREATED", actorId, metadata: { number, type: v.type } });
    return doc!;
  });
  await audit({ actorId, action: "document.created", entityType: "document", entityId: number.id, metadata: { number: number.number, type: number.type } });
  return number;
}

export async function createOrderDocument(orderId: string, type: Extract<DocumentType, "INVOICE" | "RECEIPT" | "DELIVERY_NOTE" | "CREDIT_NOTE" | "DEBIT_NOTE" | "REFUND" | "WARRANTY">, actorId: string | null, options: { issue?: boolean; reason?: string; supplementary?: boolean } = {}) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order) throw new NotFoundError("Order not found.", "ORDER_NOT_FOUND");
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
  const store = await getSetting("store");
  const snapshot: DocumentSnapshot = {
    title: type === "INVOICE" ? (options.supplementary ? "Supplementary tax invoice" : "Tax invoice") : type === "RECEIPT" ? "Payment receipt" : type === "DELIVERY_NOTE" ? "Delivery note" : type === "CREDIT_NOTE" ? "Credit note" : type === "DEBIT_NOTE" ? "Debit note" : type === "REFUND" ? "Refund note" : "Warranty certificate",
    currency: order.currency,
    locale: order.locale,
    seller: { name: store.name, legalName: store.legalName, address: store.address, email: store.supportEmail, phone: store.supportPhone, logoUrl: store.logoUrl || undefined },
    customer: { name: order.customerName, email: order.email, phone: order.phone, address: [order.shippingAddress.line1, order.shippingAddress.line2, order.shippingAddress.city, order.shippingAddress.state, order.shippingAddress.country].filter(Boolean).join(", ") },
    lines: items.map((item) => ({ description: `${item.productName} — ${item.variantName}`, detail: `SKU ${item.sku}${item.warrantyMonths ? ` · ${item.warrantyMonths} month warranty` : ""}`, quantity: item.quantity, unitAmount: item.unitPrice, amount: item.lineTotal })),
    subtotal: order.subtotal,
    discount: order.discountTotal,
    shipping: order.shippingTotal,
    tax: order.taxTotal,
    total: order.total,
    notes: options.reason ?? order.notes,
    references: { orderNumber: order.number, orderId: order.id, baseCurrency: order.baseCurrency, exchangeRatePpm: String(order.exchangeRatePpm) },
  };
  return createDocument({
    type,
    title: `${snapshot.title} ${order.number}`,
    entityType: "order",
    entityId: order.id,
    customerId: order.userId ?? undefined,
    branchId: order.branchId ?? undefined,
    currency: order.currency,
    amount: order.total,
    locale: order.locale,
    notes: options.reason ?? order.notes ?? undefined,
    issue: options.issue ?? true,
    immutable: true,
    supplementary: options.supplementary ?? false,
    snapshot: snapshot as unknown as Record<string, unknown>,
  }, actorId);
}

/** The canonical (non-supplementary) invoice for an order, if one has been issued. */
export async function getCanonicalInvoice(orderId: string) {
  const [doc] = await db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.entityType, "order"),
        eq(documents.entityId, orderId),
        eq(documents.type, "INVOICE"),
        eq(documents.supplementary, false),
        // Previews (DRAFT) are never the canonical invoice.
        eq(documents.status, "ISSUED"),
      ),
    )
    .orderBy(desc(documents.issuedAt))
    .limit(1);
  return doc ?? null;
}

export async function listDocuments(filter: { type?: string; status?: string; q?: string; customerId?: string; entityType?: string; entityId?: string; limit?: number } = {}) {
  const conditions: SQL[] = [];
  if (filter.type) conditions.push(eq(documents.type, filter.type as DocumentType));
  if (filter.status) conditions.push(eq(documents.status, filter.status as "DRAFT" | "ISSUED" | "VOID" | "SUPERSEDED"));
  if (filter.customerId) conditions.push(eq(documents.customerId, filter.customerId));
  if (filter.entityType) conditions.push(eq(documents.entityType, filter.entityType));
  if (filter.entityId) conditions.push(eq(documents.entityId, filter.entityId));
  if (filter.q?.trim()) {
    const like = `%${filter.q.trim().replace(/[%_]/g, "")}%`;
    conditions.push(or(ilike(documents.number, like), ilike(documents.title, like), ilike(documents.category, like))!);
  }
  return db.select().from(documents).where(and(...conditions)).orderBy(desc(documents.createdAt)).limit(Math.min(filter.limit ?? 100, 500));
}

export async function getDocument(id: string, actor: SessionUser | null) {
  assertDocumentAccess(actor, "view");
  const [doc] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  if (!doc) throw new NotFoundError("Document not found.", "DOCUMENT_NOT_FOUND");
  const [versions, activities] = await Promise.all([
    db.select({ id: documentVersions.id, version: documentVersions.version, fileName: documentVersions.fileName, mimeType: documentVersions.mimeType, contentSha256: documentVersions.contentSha256, createdAt: documentVersions.createdAt }).from(documentVersions).where(eq(documentVersions.documentId, id)).orderBy(desc(documentVersions.version)),
    db.select().from(documentActivities).where(eq(documentActivities.documentId, id)).orderBy(desc(documentActivities.createdAt)).limit(100),
  ]);
  return { document: doc, versions, activities };
}

export async function issueDocument(id: string, actor: SessionUser | null) {
  assertDocumentAccess(actor, "approve");
  const updated = await db.transaction(async (tx) => {
    const [doc] = await tx.select().from(documents).where(eq(documents.id, id)).for("update").limit(1);
    if (!doc) throw new NotFoundError("Document not found.", "DOCUMENT_NOT_FOUND");
    if (doc.status !== "DRAFT") throw new AppError("Only draft documents can be issued.", "DOCUMENT_NOT_DRAFT", 409);
    const number = doc.type === "INVOICE" ? await nextDocumentNumber(tx, "INVOICE") : doc.number.startsWith("DRAFT-") ? await nextDocumentNumber(tx, doc.type) : doc.number;
    const issuedAt = new Date();
    const [version] = await tx.select().from(documentVersions).where(eq(documentVersions.documentId, id)).orderBy(desc(documentVersions.version)).limit(1);
    const snapshot = (version?.snapshot ?? {}) as unknown as DocumentSnapshot;
    snapshot.number = number;
    snapshot.issuedAt = issuedAt.toISOString();
    const html = renderDocumentHtml(snapshot, number);
    const text = [snapshot.title, number, ...snapshot.lines.map((line) => `${line.description}: ${line.amount ?? 0}`)].join("\\n");
    if (version) await tx.update(documentVersions).set({ fileName: `${number}.html`, renderedHtml: html, renderedText: text, snapshot: snapshot as unknown as Record<string, unknown>, contentSha256: sha256(html) }).where(eq(documentVersions.id, version.id));
    const [row] = await tx.update(documents).set({ number, status: "ISSUED", issuedAt, issuedBy: actor!.id, immutable: true }).where(eq(documents.id, id)).returning();
    await tx.insert(documentActivities).values({ documentId: id, action: "ISSUED", actorId: actor!.id, metadata: { number } });
    return row!;
  });
  await audit({ actorId: actor!.id, action: "document.issued", entityType: "document", entityId: id, metadata: { number: updated.number } });
  return updated;
}

export async function voidDocument(id: string, reason: string, actor: SessionUser | null) {
  assertDocumentAccess(actor, "approve");
  if (reason.trim().length < 5) throw new AppError("Enter a reason for voiding this document.", "DOCUMENT_REASON_REQUIRED", 400);
  const [doc] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  if (!doc) throw new NotFoundError("Document not found.", "DOCUMENT_NOT_FOUND");
  if (doc.status === "VOID") return doc;
  const [updated] = await db.update(documents).set({ status: "VOID", notes: `${doc.notes ? `${doc.notes}\n` : ""}Void reason: ${reason.trim()}` }).where(eq(documents.id, id)).returning();
  await db.insert(documentActivities).values({ documentId: id, action: "VOIDED", actorId: actor!.id, metadata: { reason: reason.trim() } });
  await audit({ actorId: actor!.id, action: "document.voided", entityType: "document", entityId: id, metadata: { number: doc.number, reason: reason.trim() } });
  return updated!;
}

/** Only non-financial documents can be revised in place. Financial corrections use notes. */
export async function reviseDocument(id: string, raw: { notes?: string; snapshot: DocumentSnapshot; changeNote: string }, actor: SessionUser | null) {
  assertDocumentAccess(actor, "create");
  const [doc] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  if (!doc) throw new NotFoundError("Document not found.", "DOCUMENT_NOT_FOUND");
  if (doc.immutable && doc.status === "ISSUED") {
    throw new AppError("Issued financial documents are immutable. Create a credit/debit note or a new document instead.", "DOCUMENT_IMMUTABLE", 409);
  }
  if (!raw.changeNote?.trim()) throw new AppError("Describe what changed in this version.", "DOCUMENT_CHANGE_NOTE_REQUIRED", 400);
  const version = doc.currentVersion + 1;
  const html = renderDocumentHtml(raw.snapshot, doc.number);
  const text = [raw.snapshot.title, ...raw.snapshot.lines.map((l) => `${l.description}: ${l.amount ?? 0}`)].join("\n");
  await db.transaction(async (tx) => {
    await tx.insert(documentVersions).values({ documentId: id, version, fileName: `${doc.number}-v${version}.html`, mimeType: "text/html", contentSha256: sha256(html), renderedHtml: html, renderedText: text, snapshot: raw.snapshot as unknown as Record<string, unknown>, changeNote: raw.changeNote.trim(), createdBy: actor!.id });
    await tx.update(documents).set({ currentVersion: version, notes: raw.notes ?? doc.notes }).where(eq(documents.id, id));
    await tx.insert(documentActivities).values({ documentId: id, action: "REVISED", actorId: actor!.id, metadata: { version, changeNote: raw.changeNote.trim() } });
  });
  return getDocument(id, actor);
}

export async function createFinancialCorrection(input: { originalDocumentId: string; type: "CREDIT_NOTE" | "DEBIT_NOTE"; amount: number; reason: string }, actor: SessionUser | null) {
  assertDocumentAccess(actor, "create");
  const [original] = await db.select().from(documents).where(eq(documents.id, input.originalDocumentId)).limit(1);
  if (!original) throw new NotFoundError("Document not found.", "DOCUMENT_NOT_FOUND");
  if (!["INVOICE", "RECEIPT", "SUPPLIER_INVOICE"].includes(original.type)) throw new AppError("Only financial documents can receive a credit or debit note.", "DOCUMENT_CORRECTION_INVALID", 409);
  if (!Number.isInteger(input.amount) || input.amount <= 0) throw new AppError("Enter a valid correction amount in minor units.", "DOCUMENT_AMOUNT_INVALID", 400);
  return createDocument({
    type: input.type,
    title: `${input.type === "CREDIT_NOTE" ? "Credit" : "Debit"} note for ${original.number}`,
    entityType: "document",
    entityId: original.id,
    customerId: original.customerId ?? undefined,
    supplierId: original.supplierId ?? undefined,
    branchId: original.branchId ?? undefined,
    currency: original.currency,
    amount: input.amount,
    locale: original.locale,
    notes: input.reason,
    issue: true,
    immutable: true,
    snapshot: {
      title: input.type === "CREDIT_NOTE" ? "Credit note" : "Debit note",
      currency: original.currency,
      locale: original.locale,
      lines: [{ description: `${input.type === "CREDIT_NOTE" ? "Credit" : "Debit"} against ${original.number}`, amount: input.amount }],
      total: input.amount,
      notes: input.reason,
      references: { originalDocumentId: original.id, originalNumber: original.number, reason: input.reason },
    },
  }, actor!.id);
}

export async function uploadDocument(raw: unknown, file: { name: string; type: string; bytes: Buffer }, actor: SessionUser | null) {
  assertDocumentAccess(actor, "create");
  const v = documentUploadSchema.parse(raw);
  const allowed = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp", "text/plain", "text/csv", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]);
  if (!allowed.has(file.type)) throw new AppError("This file type is not allowed.", "DOCUMENT_FILE_TYPE", 400);
  if (!file.bytes.length || file.bytes.length > 10 * 1024 * 1024) throw new AppError("Documents must be between 1 byte and 10 MB.", "DOCUMENT_FILE_SIZE", 400);
  const doc = await createDocument({ ...v, issue: false, immutable: false, snapshot: { title: v.title, currency: "NGN", lines: [], notes: v.notes } }, actor!.id);
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 160) || `${doc.number}.bin`;
  await db.insert(documentVersions).values({ documentId: doc.id, version: 1, fileName: safeName, mimeType: file.type, content: file.bytes, contentSha256: sha256Bytes(file.bytes), snapshot: { uploaded: true, originalName: file.name }, createdBy: actor!.id }).onConflictDoUpdate({
    target: [documentVersions.documentId, documentVersions.version],
    set: { fileName: safeName, mimeType: file.type, content: file.bytes, contentSha256: sha256Bytes(file.bytes) },
  });
  await db.insert(documentActivities).values({ documentId: doc.id, action: "UPLOADED", actorId: actor!.id, metadata: { fileName: safeName, mimeType: file.type, size: file.bytes.length } });
  return doc;
}

export type DocumentDownload = { fileName: string; mimeType: string; bytes: Buffer; documentId: string };

/** Only fetch managed Cloudinary assets; transform to bounded JPEG for safe direct PDF embedding. */
async function invoiceLogoJpeg(snapshot: DocumentSnapshot): Promise<Buffer | undefined> {
  const raw = snapshot.seller?.logoUrl;
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.hostname !== "res.cloudinary.com" || !url.pathname.includes("/image/upload/")) return undefined;
    url.pathname = url.pathname.replace("/image/upload/", "/image/upload/f_jpg,w_640,c_limit/");
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000), redirect: "error" });
    if (!response.ok || !response.headers.get("content-type")?.toLowerCase().startsWith("image/jpeg")) return undefined;
    const declared = Number(response.headers.get("content-length") || 0);
    if (declared > 2_000_000) return undefined;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 2_000_000 || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
    return bytes;
  } catch {
    // The textual mark remains available if image transformation/storage is temporarily unavailable.
    return undefined;
  }
}

export async function downloadDocument(id: string, actor: SessionUser | null): Promise<DocumentDownload> {
  assertDocumentAccess(actor, "export");
  const [doc] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  if (!doc) throw new NotFoundError("Document not found.", "DOCUMENT_NOT_FOUND");
  const [version] = await db.select().from(documentVersions).where(and(eq(documentVersions.documentId, id), eq(documentVersions.version, doc.currentVersion))).limit(1);
  if (!version) throw new NotFoundError("Document version not found.", "DOCUMENT_VERSION_NOT_FOUND");
  await db.insert(documentActivities).values({ documentId: id, action: "DOWNLOADED", actorId: actor!.id, metadata: { version: version.version, format: version.content ? version.mimeType : "application/pdf" } });
  if (version.content) return { fileName: version.fileName, mimeType: version.mimeType, bytes: Buffer.from(version.content), documentId: id };
  const snapshot = version.snapshot as unknown as DocumentSnapshot;
  const logoJpeg = await invoiceLogoJpeg(snapshot);
  const pdf = createPdf(pdfLines(snapshot, doc.number), { title: doc.title, logoJpeg });
  return { fileName: `${doc.number}${doc.currentVersion > 1 ? `-v${doc.currentVersion}` : ""}.pdf`, mimeType: "application/pdf", bytes: pdf, documentId: id };
}

/** Public share-token download path; the caller must verify the signed token first. */
export async function downloadSharedDocument(id: string): Promise<DocumentDownload> {
  const [doc] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  if (!doc) throw new NotFoundError("Document not found.", "DOCUMENT_NOT_FOUND");
  const [version] = await db.select().from(documentVersions).where(and(eq(documentVersions.documentId, id), eq(documentVersions.version, doc.currentVersion))).limit(1);
  if (!version) throw new NotFoundError("Document version not found.", "DOCUMENT_VERSION_NOT_FOUND");
  await db.insert(documentActivities).values({ documentId: id, action: "DOWNLOADED", actorId: null, metadata: { version: version.version, format: version.content ? version.mimeType : "application/pdf", via: "share-token" } });
  if (version.content) return { fileName: version.fileName, mimeType: version.mimeType, bytes: Buffer.from(version.content), documentId: id };
  const snapshot = version.snapshot as unknown as DocumentSnapshot;
  const logoJpeg = await invoiceLogoJpeg(snapshot);
  const pdf = createPdf(pdfLines(snapshot, doc.number), { title: doc.title, logoJpeg });
  return { fileName: `${doc.number}${doc.currentVersion > 1 ? `-v${doc.currentVersion}` : ""}.pdf`, mimeType: "application/pdf", bytes: pdf, documentId: id };
}

export function documentShareToken(documentId: string, expiresInSeconds = 7 * 86400): string {
  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
  const payload = `${documentId}.${exp}`;
  const sig = hmacHex("sha256", env.authSecret, `document-share:${payload}`);
  return `${exp}.${sig}`;
}

export function verifyDocumentShareToken(documentId: string, token: string | null): boolean {
  if (!token) return false;
  const [expRaw, sig] = token.split(".");
  const exp = Number(expRaw);
  if (!Number.isInteger(exp) || exp < Math.floor(Date.now() / 1000) || !sig) return false;
  const expected = hmacHex("sha256", env.authSecret, `document-share:${documentId}.${exp}`);
  return safeEqual(sig, expected);
}

export async function shareDocument(id: string, channel: "EMAIL" | "WHATSAPP", recipient: string, actor: SessionUser | null) {
  assertDocumentAccess(actor, "export");
  const [doc] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  if (!doc) throw new NotFoundError("Document not found.", "DOCUMENT_NOT_FOUND");
  const token = documentShareToken(id);
  const url = `${env.appUrl}/api/documents/${id}/download?share=${encodeURIComponent(token)}`;
  if (channel === "WHATSAPP") {
    const { phoneForStorage, sendConversationMessage, listWhatsAppConversations } = await import("@/services/whatsapp/service");
    const phone = phoneForStorage(recipient);
    const conversation = (await listWhatsAppConversations({ limit: 300 })).find((c) => c.phone === phone);
    if (!conversation) throw new AppError("Start or select a WhatsApp conversation with this customer before sharing.", "WHATSAPP_CONVERSATION_NOT_FOUND", 409);
    await sendConversationMessage({ conversationId: conversation.id, kind: "SERVICE", body: `${doc.title} ${doc.number}: ${url}`, payload: { documentId: doc.id, share: true } });
  } else {
    const { queueNotification } = await import("@/services/notifications");
    await queueNotification({ template: "crm_message", recipient, userId: doc.customerId, payload: { name: "Customer", subject: `${doc.title} ${doc.number}`, message: `A secure ${doc.type.toLowerCase().replaceAll("_", " ")} is available from AVALON. This link expires in 7 days.`, url, ctaLabel: "Open secure document" }, dedupeKey: `document-share:${doc.id}:${Date.now()}` });
  }
  await db.insert(documentActivities).values({ documentId: id, action: "SHARED", actorId: actor!.id, metadata: { channel, recipient, expiresAt: new Date(Date.now() + 7 * 86400_000).toISOString() } });
  return { shared: true, channel, expiresInDays: 7 };
}

export { PREFIX as DOCUMENT_PREFIX, sql, users, and };
