import { handleAuthRoute, parseJsonBody } from "@/lib/auth/route-handler";
import { enforceRateLimit } from "@/lib/rate-limit";
import { emailSchema } from "@/lib/validation";
import { requestPasswordReset } from "@/services/auth";

export async function POST(req: Request) {
  return handleAuthRoute(req, "api.auth.forgot-password", async ({ ip }) => {
    const body = await parseJsonBody(req);
    const email = emailSchema.parse(typeof body.email === "string" ? body.email.trim() : "");
    await enforceRateLimit(`forgot:${ip}`, 5, 900);
    await enforceRateLimit(`forgot:email:${email}`, 3, 900);
    await requestPasswordReset(email);
    return {
      data: {
        message: "If an account exists for that email, a reset link is on its way. It expires in 60 minutes.",
      },
    };
  });
}
