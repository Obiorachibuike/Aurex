import { handleAuthRoute } from "@/lib/auth/route-handler";
import { endSession, getCurrentSession } from "@/lib/auth/session";
import { AuthOperationError } from "@/lib/errors";

export async function GET(req: Request) {
  return handleAuthRoute(req, "api.auth.session", async () => {
    const session = await getCurrentSession();
    if (session.status === "expired") {
      throw new AuthOperationError("Your session has expired. Please sign in again.", "AUTH_SESSION_EXPIRED", 401, {
        retryable: false,
        description: "The session cookie referenced an expired session record.",
        action: "Sign in again to start a new session.",
      });
    }
    return {
      data: {
        authenticated: session.status === "active",
        status: session.status,
        user: session.status === "active" ? session.user : null,
      },
    };
  });
}

export async function DELETE(req: Request) {
  return handleAuthRoute(req, "api.auth.logout", async () => {
    await endSession();
    return { data: { signedOut: true } };
  });
}
