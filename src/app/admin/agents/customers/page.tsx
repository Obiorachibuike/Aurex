import type { Metadata } from "next";
import Link from "next/link";
import { AdminHeader, Section, Stat } from "@/components/admin/bits";
import { StatusBadge } from "@/components/ui/bits";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { getCustomerAgentQueue } from "@/services/agents";

export const metadata: Metadata = { title: "Customer Agent" };

const excerpt = (text: string, max = 90) => (text.length > max ? `${text.slice(0, max).trimEnd()}…` : text);
const contactLine = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");

export default async function CustomerAgentPage() {
  await requireStaffPage("agents.customers");
  const q = await getCustomerAgentQueue();
  return (
    <>
      <AdminHeader
        title="Customer Agent"
        description="Support tickets, unanswered questions and wholesale applications waiting for a response."
      />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-5">
        <Stat label="Open tickets" value={q.openTickets} hint="not yet picked up" href="/admin/support" tone={q.openTickets > 0 ? "warn" : undefined} />
        <Stat label="In progress" value={q.inProgressTickets} hint="tickets being handled" href="/admin/support" />
        <Stat label="Unanswered questions" value={q.pendingQuestions} hint="product Q&A waiting" href="/admin/questions" tone={q.pendingQuestions > 0 ? "warn" : undefined} />
        <Stat label="Wholesale pending" value={q.wholesalePending} hint="applications to review" href="/admin/customers?segment=pending" tone={q.wholesalePending > 0 ? "warn" : undefined} />
        <Stat label="New customers" value={q.newCustomers7d} hint="joined in the last 7 days" href="/admin/customers" />
      </div>

      <Section
        title="Support tickets"
        actions={<Link href="/admin/support" className="text-sm font-medium text-gold-bright hover:text-gold">Support inbox →</Link>}
      >
        {q.tickets.length ? (
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Ticket</th><th>Subject</th><th>Customer</th><th>Status</th><th>Assigned</th><th>Waiting since</th></tr></thead>
              <tbody>
                {q.tickets.map((t) => (
                  <tr key={t.id}>
                    <td><Link href={`/admin/support/${t.id}`} className="font-medium hover:text-gold-bright">{t.number}</Link></td>
                    <td>{excerpt(t.subject, 60)}</td>
                    <td>
                      <span className="font-medium">{t.name ?? "—"}</span>
                      {contactLine(t.email, t.phone) ? <div className="text-xs text-faint">{contactLine(t.email, t.phone)}</div> : null}
                    </td>
                    <td><StatusBadge status={t.status} /></td>
                    <td>{t.assigneeName ?? <span className="text-faint">Unassigned</span>}</td>
                    <td className="text-muted">{formatDate(t.createdAt, true)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="p-5 text-sm text-faint">No open support tickets — inbox zero.</p>
        )}
      </Section>

      <Section
        title="Unanswered product questions"
        actions={<Link href="/admin/questions" className="text-sm font-medium text-gold-bright hover:text-gold">Open Q&amp;A →</Link>}
      >
        {q.questions.length ? (
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Customer</th><th>Product</th><th>Question</th><th>Asked</th></tr></thead>
              <tbody>
                {q.questions.map((row) => (
                  <tr key={row.id}>
                    <td><span className="font-medium">{row.authorName}</span>{row.email ? <div className="text-xs text-faint">{row.email}</div> : null}</td>
                    <td>{row.productName}</td>
                    <td className="text-muted">{excerpt(row.question)}</td>
                    <td className="text-muted">{formatDate(row.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="p-5 text-sm text-faint">Every customer question has been answered.</p>
        )}
      </Section>

      <Section
        title="Wholesale applications pending"
        actions={<Link href="/admin/customers?segment=pending" className="text-sm font-medium text-gold-bright hover:text-gold">Review applications →</Link>}
      >
        {q.wholesaleApplications.length ? (
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Business</th><th>Applicant</th><th>Phone</th><th>State</th><th>Applied</th></tr></thead>
              <tbody>
                {q.wholesaleApplications.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <Link href={`/admin/customers/${row.userId}`} className="font-medium hover:text-gold-bright">{row.businessName}</Link>
                      <div className="text-xs text-faint">{row.businessType}</div>
                    </td>
                    <td><span className="font-medium">{row.applicantName}</span><div className="text-xs text-faint">{row.applicantEmail}</div></td>
                    <td className="text-muted">{row.phone}</td>
                    <td>{row.state}</td>
                    <td className="text-muted">{formatDate(row.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="p-5 text-sm text-faint">No wholesale applications are waiting for review.</p>
        )}
      </Section>
    </>
  );
}
