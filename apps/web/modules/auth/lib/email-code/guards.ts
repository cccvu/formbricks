import "server-only";
import type { BetterAuthOptions } from "better-auth";
import { APIError, isAPIError } from "better-auth/api";
import { z } from "zod";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { normalizeUserName } from "@formbricks/types/user";
import { AUDIT_LOG_ENABLED, EMAIL_AUTH_ENABLED } from "@/lib/constants";
import { logAuthAttempt, shouldLogAuthFailure } from "@/modules/auth/lib/utils";
import { UNKNOWN_DATA } from "@/modules/ee/audit-logs/types/audit-log";
import type { AuthHookContext } from "@/modules/ee/sso/lib/better-auth-hooks";
import { hasPendingInviteForEmail } from "./admission";
import {
  ACCOUNT_DELETION_PATHS,
  EMAIL_CODE_IN_PROCESS_ONLY_PATHS,
  EMAIL_CODE_SEND_BODY_KEYS,
  EMAIL_CODE_SEND_PATH,
  EMAIL_CODE_SIGN_IN_BODY_KEYS,
  EMAIL_CODE_SIGN_IN_PATH,
  PASSWORD_ENDPOINT_PATHS,
  TWO_FACTOR_PATH_PREFIX,
} from "./constants";
import { getEmailCodePool, setEmailCodeDeviceCookie } from "./device";
import { type TEmailCodePool, consumeEmailCodeVerifyQuota } from "./limits";
import { classifyError } from "./log-safe";
import { markEmailCodeSendStart, padEmailCodeSendToFloor, shouldSendEmailCode } from "./send";
import { getRecipientTag, normalizeEmail } from "./tokens";

/**
 * Byte-identical to Better Auth's own wrong-code error (`EMAIL_OTP_ERROR_CODES.INVALID_OTP`), so every
 * sign-in failure that depends on the address looks the same as a wrong code.
 */
export const invalidEmailCodeError = (): APIError =>
  new APIError("BAD_REQUEST", { message: "Invalid OTP", code: "INVALID_OTP" });

const notFound = (): APIError => new APIError("NOT_FOUND");

/**
 * Paths this module guards. Used as the plugin hook matcher, so it only applies while the plugin is
 * mounted (EMAIL_CODE_AUTH_ENABLED). Keyed on the declared endpoint path; a server-only endpoint
 * (`createVerificationOTP`) has none, and is reachable from trusted server code alone.
 */
export const isEmailCodeGuardedPath = (path: string | undefined): boolean =>
  !!path &&
  (path.startsWith("/email-otp/") ||
    path === EMAIL_CODE_SIGN_IN_PATH ||
    PASSWORD_ENDPOINT_PATHS.has(path) ||
    ACCOUNT_DELETION_PATHS.has(path) ||
    path.startsWith(TWO_FACTOR_PATH_PREFIX));

/**
 * An HTTP request through the router, as opposed to an in-process `auth.api.*` call. The router always
 * passes the `Request`; a server action passes headers only. A caller that hands `auth.api` a request is
 * treated as HTTP, which only ever closes more.
 */
const isHttpRequest = (ctx: AuthHookContext): boolean => !!ctx.request;

const assertTrustedOrigin = (ctx: AuthHookContext): void => {
  const origin = ctx.headers?.get("origin");
  if (!origin || !ctx.context.isTrustedOrigin(origin)) {
    throw new APIError("FORBIDDEN", { message: "Invalid origin" });
  }
};

const assertBodyKeys = (ctx: AuthHookContext, allowed: Set<string>): Record<string, unknown> => {
  const body: unknown = ctx.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new APIError("BAD_REQUEST", { message: "Invalid request body" });
  }
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) throw new APIError("BAD_REQUEST", { message: "Invalid request body" });
  }
  return body as Record<string, unknown>;
};

/**
 * `hooks.before` for the email-code plugin. Keyed on the DECLARED endpoint path, which does not depend on
 * how the request URL was spelled. Every refusal here is either independent of the address (origin,
 * body shape, type) or identical to a wrong code (the per-address cap).
 */
const handleSendBefore = async (ctx: AuthHookContext) => {
  assertTrustedOrigin(ctx);
  const body = assertBodyKeys(ctx, EMAIL_CODE_SEND_BODY_KEYS);
  if (body.type !== "sign-in") throw new APIError("BAD_REQUEST", { message: "Invalid OTP type" });
  if (typeof body.email !== "string") throw new APIError("BAD_REQUEST", { message: "Invalid request body" });
  // Better Auth's own canonical form and format check (`email.toLowerCase()`, then `z.email()`). An
  // address it would reject goes straight to it, so it answers INVALID_EMAIL for EVERY such address
  // before any lookup. Deciding admission on a looser form (say, trimmed) would make that 400 appear only
  // for admitted addresses, and so reveal which addresses have an account or invite.
  const email = body.email.toLowerCase();
  if (!z.email().safeParse(email).success) return;
  const startedAt = Date.now();
  markEmailCodeSendStart(ctx.request, startedAt);
  if (await shouldSendEmailCode(email, ctx)) return; // Better Auth stores a new code and mails it.
  // Not admitted, or over its caps: answer exactly as a real send does, WITHOUT letting Better Auth
  // store a new code. Rotating here would let anyone kill an owner's emailed code by asking for another.
  await padEmailCodeSendToFloor(startedAt);
  return ctx.json({ success: true });
};

/**
 * `throttled` and `unavailable` get the same answer (a wrong code), but are logged apart: a Redis outage
 * stops every code sign-in, and an operator must not read it as someone hitting the cap.
 */
const consumeVerifyQuotaFailClosed = async (
  recipientTag: string,
  pool: TEmailCodePool
): Promise<"ok" | "throttled" | "unavailable"> => {
  try {
    // Counted BEFORE Better Auth compares the code, so parallel guesses cannot overshoot the cap.
    return (await consumeEmailCodeVerifyQuota(recipientTag, pool)) ? "ok" : "throttled";
  } catch (error) {
    logger.error(
      { event: "auth_email_code_verify_unavailable", recipientTag, pool, errorClass: classifyError(error) },
      "Email code verify quota unavailable"
    );
    return "unavailable"; // Redis down: fail closed.
  }
};

const handleSignInBefore = async (ctx: AuthHookContext): Promise<void> => {
  assertTrustedOrigin(ctx);
  const body = assertBodyKeys(ctx, EMAIL_CODE_SIGN_IN_BODY_KEYS);
  if (typeof body.email !== "string" || typeof body.otp !== "string") {
    throw new APIError("BAD_REQUEST", { message: "Invalid request body" });
  }
  const recipientTag = getRecipientTag(body.email);
  const pool = getEmailCodePool(ctx, body.email);
  const quota = await consumeVerifyQuotaFailClosed(recipientTag, pool);
  if (quota === "ok") return;
  if (quota === "throttled") {
    logger.warn(
      { event: "auth_email_code_throttled", recipientTag, pool, stage: "verify" },
      "Email code throttled"
    );
  }
  throw invalidEmailCodeError();
};

export const emailCodeBeforeHandler = async (ctx: AuthHookContext) => {
  const path = ctx.path;
  // Password sign-in is off, so the password endpoints Better Auth core still mounts have no caller.
  if (PASSWORD_ENDPOINT_PATHS.has(path)) {
    if (!EMAIL_AUTH_ENABLED) throw notFound();
    return;
  }
  // No legitimate caller with email codes on (see TWO_FACTOR_PATH_PREFIX), in-process included.
  if (path.startsWith(TWO_FACTOR_PATH_PREFIX)) throw notFound();
  // Deletion runs only through the code action (in-process); the HTTP routes would be a password oracle
  // and an unthrottled place to guess deletion codes.
  if (ACCOUNT_DELETION_PATHS.has(path)) {
    if (isHttpRequest(ctx)) throw notFound();
    return;
  }
  if (path === EMAIL_CODE_SEND_PATH) return handleSendBefore(ctx);
  // Email change runs only through the profile actions, which take the address from the session and
  // apply the per-user limits. Over HTTP it does not exist.
  if (EMAIL_CODE_IN_PROCESS_ONLY_PATHS.has(path)) {
    if (isHttpRequest(ctx)) throw notFound();
    return;
  }
  // Nothing else is served under /email-otp/*. Anything a future plugin version adds there stays closed.
  if (path.startsWith("/email-otp/")) throw notFound();
  if (path === EMAIL_CODE_SIGN_IN_PATH) await handleSignInBefore(ctx);
};

/**
 * Failed code sign-ins in the audit trail, as `auditFailedAuthAfter` does for passwords: the same
 * throttle, and the address only ever hashed. Only with audit logging on, since the throttle alone
 * writes to Redis. Never awaited, so it adds no latency to the response, and never throws.
 */
const auditFailedEmailCodeSignIn = (email: string, failureReason: string): void => {
  if (!AUDIT_LOG_ENABLED) return;
  void (async () => {
    if (!(await shouldLogAuthFailure(email))) return;
    logAuthAttempt(failureReason, "email", "email_code", UNKNOWN_DATA, email);
  })().catch(() => undefined);
};

/**
 * `hooks.after` for `/sign-in/email-otp`. Folds "too many attempts" and "expired" into the wrong-code
 * error (both would otherwise say a code exists for the address), logs and audits the outcome, and on
 * success marks this browser as a trusted device for the address.
 */
export const emailCodeAfterHandler = async (ctx: AuthHookContext): Promise<Response | undefined> => {
  if (ctx.path !== EMAIL_CODE_SIGN_IN_PATH) return;
  const email = typeof ctx.body?.email === "string" ? ctx.body.email : undefined;
  const recipientTag = email ? getRecipientTag(email) : undefined;
  const returned = (ctx.context as { returned?: unknown }).returned;

  if (isAPIError(returned)) {
    const code = (returned.body as { code?: unknown } | undefined)?.code;
    const reason = typeof code === "string" ? code : returned.status;
    logger.info(
      { event: "auth_email_code_verify_failed", recipientTag, reason },
      "Email code sign-in failed"
    );
    if (email) auditFailedEmailCodeSignIn(email, String(reason).toLowerCase());
    if (code !== "TOO_MANY_ATTEMPTS" && code !== "OTP_EXPIRED") return;
    const error = invalidEmailCodeError();
    // Over HTTP, Better Auth keeps the status of the error the endpoint threw when an after hook replaces
    // it (`dispatch.mjs` passes `result.status` to `toResponse`), so a thrown 400 would still go out as
    // TOO_MANY_ATTEMPTS's 403. Answer with the complete wrong-code response instead.
    if (ctx.request) {
      return new Response(JSON.stringify(error.body), {
        status: error.statusCode,
        statusText: error.status.toString(),
        headers: { "Content-Type": "application/json" },
      });
    }
    throw error;
  }

  if (ctx.context.newSession && email) {
    setEmailCodeDeviceCookie(ctx, email);
    logger.info({ event: "auth_email_code_redeemed", recipientTag }, "Email code sign-in succeeded");
  }
};

type DatabaseHooks = NonNullable<BetterAuthOptions["databaseHooks"]>;
type UserCreateBefore = NonNullable<NonNullable<NonNullable<DatabaseHooks["user"]>["create"]>["before"]>;
type SessionCreateBefore = NonNullable<
  NonNullable<NonNullable<DatabaseHooks["session"]>["create"]>["before"]
>;

/**
 * A display name for a code-created account, which the user can change: the address's local part with
 * `. _ +` read as word separators, run through the shared `normalizeUserName` so it always passes
 * `ZUserName` (a raw `first_last` or `a+tag` would make the user's first profile save fail).
 */
export const deriveNameFromEmail = (email: string): string =>
  normalizeUserName(
    normalizeEmail(email)
      .split("@")[0]
      .replaceAll(/[._+]+/g, " ")
      .slice(0, 64)
  ) || "User";

/**
 * Wraps the existing `user.create.before` (which, for a non-SSO creation, runs the credential sign-up
 * backstop) for accounts created by `/sign-in/email-otp`:
 *  - a pending, unexpired invite for this exact address admits it (no bootstrap marker); it is re-read
 *    here, at creation time, so an invite revoked after the code was sent no longer admits;
 *  - otherwise the backstop decides (fresh instance + INITIAL_ADMIN_EMAIL, or open sign-up) and throws
 *    when the instance is closed, so no row is written;
 *  - a silent `false` from the backstop becomes an error, because Better Auth's sign-in route reads
 *    `newUser.id` without a null check.
 */
export const withEmailCodeUserCreate =
  (inner: UserCreateBefore): UserCreateBefore =>
  async (user, context) => {
    if (context?.path !== EMAIL_CODE_SIGN_IN_PATH) return inner(user, context);
    const name =
      typeof user.name === "string" && user.name.trim() ? user.name : deriveNameFromEmail(user.email);
    if (await hasPendingInviteForEmail(user.email)) return { data: { name } };
    const result = await inner(user, context);
    if (result === false) throw invalidEmailCodeError();
    const data = result && typeof result === "object" && "data" in result ? result.data : {};
    return { data: { ...data, name } };
  };

/**
 * `session.create.before` addition: a code from the mailbox is never enough for an account that has
 * two-factor auth (the code is not a second factor, and Better Auth's twoFactor plugin does not
 * challenge this path), nor for an SSO account (that would bypass the IdP). Runs only after the code was
 * proven, so it reveals nothing to someone without the mailbox.
 */
export const rejectEmailCodeSessionForIneligibleUser: SessionCreateBefore = async (session, context) => {
  if (context?.path !== EMAIL_CODE_SIGN_IN_PATH) return;
  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: { twoFactorEnabled: true, identityProvider: true },
  });
  if (!user || user.twoFactorEnabled || user.identityProvider !== "email") {
    logger.warn(
      { event: "auth_email_code_session_refused" },
      "Email code sign-in refused for this account type"
    );
    throw invalidEmailCodeError();
  }
};
