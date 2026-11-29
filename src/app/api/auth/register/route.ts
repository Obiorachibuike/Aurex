import { handleAuthRoute, parseJsonBody } from "@/lib/auth/route-handler";
import { safeNext, startSession } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { normalizeNigerianPhone } from "@/lib/nigeria";
import { enforceRateLimit } from "@/lib/rate-limit";
import { registerSchema } from "@/lib/validation";
import { adoptGuestCart } from "@/lib/viewer";
import { getUserContext, registerCustomer } from "@/services/auth";

export async function POST(req: Request) {
  return handleAuthRoute(req, "api.auth.register", async ({ ip }) => {
    await enforceRateLimit(
      `register:${ip}`,
      6,
      3600,
      "Too many sign-ups from this network. Please wait before creating another account.",
    );
    const body = await parseJsonBody(req);
    const input = registerSchema.parse({
      name: typeof body.name === "string" ? body.name.trim() : "",
      email: typeof body.email === "string" ? body.email.trim() : "",
      phone: typeof body.phone === "string" ? body.phone.trim() : "",
      password: typeof body.password === "string" ? body.password : "",
    });
    if (body.terms === false) {
      throw new AppError("Please accept the Terms & Conditions to create an account.", "AUTH_REGISTRATION_VALIDATION_FAILED", 400, undefined, {
        category: "AUTH",
        retryable: false,
        fieldErrors: { terms: "Accept the terms to continue." },
      });
    }
    const normalizedPhone = input.phone ? normalizeNigerianPhone(input.phone) : null;
    if (input.phone && !normalizedPhone) {
      throw new AppError("Enter a valid Nigerian mobile phone number.", "AUTH_REGISTRATION_VALIDATION_FAILED", 400, undefined, {
        category: "AUTH",
        retryable: false,
        fieldErrors: { phone: "Enter a valid Nigerian mobile phone number." },
      });
    }
    const user = await registerCustomer({
      name: input.name,
      email: input.email,
      password: input.password,
      phone: normalizedPhone,
    });
    const session = await startSession(user.id);
    await adoptGuestCart(user.id);
    const ctx = await getUserContext(user.id);
    const redirectTo = safeNext(
      typeof body.next === "string" ? body.next : undefined,
      ctx?.isStaff ? "/admin" : "/account?welcome=1",
    );
    return {
      status: 201,
      data: {
        user: ctx,
        expiresAt: session.expiresAt.toISOString(),
        redirectTo,
      },
    };
  });
}
