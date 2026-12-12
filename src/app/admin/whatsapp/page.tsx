import type { Metadata } from "next";
import Link from "next/link";
import {
  retryWhatsAppQueueAction,
  saveWhatsAppAccountAction,
  saveWhatsAppConsentAction,
  saveWhatsAppSettingsAction,
  syncWhatsAppTemplatesAction,
  testWhatsAppAction,
} from "@/actions/whatsapp-admin";
import { AdminHeader, Section, Stat } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { permissionGranted } from "@/lib/auth/permissions";
import { getSetting } from "@/services/settings";
import {
  getWhatsAppMetrics,
  getWhatsAppWebhookStatus,
  listWhatsAppAccounts,
  listWhatsAppConsents,
  listWhatsAppConversations,
  listWhatsAppDeliveryLogs,
  listWhatsAppTemplates,
} from "@/services/whatsapp/service";

export const metadata: Metadata = { title: "WhatsApp commerce" };

export default async function WhatsAppAdmin() {
  const user = await requireStaffPage("whatsapp.view");
  const [accounts, metrics, conversations, templates, logs, consents, settings, webhook] = await Promise.all([
    listWhatsAppAccounts(),
    getWhatsAppMetrics(),
    listWhatsAppConversations({ limit: 50 }),
    listWhatsAppTemplates(),
    listWhatsAppDeliveryLogs({ limit: 20 }),
    listWhatsAppConsents(50),
    getSetting("whatsappCommerce"),
    Promise.resolve(getWhatsAppWebhookStatus()),
  ]);
  const has = (permission: string) => permissionGranted(user.permissions, permission);
  const canConfigure = has("configuration.manage");
  const canSync = has("whatsapp.configure") || has("configuration.manage");
  const canManage = has("whatsapp.manage") || has("configuration.manage");

  return (
    <>
      <AdminHeader
        title="WhatsApp commerce"
        description="Cloud API messaging for orders, support, carts and opt-in campaigns. Secrets are encrypted at rest and never displayed. Marketing always requires consent; STOP opts out immediately."
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Conversations" value={metrics.conversations} hint="All time" />
        <Stat label="Open conversations" value={metrics.open} hint={`${metrics.queued} queued`} />
        <Stat label="Delivery" value={`${metrics.delivered} sent`} hint={`${metrics.failed} failed · ${metrics.queued} queued`} tone={metrics.failed ? "warn" : "gold"} />
        <Stat label="Delivery rate" value={metrics.sent ? `${Math.round((metrics.delivered / metrics.sent) * 100)}%` : "—"} hint={`${metrics.delivered} of ${metrics.sent}`} />
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-3">
        <Section title="Connection" className="xl:col-span-2">
          <div className="p-5 space-y-3">
            <p className="text-sm">
              Webhook: <code className="text-xs">{`${process.env.NEXT_PUBLIC_APP_URL ?? "https://your-domain"}/api/webhooks/whatsapp`}</code>
              <span className={`badge ml-2 ${(webhook.verifyTokenConfigured || accounts.length) ? "badge-green" : "badge-amber"}`}>{(webhook.verifyTokenConfigured || accounts.length) ? "Configured" : "Needs credentials"}</span>
            </p>
            <p className="text-xs text-faint">Verify token env: WHATSAPP_VERIFY_TOKEN · App secret signature: {webhook.appSecretConfigured ? "required" : "required — configure an app secret"}</p>
            {accounts.map((a) => (
              <div key={a.id} className="rounded-xl border border-line p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-medium">{a.name} <span className="badge badge-green ml-1">{a.status}</span></p>
                    <p className="text-xs text-faint">{a.displayPhone} · phone ID {a.phoneNumberId} · {a.apiVersion}</p>
                    {!a.hasAccessToken ? <p className="mt-1 text-xs text-warning">No access token stored; environment token may be used.</p> : null}
                  </div>
                  {canConfigure || canSync ? (
                    <div className="flex gap-2">
                      {canConfigure ? <JsonForm action={testWhatsAppAction}><input type="hidden" name="accountId" value={a.id} /><Submit className="btn-sm btn-outline">Test</Submit></JsonForm> : null}
                      {canSync ? <JsonForm action={syncWhatsAppTemplatesAction}><input type="hidden" name="accountId" value={a.id} /><Submit className="btn-sm">Sync templates</Submit></JsonForm> : null}
                    </div>
                  ) : null}
                </div>
                <p className="mt-2 text-xs text-muted">Auto-reply {a.settings?.autoReply !== false ? "on" : "off"} · AI assistant {a.settings?.aiAssistant ? "on (restricted by customer permissions)" : "off"} · {a.settings?.businessHours || "Always on"}</p>
              </div>
            ))}
            {!accounts.length ? <p className="text-sm text-muted">No WhatsApp account configured. Add one below or set the environment variables.</p> : null}
            {has("whatsapp.manage") ? (
              <JsonForm action={retryWhatsAppQueueAction}><Submit className="btn-sm btn-outline">Retry queued messages</Submit></JsonForm>
            ) : null}
          </div>
        </Section>

        <Section title="Commerce settings">
          {canConfigure ? (
            <JsonForm action={saveWhatsAppSettingsAction} className="grid gap-2 p-5">
              {([
                ["enabled", "WhatsApp commerce enabled"],
                ["autoReplyEnabled", "Auto-reply to inbound messages"],
                ["aiAssistantEnabled", "AI assistant (requires customer identity resolution)"],
                ["abandonedCartEnabled", "Abandoned-cart recovery"],
                ["marketingRequiresOptIn", "Marketing requires explicit opt-in"],
              ] as const).map(([name, label]) => (
                <label key={name} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name={name} defaultChecked={Boolean((settings as unknown as Record<string, boolean>)[name])} className="check" /> {label}
                </label>
              ))}
              <div><label className="label">Service-window hours</label><input name="serviceWindowHours" type="number" defaultValue={settings.serviceWindowHours} className="input" /></div>
              <div><label className="label">Max retries</label><input name="maxRetries" type="number" defaultValue={settings.maxRetries} className="input" /></div>
              <div><label className="label">Welcome message</label><input name="welcomeMessage" defaultValue={settings.welcomeMessage} className="input" /></div>
              <div><label className="label">Away message</label><input name="awayMessage" defaultValue={settings.awayMessage} className="input" /></div>
              <Submit className="btn-sm">Save settings</Submit>
            </JsonForm>
          ) : <p className="p-5 text-sm text-muted">Read-only access.</p>}
        </Section>
      </div>

      <Section title="Inbox" className="mt-6">
        <div className="divide-y divide-line">
          {conversations.map((c) => (
            <Link key={c.id} href={`/admin/whatsapp/${c.id}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 hover:bg-card/40">
              <div>
                <p className="text-sm font-medium">{c.contactName || c.phone} {c.unreadCount ? <span className="badge badge-green ml-1">{c.unreadCount} unread</span> : null}</p>
                <p className="text-xs text-faint">{c.phone} · {c.lastMessage ? c.lastMessage.slice(0, 80) : "No message preview"}</p>
              </div>
              <div className="text-right">
                <span className="badge">{c.status}</span>
                <p className="mt-1 text-xs text-faint">{c.lastMessageAt ? new Date(c.lastMessageAt).toLocaleString("en-NG") : "No messages"}</p>
              </div>
            </Link>
          ))}
          {!conversations.length ? <p className="p-5 text-sm text-muted">No conversations yet. Inbound WhatsApp messages appear here.</p> : null}
        </div>
      </Section>

      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <Section title="Approved templates">
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table"><thead><tr><th>Name</th><th>Category</th><th>Language</th><th>Status</th></tr></thead>
              <tbody>{templates.map((t) => <tr key={t.id}><td>{t.name}</td><td>{t.category}</td><td>{t.language}</td><td><span className={`badge ${t.status === "APPROVED" ? "badge-green" : "badge-amber"}`}>{t.status}</span></td></tr>)}</tbody>
            </table>
            {!templates.length ? <p className="p-5 text-sm text-muted">Sync to load Meta-approved templates. Free-form marketing is never sent.</p> : null}
          </div>
        </Section>
        <Section title="Delivery logs">
          <div className="divide-y divide-line">
            {logs.map((l) => (
              <div key={l.id} className="px-5 py-3 text-sm">
                <div className="flex justify-between gap-2"><span>{l.phone}</span><span className={`badge ${l.status === "FAILED" ? "badge-red" : l.status === "READ" ? "badge-green" : ""}`}>{l.status}</span></div>
                <p className="text-xs text-faint">{l.type} · {l.templateName ?? "session message"} · attempts {l.attempts}{l.error ? ` · ${l.error}` : ""}</p>
              </div>
            ))}
            {!logs.length ? <p className="p-5 text-sm text-muted">No delivery activity yet.</p> : null}
          </div>
        </Section>
      </div>

      <Section title="Consent & opt-outs" className="mt-6">
        {canManage ? (
          <JsonForm action={saveWhatsAppConsentAction} className="grid gap-2 border-b border-line p-5 sm:grid-cols-4">
            <div><label className="label">Phone</label><input name="phone" className="input" required /></div>
            <div><label className="label">Action</label><select name="action" className="input"><option value="opt_out">Opt out of all</option><option value="opt_in">Re-enable service</option><option value="marketing_opt_in">Grant marketing consent</option></select></div>
            <div className="flex items-end"><Submit className="btn-sm">Update consent</Submit></div>
          </JsonForm>
        ) : null}
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table"><thead><tr><th>Phone</th><th>Service</th><th>Marketing</th><th>Source</th><th>Updated</th></tr></thead>
            <tbody>{consents.map((c) => <tr key={c.id}><td>{c.phone}</td><td>{c.status === "OPTED_OUT" ? "Opted out" : "Allowed"}</td><td>{c.marketingOptIn ? "Opted in" : "No consent"}</td><td className="text-muted">{c.source ?? "—"}</td><td className="text-muted">{c.updatedAt ? new Date(c.updatedAt).toLocaleDateString("en-NG") : "—"}</td></tr>)}</tbody>
          </table>
          {!consents.length ? <p className="p-5 text-sm text-muted">No consent records yet.</p> : null}
        </div>
      </Section>

      {canConfigure ? (
        <Section title="Connect WhatsApp account" className="mt-6">
          <JsonForm action={saveWhatsAppAccountAction} className="grid gap-3 p-5 sm:grid-cols-2">
            <div><label className="label">Account name</label><input name="name" defaultValue="AVALON" className="input" required /></div>
            <div><label className="label">Phone number ID</label><input name="phoneNumberId" className="input" required /></div>
            <div><label className="label">WhatsApp Business Account ID</label><input name="wabaId" className="input" required /></div>
            <div><label className="label">Display phone</label><input name="displayPhone" placeholder="+234 800 000 0000" className="input" required /></div>
            <div><label className="label">Graph API version</label><input name="apiVersion" defaultValue="v23.0" className="input" /></div>
            <div><label className="label">Webhook verify token</label><input name="webhookVerifyToken" className="input" required /></div>
            <div><label className="label">Access token (encrypted)</label><input name="accessToken" type="password" autoComplete="new-password" className="input" /></div>
            <div><label className="label">App secret (encrypted)</label><input name="appSecret" type="password" autoComplete="new-password" className="input" /></div>
            <div className="sm:col-span-2"><label className="label">Welcome message</label><input name="welcomeMessage" defaultValue={settings.welcomeMessage} className="input" /></div>
            <div><label className="label">Business hours</label><input name="businessHours" defaultValue="Mon–Sat 8:00–18:00 WAT" className="input" /></div>
            <div className="flex flex-wrap items-end gap-4">
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="autoReply" className="check" /> Auto-reply</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="aiAssistant" className="check" /> AI assistant</label>
            </div>
            <div className="sm:col-span-2"><Submit className="btn-sm">Save account</Submit></div>
          </JsonForm>
        </Section>
      ) : null}
      <p className="mt-4 text-xs text-faint">Order value is estimated from linked orders. Metadata and delivery attempts are retained for support.</p>
    </>
  );
}
