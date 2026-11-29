"use server";

import { db } from "@/db";
import { users } from "@/db/schema";
import { eq } from "drizzle-orm";
import { getCurrentUser } from "@/lib/auth/session";
import { parseThemePreference } from "@/lib/theme";

/** Persists the signed-in user's theme preference. Guests keep cookie/localStorage only. */
export async function saveThemeAction(preference: string): Promise<void> {
  const user = await getCurrentUser();
  if (!user) return;
  const value = parseThemePreference(preference);
  await db.update(users).set({ themePreference: value }).where(eq(users.id, user.id));
}
