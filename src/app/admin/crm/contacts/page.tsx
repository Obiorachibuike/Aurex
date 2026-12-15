import type { Metadata } from "next";
import Link from "next/link";
import { desc, inArray } from "drizzle-orm";
import { createContactAction, detectIdentitiesAction, reviewIdentityAction, syncDirectoryAction } from "@/actions/crm-directory";
import { AdminHeader, SearchForm, Section } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { Pagination } from "@/components/ui/bits";
import { requireStaffPage } from "@/lib/auth/session";
import { permissionGranted } from "@/lib/auth/permissions";
import { formatDate, formatMoney } from "@/lib/utils";
import { db } from "@/db";
import { customerContacts, customerIdentityLinks } from "@/db/schema";
import { listCustomerContacts } from "@/services/crm-directory";

export const metadata: Metadata = { title: "Customer directory" };

const SOURCES = ["REGISTERED", "GUEST_ORDER", "WHATSAPP", "IMPORT", "MANUAL"] as const;

export default async function CustomerDirectory({ searchParams }: { searchParams: Promise<{ q?: string; source?: string; page?: string }> }) {
  const user = await requireStaffPage("customers.view");
  const sp = await searchParams;
  const result = await listCustomerContacts({ q: sp.q, source: sp.source, page: Number(sp.page) || 1, pageSize: 30 });
  const pending = await db.select().from(customerIdentityLinks).where(inArray(customerIdentityLinks.status, ["PENDING"])).orderBy(desc(customerIdentityLinks.createdAt)).limit(50);
  const contactIds = [...new Set(pending.flatMap((link) => [link.primaryContactId, link.secondaryContactId]))];
  const contacts = contactIds.length ? await db.select().from(customerContacts).where(inArray(customerContacts.id, contactIds)) : [];
  const contactMap = new Map(contacts.map((contact) => [contact.id, contact]));
  const canManage = permissionGranted(user.permissions, "customers.manage");
  const canCreate = canManage || permissionGranted(user.permissions, "customers.create");
  const href = (patch: Record<string, string | undefined>) => {
    const query = new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(sp.source ? { source: sp.source } : {}), ...patch });
    return `/admin/crm/contacts?${query}`;
  };

  return (
    <>
      <AdminHeader
        title="Customer directory"
        description="Unified view of registered accounts, guest orders, WhatsApp contacts and imports. Matching email or phone values creates a review candidate — it never merges identities automatically."
        actions={<div className="flex flex-wrap gap-2">
          <Link className="btn btn-sm btn-ghost" href="/admin/crm/imports">Imports</Link>
          <Link className="btn btn-sm btn-ghost" href="/api/admin/crm/contacts/export">Export CSV</Link>
          {canManage ? <JsonForm action={syncDirectoryAction}><Submit className="btn-sm">Sync sources</Submit></JsonForm> : null}
        </div>}
      />

      <div className="mb-5 flex flex-wrap items-end gap-2">
        {(["", ...SOURCES] as const).map((source) => (
          <Link key={source || "all"} className={`btn btn-sm ${sp.source === source || (!sp.source && !source) ? "btn-gold" : "btn-outline"}`} href={href({ source: source || undefined, page: "1" })}>{source ? source.replace("_", " ") : "All sources"}</Link>
        ))}
      </div>
      <SearchForm action="/admin/crm/contacts" q={sp.q} placeholder="Name, email or phone">{sp.source ? <input type="hidden" name="source" value={sp.source} /> : null}</SearchForm>

      <Section title={`Contacts (${result.total})`} className="mb-6">
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>Contact</th><th>Source</th><th>Channels</th><th>Tags</th><th className="text-right">Orders</th><th className="text-right">Lifetime value</th><th>Last seen</th><th><span className="sr-only">Open</span></th></tr></thead>
            <tbody>
              {result.rows.map((contact) => (
                <tr key={contact.id}>
                  <td><Link className="font-medium hover:text-gold-bright" href={`/admin/crm/contacts/${contact.id}`}>{contact.name}</Link>{contact.userId ? <span className="badge badge-green ml-2">Account</span> : null}<div className="text-xs text-faint">{contact.email ?? "No email"}</div></td>
                  <td className="text-muted">{contact.source.replace("_", " ")}</td>
                  <td className="text-muted"><div>{contact.phone ?? "—"}</div>{contact.whatsappPhone ? <div className="text-xs text-faint">WhatsApp {contact.whatsappPhone}</div> : null}</td>
                  <td className="text-xs text-muted">{contact.tags.slice(0, 4).join(", ") || "—"}</td>
                  <td className="text-right tabular-nums">{contact.orders}</td>
                  <td className="text-right tabular-nums">{formatMoney(contact.lifetimeValue)}</td>
                  <td className="text-muted whitespace-nowrap">{formatDate(contact.lastSeenAt)}</td>
                  <td><Link className="link text-xs" href={`/admin/crm/contacts/${contact.id}`}>Timeline</Link></td>
                </tr>
              ))}
              {!result.rows.length ? <tr><td colSpan={8} className="py-10 text-center text-muted">No contacts match this filter. Use “Sync sources” to import existing accounts, guest orders and WhatsApp conversations.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Section>
      <Pagination page={result.page} pageCount={result.pageCount} hrefFor={(page) => href({ page: String(page) })} />

      {canCreate ? (
        <Section title="Add a contact" className="mt-6">
          <JsonForm action={createContactAction} className="grid gap-3 p-5 sm:grid-cols-2" resetOnSuccess>
            <div><label className="label" htmlFor="contact-name">Full name *</label><input id="contact-name" name="name" className="input" required minLength={2} /></div>
            <div><label className="label" htmlFor="contact-email">Email</label><input id="contact-email" name="email" type="email" className="input" /></div>
            <div><label className="label" htmlFor="contact-phone">Phone</label><input id="contact-phone" name="phone" className="input" placeholder="0803 000 0000" /></div>
            <div><label className="label" htmlFor="contact-whatsapp">WhatsApp number</label><input id="contact-whatsapp" name="whatsappPhone" className="input" /></div>
            <div className="sm:col-span-2"><label className="label" htmlFor="contact-tags">Tags (comma separated)</label><input id="contact-tags" name="tags" className="input" placeholder="VIP, repair technician" /></div>
            <div className="sm:col-span-2"><label className="label" htmlFor="contact-notes">Internal notes</label><textarea id="contact-notes" name="notes" rows={3} className="input" /></div>
            <label className="flex items-center gap-2 text-sm"><input name="marketingOptIn" type="checkbox" className="check" /> Email marketing consent</label>
            <label className="flex items-center gap-2 text-sm"><input name="whatsappOptIn" type="checkbox" className="check" /> WhatsApp marketing consent</label>
            <div className="sm:col-span-2"><Submit className="btn-sm">Create contact</Submit></div>
          </JsonForm>
        </Section>
      ) : null}

      <Section title={`Identity review queue (${pending.length})`} className="mt-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-4">
          <p className="max-w-3xl text-sm text-muted">Candidates are generated from exact email or phone matches. A staff reviewer must compare the evidence and record a decision. Two distinct registered accounts are never merged.</p>
          {canManage ? <JsonForm action={detectIdentitiesAction}><Submit className="btn-sm btn-outline">Find duplicates</Submit></JsonForm> : null}
        </div>
        <div className="divide-y divide-line">
          {pending.map((link) => {
            const primary = contactMap.get(link.primaryContactId);
            const secondary = contactMap.get(link.secondaryContactId);
            return (
              <div key={link.id} className="p-4 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-medium">{primary?.name ?? "Unknown"} ↔ {secondary?.name ?? "Unknown"}</p>
                    <p className="text-xs text-faint">{link.reason} · confidence {(link.confidenceBps / 100).toFixed(0)}%</p>
                    <p className="mt-1 text-xs text-muted">{primary?.email ?? primary?.phone ?? "—"} · {secondary?.email ?? secondary?.phone ?? "—"}</p>
                  </div>
                  {canManage ? (
                    <JsonForm action={reviewIdentityAction} className="grid min-w-[min(100%,22rem)] gap-2">
                      <input type="hidden" name="identityId" value={link.id} />
                      <input name="note" className="input" placeholder="Review note (required)" required minLength={3} />
                      <div className="flex gap-2">
                        <button name="decision" value="reject" className="btn btn-sm btn-outline" type="submit">Reject</button>
                        <button name="decision" value="approve" className="btn btn-sm" type="submit">Merge after review</button>
                      </div>
                    </JsonForm>
                  ) : null}
                </div>
              </div>
            );
          })}
          {!pending.length ? <p className="p-5 text-sm text-muted">No identity candidates waiting for review.</p> : null}
        </div>
      </Section>
    </>
  );
}
