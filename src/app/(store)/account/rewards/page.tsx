import { claimReferralAction, createMyReferralCodeAction } from "@/actions/credit-loyalty";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireUser } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { getCustomerLoyalty } from "@/services/loyalty";

export default async function RewardsPage() {
  const user = await requireUser("/account/rewards");
  const data = await getCustomerLoyalty(user.id);
  const account = data.account;
  return (
    <div className="space-y-6">
      <section className="panel overflow-hidden">
        <div className="bg-gradient-to-br from-gold/15 via-transparent to-transparent p-6">
          <p className="eyebrow">AVALON Rewards</p>
          <h2 className="mt-2 text-2xl font-semibold">{(account?.pointsBalance ?? 0).toLocaleString()} points</h2>
          <p className="mt-1 text-sm text-muted">{(account?.lifetimeEarned ?? 0).toLocaleString()} earned · {(account?.lifetimeRedeemed ?? 0).toLocaleString()} redeemed · {account?.tier ?? "MEMBER"}</p>
        </div>
        <div className="border-t border-line p-5 text-sm text-muted">Points are added after an eligible online order is delivered, or immediately for a paid in-store purchase. Refunded purchases reverse the applicable points. Referral rewards go only to a different account after a qualifying first purchase.</div>
      </section>

      <section className="panel p-5 sm:p-6">
        <h2 className="text-lg font-semibold">Your referral code</h2>
        {data.referralCode ? (
          <div className="mt-3"><p className="font-mono text-2xl font-semibold tracking-widest text-gold-bright">{data.referralCode.code}</p><p className="mt-1 text-sm text-muted">Share this code with a friend before their first completed purchase.</p></div>
        ) : (
          <JsonForm action={createMyReferralCodeAction} className="mt-3"><Submit className="btn-sm">Create my referral code</Submit></JsonForm>
        )}
        {data.referredCustomers.length ? <p className="mt-4 text-sm text-muted">{data.referredCustomers.filter((claim) => claim.status === "REWARDED").length} referral(s) rewarded · {data.referredCustomers.filter((claim) => claim.status === "PENDING").length} awaiting first purchase.</p> : null}
      </section>

      <section className="panel p-5 sm:p-6">
        <h2 className="text-lg font-semibold">Use a referral code</h2>
        {data.referralUse ? (
          <p className="mt-2 text-sm text-muted">You used a referral code. Status: <strong className="text-ink">{data.referralUse.status}</strong>{data.referralUse.status === "PENDING" ? " — it qualifies after your first eligible completed order." : ""}.</p>
        ) : (
          <JsonForm action={claimReferralAction} className="mt-4 flex flex-col gap-3 sm:flex-row" resetOnSuccess>
            <input name="code" className="input font-mono uppercase" placeholder="AV…" required aria-label="Referral code" />
            <Submit className="btn-sm shrink-0">Apply code</Submit>
          </JsonForm>
        )}
      </section>

      <section className="panel">
        <div className="border-b border-line px-5 py-4"><h2 className="text-lg font-semibold">Points history</h2></div>
        <ul className="divide-y divide-line">
          {data.entries.map((entry) => <li key={entry.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm"><div><p className="font-medium">{entry.reason ?? entry.type}</p><p className="text-xs text-faint">{entry.type} · {formatDate(entry.createdAt)}</p></div><div className="text-right"><p className={entry.points > 0 ? "font-medium text-success" : "font-medium text-danger"}>{entry.points > 0 ? "+" : ""}{entry.points.toLocaleString()}</p><p className="text-xs text-faint">Balance {entry.balanceAfter.toLocaleString()}</p></div></li>)}
          {!data.entries.length ? <li className="p-5 text-sm text-muted">No points activity yet. Complete an eligible purchase to start earning.</li> : null}
        </ul>
      </section>
    </div>
  );
}
