import type { Metadata } from "next";
import Link from "next/link";
import { approveReturnAction, receiveReturnAction, rejectReturnAction, restockReturnAction } from "@/actions/customer-finance";
import { AdminHeader, Section } from "@/components/admin/bits";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { getFinanceBranchScope } from "@/services/customer-finance";
import { getCustomerReturn, listCustomerReturns } from "@/services/returns";

export const metadata: Metadata = { title: "Customer returns" };

export default async function ReturnsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const actor = await requireStaffPage("inventory.returns");
  const sp = await searchParams;
  const scope = await getFinanceBranchScope(actor);
  const rows = await listCustomerReturns(scope, { status: sp.status });
  const detailed = await Promise.all(rows.map(async (row) => ({ ...row, full: await getCustomerReturn(row.return.id) })));
  return (
    <>
      <AdminHeader title="Returns, exchanges & restocking" description="Physical returns are received and approved independently of refunds. Restocking is only possible after receipt and an explicit restock action." actions={<Link className="btn btn-outline" href="/admin/payments">Financial refunds</Link>} />
      <div className="mb-5 flex flex-wrap gap-2">{["", "REQUESTED", "APPROVED", "RECEIVED", "RESTOCKED", "REJECTED"].map((status) => <Link key={status || "ALL"} className={`btn btn-sm ${sp.status === status || (!sp.status && !status) ? "btn-gold" : "btn-outline"}`} href={status ? `/admin/returns?status=${status}` : "/admin/returns"}>{status ? status.toLowerCase() : "All"}</Link>)}</div>
      <div className="space-y-5">
        {detailed.map(({ return: row, orderNumber, customerName, full }) => (
          <Section key={row.id} title={`${row.number} · ${orderNumber}`} actions={<span className={`badge ${row.status === "RESTOCKED" ? "badge-green" : row.status === "REJECTED" ? "badge-red" : "badge-amber"}`}>{row.status.toLowerCase()}</span>}>
            <div className="grid gap-5 p-5 xl:grid-cols-[1.5fr_1fr]">
              <div>
                <p className="text-sm text-muted">{customerName} · {formatDate(row.createdAt)} · {row.reason}</p>
                <div className="mt-3 overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Item</th><th className="text-right">Qty</th><th className="text-right">Received</th><th className="text-right">Damaged</th><th className="text-right">Restocked</th><th>Condition</th></tr></thead><tbody>
                  {full?.items.map((item) => <tr key={item.id}><td className="font-mono text-xs">{item.sku}<div className="font-sans text-xs text-faint">{item.productName}</div></td><td className="text-right">{item.quantity}</td><td className="text-right">{item.receivedQuantity}</td><td className="text-right">{item.damagedQuantity}</td><td className="text-right">{item.restockedQuantity}</td><td>{item.condition.toLowerCase()}</td></tr>)}
                </tbody></table></div>
              </div>
              <div className="space-y-3">
                {row.status === "REQUESTED" ? <div className="flex flex-wrap gap-2">
                  <ActionForm action={approveReturnAction}><input type="hidden" name="returnId" value={row.id} /><SubmitButton className="btn-sm">Approve</SubmitButton></ActionForm>
                  <ActionForm action={rejectReturnAction}><input type="hidden" name="returnId" value={row.id} /><label className="sr-only" htmlFor={`reject-${row.id}`}>Reason</label><input id={`reject-${row.id}`} name="reason" className="input input-sm" placeholder="Rejection reason" required /><SubmitButton className="btn-danger btn-sm">Reject</SubmitButton></ActionForm>
                </div> : null}
                {["APPROVED", "RECEIVED"].includes(row.status) && full?.items.some((item) => item.receivedQuantity + item.damagedQuantity < item.quantity) ? full.items.filter((item) => item.receivedQuantity + item.damagedQuantity < item.quantity).map((item) => (
                  <ActionForm key={item.id} action={receiveReturnAction} className="rounded-lg border border-line p-3 text-sm">
                    <input type="hidden" name="returnId" value={row.id} /><input type="hidden" name="itemId" value={item.id} />
                    <p className="font-medium">{item.sku}</p>
                    <div className="mt-2 grid grid-cols-2 gap-2"><div><label className="label" htmlFor={`received-${item.id}`}>Received</label><input id={`received-${item.id}`} name="received" type="number" min={0} max={item.quantity} defaultValue={item.quantity - item.receivedQuantity - item.damagedQuantity} className="input" /></div><div><label className="label" htmlFor={`damaged-${item.id}`}>Damaged</label><input id={`damaged-${item.id}`} name="damaged" type="number" min={0} max={item.quantity} defaultValue={0} className="input" /></div></div>
                    <SubmitButton className="btn-sm mt-2">Record receipt</SubmitButton>
                  </ActionForm>
                )) : null}
                {row.status === "RECEIVED" ? (
                  full?.items.some((item) => item.restock && item.receivedQuantity + item.damagedQuantity < item.quantity)
                    ? <p className="text-xs text-warning">Receive every restockable line before restocking.</p>
                    : <ActionForm action={restockReturnAction}><input type="hidden" name="returnId" value={row.id} /><SubmitButton confirm="Restock these received units? This creates inventory movements but does not change any refund.">Restock received goods</SubmitButton></ActionForm>
                ) : null}
                {row.stockMode === "PHYSICAL_ONLY" ? <p className="text-xs text-muted">Sellable stock was already restored by the refund. Restocking this return records physical warehouse stock only.</p> : null}
                <p className="text-xs text-faint">Financial refund status is managed separately on the refund page.{row.refundId ? ` Linked refund: ${row.refundId.slice(0, 8)}…` : ""}</p>
              </div>
            </div>
          </Section>
        ))}
        {!detailed.length ? <div className="panel p-12 text-center text-muted">No customer returns match this view.</div> : null}
      </div>
    </>
  );
}
