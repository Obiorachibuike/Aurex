import type { Metadata } from "next";
import Link from "next/link";
import { importContactsAction } from "@/actions/crm-directory";
import { AdminHeader, Section } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { permissionGranted } from "@/lib/auth/permissions";
import { formatDate } from "@/lib/utils";
import { listCustomerImportBatches } from "@/services/crm-directory";

export const metadata: Metadata = { title: "Customer imports" };

export default async function CustomerImports() {
  const user = await requireStaffPage("customers.view");
  const batches = await listCustomerImportBatches();
  const canImport = permissionGranted(user.permissions, "customers.manage") || permissionGranted(user.permissions, "customers.create");
  return (
    <>
      <AdminHeader title="Customer imports" description="CSV imports preserve per-row evidence. Existing email or phone matches are skipped, never merged automatically." actions={<Link className="btn btn-sm btn-ghost" href="/admin/crm/contacts">Back to directory</Link>} />
      {canImport ? (
        <Section title="Upload CSV" className="mb-6">
          <JsonForm action={importContactsAction} className="space-y-4 p-5">
            <div><label className="label" htmlFor="customer-csv">CSV file *</label><input id="customer-csv" name="file" type="file" accept=".csv,text/csv" className="input" required /></div>
            <p className="text-sm text-muted">Required: <code className="font-mono">name</code> and at least one of <code className="font-mono">email</code> or <code className="font-mono">phone</code>. Optional: <code className="font-mono">whatsapp</code>, <code className="font-mono">tags</code>, <code className="font-mono">notes</code>, <code className="font-mono">marketing_opt_in</code>. Maximum 5,000 rows / 5 MB.</p>
            <div className="max-w-full overflow-x-auto rounded-lg border border-line bg-surface p-3 font-mono text-xs [overflow-wrap:anywhere]">name,email,phone,whatsapp,tags,marketing_opt_in,notes<br />Ada Okafor,ada@example.com,08030000000,,VIP;Lagos,yes,Prefers email</div>
            <Submit className="btn-sm">Import contacts</Submit>
          </JsonForm>
        </Section>
      ) : null}
      <Section title="Recent import batches">
        <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>File</th><th>Status</th><th className="text-right">Rows</th><th className="text-right">Created</th><th className="text-right">Skipped</th><th className="text-right">Errors</th><th>Started</th></tr></thead><tbody>
          {batches.map((batch) => <tr key={batch.id}><td>{batch.fileName}</td><td>{batch.status}</td><td className="text-right">{batch.totalRows}</td><td className="text-right">{batch.createdRows}</td><td className="text-right">{batch.skippedRows}</td><td className="text-right">{batch.errorRows}</td><td className="text-muted">{formatDate(batch.createdAt)}</td></tr>)}
          {!batches.length ? <tr><td colSpan={7} className="py-8 text-center text-muted">No customer imports yet.</td></tr> : null}
        </tbody></table></div>
      </Section>
    </>
  );
}
