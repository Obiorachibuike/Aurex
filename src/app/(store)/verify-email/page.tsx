import { CheckCircle2, Clock, XCircle } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { verifyEmailDetailed } from "@/services/auth";

export const metadata: Metadata = { title: "Verify your email", robots: { index: false }, referrer: "no-referrer" };

export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const token = (await searchParams).token ?? "";
  const result = token
    ? await verifyEmailDetailed(token)
    : { ok: false as const, code: "AUTH_TOKEN_INVALID" as const, reason: "not_found" as const };

  const isExpired = !result.ok && result.reason === "expired";
  const isUsed = !result.ok && result.reason === "already_used";

  return (
    <div className="container-x max-w-md py-16 text-center">
      {result.ok ? (
        <CheckCircle2 className="mx-auto size-12 text-success" aria-hidden />
      ) : isExpired ? (
        <Clock className="mx-auto size-12 text-warning" aria-hidden />
      ) : (
        <XCircle className="mx-auto size-12 text-danger" aria-hidden />
      )}
      <h1 className="mt-5 text-2xl font-semibold">
        {result.ok
          ? "Email verified"
          : isExpired
            ? "Verification link expired"
            : isUsed
              ? "Email already verified"
              : "Invalid verification link"}
      </h1>
      <p className="mt-2 text-sm text-muted">
        {result.ok
          ? "Thank you — your email address is confirmed and ready to use."
          : isUsed
            ? "This verification link has already been used. You can proceed directly to your account."
            : isExpired
              ? "This verification link has expired. Sign in to your account to request a fresh verification email."
              : "This verification link is invalid or incomplete. Sign in to your account to request a fresh verification email."}
      </p>
      {!result.ok ? <p className="mt-2 font-mono text-xs text-faint">Code: {result.code}</p> : null}
      <Link href="/account" className="btn btn-gold mt-7">
        Go to my account
      </Link>
    </div>
  );
}
