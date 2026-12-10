import type { Metadata } from "next";
import Link from "next/link";
import {
  createDocumentAction,
  financialCorrectionAction,
  issueDocumentAction,
  shareDocumentAction,
  voidDocumentAction,
} from "@/actions/document-admin";
import { AdminHeader, Section, Stat } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { permissionGranted } from "@/lib/auth/permissions";
import { formatMoney } from "@/lib/utils";
import { DOCUMENT_TYPES, listDocuments } from "@/services/documents";
import { listCustomers } from "@/services/admin";
import { db } from "@/db";
import { documents } from "@/db/schema";
import { count, sql } from "drizzle-orm";

export const metadata: Metadata = { title: "Documents" };

export default async function DocumentsAdmin({ searchParams }: { searchParams: Promise<{ q?: string; type?: string }> }) {
  const user = await requireStaffPage("documents.view");
  const sp = await searchParams;
  const [docs, customers, stats] = await Promise.all([
    listDocuments({ q: sp.q, type: sp.type, limit: 150 }),
    listCustomers({}),
    db.select({ total: count(), issued: sql<number>`count(*) filter (where ${documents.status} = 'ISSUED')::int`, draft: sql<number>`count(*) filter (where ${documents.status} = 'DRAFT')::int`, voided: sql<number>`count(*) filter (where ${documents.status} = 'VOID')::int` }).from(documents),
  ]);
  const s = stats[0] ?? { total: 0, issued: 0, draft: 0, voided: 0 };
  const has = (permission: string) => permissionGranted(user.permissions, permission);
  const canCreate = has("documents.create") || has("documents.manage") || has("settings.manage") || has("finance.manage") || has("orders.manage") || has("procurement.manage");
  const canApprove = has("documents.approve") || has("documents.manage") || has("settings.manage") || has("finance.manage") || has("payments.manage");
  const canShare = has("documents.export") || has("documents.manage") || has("settings.manage") || has("finance.view") || has("orders.view") || has("procurement.manage");

  return (
    <>
      <AdminHeader
        title="Enterprise documents"
        description="Numbered financial documents use immutable snapshots and SHA-256 integrity hashes. Invoices, receipts, credit notes, purchase orders, delivery notes, warranties and agreements stay linked to the transactions that created them."
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Documents" value={s.total} />
        <Stat label="Issued" value={s.issued} tone="gold" />
        <Stat label="Draft" value={s.draft} />
        <Stat label="Voided" value={s.voided} tone={s.voided ? "warn" : undefined} />
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-3">
        {canCreate ? (
          <Section title="Create document" className="xl:col-span-2">
            <JsonForm action={createDocumentAction} className="grid gap-3 p-5 sm:grid-cols-2">
              <div><label className="label">Type</label><select name="type" className="input" defaultValue="INVOICE">{DOCUMENT_TYPES.map((t) => <option key={t} value={t}>{t.replace(/_/g, " ")}</option>)}</select></div>
              <div><label className="label">Title</label><input name="title" className="input" required placeholder="Invoice INV-0001" /></div>
              <div><label className="label">Customer</label><select name="customerId" className="input"><option value="">None</option>{customers.rows.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.email})</option>)}</select></div>
              <div><label className="label">Currency</label><select name="currency" className="input" defaultValue="NGN"><option>NGN</option><option>USD</option><option>GBP</option><option>EUR</option><option>GHS</option><option>KES</option><option>ZAR</option></select></div>
              <div><label className="label">Locale</label><input name="locale" defaultValue="en-NG" className="input" /></div>
              <div><label className="label">Category</label><input name="category" className="input" /></div>
              <div className="sm:col-span-2"><label className="label">Lines (one per row: Description | amount)</label><textarea name="lines" rows={4} className="input font-mono text-xs" placeholder={"Consulting | 25000\nDelivery | 5000"} /></div>
              <div className="sm:col-span-2"><label className="label">Notes</label><textarea name="notes" rows={2} className="input" /></div>
              <div className="sm:col-span-2 flex flex-wrap gap-4">
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="issue" className="check" /> Issue immediately</label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="editable" className="check" /> Allow agreement revisions</label>
              </div>
              <div className="sm:col-span-2"><Submit className="btn-sm">Create document</Submit></div>
            </JsonForm>
          </Section>
        ) : null}

        <Section title="Document rules">
          <div className="space-y-3 p-5 text-sm text-muted">
            <p>Issued financial documents are immutable. Corrections are made with credit or debit notes that reference the original document.</p>
            <p>Share links use signed tokens that expire after 7 days. Download routes authorize access before streaming the PDF.</p>
            <p>When agreement revisions are enabled, changes create a new version instead of overwriting history.</p>
          </div>
        </Section>
      </div>

      <Section title="Document register" className="mt-6">
        <form className="flex flex-wrap gap-2 border-b border-line p-4">
          <input name="q" defaultValue={sp.q} className="input max-w-xs" placeholder="Search number, title…" />
          <select name="type" defaultValue={sp.type ?? ""} className="input max-w-44"><option value="">All types</option>{DOCUMENT_TYPES.map((t) => <option key={t} value={t}>{t.replace(/_/g, " ")}</option>)}</select>
          <button className="btn btn-outline">Filter</button>
        </form>
        <div className="divide-y divide-line">
          {docs.map((d) => (
            <div key={d.id} className="grid gap-3 px-5 py-4 lg:grid-cols-[1fr_auto]">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{d.number}</span>
                  <span className="badge">{d.type.replace(/_/g, " ")}</span>
                  <span className={`badge ${d.status === "ISSUED" ? "badge-green" : d.status === "VOID" ? "badge-red" : ""}`}>{d.status}</span>
                  <span className="text-xs text-faint">v{d.currentVersion}</span>
                </div>
                <p className="mt-1 text-sm">{d.title}</p>
                <p className="text-xs text-faint">{d.currency} {d.amount != null ? formatMoney(d.amount, d.currency).replace(/^[^\d-]+/, "") : "—"} · {d.createdAt ? new Date(d.createdAt).toLocaleDateString("en-NG") : ""}</p>
                <div className="mt-2 flex flex-wrap gap-3 text-xs">
                  <a className="link" href={`/api/documents/${d.id}?format=pdf`}>PDF</a>
                  <a className="link" href={`/api/documents/${d.id}?format=html`} target="_blank" rel="noreferrer">HTML</a>
                </div>
              </div>
              <div className="flex flex-wrap items-start gap-2">
                {d.status === "DRAFT" && canApprove ? <JsonForm action={issueDocumentAction}><input type="hidden" name="documentId" value={d.id} /><Submit className="btn-sm">Issue</Submit></JsonForm> : null}
                {d.status !== "VOID" && canApprove ? (
                  <JsonForm action={voidDocumentAction}><input type="hidden" name="documentId" value={d.id} /><input type="hidden" name="reason" value="Voided from document register" /><Submit className="btn-sm btn-outline">Void</Submit></JsonForm>
                ) : null}
                {canShare ? (
                  <JsonForm action={shareDocumentAction}><input type="hidden" name="documentId" value={d.id} /><input type="hidden" name="channel" value="EMAIL" /><input name="recipient" type="email" className="input h-8 w-44 text-xs" placeholder="recipient@email.com" required /><Submit className="btn-sm btn-outline">Email link</Submit></JsonForm>
                ) : null}
                {canCreate && d.status !== "VOID" ? (
                  <JsonForm action={financialCorrectionAction}><input type="hidden" name="documentId" value={d.id} /><select name="type" className="input h-8 w-28 text-xs"><option value="CREDIT_NOTE">Credit</option><option value="DEBIT_NOTE">Debit</option></select><input name="amount" type="number" min="0.01" step="0.01" className="input h-8 w-28 text-xs" placeholder="Amount" required /><Submit className="btn-sm btn-outline">Note</Submit></JsonForm>
                ) : null}
              </div>
            </div>
          ))}
          {!docs.length ? <p className="p-6 text-center text-sm text-muted">No documents found.</p> : null}
        </div>
      </Section>
      <p className="mt-4 text-xs text-faint">Need a signed agreement? <Link className="link" href="/admin/documents">Create an AGREEMENT</Link> with revisions enabled; each change generates a new version.</p>
    </>
  );
}
