import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { loginAction } from "@/actions/auth";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { safeNext } from "@/lib/auth/session";
import { getViewer } from "@/lib/viewer";
import { googleOAuthConfig } from "@/lib/google-oauth";

export const metadata: Metadata = { title: "Sign in", robots: { index: false } };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; reset?: string; reason?: string }> }) {
  const sp = await searchParams;
  const { user } = await getViewer();
  if (user) redirect(safeNext(sp.next, user.isStaff ? "/admin" : "/account"));
  const next = safeNext(sp.next, "");
  const googleEnabled = googleOAuthConfig().configured;
  return (
    <div className="container-x max-w-md py-12 sm:py-16">
      <h1 className="text-3xl font-semibold">Sign in</h1>
      <p className="mt-2 text-sm text-muted">Welcome back. Sign in to see your orders, addresses and saved items.</p>
      {sp.reason === "auth-required" ? <p role="status" className="mt-5 rounded-lg border border-gold/40 bg-gold/10 px-3.5 py-2.5 text-sm">Please sign in or create an account to continue to checkout. Your cart will be kept.</p> : null}
      {sp.reason === "google-config" ? <p role="alert" className="mt-5 rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-sm">Google sign-in is not configured yet. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in the server environment.</p> : null}
      {sp.reason && sp.reason.startsWith("google-") && sp.reason !== "google-config" ? <p role="alert" className="mt-5 rounded-lg border border-danger/30 bg-danger/5 px-3.5 py-2.5 text-sm">Google sign-in could not be completed. Please try again, or use your email and password.</p> : null}
      {sp.reset ? <p role="status" className="mt-5 rounded-lg border border-success/40 bg-success/10 px-3.5 py-2.5 text-sm text-success-ink">Your password has been changed. Sign in with the new password.</p> : null}
      {googleEnabled ? <Link href={`/api/auth/google${next ? `?next=${encodeURIComponent(next)}` : ""}`} className="btn btn-outline mt-5 w-full justify-center">Continue with Google</Link> : <button type="button" disabled className="btn btn-outline mt-5 w-full justify-center opacity-60">Continue with Google · not configured</button>}
      {googleEnabled ? <div className="my-4 flex items-center gap-3 text-xs text-faint"><span className="h-px flex-1 bg-line" />or use email and password<span className="h-px flex-1 bg-line" /></div> : null}
      <ActionForm action={loginAction} className="panel mt-6 space-y-4 p-5">
        <input type="hidden" name="next" value={next} />
        <div>
          <label htmlFor="email" className="label">Email address</label>
          <input id="email" name="email" type="email" required autoComplete="email" autoFocus className="input" />
        </div>
        <div>
          <div className="flex items-baseline justify-between">
            <label htmlFor="password" className="label">Password</label>
            <Link href="/forgot-password" className="link text-xs">Forgot password?</Link>
          </div>
          <input id="password" name="password" type="password" required autoComplete="current-password" className="input" />
        </div>
        <SubmitButton className="w-full" pendingLabel="Signing in…">Sign in</SubmitButton>
      </ActionForm>
      <p className="mt-5 text-center text-sm text-muted">
        New to AVALON? <Link href={`/register${next ? `?next=${encodeURIComponent(next)}` : ""}`} className="link">Create an account</Link>
      </p>
    </div>
  );
}
