"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { runAction, str, type ActionState } from "@/lib/action";
import { endSession, getClientIp, requireUserAction, safeNext, SESSION_COOKIE, startSession } from "@/lib/auth/session";
import { AppError, AuthOperationError } from "@/lib/errors";
import { normalizeNigerianPhone } from "@/lib/nigeria";
import { enforceRateLimit } from "@/lib/rate-limit";
import { emailSchema, loginSchema, passwordSchema, registerSchema } from "@/lib/validation";
import { adoptGuestCart } from "@/lib/viewer";
import { audit } from "@/services/audit";
import {
  authenticate,
  changePassword,
  getUserContext,
  registerCustomer,
  requestPasswordReset,
  resendVerification,
  resetPasswordDetailed,
} from "@/services/auth";

export async function loginAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  let target = "/account";
  const res = await runAction(
    async () => {
      const ip = await getClientIp();
      const input = loginSchema.parse({ email: str(fd, "email"), password: String(fd.get("password") ?? "") });
      await enforceRateLimit(`login:ip:${ip}`, 20, 600);
      await enforceRateLimit(
        `login:email:${input.email}`,
        8,
        600,
        "Too many sign-in attempts for this account. Please wait 10 minutes and try again.",
      );
      const user = await authenticate(input.email, input.password);
      await startSession(user.id);
      await adoptGuestCart(user.id);
      const isStaff = (await getUserContext(user.id))?.isStaff ?? false;
      target = safeNext(str(fd, "next"), isStaff ? "/admin" : "/account");
    },
    { scope: "auth.login" },
  );
  if (res.ok) redirect(target);
  return res;
}

export async function registerAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  let target = "/account?welcome=1";
  const res = await runAction(
    async () => {
      await enforceRateLimit(
        `register:${await getClientIp()}`,
        6,
        3600,
        "Too many sign-ups from this network. Please wait a little while before creating another account.",
      );
      const input = registerSchema.parse({
        name: str(fd, "name"),
        email: str(fd, "email"),
        phone: str(fd, "phone"),
        password: String(fd.get("password") ?? ""),
      });
      if (fd.get("terms") !== "on") {
        throw new AppError("Please accept the Terms & Conditions to create an account.", "AUTH_REGISTRATION_VALIDATION_FAILED", 400, undefined, {
          category: "AUTH",
          retryable: false,
          description: "Creating an AVALON account requires accepting the Terms & Conditions and Privacy Policy.",
          action: "Tick the agreement checkbox and submit the registration form again.",
          fieldErrors: { terms: "Accept the terms to continue." },
        });
      }
      const normalizedPhone = input.phone ? normalizeNigerianPhone(input.phone) : null;
      if (input.phone && !normalizedPhone) {
        throw new AppError("Enter a valid Nigerian mobile phone number.", "AUTH_REGISTRATION_VALIDATION_FAILED", 400, undefined, {
          category: "AUTH",
          retryable: false,
          fieldErrors: { phone: "Enter a valid Nigerian mobile phone number (e.g. 0803 123 4567)." },
        });
      }
      const user = await registerCustomer({
        name: input.name,
        email: input.email,
        password: input.password,
        phone: normalizedPhone,
      });
      await startSession(user.id);
      await adoptGuestCart(user.id);
      const isStaff = (await getUserContext(user.id))?.isStaff ?? false;
      target = safeNext(str(fd, "next"), isStaff ? "/admin" : "/account?welcome=1");
    },
    { scope: "auth.register" },
  );
  if (res.ok) redirect(target);
  return res;
}

export async function logoutAction(): Promise<void> {
  await endSession();
  redirect("/");
}

export async function forgotPasswordAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(
    async () => {
      const email = emailSchema.parse(str(fd, "email"));
      await enforceRateLimit(`forgot:${await getClientIp()}`, 5, 900);
      await enforceRateLimit(`forgot:email:${email}`, 3, 900);
      await requestPasswordReset(email);
      // Same response whether or not the account exists, so emails cannot be enumerated.
      return { message: "If an account exists for that email, a reset link is on its way. It expires in 60 minutes." };
    },
    { scope: "auth.forgot-password" },
  );
}

export async function resetPasswordAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    async () => {
      await enforceRateLimit(`reset:${await getClientIp()}`, 10, 900);
      const password = passwordSchema.parse(String(fd.get("password") ?? ""));
      if (password !== String(fd.get("confirm") ?? "")) {
        throw new AppError("The two passwords do not match.", "AUTH_PASSWORD_RESET_FAILED", 400, undefined, {
          category: "AUTH",
          retryable: false,
          description: "The password and confirmation password entered did not match.",
          action: "Re-enter the same new password in both fields.",
          fieldErrors: { confirm: "Passwords must match." },
        });
      }
      const outcome = await resetPasswordDetailed(str(fd, "token"), password);
      if (!outcome.ok) {
        if (outcome.code === "AUTH_TOKEN_EXPIRED") {
          throw new AuthOperationError(
            "This password reset link has expired.",
            "AUTH_TOKEN_EXPIRED",
            410,
            {
              retryable: false,
              description: "Password reset links expire after 60 minutes for your account's security.",
              action: "Open 'Forgot password' and request a fresh reset link.",
            },
          );
        }
        throw new AuthOperationError(
          outcome.reason === "already_used"
            ? "This password reset link has already been used."
            : "This password reset link is invalid.",
          "AUTH_TOKEN_INVALID",
          400,
          {
            retryable: false,
            description:
              outcome.reason === "already_used"
                ? "Each password reset link can only be used once."
                : "No matching password reset request was found for this link.",
            action: "Sign in with your updated password or request a new reset link.",
          },
        );
      }
    },
    { scope: "auth.reset-password" },
  );
  if (res.ok) redirect("/login?reset=1");
  return res;
}

export async function resendVerificationAction(): Promise<ActionState> {
  return runAction(
    async () => {
      const user = await requireUserAction();
      if (user.emailVerified) return { message: "Your email is already verified." };
      await enforceRateLimit(
        `verify:${user.id}`,
        3,
        900,
        "A verification email was sent recently. Please check your inbox or try again in a few minutes.",
      );
      await resendVerification(user.id);
      return { message: `Verification email sent to ${user.email}.` };
    },
    { scope: "auth.resend-verification" },
  );
}

export async function changePasswordAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(
    async () => {
      const user = await requireUserAction();
      await enforceRateLimit(`pwd:${user.id}`, 6, 900);
      const next = passwordSchema.parse(String(fd.get("password") ?? ""));
      if (next !== String(fd.get("confirm") ?? "")) {
        throw new AppError("The two new passwords do not match.", "VALIDATION_ERROR", 400, undefined, {
          fieldErrors: { confirm: "New passwords must match." },
        });
      }
      await changePassword(user.id, String(fd.get("current") ?? ""), next, (await cookies()).get(SESSION_COOKIE)?.value);
      await audit({ actorId: user.id, action: "auth.password_change", entityType: "user", entityId: user.id, ip: await getClientIp() });
      return { message: "Password updated. Other devices have been signed out." };
    },
    { scope: "auth.change-password" },
  );
}
