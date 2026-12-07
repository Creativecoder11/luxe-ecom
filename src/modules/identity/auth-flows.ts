import "server-only";
import { APIError } from "better-auth/api";
import { headers } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth/auth";
import { db } from "@/lib/db/client";
import { DomainError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logging/logger";
import { normalizeBdMobile } from "@/lib/phone";
import { getRequestMeta } from "@/lib/request";
import { consumeRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";
import { recordAudit } from "@/modules/audit/service";
import { verifyPassword } from "@/lib/auth/password";
import { loadStaffActor } from "./repository";
import { decideSignIn, SIGN_IN_MESSAGES, signInMessage, type SignInPage } from "./sign-in-policy";

const INVALID_CREDENTIALS = SIGN_IN_MESSAGES.invalid;

/** A fixed, valid-shape hash so unknown emails cost the same scrypt work as real ones (no timing oracle). */
const DUMMY_HASH = `${"0".repeat(32)}:${"0".repeat(128)}`;

/** Checks the password against the stored credential without creating a session. */
async function passwordMatches(userId: string | null, password: string): Promise<boolean> {
  const account = userId ? await db.account.findFirst({ where: { userId, providerId: "credential" }, select: { password: true } }) : null;
  const ok = await verifyPassword({ hash: account?.password ?? DUMMY_HASH, password });
  return ok && !!account?.password;
}

/**
 * Explains a refused sign-in. The specific reason (wrong page, staff role missing) is only given
 * when the password is correct; everything else gets the generic message (sign-in-policy.ts).
 */
async function refuseSignIn(page: SignInPage, user: { id: string; kind: "STAFF" | "CUSTOMER"; status: string } | null, password: string, hasActiveStaffRecord: boolean): Promise<never> {
  const decision = decideSignIn({
    page,
    kind: user?.kind ?? null,
    userActive: user?.status === "ACTIVE",
    hasActiveStaffRecord,
    passwordCorrect: await passwordMatches(user?.id ?? null, password),
  });
  if (decision.outcome === "proceed") throw new DomainError(INVALID_CREDENTIALS, "INVALID_CREDENTIALS");
  throw new DomainError(signInMessage(decision), decision.outcome === "invalid" ? "INVALID_CREDENTIALS" : "WRONG_SIGN_IN");
}

const password = z
  .string()
  .min(10, "Use at least 10 characters")
  .max(128, "Use at most 128 characters");

export const signInSchema = z.object({
  email: z.email("Enter a valid email address").trim().toLowerCase(),
  password: z.string().min(1, "Enter your password").max(128),
});

export const registerSchema = z
  .object({
    name: z.string().trim().min(2, "Enter your name").max(120),
    email: z.email("Enter a valid email address").trim().toLowerCase().max(254),
    phone: z.string().trim().min(1, "Enter your mobile number"),
    password,
    confirmPassword: z.string(),
  })
  .refine((v) => v.password === v.confirmPassword, { path: ["confirmPassword"], message: "Passwords do not match" });

export const changePasswordSchema = z
  .object({ currentPassword: z.string().min(1, "Enter your current password"), newPassword: password, confirmPassword: z.string() })
  .refine((v) => v.newPassword === v.confirmPassword, { path: ["confirmPassword"], message: "Passwords do not match" })
  .refine((v) => v.newPassword !== v.currentPassword, { path: ["newPassword"], message: "Choose a different password" });

export const resetPasswordSchema = z
  .object({ token: z.string().min(1), newPassword: password, confirmPassword: z.string() })
  .refine((v) => v.newPassword === v.confirmPassword, { path: ["confirmPassword"], message: "Passwords do not match" });

async function limitSignIn(email: string) {
  const { ip } = await getRequestMeta();
  await consumeRateLimit(db, RATE_LIMITS.loginByIp, ip);
  await consumeRateLimit(db, RATE_LIMITS.loginByEmail, `${ip}|${email}`);
  await consumeRateLimit(db, RATE_LIMITS.loginByEmailTotal, email);
}

async function signInWithPassword(email: string, pw: string): Promise<string> {
  try {
    const result = await auth.api.signInEmail({ body: { email, password: pw, rememberMe: true }, headers: await headers() });
    return result.user.id;
  } catch (error) {
    if (error instanceof APIError) throw new DomainError(INVALID_CREDENTIALS, "INVALID_CREDENTIALS");
    throw error;
  }
}

/** Staff sign-in: only active staff with an active staff record may sign in here. */
export async function signInStaff(raw: unknown) {
  const input = signInSchema.parse(raw);
  await limitSignIn(input.email);
  const user = await db.user.findUnique({ where: { email: input.email }, select: { id: true, kind: true, status: true } });
  // Unknown, customer and suspended accounts are refused; the reason is only explained to someone
  // who knows the password (no account enumeration).
  const staffActor = user?.kind === "STAFF" ? await loadStaffActor(db, user.id) : null;
  if (!user || !staffActor) return refuseSignIn("staff", user, input.password, false);
  await signInWithPassword(input.email, input.password);
  const actor = await loadStaffActor(db, user.id);
  if (actor) {
    const meta = await getRequestMeta();
    await db.$transaction((tx) =>
      recordAudit(tx, actor, { action: "staff.signed_in", entityType: "User", entityId: user.id, ipAddress: meta.ip, userAgent: meta.userAgent }),
    );
  }
}

/** Returns the signed-in user's id (used to merge the guest cart). */
export async function signInCustomer(raw: unknown): Promise<string> {
  const input = signInSchema.parse(raw);
  await limitSignIn(input.email);
  const user = await db.user.findUnique({ where: { email: input.email }, select: { id: true, kind: true, status: true } });
  if (user && user.kind !== "CUSTOMER") return refuseSignIn("customer", user, input.password, false);
  return signInWithPassword(input.email, input.password);
}

/** Returns the new user's id (used to merge the guest cart). */
export async function registerCustomer(raw: unknown): Promise<string> {
  const input = registerSchema.parse(raw);
  const phone = normalizeBdMobile(input.phone);
  if (!phone.ok) throw new ValidationError("Enter a valid Bangladesh mobile number.", { phone: "Enter a valid Bangladesh mobile number (e.g. 01712345678)" });
  const { ip } = await getRequestMeta();
  await consumeRateLimit(db, RATE_LIMITS.registerByIp, ip);

  let userId: string;
  try {
    const result = await auth.api.signUpEmail({
      body: { name: input.name, email: input.email, password: input.password },
      headers: await headers(),
    });
    userId = result.user.id;
  } catch (error) {
    if (error instanceof APIError) {
      throw new ValidationError("We could not create an account with this email. If you already have one, sign in or reset your password.", {
        email: "This email cannot be used to register",
      });
    }
    throw error;
  }
  await db.user.update({ where: { id: userId }, data: { phone: phone.e164 } });
  return userId;
}

/** Always resolves the same way whether or not the email exists (no enumeration). */
export async function requestPasswordReset(raw: unknown) {
  const { email } = z.object({ email: z.email("Enter a valid email address").trim().toLowerCase() }).parse(raw);
  const { ip } = await getRequestMeta();
  await consumeRateLimit(db, RATE_LIMITS.passwordResetByIp, ip);
  await consumeRateLimit(db, RATE_LIMITS.passwordResetByEmail, email);
  const requestHeaders = new Headers(await headers());
  // After the response, so the time it takes does not tell whether the account exists.
  after(async () => {
    try {
      await auth.api.requestPasswordReset({ body: { email, redirectTo: "/reset-password" }, headers: requestHeaders });
    } catch (error) {
      logger.warn({ err: error }, "password reset request failed");
    }
  });
}

export async function resetPassword(raw: unknown) {
  const input = resetPasswordSchema.parse(raw);
  try {
    await auth.api.resetPassword({ body: { token: input.token, newPassword: input.newPassword }, headers: await headers() });
  } catch (error) {
    if (error instanceof APIError) throw new DomainError("This reset link is invalid or has expired. Request a new one.", "INVALID_TOKEN");
    throw error;
  }
}

/** Changes the signed-in user's password, revokes their other sessions and clears a forced-change flag. */
export async function changeOwnPassword(userId: string, raw: unknown) {
  const input = changePasswordSchema.parse(raw);
  await consumeRateLimit(db, RATE_LIMITS.passwordChangeByUser, userId);
  try {
    await auth.api.changePassword({
      body: { currentPassword: input.currentPassword, newPassword: input.newPassword, revokeOtherSessions: true },
      headers: await headers(),
    });
  } catch (error) {
    if (error instanceof APIError) {
      throw new ValidationError("Your current password is incorrect.", { currentPassword: "Incorrect password" });
    }
    throw error;
  }
  const user = await db.user.update({ where: { id: userId }, data: { mustChangePassword: false }, select: { kind: true } });
  const staffActor = user.kind === "STAFF" ? await loadStaffActor(db, userId) : null;
  if (staffActor) {
    await db.$transaction((tx) =>
      recordAudit(tx, staffActor, { action: "user.password_changed", entityType: "User", entityId: userId }),
    );
  }
}

export async function signOut() {
  try {
    await auth.api.signOut({ headers: await headers() });
  } catch (error) {
    unstable_rethrow(error);
    logger.warn({ err: error }, "sign-out failed");
  }
}
