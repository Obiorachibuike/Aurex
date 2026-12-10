"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { runAction, str, type ActionState } from "@/lib/action";
import { getCurrentUser } from "@/lib/auth/session";
import { cookieOptions } from "@/lib/cookies";
import { REGIONAL_COOKIE_NAMES } from "@/lib/i18n";
import { saveRegionalPreferences } from "@/services/regional";

export async function saveRegionalPreferencesAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const user = await getCurrentUser();
    const patch = await saveRegionalPreferences(user?.id ?? null, {
      locale: str(fd, "locale") || undefined,
      country: str(fd, "country") || undefined,
      currency: str(fd, "currency") || undefined,
    });
    const jar = await cookies();
    if (patch.locale) jar.set(REGIONAL_COOKIE_NAMES.locale, patch.locale, cookieOptions(365));
    if (patch.country) jar.set(REGIONAL_COOKIE_NAMES.country, patch.country, cookieOptions(365));
    if (patch.currency) jar.set(REGIONAL_COOKIE_NAMES.currency, patch.currency, cookieOptions(365));
    revalidatePath("/", "layout");
    return { message: "Regional preferences saved.", data: patch };
  });
}
