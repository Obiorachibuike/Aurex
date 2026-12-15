import type { Metadata } from "next";
import Link from "next/link";
import { moderateProductQuestionAction } from "@/actions/product-questions";
import { AdminHeader, Section } from "@/components/admin/bits";
import { JsonForm } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { listQuestionsForModeration } from "@/services/product-questions";

export const metadata: Metadata = { title: "Product Q&A" };

export default async function ProductQuestionsAdmin({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const user = await requireStaffPage("marketing.manage");
  const sp = await searchParams;
  const status = sp.status ?? "PENDING";
  const questions = await listQuestionsForModeration(user, { status });
  return (
    <>
      <AdminHeader title="Product Q&A" description="Answer customer questions before they appear on the storefront. Verified-purchase badges are derived from real order history." />
      <div className="mb-4 flex flex-wrap gap-2">
        {["PENDING", "PUBLISHED", "REJECTED", "ALL"].map((item) => <Link key={item} href={`/admin/questions?status=${item}`} className={`btn btn-sm ${status === item ? "btn-gold" : "btn-outline"}`}>{item}</Link>)}
      </div>
      <Section title={`${status.toLowerCase().replace(/^./, (c) => c.toUpperCase())} questions`}>
        <div className="divide-y divide-line">
          {questions.map(({ question, productName, productSlug, userName }) => (
            <article key={question.id} className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <Link href={`/products/${productSlug}`} className="font-medium hover:text-gold-bright">{productName}</Link>
                  <p className="mt-1 text-xs text-faint">{question.authorName}{userName ? ` · account ${userName}` : " · guest"} · {formatDate(question.createdAt)}{question.isVerifiedPurchase ? " · verified purchase" : ""}</p>
                </div>
                <span className={`badge ${question.status === "PUBLISHED" ? "badge-green" : question.status === "REJECTED" ? "badge-red" : ""}`}>{question.status}</span>
              </div>
              <p className="mt-3 text-sm">{question.question}</p>
              {question.answer ? <p className="mt-3 rounded-lg border border-line p-3 text-sm text-muted"><strong className="text-foreground">Answer:</strong> {question.answer}</p> : null}
              {question.status === "PENDING" ? (
                <JsonForm action={moderateProductQuestionAction} className="mt-4 grid gap-3">
                  <input type="hidden" name="id" value={question.id} />
                  <div><label className="label" htmlFor={`answer-${question.id}`}>Public answer</label><textarea id={`answer-${question.id}`} name="answer" rows={3} className="input" placeholder="Answer the customer's question clearly and factually." /></div>
                  <div><label className="label" htmlFor={`note-${question.id}`}>Internal moderation note</label><input id={`note-${question.id}`} name="moderationNote" className="input" /></div>
                  <div className="flex gap-2"><button className="btn btn-sm btn-outline" name="decision" value="REJECTED" type="submit">Reject</button><button className="btn btn-sm" name="decision" value="PUBLISHED" type="submit">Publish answer</button></div>
                </JsonForm>
              ) : null}
            </article>
          ))}
          {!questions.length ? <p className="p-6 text-sm text-muted">No questions in this queue.</p> : null}
        </div>
      </Section>
    </>
  );
}
