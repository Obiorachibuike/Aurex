import { z } from "zod";
import { getCurrentSession } from "@/lib/auth/session";
import { AppError, ForbiddenError, RateLimitError, UnauthorizedError } from "@/lib/errors";
import { isSameOrigin, jsonError } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { hasPermission } from "@/services/auth";
import { getAnalystMessages, listAnalystConversations, MAX_ANALYST_MESSAGE, runAnalystTurn } from "@/services/ai/analyst";
import { getSetting } from "@/services/settings";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const noStore = { "Cache-Control": "no-store" };

/** Conversation list + history for the signed-in staff member. */
export async function GET(req: Request) {
  try {
    const session = await getCurrentSession();
    if (session.status !== "active") throw new UnauthorizedError();
    if (!hasPermission(session.user, "ai.analyst")) throw new ForbiddenError("Your role does not include access to the AI business analyst.", "AI_ANALYST_FORBIDDEN");

    const url = new URL(req.url);
    const conversationId = url.searchParams.get("conversationId");
    const ai = await getSetting("ai");
    if (conversationId) {
      return Response.json({ messages: await getAnalystMessages(conversationId, session.user.id) }, { headers: noStore });
    }
    return Response.json(
      {
        conversations: await listAnalystConversations(session.user.id),
        providerConfigured: ai.provider !== "builtin",
        provider: ai.provider,
      },
      { headers: noStore },
    );
  } catch (e) {
    return jsonError(e, "analyst.get", { req, audience: "admin" });
  }
}

const bodySchema = z.object({
  text: z.string().trim().min(1).max(MAX_ANALYST_MESSAGE),
  conversationId: z.string().uuid().optional(),
});

export async function POST(req: Request) {
  try {
    if (!isSameOrigin(req)) throw new ForbiddenError("Cross-site requests are not allowed.", "CSRF_REJECTED");
    const session = await getCurrentSession();
    if (session.status !== "active") throw new UnauthorizedError();
    if (!hasPermission(session.user, "ai.analyst")) throw new ForbiddenError("Your role does not include access to the AI business analyst.", "AI_ANALYST_FORBIDDEN");

    const limit = await rateLimit(`analyst:${session.user.id}`, 30, 60);
    if (!limit.allowed) throw new RateLimitError("You are asking questions very quickly. Please wait a moment.");

    const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new AppError("Enter a question to ask the analyst.", "ANALYST_QUESTION_INVALID", 400);

    const result = await runAnalystTurn({ user: session.user, text: parsed.data.text, conversationId: parsed.data.conversationId ?? null });
    return Response.json(result, { headers: noStore });
  } catch (e) {
    return jsonError(e, "analyst.post", { req, audience: "admin" });
  }
}
