import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { registerAction } from "@/actions/auth";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { safeNext } from "@/lib/auth/session";
import { getViewer } from "@/lib/viewer";
import { googleOAuthConfig } from "@/lib/google-oauth";

export const metadata: Metadata = { title: "Create an account", robots: { index: false } };

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ next?: string; email?: string }> }) {
  const sp = await searchParams;
  const { user } = await getViewer();
  const next = safeNext(sp.next, "");
  if (user) redirect(next || (user.isStaff ? "/admin" : "/account"));
  const prefillEmail = typeof sp.email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sp.email) ? sp.email : "";
  const googleEnabled = googleOAuthConfig().configured;
  return (
    <div className="container-x max-w-md py-12 sm:py-16">
      <h1 className="text-3xl font-semibold">Create your account</h1>
      <p className="mt-2 text-sm text-muted">Track orders, save addresses and apply for wholesale pricing.</p>
      {googleEnabled ? <Link href={`/api/auth/google${next ? `?next=${encodeURIComponent(next)}` : ""}`} className="btn btn-outline mt-5 w-full justify-center">Continue with Google</Link> : <button type="button" disabled className="btn btn-outline mt-5 w-full justify-center opacity-60">Continue with Google · not configured</button>}
      {googleEnabled ? <div className="my-4 flex items-center gap-3 text-xs text-faint"><span className="h-px flex-1 bg-line" />or create with email<span className="h-px flex-1 bg-line" /></div> : null}
      <ActionForm action={registerAction} className="panel mt-6 space-y-4 p-5">
        <input type="hidden" name="next" value={next} />
        <div>
          <label htmlFor="name" className="label">Full name</label>
          <input id="name" name="name" required minLength={2} autoComplete="name" className="input" />
        </div>
        <div>
          <label htmlFor="email" className="label">Email address</label>
          <input id="email" name="email" type="email" required autoComplete="email" defaultValue={prefillEmail} className="input" />
        </div>
        <div>
          <label htmlFor="phone" className="label">Phone number (optional)</label>
          <input id="phone" name="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" className="input" />
        </div>
        <div>
          <label htmlFor="password" className="label">Password</label>
          <input id="password" name="password" type="password" required minLength={10} autoComplete="new-password" aria-describedby="pw-hint" className="input" />
          <p id="pw-hint" className="hint">At least 10 characters, with a letter and a number.</p>
        </div>
        <label className="flex items-start gap-2.5 text-sm text-muted">
          <input type="checkbox" name="terms" required className="check mt-0.5" />
          <span>I agree to the <Link href="/policies/terms" className="link" target="_blank">terms</Link> and <Link href="/policies/privacy" className="link" target="_blank">privacy policy</Link>.</span>
        </label>
        <SubmitButton className="w-full" pendingLabel="Creating your account…">Create account</SubmitButton>
      </ActionForm>
      <p className="mt-5 text-center text-sm text-muted">Already have an account? <Link href={`/login${next ? `?next=${encodeURIComponent(next)}` : ""}`} className="link">Sign in</Link></p>
    </div>
  );
}
