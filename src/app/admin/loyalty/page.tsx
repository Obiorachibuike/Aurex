import type { Metadata } from "next";
import Link from "next/link";
import { redeemPointsAction, saveLoyaltyRuleAction } from "@/actions/credit-loyalty";
import { AdminHeader, Section, Stat } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { permissionGranted } from "@/lib/auth/permissions";
import { formatDate, formatMoney } from "@/lib/utils";
import { listCreditEligibleCustomers } from "@/services/credit";
import { listLoyaltyRules, listTopLoyaltyAccounts } from "@/services/loyalty";

export const metadata: Metadata = { title: "Loyalty & referrals" };

export default async function LoyaltyAdmin() {
  const user = await requireStaffPage("customers.view");
  const [rules, accounts, customers] = await Promise.all([listLoyaltyRules(), listTopLoyaltyAccounts(100), listCreditEligibleCustomers(user)]);
  const active = rules.find((rule) => rule.isActive);
  const canConfigure = permissionGranted(user.permissions, "marketing.manage") || permissionGranted(user.permissions, "settings.manage");
  const canRedeem = permissionGranted(user.permissions, "customer_finance.manage") || permissionGranted(user.permissions, "marketing.manage");
  const totalOutstanding = accounts.reduce((sum, row) => sum + row.account.pointsBalance, 0);
  return (
    <>
      <AdminHeader title="Loyalty & referrals" description="Points are awarded only for eligible completed purchases. Refunds create linked reversal entries; referrals require a different account and one qualifying first purchase." actions={<Link className="btn btn-sm btn-ghost" href="/admin/crm">CRM & campaigns</Link>} />
      <div className="grid gap-4 sm:grid-cols-4 mb-6">
        <Stat label="Active rule" value={active?.name ?? "Not configured"} hint={active ? `${formatMoney(active.spendPerPoint)} spend = 1 point` : "No points awarded until configured"} />
        <Stat label="Points outstanding" value={totalOutstanding.toLocaleString()} hint="Across member accounts" />
        <Stat label="Members" value={accounts.length} hint="Accounts with activity" />
        <Stat label="Referral reward" value={(active?.referralRewardPoints ?? 0).toLocaleString()} hint={active ? `Minimum order ${formatMoney(active.referralMinOrderTotal)}` : "—"} />
      </div>

      {canConfigure ? (
        <Section title={active ? "Replace active loyalty rule" : "Create loyalty rule"} className="mb-6">
          <JsonForm action={saveLoyaltyRuleAction} className="grid gap-3 p-5 sm:grid-cols-3" resetOnSuccess>
            <div className="sm:col-span-3"><label className="label" htmlFor="loyalty-name">Rule name *</label><input id="loyalty-name" name="name" className="input" required defaultValue={active?.name ?? "AVALON Rewards"} /></div>
            <div><label className="label" htmlFor="loyalty-spend">Eligible spend per point (₦) *</label><input id="loyalty-spend" name="spendPerPoint" type="number" min="1" step="0.01" className="input" required defaultValue={active ? active.spendPerPoint / 100 : 100} /></div>
            <div><label className="label" htmlFor="loyalty-min">Minimum order (₦)</label><input id="loyalty-min" name="minOrderTotal" type="number" min="0" step="0.01" className="input" defaultValue={active ? active.minOrderTotal / 100 : 0} /></div>
            <div><label className="label" htmlFor="loyalty-value">Value per point (₦)</label><input id="loyalty-value" name="pointValueMinor" type="number" min="0.01" step="0.01" className="input" defaultValue={active ? active.pointValueMinor / 100 : 1} /></div>
            <div><label className="label" htmlFor="loyalty-max">Max redemption (basis points)</label><input id="loyalty-max" name="maxRedeemBps" type="number" min="0" max="10000" className="input" defaultValue={active?.maxRedeemBps ?? 2000} /><p className="mt-1 text-xs text-faint">2,000 = up to 20% of an order</p></div>
            <div><label className="label" htmlFor="loyalty-ref-points">Referral reward points</label><input id="loyalty-ref-points" name="referralRewardPoints" type="number" min="0" className="input" defaultValue={active?.referralRewardPoints ?? 0} /></div>
            <div><label className="label" htmlFor="loyalty-ref-min">Referral minimum order (₦)</label><input id="loyalty-ref-min" name="referralMinOrderTotal" type="number" min="0" step="0.01" className="input" defaultValue={active ? active.referralMinOrderTotal / 100 : 0} /></div>
            <fieldset className="sm:col-span-3"><legend className="label">Eligible order sources</legend><div className="flex flex-wrap gap-4">{["WEB", "AI", "POS", "WHATSAPP"].map((source) => <label key={source} className="flex items-center gap-2 text-sm"><input name={`source_${source}`} type="checkbox" className="check" defaultChecked={active ? active.eligibleSources.includes(source) : true} />{source}</label>)}</div></fieldset>
            <label className="flex items-center gap-2 text-sm"><input name="isActive" type="checkbox" className="check" defaultChecked /> Activate this rule and deactivate the previous one</label>
            <div className="sm:col-span-3"><Submit className="btn-sm">Save loyalty rule</Submit></div>
          </JsonForm>
        </Section>
      ) : null}

      <div className="grid gap-6 xl:grid-cols-2">
        <Section title="Member balances">
          <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Member</th><th className="text-right">Balance</th><th className="text-right">Lifetime earned</th><th className="text-right">Redeemed</th><th>Tier</th></tr></thead><tbody>
            {accounts.map(({ account, name, email }) => <tr key={account.customerId}><td><p className="font-medium">{name}</p><p className="text-xs text-faint">{email}</p></td><td className="text-right tabular-nums">{account.pointsBalance.toLocaleString()}</td><td className="text-right tabular-nums">{account.lifetimeEarned.toLocaleString()}</td><td className="text-right tabular-nums">{account.lifetimeRedeemed.toLocaleString()}</td><td>{account.tier}</td></tr>)}
            {!accounts.length ? <tr><td colSpan={5} className="py-8 text-center text-muted">No loyalty activity yet.</td></tr> : null}
          </tbody></table></div>
        </Section>
        <div className="space-y-6">
          {canRedeem ? (
            <Section title="Redeem points">
              <JsonForm action={redeemPointsAction} className="grid gap-3 p-5" resetOnSuccess>
                <div><label className="label" htmlFor="redeem-customer">Customer *</label><select id="redeem-customer" name="customerId" className="input" required><option value="">Select a customer</option>{customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name} — {customer.email}</option>)}</select></div>
                <div><label className="label" htmlFor="redeem-points">Points *</label><input id="redeem-points" name="points" type="number" min="1" className="input" required /></div>
                <div><label className="label" htmlFor="redeem-reason">Reason *</label><input id="redeem-reason" name="reason" className="input" required minLength={3} placeholder="e.g. applied against invoice AUR-…" /></div>
                <Submit className="btn-sm">Record redemption</Submit>
              </JsonForm>
            </Section>
          ) : null}
          <Section title="Recent rule history"><ul className="divide-y divide-line">{rules.map((rule) => <li key={rule.id} className="px-5 py-3 text-sm"><div className="flex items-center justify-between"><span className="font-medium">{rule.name}</span><span className={`badge ${rule.isActive ? "badge-green" : ""}`}>{rule.isActive ? "Active" : "Inactive"}</span></div><p className="mt-1 text-xs text-muted">{formatMoney(rule.spendPerPoint)} per point · minimum {formatMoney(rule.minOrderTotal)} · {rule.eligibleSources.join(", ")}</p><p className="mt-1 text-xs text-faint">{formatDate(rule.createdAt)}</p></li>)}{!rules.length ? <li className="p-5 text-sm text-muted">No rules configured.</li> : null}</ul></Section>
        </div>
      </div>
    </>
  );
}
