import type { Metadata } from "next";
import {
  createAutomationRuleAction,
  createCampaignAction,
  createSegmentAction,
  dispatchCampaignAction,
  markCartRecoveryResolvedAction,
  queueCampaignAction,
  runCrmMaintenanceAction,
  toggleAutomationRuleAction,
  updateSubscriptionAction,
} from "@/actions/crm-admin";
import { AdminHeader, Section, Stat } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { permissionGranted } from "@/lib/auth/permissions";
import { getRecoveryAnalytics, listAutomationRules, listCampaigns, listSegments } from "@/services/crm";
import { db } from "@/db";
import { formatMoney } from "@/lib/utils";
import { abandonedCarts, campaignRecipients } from "@/db/schema";
import { count, desc, sql } from "drizzle-orm";

export const metadata: Metadata = { title: "CRM & marketing automation" };

export default async function CrmAdmin() {
  const user = await requireStaffPage("marketing.view");
  const [segments, campaigns, rules, recovery, carts, recipientStats] = await Promise.all([
    listSegments(),
    listCampaigns(),
    listAutomationRules(),
    getRecoveryAnalytics(),
    db.select().from(abandonedCarts).where(sql`${abandonedCarts.status} in ('PENDING','NOTIFIED')`).orderBy(desc(abandonedCarts.createdAt)).limit(25),
    db.select({ total: count(), sent: sql<number>`count(*) filter (where ${campaignRecipients.status} in ('SENT','DELIVERED','OPENED','CLICKED','CONVERTED'))::int`, converted: sql<number>`count(*) filter (where ${campaignRecipients.status} = 'CONVERTED')::int`, failed: sql<number>`count(*) filter (where ${campaignRecipients.status} = 'FAILED')::int` }).from(campaignRecipients),
  ]);
  const rs = recipientStats[0] ?? { total: 0, sent: 0, converted: 0, failed: 0 };
  const has = (permission: string) => permissionGranted(user.permissions, permission);
  const canManage = has("marketing.manage");
  const canCreate = canManage || has("marketing.create");
  const canEdit = canManage || has("marketing.edit");

  return (
    <>
      <AdminHeader
        title="CRM & marketing automation"
        description="Segmentation uses real customer purchase history (staff accounts are excluded). Campaigns respect consent, frequency caps and unsubscribe requests; every message is logged before sending. Scheduled campaigns and automation are processed by the configured cron or external scheduler."
        actions={canManage ? <JsonForm action={runCrmMaintenanceAction}><Submit className="btn-sm">Run maintenance</Submit></JsonForm> : null}
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Abandoned carts" value={carts.length} hint={`${recovery.conversions} recovered`} />
        <Stat label="Recovery rate" value={`${(recovery.conversionRateBps / 100).toFixed(1)}%`} tone="gold" hint={`${recovery.clicks} clicks`} />
        <Stat label="Recovered revenue" value={formatMoney(recovery.recoveredRevenue)} tone="gold" hint={`${recovery.conversions} converted orders`} />
        <Stat label="Campaign recipients" value={rs.total} hint={`${rs.sent} delivered · ${rs.failed} failed`} />
        <Stat label="Active rules" value={rules.filter((r) => r.isActive).length} hint={`${rules.length} configured`} />
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <Section title="Customer segments">
          {canCreate ? (
            <JsonForm action={createSegmentAction} className="grid gap-2 border-b border-line p-5 sm:grid-cols-2">
              <div className="sm:col-span-2"><label className="label">Name</label><input name="name" className="input" required /></div>
              <div className="sm:col-span-2"><label className="label">Description</label><input name="description" className="input" /></div>
              <div><label className="label">Minimum orders</label><input name="minOrders" type="number" className="input" /></div>
              <div><label className="label">Minimum lifetime spend</label><input name="minSpent" type="number" className="input" /></div>
              <div><label className="label">Last order within (days)</label><input name="lastOrderWithinDays" type="number" className="input" /></div>
              <div><label className="label">No order for (days)</label><input name="lastOrderOlderThanDays" type="number" className="input" /></div>
              <div><label className="label">Country code</label><input name="country" placeholder="NG" className="input" /></div>
              <div className="flex flex-col justify-end gap-1.5">
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="wholesaleApproved" className="check" /> Wholesale approved</label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="marketingOptIn" className="check" /> Marketing opt-in</label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="hasNoOrders" className="check" /> No orders yet</label>
              </div>
              <div className="sm:col-span-2"><Submit className="btn-sm">Create segment</Submit></div>
            </JsonForm>
          ) : null}
          <ul className="divide-y divide-line">
            {segments.map((s) => <li key={s.id} className="px-5 py-3 text-sm"><span className="font-medium">{s.name}</span><span className="ml-2 text-xs text-faint">{JSON.stringify(s.definition)}</span>{s.description ? <p className="text-xs text-muted">{s.description}</p> : null}</li>)}
            {!segments.length ? <li className="p-5 text-sm text-muted">No segments. Create one above.</li> : null}
          </ul>
        </Section>

        <Section title="Campaigns">
          {canCreate ? (
            <JsonForm action={createCampaignAction} className="grid gap-2 border-b border-line p-5 sm:grid-cols-2">
              <div><label className="label">Name</label><input name="name" className="input" required /></div>
              <div><label className="label">Channel</label><select name="channel" className="input"><option value="EMAIL">Email</option><option value="WHATSAPP">WhatsApp</option></select></div>
              <div><label className="label">Segment</label><select name="segmentId" className="input"><option value="">All reachable customers</option>{segments.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
              <div><label className="label">Scheduled at</label><input name="scheduledAt" type="datetime-local" className="input" /></div>
              <div className="sm:col-span-2"><label className="label">Subject</label><input name="subject" className="input" /></div>
              <div className="sm:col-span-2"><label className="label">Message</label><textarea name="body" rows={3} className="input" required /></div>
              <div><label className="label">Template key (WhatsApp)</label><input name="templateKey" className="input" /></div>
              <div><label className="label">Frequency cap (hours)</label><input name="frequencyCapHours" type="number" defaultValue={72} className="input" /></div>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="requireConsent" defaultChecked className="check" /> Require consent</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="unsubscribeEnabled" defaultChecked className="check" /> Include unsubscribe</label>
              <div className="sm:col-span-2"><Submit className="btn-sm">Save campaign</Submit></div>
            </JsonForm>
          ) : null}
          <ul className="divide-y divide-line">
            {campaigns.map((c) => (
              <li key={c.id} className="px-5 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div><p className="text-sm font-medium">{c.name}</p><p className="text-xs text-faint">{c.channel} · {c.trigger} · {c.status} · {c.scheduledAt ? `scheduled ${new Date(c.scheduledAt).toLocaleString("en-NG")}` : "not scheduled"}</p></div>
                  {canManage ? <div className="flex gap-2"><JsonForm action={queueCampaignAction}><input type="hidden" name="campaignId" value={c.id} /><Submit className="btn-sm btn-outline">Queue</Submit></JsonForm><JsonForm action={dispatchCampaignAction}><input type="hidden" name="campaignId" value={c.id} /><Submit className="btn-sm">Send</Submit></JsonForm></div> : null}
                </div>
              </li>
            ))}
            {!campaigns.length ? <li className="p-5 text-sm text-muted">No campaigns yet.</li> : null}
          </ul>
        </Section>
      </div>

      <Section title="Automation rules" className="mt-6">
        {canCreate ? (
          <JsonForm action={createAutomationRuleAction} className="grid gap-2 border-b border-line p-5 sm:grid-cols-3">
            <div><label className="label">Name</label><input name="name" className="input" required /></div>
            <div><label className="label">Trigger</label><select name="trigger" className="input"><option value="ABANDONED_CART">Abandoned cart</option><option value="POST_PURCHASE">Post purchase</option><option value="REACTIVATION">Reactivation / win back</option><option value="WARRANTY">Warranty expiry</option><option value="REPEAT_PURCHASE">Repeat purchase</option><option value="WHOLESALE">Wholesale</option><option value="BIRTHDAY">Customer birthday</option><option value="ANNIVERSARY">Purchase anniversary</option></select></div>
            <div><label className="label">Channel</label><select name="channel" className="input"><option value="EMAIL">Email</option><option value="WHATSAPP">WhatsApp</option></select></div>
            <div><label className="label">Delay (minutes)</label><input name="delayMinutes" type="number" defaultValue={0} className="input" /></div>
            <div><label className="label">Cooldown (hours)</label><input name="cooldownHours" type="number" defaultValue={72} className="input" /></div>
            <div><label className="label">Max per customer</label><input name="maxPerCustomer" type="number" defaultValue={3} className="input" /></div>
            <div><label className="label">Subject</label><input name="subject" className="input" /></div>
            <div className="sm:col-span-2"><label className="label">Message</label><input name="body" className="input" required /></div>
            <div><label className="label">Template key</label><input name="templateKey" className="input" /></div>
            <div><label className="label">Win-back days</label><input name="days" type="number" className="input" /></div>
            <div><label className="label">Remind before expiry</label><input name="remindBeforeDays" type="number" className="input" /></div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isActive" defaultChecked className="check" /> Active</label>
            <div><Submit className="btn-sm">Create rule</Submit></div>
          </JsonForm>
        ) : null}
        <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Rule</th><th>Trigger</th><th>Channel</th><th>Timing</th><th>Cap</th><th>Status</th></tr></thead>
          <tbody>{rules.map((r) => <tr key={r.id}><td>{r.name}</td><td>{r.trigger}</td><td>{r.channel}</td><td className="text-muted">delay {r.delayMinutes}m · cooldown {r.cooldownHours}h</td><td>{r.maxPerCustomer}</td><td>{canEdit ? <JsonForm action={toggleAutomationRuleAction}><input type="hidden" name="ruleId" value={r.id} /><input type="hidden" name="isActive" value={String(!r.isActive)} /><button type="submit" className={`badge cursor-pointer ${r.isActive ? "badge-green" : ""}`}>{r.isActive ? "Active" : "Paused"}</button></JsonForm> : <span className="badge">{r.isActive ? "Active" : "Paused"}</span>}</td></tr>)}</tbody>
        </table>{!rules.length ? <p className="p-5 text-sm text-muted">No automation rules. Abandoned-cart recovery also uses built-in reminders.</p> : null}</div>
      </Section>

      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <Section title="Abandoned carts">
          <div className="divide-y divide-line">
            {carts.map((c) => <div key={c.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm"><div><p className="font-medium">{c.email || c.phone || "Guest cart"}</p><p className="text-xs text-faint">{c.status} · {c.lastNotifiedAt ? `last reminded ${new Date(c.lastNotifiedAt).toLocaleDateString("en-NG")}` : "no reminder sent"}</p></div>{canManage ? <JsonForm action={markCartRecoveryResolvedAction}><input type="hidden" name="abandonedCartId" value={c.id} /><Submit className="btn-sm btn-outline">Stop reminders</Submit></JsonForm> : null}</div>)}
            {!carts.length ? <p className="p-5 text-sm text-muted">No active abandoned carts.</p> : null}
          </div>
        </Section>
        <Section title="Unsubscribe & consent">
          {canManage ? (
            <JsonForm action={updateSubscriptionAction} className="grid gap-2 p-5">
              <div><label className="label">Email</label><input name="email" type="email" className="input" /></div>
              <div><label className="label">Phone</label><input name="phone" className="input" /></div>
              <div><label className="label">Channel</label><select name="channel" className="input"><option value="EMAIL">Email</option><option value="WHATSAPP">WhatsApp</option></select></div>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="subscribed" className="check" /> Subscribed / consent granted</label>
              <Submit className="btn-sm">Update preference</Submit>
            </JsonForm>
          ) : <p className="p-5 text-sm text-muted">Subscription management requires marketing access.</p>}
          <p className="border-t border-line px-5 py-4 text-xs text-faint">Unsubscribe links use signed tokens; no login is required. Failed sends are retried up to three times and every attempt is logged.</p>
        </Section>
      </div>
    </>
  );
}
