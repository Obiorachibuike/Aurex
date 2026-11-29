import { handleAuthRoute } from "@/lib/auth/route-handler";
import { endSession } from "@/lib/auth/session";

export async function POST(req: Request) {
  return handleAuthRoute(req, "api.auth.logout", async () => {
    await endSession();
    return { data: { signedOut: true } };
  });
}
