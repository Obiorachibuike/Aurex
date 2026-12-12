import type { Metadata } from "next";
import Link from "next/link";
import { closeShiftAction, openShiftAction, recordCashMovementAction } from "@/actions/erp";
import { AdminHeader, Section } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import { getOpenShift, getShiftReport, listDevices, listShifts } from "@/services/pos-shifts";
import { getOfflineQueueSummary, listOfflineTransactions } from "@/services/pos-offline";
import { getBranchOptions } from "@/services/locations";

export const metadata: Metadata = { title: "POS shifts & offline queue" };

export default async function ShiftsAdmin({ searchParams }: { searchParams: Promise<{ shift?: string; queue?: string }> }) {
  const user = await requireStaffPage("pos.shift");
  const sp = await searchParams;
  const [shifts, openShift, branches, devices, queue, offline] = await Promise.all([
    listShifts({ limit: 50 }),
    getOpenShift(user.id),
    getBranchOptions(),
    listDevices(30),
    getOfflineQueueSummary(),
    listOfflineTransactions({ status: sp.queue ?? "PENDING", limit: 50 }),
  ]);

  const shiftId = sp.shift && /^[0-9a-f-]{36}$/i.test(sp.shift) ? sp.shift : null;
  const report = shiftId ? await getShiftReport(shiftId).catch(() => null) : null;

  return (
    <>
      <AdminHeader
        title="POS shifts & offline queue"
        description="Cash drawer accountability and the queue of sales captured while a terminal was offline. Expected cash is always recomputed from the recorded movements — never typed in."
        actions={<Link className="btn btn-ghost" href="/admin/pos">POS</Link>}
      />

      <div className="grid gap-4 sm:grid-cols-4 mb-6">
        <Metric label="Your open shift" value={openShift ? "Open" : "None"} tone={openShift ? "ok" : "default"} />
        <Metric label="Drawer expected" value={openShift ? formatMoney(openShift.expectedCash) : "—"} />
        <Metric label="Offline queue" value={String(queue.pendingCount)} tone={queue.pendingCount > 0 ? "danger" : "ok"} />
        <Metric label="Needs a price check" value={String(queue.conflictCount)} tone={queue.conflictCount > 0 ? "danger" : "ok"} />
      </div>

      {openShift ? (
        <Section title="Your open shift" className="mb-6">
          <div className="grid gap-2 p-4 sm:grid-cols-4">
            <Fact label="Opened" value={formatDate(openShift.openedAt, true)} />
            <Fact label="Opening float" value={formatMoney(openShift.openingCash)} />
            <Fact label="Expected in drawer" value={formatMoney(openShift.expectedCash)} />
            <Fact label="Branch" value={openShift.branchName ?? "Head office"} />
          </div>
          <div className="grid gap-6 border-t border-line p-4 xl:grid-cols-2">
            <JsonForm action={recordCashMovementAction} className="grid gap-3 sm:grid-cols-2" resetOnSuccess>
              <input type="hidden" name="shiftId" value={openShift.id} />
              <div className="sm:col-span-2">
                <label className="label" htmlFor="cm-type">Movement *</label>
                <select id="cm-type" name="type" required className="input">
                  <option value="PAY_IN">Pay in — add cash to the drawer</option>
                  <option value="PAY_OUT">Pay out — remove cash from the drawer</option>
                </select>
              </div>
              <div><label className="label" htmlFor="cm-amount">Amount (₦) *</label><input id="cm-amount" name="amountNaira" type="number" min={0.01} step="0.01" required className="input" /></div>
              <div><label className="label" htmlFor="cm-reason">Reason *</label><input id="cm-reason" name="reason" required minLength={3} className="input" placeholder="e.g. bank deposit" /></div>
              <div className="sm:col-span-2"><label className="label" htmlFor="cm-ref">Reference</label><input id="cm-ref" name="reference" className="input" /></div>
              <div className="sm:col-span-2"><Submit>Record movement</Submit></div>
            </JsonForm>

            <JsonForm action={closeShiftAction} className="grid gap-3 sm:grid-cols-2">
              <input type="hidden" name="shiftId" value={openShift.id} />
              <div><label className="label" htmlFor="cs-actual">Counted cash (₦) *</label><input id="cs-actual" name="actualCashNaira" type="number" min={0} step="0.01" required className="input" /></div>
              <div><label className="label" htmlFor="cs-note">Closing note</label><input id="cs-note" name="note" className="input" placeholder="e.g. counted with supervisor" /></div>
              <div className="sm:col-span-2">
                <Submit confirm="Close this shift? You cannot reopen it afterwards.">Close shift</Submit>
                <p className="mt-2 text-xs text-faint">The variance between what you counted and the expected ₦{(openShift.expectedCash / 100).toFixed(2)} is stored on the shift record.</p>
              </div>
            </JsonForm>
          </div>
        </Section>
      ) : (
        <Section title="Open a shift" className="mb-6">
          <p className="px-4 pt-3 text-xs text-muted">Only one shift can be open per cashier at a time. Opening a shift records the float you started with.</p>
          <JsonForm action={openShiftAction} className="p-4 grid gap-3 sm:grid-cols-2" resetOnSuccess>
            <div><label className="label" htmlFor="os-float">Opening float (₦) *</label><input id="os-float" name="openingCashNaira" type="number" min={0} step="0.01" required className="input" /></div>
            <div>
              <label className="label" htmlFor="os-branch">Branch</label>
              <select id="os-branch" name="branchId" className="input">
                <option value="">Head office</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
            <div className="sm:col-span-2"><label className="label" htmlFor="os-note">Note</label><input id="os-note" name="note" className="input" /></div>
            <div className="sm:col-span-2"><Submit>Open shift</Submit></div>
          </JsonForm>
        </Section>
      )}

      {report ? (
        <Section title={`Shift report — ${report.shift.cashierName}`} className="mb-6" actions={<Link className="link text-sm" href="/admin/shifts">Back to list</Link>}>
          <div className="grid gap-2 p-4 sm:grid-cols-4">
            <Fact label="Opened" value={formatDate(report.shift.openedAt, true)} />
            <Fact label="Closed" value={report.shift.closedAt ? formatDate(report.shift.closedAt, true) : "Still open"} />
            <Fact label="Opening float" value={formatMoney(report.shift.openingCash)} />
            <Fact label="Branch" value={report.shift.branchName ?? "Head office"} />
          </div>
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Cash sales</th><th>Cash refunds</th><th>Pay-ins</th><th>Pay-outs</th><th>Expected</th><th>Counted</th><th>Variance</th></tr></thead>
              <tbody>
                <tr>
                  <td className="text-muted">{formatMoney(report.totals.cashSales)}</td>
                  <td className="text-muted">{formatMoney(report.totals.cashRefunds)}</td>
                  <td className="text-muted">{formatMoney(report.totals.payIns)}</td>
                  <td className="text-muted">{formatMoney(report.totals.payOuts)}</td>
                  <td className="font-medium">{formatMoney(report.shift.expectedCash)}</td>
                  <td className="font-medium">{report.shift.actualCash != null ? formatMoney(report.shift.actualCash) : "—"}</td>
                  <td className={(report.shift.discrepancy ?? 0) === 0 ? "text-success" : "text-danger"}>
                    {report.shift.discrepancy != null ? `${report.shift.discrepancy < 0 ? "short" : "over"} ${formatMoney(Math.abs(report.shift.discrepancy))}` : "—"}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div className="grid gap-6 border-t border-line p-4 xl:grid-cols-2">
            <div>
              <h3 className="mb-2 text-sm font-semibold text-muted">Drawer movements</h3>
              <ul className="space-y-1 text-sm text-muted">
                {report.movements.map((m) => (
                  <li key={m.id} className="flex justify-between gap-3">
                    <span>{formatDate(m.createdAt, true)} · {m.type.replace(/_/g, " ").toLowerCase()}{m.reason ? ` — ${m.reason}` : ""}</span>
                    <span className="whitespace-nowrap">{formatMoney(m.amount)}</span>
                  </li>
                ))}
                {!report.movements.length ? <li>No movements recorded.</li> : null}
              </ul>
            </div>
            <div>
              <h3 className="mb-2 text-sm font-semibold text-muted">Sales during the shift ({report.totals.saleCount})</h3>
              <ul className="space-y-1 text-sm text-muted">
                {report.sales.slice(0, 25).map((s) => (
                  <li key={s.id} className="flex justify-between gap-3">
                    <span className="font-mono text-xs">{s.number}{s.customerName ? ` — ${s.customerName}` : ""}</span>
                    <span className="whitespace-nowrap">{formatMoney(s.total)}</span>
                  </li>
                ))}
                {!report.sales.length ? <li>No sales recorded during this shift.</li> : null}
              </ul>
            </div>
          </div>
          <p className="border-t border-line px-4 py-3 text-xs text-faint">
            Expected cash is opening float + cash sales − cash refunds + pay-ins − pay-outs, recomputed from the recorded movements. Only cash legs appear here; card and transfer sales do not touch the drawer.
          </p>
        </Section>
      ) : null}

      <Section title="Shifts" className="mb-6">
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>Cashier</th><th>Branch</th><th>Opened</th><th>Closed</th><th>Opening</th><th>Expected</th><th>Counted</th><th>Variance</th><th>Sales</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {shifts.map((s) => (
                <tr key={s.id}>
                  <td className="font-medium">{s.cashierName}</td>
                  <td className="text-muted">{s.branchName ?? "Head office"}</td>
                  <td className="text-muted whitespace-nowrap">{formatDate(s.openedAt, true)}</td>
                  <td className="text-muted whitespace-nowrap">{s.closedAt ? formatDate(s.closedAt, true) : "—"}</td>
                  <td className="text-muted">{formatMoney(s.openingCash)}</td>
                  <td className="text-muted">{formatMoney(s.expectedCash)}</td>
                  <td className="text-muted">{s.actualCash != null ? formatMoney(s.actualCash) : "—"}</td>
                  <td className={(s.discrepancy ?? 0) === 0 ? "text-success" : s.discrepancy != null ? "text-danger" : "text-muted"}>
                    {s.discrepancy != null ? formatMoney(s.discrepancy) : "—"}
                  </td>
                  <td className="text-muted">{s.saleCount}</td>
                  <td><span className={`badge ${s.status === "OPEN" ? "badge-gold" : "badge-green"}`}>{s.status}</span></td>
                  <td><Link className="link text-xs" href={`/admin/shifts?shift=${s.id}`}>Report</Link></td>
                </tr>
              ))}
              {!shifts.length ? <tr><td colSpan={11} className="py-8 text-center text-muted">No shifts recorded yet.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Offline transaction queue" className="mb-6">
        <p className="px-4 pt-3 text-xs text-muted">
          Sales captured while a terminal had no connection. Each one is applied independently on sync: a replayed sale returns the stored receipt without touching stock or the ledger, and a price change produces a conflict for review rather than silently rewriting the amount.
        </p>
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>Captured</th><th>Device</th><th>Cashier</th><th>Total</th><th>Tender</th><th>Status</th><th>Order</th><th>Note</th></tr></thead>
            <tbody>
              {offline.map((t) => (
                <tr key={t.id}>
                  <td className="text-muted whitespace-nowrap">{formatDate(t.clientCreatedAt, true)}</td>
                  <td className="text-muted">{t.deviceName ?? t.deviceKey}</td>
                  <td className="text-muted">{t.cashierName ?? "—"}</td>
                  <td className="whitespace-nowrap">{t.total != null ? formatMoney(t.total) : "—"}</td>
                  <td className="text-muted">{t.tender}{t.providerVerified === false ? " · unverified" : ""}</td>
                  <td><span className={`badge ${t.status === "SYNCED" ? "badge-green" : t.status === "PENDING" ? "badge-gold" : ""}`}>{t.status}</span></td>
                  <td className="font-mono text-xs text-muted">{t.orderNumber ?? "—"}</td>
                  <td className="max-w-xs text-xs text-faint"><span className="line-clamp-2">{t.warning ?? ""}</span></td>
                </tr>
              ))}
              {!offline.length ? <tr><td colSpan={8} className="py-8 text-center text-muted">No offline transactions with this status.</td></tr> : null}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap gap-2 border-t border-line p-3">
          {["PENDING", "SYNCED", "CONFLICT", "FAILED"].map((s) => (
            <Link key={s} className={`btn btn-sm ${(sp.queue ?? "PENDING") === s ? "btn-gold" : "btn-outline"}`} href={`/admin/shifts?queue=${s}`}>
              {s} {queue.byStatus[s] ? `(${queue.byStatus[s].count})` : ""}
            </Link>
          ))}
        </div>
      </Section>

      <Section title="Registered POS devices">
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>Device</th><th>Key</th><th>Last seen</th><th>Status</th></tr></thead>
            <tbody>
              {devices.map((d) => (
                <tr key={d.id}>
                  <td className="font-medium">{d.name}</td>
                  <td className="font-mono text-xs text-faint">{d.deviceKey.slice(0, 12)}…</td>
                  <td className="text-muted whitespace-nowrap">{d.lastSeenAt ? formatDate(d.lastSeenAt, true) : "Never"}</td>
                  <td><span className={`badge ${d.isActive ? "badge-green" : ""}`}>{d.isActive ? "Active" : "Inactive"}</span></td>
                </tr>
              ))}
              {!devices.length ? <tr><td colSpan={4} className="py-8 text-center text-muted">No POS devices registered yet.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Section>
    </>
  );
}

function Metric({ label, value, tone = "default" }: { label: string; value: string; tone?: "default" | "ok" | "danger" }) {
  return (
    <div className="rounded-xl border border-line bg-card p-4">
      <div className="text-xs uppercase tracking-wide text-faint">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${tone === "danger" ? "text-danger" : tone === "ok" ? "text-success" : ""}`}>{value}</div>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs uppercase tracking-wide text-faint">{label}</div>
      <div className="mt-0.5 font-medium">{value}</div>
    </div>
  );
}
