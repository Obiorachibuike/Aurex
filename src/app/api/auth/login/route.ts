import { handleAuthRoute, parseJsonBody } from "@/lib/auth/route-handler";
import { safeNext, startSession } from "@/lib/auth/session";
import { enforceRateLimit } from "@/lib/rate-limit";
import { loginSchema } from "@/lib/validation";
import { adoptGuestCart } from "@/lib/viewer";
import { authenticate, getUserContext } from "@/services/auth";

export async function POST(req: Request) {
  return handleAuthRoute(req, "api.auth.login", async ({ ip }) => {
    const body = await parseJsonBody(req);
    const input = loginSchema.parse({
      email: typeof body.email === "string" ? body.email.trim() : "",
      password: typeof body.password === "string" ? body.password : "",
    });
    await enforceRateLimit(`login:ip:${ip}`, 20, 600);
    await enforceRateLimit(
      `login:email:${input.email}`,
      8,
      600,
      "Too many sign-in attempts for this account. Please wait 10 minutes and try again.",
    );
    const user = await authenticate(input.email, input.password);
    const session = await startSession(user.id);
    await adoptGuestCart(user.id);
    const ctx = await getUserContext(user.id);
    const redirectTo = safeNext(
      typeof body.next === "string" ? body.next : undefined,
      ctx?.isStaff ? "/admin" : "/account",
    );
    return {
      data: {
        user: ctx,
        expiresAt: session.expiresAt.toISOString(),
        redirectTo,
      },
    };
  });
}
