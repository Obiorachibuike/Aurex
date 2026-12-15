import type { Metadata } from "next";
import { saveMethodAction, saveZoneAction } from "@/actions/admin";
import { AdminHeader, Section } from "@/components/admin/bits";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { requireStaffPage } from "@/lib/auth/session";
import { NIGERIAN_STATES } from "@/lib/nigeria";
import { formatMoney } from "@/lib/utils";
import { listShipping } from "@/services/admin-catalog";
import { listBranches } from "@/services/locations";

export const metadata: Metadata = { title: "Delivery" };
type Zone = Awaited<ReturnType<typeof listShipping>>[number];
type Method = Zone["methods"][number];

function MethodFields({ zoneId, m, branches }: { zoneId: string; m?: Method; branches: { id: string; name: string }[] }) {
  const k = m?.id ?? `new-${zoneId}`;
  return (
    <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
      <input type="hidden" name="zoneId" value={zoneId} />{m ? <input type="hidden" name="id" value={m.id} /> : null}
      <div className="lg:col-span-2"><label className="label" htmlFor={`mn-${k}`}>Method name</label><input id={`mn-${k}`} name="name" required defaultValue={m?.name} placeholder="Standard delivery" className="input" /></div>
      <div><label className="label" htmlFor={`mb-${k}`}>Base fee (₦)</label><input id={`mb-${k}`} name="baseFee" required inputMode="decimal" defaultValue={m ? m.baseFee / 100 : ""} className="input" /></div>
      <div><label className="label" htmlFor={`mp-${k}`}>Per extra item (₦)</label><input id={`mp-${k}`} name="perItemFee" inputMode="decimal" defaultValue={m ? m.perItemFee / 100 : ""} className="input" /></div>
      <div><label className="label" htmlFor={`mf-${k}`}>Free above (₦)</label><input id={`mf-${k}`} name="freeAbove" inputMode="decimal" defaultValue={m?.freeAbove ? m.freeAbove / 100 : ""} className="input" /></div>
      <div className="flex gap-2"><div><label className="label" htmlFor={`m1-${k}`}>Days min</label><input id={`m1-${k}`} name="etaMinDays" type="number" min={0} required defaultValue={m?.etaMinDays ?? 1} className="input" /></div><div><label className="label" htmlFor={`m2-${k}`}>max</label><input id={`m2-${k}`} name="etaMaxDays" type="number" min={0} required defaultValue={m?.etaMaxDays ?? 3} className="input" /></div></div>
      <div className="sm:col-span-2 lg:col-span-4"><label className="label" htmlFor={`md-${k}`}>Description (optional)</label><input id={`md-${k}`} name="description" defaultValue={m?.description ?? ""} className="input" /></div>
      <div><label className="label" htmlFor={`mt-${k}`}>Fulfilment</label><select id={`mt-${k}`} name="fulfilmentType" defaultValue={m?.fulfilmentType ?? "HOME_DELIVERY"} className="input"><option value="HOME_DELIVERY">Home delivery</option><option value="PICKUP">Customer pickup</option><option value="BRANCH_DISPATCH">Branch dispatch</option></select></div>
      <div><label className="label" htmlFor={`mbr-${k}`}>Branch (pickup / dispatch)</label><select id={`mbr-${k}`} name="branchId" defaultValue={m?.branchId ?? ""} className="input"><option value="">No specific branch</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></div>
      <div><label className="label" htmlFor={`mmin-${k}`}>Minimum subtotal (₦)</label><input id={`mmin-${k}`} name="minSubtotal" inputMode="decimal" defaultValue={m?.minSubtotal != null ? m.minSubtotal / 100 : ""} className="input" /></div>
      <div><label className="label" htmlFor={`mmax-${k}`}>Maximum subtotal (₦)</label><input id={`mmax-${k}`} name="maxSubtotal" inputMode="decimal" defaultValue={m?.maxSubtotal != null ? m.maxSubtotal / 100 : ""} className="input" /></div>
      <div className="sm:col-span-2 lg:col-span-6"><label className="label" htmlFor={`mpi-${k}`}>Pickup / dispatch instructions</label><input id={`mpi-${k}`} name="pickupInstructions" maxLength={500} defaultValue={m?.pickupInstructions ?? ""} className="input" placeholder="Branch address, opening hours and collection requirements" /></div>
      <label className="flex items-center gap-2 self-end pb-3 text-sm"><input type="checkbox" name="isActive" defaultChecked={m?.isActive ?? true} className="check" /> Active</label>
    </div>
  );
}
function ZoneFields({ z }: { z?: Zone }) {
  const all = z?.states.includes("*");
  const countries = z?.countries?.length ? z.countries : ["NG"];
  return (
    <div className="space-y-3">
      {z ? <input type="hidden" name="id" value={z.id} /> : null}
      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-56 flex-1"><label className="label" htmlFor={`zn-${z?.id ?? "new"}`}>Zone name</label><input id={`zn-${z?.id ?? "new"}`} name="name" required defaultValue={z?.name} placeholder="e.g. South East" className="input" /></div>
        <div className="w-44"><label className="label" htmlFor={`zc-${z?.id ?? "new"}`}>Countries</label><input id={`zc-${z?.id ?? "new"}`} name="countries" defaultValue={countries.join(", ")} placeholder="NG or US, CA" className="input" /><p className="hint">ISO codes, comma-separated. * = worldwide.</p></div>
        <label className="flex items-center gap-2 pb-3 text-sm"><input type="checkbox" name="isActive" defaultChecked={z?.isActive ?? true} className="check" /> Active</label>
        <label className="flex items-center gap-2 pb-3 text-sm"><input type="checkbox" name="allOther" defaultChecked={all} className="check" /> Fallback: every state/region in these countries</label>
      </div>
      {countries.length === 1 && countries[0] === "NG" ? (
        <fieldset><legend className="label">Nigerian states in this zone</legend>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-4 lg:grid-cols-6">{NIGERIAN_STATES.map((s) => (<label key={s} className="flex items-center gap-2 text-sm"><input type="checkbox" name="states" value={s} defaultChecked={z?.states.includes(s)} className="check" /> {s}</label>))}</div>
        </fieldset>
      ) : null}
      <div>
        <label className="label" htmlFor={`zs-${z?.id ?? "new"}`}>International states / regions</label>
        <input id={`zs-${z?.id ?? "new"}`} name="internationalStates" defaultValue={z?.states.filter((s) => s !== "*" && !(NIGERIAN_STATES as readonly string[]).includes(s)).join(", ") ?? ""} placeholder="California, Texas, Ontario" className="input" />
        <p className="hint">Comma-separated. Use this for non-Nigerian countries or custom regions. The fallback checkbox covers every other region.</p>
      </div>
    </div>
  );
}

export default async function ShippingAdmin() {
  await requireStaffPage("settings.manage");
  const [zones, branches] = await Promise.all([listShipping(), listBranches()]);
  return (
    <>
      <AdminHeader title="Delivery zones & fees" description="A customer's destination country and state/region decide the zone; the fee is the base fee plus the per-item fee for each item after the first. Nigerian zones are never used for a foreign address unless that country is listed. If no active zone matches, checkout says delivery is unavailable." />
      <div className="space-y-6">
        {zones.map((z) => (
          <Section key={z.id} title={`${z.name}${z.isActive ? "" : " (inactive)"}`}>
            <p className="px-5 pt-4 text-sm text-muted"><span className="font-medium text-ink">{z.countries?.length ? z.countries.join(", ") : "NG"}</span> · {z.states.includes("*") ? "All states/regions not covered by another zone in these countries" : z.states.join(", ")}</p>
            <ul className="divide-y divide-line">
              {z.methods.map((m) => (
                <li key={m.id} className="px-5 py-3 text-sm">
                  <details>
                    <summary className="flex cursor-pointer flex-wrap justify-between gap-3"><span>{m.name}{!m.isActive ? <span className="badge ml-2">Inactive</span> : null}</span><span className="text-muted tabular-nums">{formatMoney(m.baseFee)}{m.perItemFee ? ` + ${formatMoney(m.perItemFee)}/extra item` : ""}{m.freeAbove ? ` · free above ${formatMoney(m.freeAbove)}` : ""} · {m.etaMinDays}–{m.etaMaxDays} days</span></summary>
                    <ActionForm action={saveMethodAction} className="mt-4 space-y-3"><MethodFields zoneId={z.id} m={m} branches={branches} /><SubmitButton className="btn-sm">Save method</SubmitButton></ActionForm>
                  </details>
                </li>
              ))}
            </ul>
            <details className="border-t border-line px-5 py-3 text-sm"><summary className="link cursor-pointer">Add a delivery method</summary><ActionForm action={saveMethodAction} resetOnSuccess className="mt-4 space-y-3"><MethodFields zoneId={z.id} branches={branches} /><SubmitButton className="btn-sm">Add method</SubmitButton></ActionForm></details>
            <details className="border-t border-line px-5 py-3 text-sm"><summary className="link cursor-pointer">Edit zone & states</summary><ActionForm action={saveZoneAction} className="mt-4 space-y-3"><ZoneFields z={z} /><SubmitButton className="btn-sm">Save zone</SubmitButton></ActionForm></details>
          </Section>
        ))}
        <Section title="New zone"><ActionForm action={saveZoneAction} resetOnSuccess className="space-y-3 p-5"><ZoneFields /><SubmitButton>Create zone</SubmitButton></ActionForm></Section>
      </div>
    </>
  );
}
