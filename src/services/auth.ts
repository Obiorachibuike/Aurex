import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { db, type DbOrTx } from "@/db";
import { authTokens, customerProfiles, permissions, rolePermissions, roles, userSessions, users } from "@/db/schema";
import { getMainAdminEmail, isMainAdminEmail, PERMISSIONS, permissionGranted, SYSTEM_ROLES, type PermissionKey, type RoleKey } from "@/lib/auth/permissions";
import { hashPassword, randomToken, sha256, verifyPassword } from "@/lib/crypto";
import { env } from "@/lib/env";
import { AppError, AuthOperationError, classifyDatabaseError, ForbiddenError } from "@/lib/errors";
import { parseThemePreference, type ThemePreference } from "@/lib/theme";
import { queueNotification } from "./notifications";

export const SESSION_TTL_DAYS = 30;

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  phone: string | null;
  themePreference: ThemePreference;
  roleKey: RoleKey;
  roleName: string;
  isStaff: boolean;
  isMainAdmin: boolean;
  permissions: PermissionKey[];
  emailVerified: boolean;
  wholesaleStatus: "NONE" | "PENDING" | "APPROVED" | "REJECTED";
  /** True only for approved wholesale accounts — the single switch for wholesale pricing. */
  wholesaleApproved: boolean;
  groupId: string | null;
};

export type TokenConsumptionResult =
  | { ok: true; userId: string }
  | { ok: false; code: "AUTH_TOKEN_EXPIRED" | "AUTH_TOKEN_INVALID"; reason: "expired" | "already_used" | "not_found" };

export type SessionInspection =
  | { status: "active"; user: SessionUser }
  | { status: "missing" }
  | { status: "expired" }
  | { status: "suspended" }
  | { status: "invalid" };

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export async function safeHashPassword(password: string): Promise<string> {
  if (!password || typeof password !== "string") {
    throw new AuthOperationError("Password cannot be empty.", "AUTH_PASSWORD_HASH_FAILED", 400, {
      retryable: false,
      description: "A valid non-empty password string is required for hashing.",
      action: "Enter a valid password and try again.",
    });
  }
  try {
    return await hashPassword(password);
  } catch (e) {
    throw new AuthOperationError("Password security hashing failed.", "AUTH_PASSWORD_HASH_FAILED", 500, {
      retryable: true,
      description: "The server's cryptographic key derivation routine failed while hashing the password.",
      action: "Please retry in a moment.",
      cause: e,
    });
  }
}

export async function safeVerifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (!storedHash || !storedHash.startsWith("scrypt$")) {
    throw new AuthOperationError(
      "Stored account password hash is invalid or corrupted.",
      "AUTH_PASSWORD_VERIFY_FAILED",
      500,
      {
        retryable: false,
        description: "The account's stored credential record is not in a valid scrypt format.",
        action: "Use 'Forgot password' to set a new password or ask an administrator to reset your credentials.",
      },
    );
  }
  try {
    return await verifyPassword(password, storedHash);
  } catch (e) {
    throw new AuthOperationError(
      "Password verification could not be completed.",
      "AUTH_PASSWORD_VERIFY_FAILED",
      500,
      {
        retryable: true,
        description: "An unexpected cryptographic error occurred during password verification.",
        action: "Please try signing in again or reset your password.",
        cause: e,
      },
    );
  }
}

/**
 * Resolves a system role's UUID. If a known system role is missing in an unseeded database,
 * idempotently provisions the system role and its permissions so registration and RBAC never crash.
 */
async function roleId(key: RoleKey, conn: DbOrTx = db): Promise<string> {
  const [existing] = await conn.select({ id: roles.id }).from(roles).where(eq(roles.key, key)).limit(1);
  if (existing) return existing.id;

  const def = SYSTEM_ROLES[key];
  if (!def) {
    throw new AuthOperationError(`Unknown system role "${key}".`, "AUTH_ROLE_NOT_FOUND", 500, {
      retryable: false,
      description: `Role key "${key}" is not defined in SYSTEM_ROLES.`,
      action: "Verify the role key configuration.",
    });
  }

  for (const permKey of def.permissions) {
    const description = PERMISSIONS[permKey];
    await conn.insert(permissions).values({ key: permKey, description }).onConflictDoUpdate({ target: permissions.key, set: { description } });
  }
  const [created] = await conn
    .insert(roles)
    .values({ key, name: def.name, description: def.description, isStaff: def.isStaff })
    .onConflictDoUpdate({ target: roles.key, set: { name: def.name, description: def.description, isStaff: def.isStaff } })
    .returning({ id: roles.id });

  if (def.permissions.length && created) {
    const permRows = await conn.select().from(permissions);
    const mappings = permRows
      .filter((p) => (def.permissions as string[]).includes(p.key))
      .map((p) => ({ roleId: created.id, permissionId: p.id }));
    if (mappings.length) {
      await conn.insert(rolePermissions).values(mappings).onConflictDoNothing();
    }
  }
  return created!.id;
}

/**
 * Ensures that if an active user account exists for the main administrator email,
 * it has the `super_admin` role, is not suspended, and has its email marked verified.
 */
export async function ensureMainAdminRole(conn: DbOrTx = db): Promise<{ promoted: boolean; userId: string | null }> {
  const email = getMainAdminEmail();
  const [existing] = await conn
    .select({
      id: users.id,
      roleId: users.roleId,
      isSuspended: users.isSuspended,
      emailVerifiedAt: users.emailVerifiedAt,
    })
    .from(users)
    .where(and(sql`lower(${users.email}) = ${email}`, isNull(users.deletedAt)))
    .limit(1);

  if (!existing) return { promoted: false, userId: null };

  const superAdminRoleId = await roleId("super_admin", conn);
  if (existing.roleId !== superAdminRoleId || existing.isSuspended || !existing.emailVerifiedAt) {
    await conn
      .update(users)
      .set({
        roleId: superAdminRoleId,
        isSuspended: false,
        emailVerifiedAt: existing.emailVerifiedAt ?? new Date(),
      })
      .where(eq(users.id, existing.id));
    return { promoted: true, userId: existing.id };
  }
  return { promoted: false, userId: existing.id };
}

export async function createUser(
  input: { name: string; email: string; password: string; phone?: string | null; role?: RoleKey; emailVerified?: boolean },
  conn: DbOrTx = db,
) {
  const email = normalizeEmail(input.email);
  const [existing] = await conn.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  if (existing) {
    throw new AppError("An account with this email already exists.", "EMAIL_TAKEN", 409, undefined, {
      category: "AUTH",
      retryable: false,
      description: "Another customer or staff account is already registered with this email address.",
      action: "Sign in with your existing password or use 'Forgot password' to reset it.",
    });
  }
  const passwordHash = await safeHashPassword(input.password);
  const isMainAdmin = isMainAdminEmail(email);
  const resolvedRoleKey: RoleKey = isMainAdmin ? "super_admin" : (input.role ?? "customer");
  const resolvedRoleId = await roleId(resolvedRoleKey, conn);
  const [user] = await conn
    .insert(users)
    .values({
      name: input.name.trim(),
      email,
      phone: input.phone ?? null,
      passwordHash,
      roleId: resolvedRoleId,
      emailVerifiedAt: input.emailVerified || isMainAdmin ? new Date() : null,
    })
    .returning();
  await conn.insert(customerProfiles).values({ userId: user!.id }).onConflictDoNothing();
  return user!;
}

export async function issueToken(userId: string, type: "VERIFY_EMAIL" | "RESET_PASSWORD", ttlMinutes: number, conn: DbOrTx = db): Promise<string> {
  const token = randomToken();
  await conn.insert(authTokens).values({ userId, type, tokenHash: sha256(token), expiresAt: new Date(Date.now() + ttlMinutes * 60_000) });
  return token;
}

export async function registerCustomer(input: { name: string; email: string; password: string; phone?: string | null }) {
  return db.transaction(async (tx) => {
    const user = await createUser(input, tx);
    if (!user.emailVerifiedAt) {
      const token = await issueToken(user.id, "VERIFY_EMAIL", 60 * 24 * 3, tx);
      await queueNotification({ template: "welcome_verify", recipient: user.email, userId: user.id, payload: { name: user.name, url: `${env.appUrl}/verify-email?token=${token}` } }, tx);
    }
    return user;
  });
}

export async function resendVerification(userId: string): Promise<void> {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user || user.emailVerifiedAt) return;
  const token = await issueToken(user.id, "VERIFY_EMAIL", 60 * 24 * 3);
  await queueNotification({ template: "welcome_verify", recipient: user.email, userId: user.id, payload: { name: user.name, url: `${env.appUrl}/verify-email?token=${token}` } });
}

async function consumeTokenDetailed(token: string, type: "VERIFY_EMAIL" | "RESET_PASSWORD", conn: DbOrTx): Promise<TokenConsumptionResult> {
  const clean = token?.trim() ?? "";
  if (!clean) {
    return { ok: false, code: "AUTH_TOKEN_INVALID", reason: "not_found" };
  }
  const hash = sha256(clean);
  const now = new Date();
  const [consumed] = await conn
    .update(authTokens)
    .set({ usedAt: now })
    .where(and(eq(authTokens.tokenHash, hash), eq(authTokens.type, type), isNull(authTokens.usedAt), gt(authTokens.expiresAt, now)))
    .returning({ userId: authTokens.userId });
  if (consumed) {
    return { ok: true, userId: consumed.userId };
  }

  const [existing] = await conn
    .select({ usedAt: authTokens.usedAt, expiresAt: authTokens.expiresAt })
    .from(authTokens)
    .where(and(eq(authTokens.tokenHash, hash), eq(authTokens.type, type)))
    .limit(1);

  if (!existing) return { ok: false, code: "AUTH_TOKEN_INVALID", reason: "not_found" };
  if (existing.usedAt) return { ok: false, code: "AUTH_TOKEN_INVALID", reason: "already_used" };
  return { ok: false, code: "AUTH_TOKEN_EXPIRED", reason: "expired" };
}

export async function verifyEmailDetailed(token: string): Promise<{ ok: true } | { ok: false; code: "AUTH_TOKEN_EXPIRED" | "AUTH_TOKEN_INVALID"; reason: "expired" | "already_used" | "not_found" }> {
  const verified = await db.transaction(async (tx) => {
    const res = await consumeTokenDetailed(token, "VERIFY_EMAIL", tx);
    if (!res.ok) return res;
    await tx.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, res.userId));
    return { ok: true as const, userId: res.userId };
  });
  if (!verified.ok) return verified;
  // Account conversion is safe only after the mailbox has been proven. Historical guest orders
  // and product questions are linked to this verified identity without changing their amounts.
  try {
    const [{ linkVerifiedGuestOrders }, { linkGuestQuestionsToVerifiedUser }] = await Promise.all([
      import("./crm-directory"),
      import("./product-questions"),
    ]);
    await linkVerifiedGuestOrders(verified.userId);
    await linkGuestQuestionsToVerifiedUser(verified.userId);
  } catch {
    // Verification itself has succeeded. Any linking failure is surfaced through audit/monitoring
    // on the next staff-initiated sync rather than invalidating the customer's verified session.
  }
  return { ok: true };
}

export async function verifyEmail(token: string): Promise<boolean> {
  const res = await verifyEmailDetailed(token);
  return res.ok;
}

/** Always resolves without revealing whether the email exists. */
export async function requestPasswordReset(emailInput: string): Promise<void> {
  const email = normalizeEmail(emailInput);
  const [user] = await db.select().from(users).where(and(sql`lower(${users.email}) = ${email}`, isNull(users.deletedAt))).limit(1);
  if (!user || user.isSuspended) return;
  const token = await issueToken(user.id, "RESET_PASSWORD", 60);
  await queueNotification({ template: "password_reset", recipient: user.email, userId: user.id, payload: { name: user.name, url: `${env.appUrl}/reset-password?token=${token}` } });
}

export async function resetPasswordDetailed(
  token: string,
  newPassword: string,
): Promise<{ ok: true } | { ok: false; code: "AUTH_TOKEN_EXPIRED" | "AUTH_TOKEN_INVALID"; reason: "expired" | "already_used" | "not_found" }> {
  const passwordHash = await safeHashPassword(newPassword);
  return db.transaction(async (tx) => {
    const res = await consumeTokenDetailed(token, "RESET_PASSWORD", tx);
    if (!res.ok) return res;
    // Possession of the emailed link also proves control of the mailbox.
    await tx
      .update(users)
      .set({ passwordHash, emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())` })
      .where(eq(users.id, res.userId));
    await tx.delete(userSessions).where(eq(userSessions.userId, res.userId));
    return { ok: true };
  });
}

export async function resetPassword(token: string, newPassword: string): Promise<boolean> {
  const res = await resetPasswordDetailed(token, newPassword);
  return res.ok;
}

export async function changePassword(userId: string, current: string, next: string, keepSessionToken?: string): Promise<void> {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user || !(await safeVerifyPassword(current, user.passwordHash))) {
    throw new AppError("Your current password is incorrect.", "INVALID_CREDENTIALS", 400, undefined, {
      category: "AUTH",
      retryable: false,
      description: "The current password provided did not match the password on your account.",
      action: "Re-enter your current password carefully or use 'Forgot password' to reset it.",
    });
  }
  const passwordHash = await safeHashPassword(next);
  await db.update(users).set({ passwordHash }).where(eq(users.id, userId));
  const keep = keepSessionToken ? sha256(keepSessionToken) : "";
  await db.delete(userSessions).where(and(eq(userSessions.userId, userId), sql`${userSessions.tokenHash} <> ${keep}`));
}

// Pre-computed hash so unknown emails take as long as wrong passwords (prevents user enumeration by timing).
let dummyHash: Promise<string> | null = null;

export async function authenticate(emailInput: string, password: string) {
  const email = normalizeEmail(emailInput);
  const [user] = await db.select().from(users).where(and(sql`lower(${users.email}) = ${email}`, isNull(users.deletedAt))).limit(1);
  const targetHash = user?.passwordHash ?? (await (dummyHash ??= safeHashPassword("avalon-dummy-password")));
  const ok = await safeVerifyPassword(password, targetHash);
  if (!user || !ok) {
    throw new AppError("Incorrect email or password.", "INVALID_CREDENTIALS", 401, undefined, {
      category: "AUTH",
      retryable: false,
      description: "No active account matched that email address and password combination.",
      action: "Check your email address and password, or choose 'Forgot password' to reset your password.",
    });
  }
  if (isMainAdminEmail(user.email)) {
    const superAdminRoleId = await roleId("super_admin");
    const [updated] = await db
      .update(users)
      .set({
        roleId: superAdminRoleId,
        isSuspended: false,
        emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
        lastLoginAt: new Date(),
      })
      .where(eq(users.id, user.id))
      .returning();
    return updated ?? user;
  }
  if (user.isSuspended) {
    throw new AppError("This account has been suspended. Please contact support.", "SUSPENDED", 403, undefined, {
      category: "AUTH",
      retryable: false,
      description: "Access for this account has been suspended by an administrator.",
      action: "Contact AVALON customer support for help restoring access.",
    });
  }
  await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
  return user;
}

export async function createSession(userId: string, meta: { ip?: string | null; userAgent?: string | null } = {}): Promise<{ token: string; expiresAt: Date }> {
  // Validate AUTH_SECRET readiness in production before issuing sessions so misconfigured secrets fail transparently.
  void env.authSecret;

  let token: string;
  try {
    token = randomToken();
  } catch (e) {
    throw new AuthOperationError("Could not generate a secure session token.", "AUTH_SESSION_CREATE_FAILED", 500, {
      retryable: true,
      description: "Cryptographic random token generation failed while starting the session.",
      action: "Please try signing in again.",
      cause: e,
    });
  }

  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 86_400_000);
  try {
    await db.insert(userSessions).values({
      userId,
      tokenHash: sha256(token),
      expiresAt,
      ip: meta.ip ?? null,
      userAgent: meta.userAgent?.slice(0, 300) ?? null,
    });
  } catch (e) {
    const dbErr = classifyDatabaseError(e);
    if (dbErr) throw dbErr;
    throw new AuthOperationError("Could not save your sign-in session.", "AUTH_SESSION_PERSIST_FAILED", 503, {
      retryable: true,
      description: "The session record could not be persisted to the database.",
      action: "Wait a moment and try signing in again.",
      cause: e,
    });
  }
  return { token, expiresAt };
}

export async function destroySession(token: string): Promise<void> {
  try {
    await db.delete(userSessions).where(eq(userSessions.tokenHash, sha256(token)));
  } catch (e) {
    const dbErr = classifyDatabaseError(e);
    if (dbErr) throw dbErr;
    throw new AuthOperationError("Could not terminate your session cleanly.", "AUTH_LOGOUT_FAILED", 503, {
      retryable: true,
      description: "An error occurred while removing the session record.",
      action: "Clear your browser cookies or try signing out again.",
      cause: e,
    });
  }
}

/** Detailed session inspection that distinguishes missing vs expired vs suspended vs active sessions. */
export async function inspectSessionToken(token: string | undefined | null): Promise<SessionInspection> {
  if (!token) return { status: "missing" };
  try {
    const hash = sha256(token);
    const [row] = await db
      .select({ session: userSessions, user: users, role: roles, profile: customerProfiles })
      .from(userSessions)
      .innerJoin(users, eq(users.id, userSessions.userId))
      .innerJoin(roles, eq(roles.id, users.roleId))
      .leftJoin(customerProfiles, eq(customerProfiles.userId, users.id))
      .where(eq(userSessions.tokenHash, hash))
      .limit(1);

    if (!row || row.user.deletedAt) return { status: "invalid" };
    if (row.session.expiresAt <= new Date()) return { status: "expired" };
    const mainAdmin = isMainAdminEmail(row.user.email);
    if (mainAdmin && (row.role.key !== "super_admin" || row.user.isSuspended || !row.user.emailVerifiedAt)) {
      await ensureMainAdminRole();
      const refreshed = await getUserContext(row.user.id);
      if (refreshed) return { status: "active", user: refreshed };
    }
    if (row.user.isSuspended) return { status: "suspended" };

    return { status: "active", user: await buildSessionUser(row.user, row.role, row.profile) };
  } catch (e) {
    const dbErr = classifyDatabaseError(e);
    if (dbErr) throw dbErr;
    throw new AuthOperationError("Could not verify your current session.", "AUTH_SESSION_LOOKUP_FAILED", 503, {
      retryable: true,
      description: "Session lookup failed unexpectedly.",
      action: "Refresh the page or sign in again.",
      cause: e,
    });
  }
}

export async function getSessionUser(token: string | undefined | null): Promise<SessionUser | null> {
  const res = await inspectSessionToken(token);
  return res.status === "active" ? res.user : null;
}

export async function getUserContext(userId: string): Promise<SessionUser | null> {
  const [row] = await db
    .select({ user: users, role: roles, profile: customerProfiles })
    .from(users)
    .innerJoin(roles, eq(roles.id, users.roleId))
    .leftJoin(customerProfiles, eq(customerProfiles.userId, users.id))
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .limit(1);
  return row ? buildSessionUser(row.user, row.role, row.profile) : null;
}

async function buildSessionUser(user: typeof users.$inferSelect, role: typeof roles.$inferSelect, profile: typeof customerProfiles.$inferSelect | null): Promise<SessionUser> {
  const mainAdmin = isMainAdminEmail(user.email);
  const perms = role.isStaff
    ? await db.select({ key: permissions.key }).from(rolePermissions).innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId)).where(eq(rolePermissions.roleId, role.id))
    : [];
  const resolvedPermissions: PermissionKey[] =
    mainAdmin && role.key === "super_admin"
      ? (Object.keys(PERMISSIONS) as PermissionKey[])
      : perms.map((p) => p.key as PermissionKey);
  const wholesaleStatus = profile?.wholesaleStatus ?? "NONE";
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    phone: user.phone,
    themePreference: parseThemePreference(user.themePreference),
    roleKey: role.key as RoleKey,
    roleName: role.name,
    isStaff: role.isStaff,
    isMainAdmin: mainAdmin,
    permissions: resolvedPermissions,
    emailVerified: !!user.emailVerifiedAt,
    wholesaleStatus,
    wholesaleApproved: wholesaleStatus === "APPROVED",
    groupId: wholesaleStatus === "APPROVED" ? (profile?.groupId ?? null) : null,
  };
}

export function hasPermission(user: SessionUser | null | undefined, permission: PermissionKey): boolean {
  return !!user && user.isStaff && permissionGranted(user.permissions, permission);
}

export async function setUserRole(userId: string, role: RoleKey, conn: DbOrTx = db): Promise<void> {
  if (role !== "super_admin") {
    const [target] = await conn.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
    if (target && isMainAdminEmail(target.email)) {
      throw new ForbiddenError("The main administrator's role cannot be changed.", "MAIN_ADMIN_PROTECTED", {
        description: "The configured main administrator account always retains super administrator privileges.",
        action: "Update MAIN_ADMIN_EMAIL in the server configuration if you need to transfer primary ownership.",
      });
    }
  }
  await conn.update(users).set({ roleId: await roleId(role, conn) }).where(eq(users.id, userId));
}
