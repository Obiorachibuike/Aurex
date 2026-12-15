import type { Metadata } from "next";
import Link from "next/link";
import {
  retryWhatsAppQueueAction,
  saveWhatsAppAccountAction,
  saveWhatsAppConsentAction,
  saveWhatsAppTemplateAction,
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
        description="Meta Cloud API or self-hosted OpenWA messaging for orders, support, carts and opt-in campaigns. Secrets are encrypted at rest and never displayed. Marketing always requires consent; STOP opts out immediately."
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
            <p className="text-xs text-faint">Meta verify token env: WHATSAPP_VERIFY_TOKEN · App secret signature: {webhook.appSecretConfigured ? "required" : "required — configure an app secret"}. OpenWA posts signed events to this same URL using X-OpenWA-Signature.</p>
            {accounts.map((a) => (
              <div key={a.id} className="rounded-xl border border-line p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-medium">{a.name} <span className="badge ml-1">{a.provider === "OPENWA" ? "OpenWA" : "Meta Cloud"}</span> <span className="badge badge-green ml-1">{a.status}</span></p>
                    <p className="text-xs text-faint">{a.provider === "OPENWA" ? `${a.baseUrl ?? "No base URL"} · session ${a.sessionId ?? "missing"}` : `${a.displayPhone} · phone ID ${a.phoneNumberId} · ${a.apiVersion}`}</p>
                    {a.provider === "META" && !a.hasAccessToken ? <p className="mt-1 text-xs text-warning">No access token stored; environment token may be used.</p> : null}
                    {a.provider === "OPENWA" && !a.hasApiKey ? <p className="mt-1 text-xs text-warning">No OpenWA API key stored. Add one to send messages.</p> : null}
                    {a.provider === "OPENWA" && !a.hasWebhookSecret ? <p className="mt-1 text-xs text-warning">No webhook secret stored. Inbound OpenWA events are rejected until one is configured.</p> : null}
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
        {accounts.some((a) => a.provider === "OPENWA") ? (
          <Section title="Create OpenWA template">
            <p className="px-4 pt-3 text-xs text-muted">OpenWA templates are approved locally for business-initiated sends. Meta templates must be synced from Meta Business Manager.</p>
            <JsonForm action={saveWhatsAppTemplateAction} className="grid gap-3 p-4" resetOnSuccess>
              <div><label className="label">OpenWA account</label><select name="accountId" className="input" required>{accounts.filter((a) => a.provider === "OPENWA").map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></div>
              <div><label className="label">Template name</label><input name="name" required pattern="[a-z0-9_]+" placeholder="order_update" className="input" /></div>
              <div className="grid gap-3 sm:grid-cols-2"><div><label className="label">Language</label><input name="language" defaultValue="en" className="input" /></div><div><label className="label">Category</label><select name="category" className="input"><option value="UTILITY">Utility</option><option value="MARKETING">Marketing</option><option value="AUTHENTICATION">Authentication</option></select></div></div>
              <div><label className="label">Body</label><textarea name="body" rows={3} required className="input" placeholder="Hello {{1}}, your order {{2}} is ready." /></div>
              <Submit className="btn-sm">Approve template</Submit>
            </JsonForm>
          </Section>
        ) : null}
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
            <div><label className="label">Provider</label><select name="provider" className="input" defaultValue="META"><option value="META">Meta Cloud API</option><option value="OPENWA">OpenWA self-hosted gateway</option></select></div>
            <p className="sm:col-span-2 rounded-lg border border-line p-3 text-xs text-muted">Choose Meta for Graph Cloud API credentials, or OpenWA for a self-hosted gateway. Only fields for the selected provider are required; secrets are encrypted and never returned.</p>
            <div><label className="label">Meta phone number ID</label><input name="phoneNumberId" className="input" /></div>
            <div><label className="label">Meta WhatsApp Business Account ID</label><input name="wabaId" className="input" /></div>
            <div><label className="label">Display phone</label><input name="displayPhone" placeholder="+234 800 000 0000" className="input" /></div>
            <div><label className="label">Graph API version</label><input name="apiVersion" defaultValue="v23.0" className="input" /></div>
            <div><label className="label">Webhook verify token (Meta)</label><input name="webhookVerifyToken" className="input" minLength={8} /><p className="mt-1 text-xs text-faint">Required for Meta only. OpenWA uses its signed webhook secret instead.</p></div>
            <div><label className="label">Meta access token (encrypted)</label><input name="accessToken" type="password" autoComplete="new-password" className="input" /></div>
            <div><label className="label">Meta app secret (encrypted)</label><input name="appSecret" type="password" autoComplete="new-password" className="input" /></div>
            <div className="sm:col-span-2"><label className="label">OpenWA base URL (ends in /api)</label><input name="baseUrl" type="url" placeholder="https://wa-gateway.example.com/api" className="input" /></div>
            <div><label className="label">OpenWA session ID</label><input name="sessionId" className="input" /></div>
            <div><label className="label">OpenWA API key (encrypted)</label><input name="apiKey" type="password" autoComplete="new-password" className="input" /></div>
            <div className="sm:col-span-2"><label className="label">OpenWA webhook secret (encrypted)</label><input name="webhookSecret" type="password" autoComplete="new-password" className="input" /><p className="mt-1 text-xs text-faint">Set the same secret on the OpenWA webhook subscription. AVALON rejects unsigned or incorrectly signed OpenWA events.</p></div>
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
