import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { replyWhatsAppAction, updateWhatsAppConversationAction } from "@/actions/whatsapp-admin";
import { AdminHeader, Section } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { WhatsAppCustomerLink, WhatsAppOrderBuilder } from "@/components/admin/whatsapp-commerce";
import { requireStaffPage } from "@/lib/auth/session";
import { permissionGranted } from "@/lib/auth/permissions";
import { listShipping } from "@/services/admin-catalog";
import { getWhatsAppCustomer } from "@/services/whatsapp/commerce";
import { getWhatsAppConversation, listWhatsAppTemplates } from "@/services/whatsapp/service";

export const metadata: Metadata = { title: "WhatsApp conversation" };

export default async function ConversationPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireStaffPage("whatsapp.view");
  const { id } = await params;
  const [conversation, templates, shippingZones] = await Promise.all([
    getWhatsAppConversation(id),
    listWhatsAppTemplates(),
    listShipping(),
  ]);
  if (!conversation?.conversation) notFound();
  const detail = conversation.conversation;
  const canReply = permissionGranted(user.permissions, "whatsapp.create");
  const canLinkCustomer = ["whatsapp.edit", "whatsapp.create", "customers.edit", "customers.manage"].some((permission) => permissionGranted(user.permissions, permission));
  const canCreateOrder = ["whatsapp.create", "orders.create", "orders.manage"].some((permission) => permissionGranted(user.permissions, permission));
  const messages = conversation.messages;
  const linkedCustomer = detail.customerId ? await getWhatsAppCustomer(detail.customerId, user) : null;
  const shippingMethods = shippingZones.flatMap((zone) =>
    zone.methods
      .filter((method) => method.isActive)
      .map((method) => ({ id: method.id, name: method.name, zone: zone.name, fulfilmentType: method.fulfilmentType })),
  );

  return (
    <>
      <AdminHeader
        title={detail.contactName || detail.phone}
        description={`${detail.phone} · 24h service window: ${detail.serviceWindowExpiresAt && new Date(detail.serviceWindowExpiresAt) > new Date() ? "open" : "closed"}`}
        actions={<Link className="btn btn-ghost" href="/admin/whatsapp">Back to inbox</Link>}
      />
      <div className="grid gap-6 xl:grid-cols-3">
        <Section title="Conversation" className="xl:col-span-2">
          <div className="max-h-[560px] space-y-3 overflow-y-auto p-5">
            {messages.length ? messages.map((m) => (
              <div key={m.id} className={`max-w-[85%] rounded-xl border border-line p-3 text-sm ${m.direction === "OUTBOUND" ? "ml-auto bg-gold/10" : "bg-card/50"}`}>
                <p className="whitespace-pre-wrap">{m.body || `[${m.type.toLowerCase()}]`}</p>
                <p className="mt-1 text-[11px] text-faint">{m.direction === "INBOUND" ? "Customer" : "AVALON"} · {new Date(m.createdAt).toLocaleString("en-NG")} · {m.status}</p>
              </div>
            )) : <p className="text-sm text-muted">No messages yet.</p>}
          </div>
          {canReply ? (
            <JsonForm action={replyWhatsAppAction} className="grid gap-2 border-t border-line p-5">
              <input type="hidden" name="conversationId" value={detail.id} />
              <label className="label" htmlFor="reply">Reply</label>
              <textarea id="reply" name="body" rows={3} className="input" placeholder="Type a service reply within 24 hours of the customer's last message…" />
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-48 flex-1">
                  <label className="label" htmlFor="templateName">Or approved template</label>
                  <select id="templateName" name="templateName" className="input">
                    <option value="">None</option>
                    {templates.filter((t) => t.status === "APPROVED").map((t) => <option key={t.id} value={t.name}>{t.name} ({t.language})</option>)}
                  </select>
                </div>
                <Submit className="btn-sm">Send reply</Submit>
              </div>
              <p className="text-xs text-faint">Outside the 24-hour service window only approved templates are allowed.</p>
            </JsonForm>
          ) : null}
        </Section>
        <div className="space-y-6">
          <Section title="Customer account">
            <div className="p-5">
              <WhatsAppCustomerLink conversationId={detail.id} customer={linkedCustomer} canLink={canLinkCustomer} />
            </div>
          </Section>
          <Section title="Manage">
          <JsonForm action={updateWhatsAppConversationAction} className="grid gap-3 p-5">
            <input type="hidden" name="conversationId" value={detail.id} />
            <div><label className="label">Status</label><select name="status" className="input" defaultValue={detail.status}><option value="OPEN">Open</option><option value="PENDING">Pending</option><option value="RESOLVED">Resolved</option><option value="ARCHIVED">Archived</option></select></div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="aiEnabled" defaultChecked={detail.aiEnabled} className="check" /> AI assistant enabled</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="markRead" className="check" /> Mark as read</label>
            <Submit className="btn-sm">Save</Submit>
          </JsonForm>
          </Section>
        </div>
      </div>

      {canCreateOrder ? (
        <Section title="Create WhatsApp order" className="mt-6">
          <WhatsAppOrderBuilder
            key={linkedCustomer?.id ?? "guest"}
            conversationId={detail.id}
            contactName={detail.contactName ?? linkedCustomer?.name ?? "WhatsApp customer"}
            phone={detail.phone}
            customer={linkedCustomer}
            shippingMethods={shippingMethods}
          />
        </Section>
      ) : null}
    </>
  );
}
