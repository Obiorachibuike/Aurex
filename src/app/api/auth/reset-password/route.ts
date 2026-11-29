import { handleAuthRoute, parseJsonBody } from "@/lib/auth/route-handler";
import { AppError, AuthOperationError } from "@/lib/errors";
import { enforceRateLimit } from "@/lib/rate-limit";
import { passwordSchema } from "@/lib/validation";
import { resetPasswordDetailed } from "@/services/auth";

export async function POST(req: Request) {
  return handleAuthRoute(req, "api.auth.reset-password", async ({ ip }) => {
    await enforceRateLimit(`reset:${ip}`, 10, 900);
    const body = await parseJsonBody(req);
    const password = passwordSchema.parse(typeof body.password === "string" ? body.password : "");
    const confirm = typeof body.confirm === "string" ? body.confirm : password;
    if (password !== confirm) {
      throw new AppError("The two passwords do not match.", "AUTH_PASSWORD_RESET_FAILED", 400, undefined, {
        category: "AUTH",
        retryable: false,
        fieldErrors: { confirm: "Passwords must match." },
      });
    }
    const token = typeof body.token === "string" ? body.token.trim() : "";
    const outcome = await resetPasswordDetailed(token, password);
    if (!outcome.ok) {
      if (outcome.code === "AUTH_TOKEN_EXPIRED") {
        throw new AuthOperationError("This password reset link has expired.", "AUTH_TOKEN_EXPIRED", 410, {
          retryable: false,
          description: "Password reset links expire after 60 minutes.",
          action: "Request a new password reset link.",
        });
      }
      throw new AuthOperationError(
        outcome.reason === "already_used"
          ? "This password reset link has already been used."
          : "This password reset link is invalid.",
        "AUTH_TOKEN_INVALID",
        400,
        {
          retryable: false,
          action: "Sign in with your new password or request a fresh reset link.",
        },
      );
    }
    return { data: { message: "Password updated. Please sign in with your new password." } };
  });
}
