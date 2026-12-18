import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { APIError } from "better-auth/api";
import { emailOTP } from "better-auth/plugins";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  EMAIL_CODE_ALLOWED_ATTEMPTS,
  EMAIL_CODE_CHANGE_EMAIL_PATH,
  EMAIL_CODE_IN_PROCESS_ONLY_PATHS,
  EMAIL_CODE_LENGTH,
  EMAIL_CODE_REQUEST_EMAIL_CHANGE_PATH,
  EMAIL_CODE_SEND_PATH,
  EMAIL_CODE_SIGN_IN_PATH,
  EMAIL_CODE_TTL_SECONDS,
} from "./constants";
import { isEmailCodeGuardedPath } from "./guards";
import { EMAIL_CODE_ENDPOINT_KEYS, createEmailOTPBase, emailCodePlugin } from "./plugin";
import { sendEmailCodeGated } from "./send";

// The base plugin's mailer, so its send endpoint can run here without SES, Redis or a database.
vi.mock("./send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./send")>()),
  sendEmailCodeGated: vi.fn(async () => {}),
}));

/**
 * Pins what `emailCodePlugin()` keeps from Better Auth's `emailOTP`. The plugin mounts five of the
 * upstream endpoints and relies on the rest of the upstream plugin being inert with our options; a
 * better-auth upgrade that changes either must fail here, not ship silently.
 */
const UPSTREAM_ENDPOINTS = [
  "changeEmailEmailOTP",
  "checkVerificationOTP",
  "createVerificationOTP",
  "forgetPasswordEmailOTP",
  "getVerificationOTP",
  "requestEmailChangeEmailOTP",
  "requestPasswordResetEmailOTP",
  "resetPasswordEmailOTP",
  "sendVerificationOTP",
  "signInEmailOTP",
  "verifyEmailOTP",
];

describe("email-code plugin contract (better-auth emailOTP)", () => {
  test("upstream emailOTP still defines exactly the endpoints plugin.ts was reviewed against", () => {
    const upstream = Object.keys(emailOTP({ sendVerificationOTP: async () => {} }).endpoints).sort();
    expect(
      upstream,
      "better-auth's emailOTP endpoint list changed: re-review modules/auth/lib/email-code/plugin.ts and guards.ts before updating this list"
    ).toEqual(UPSTREAM_ENDPOINTS);
  });

  test("mounts only sign-in and email change, at the paths the guards key on", () => {
    const { endpoints } = emailCodePlugin();
    expect(Object.keys(endpoints).sort()).toEqual(
      [
        "changeEmailEmailOTP",
        "createVerificationOTP",
        "requestEmailChangeEmailOTP",
        "sendVerificationOTP",
        "signInEmailOTP",
      ].sort()
    );
    expect(Object.keys(endpoints).sort()).toEqual([...EMAIL_CODE_ENDPOINT_KEYS].sort());
    expect(endpoints.sendVerificationOTP.path).toBe(EMAIL_CODE_SEND_PATH);
    expect(endpoints.signInEmailOTP.path).toBe(EMAIL_CODE_SIGN_IN_PATH);
    expect(endpoints.requestEmailChangeEmailOTP.path).toBe(EMAIL_CODE_REQUEST_EMAIL_CHANGE_PATH);
    expect(endpoints.changeEmailEmailOTP.path).toBe(EMAIL_CODE_CHANGE_EMAIL_PATH);
    // The guards only answer 404 over HTTP for a path they match.
    for (const path of EMAIL_CODE_IN_PROCESS_ONLY_PATHS) expect(isEmailCodeGuardedPath(path)).toBe(true);
  });

  // createVerificationOTP mints an email-verification code for any address. It must never be routable:
  // better-call's router skips an endpoint with no path or with SERVER_ONLY metadata, and it has both.
  test("createVerificationOTP is server-only: no path, and marked SERVER_ONLY", () => {
    const { createVerificationOTP } = emailCodePlugin().endpoints;
    expect(createVerificationOTP.path).toBeUndefined();
    expect(createVerificationOTP.options.metadata).toMatchObject({ SERVER_ONLY: true });
  });

  test("passes the reviewed options to emailOTP", () => {
    expect(createEmailOTPBase().options).toMatchObject({
      otpLength: 8,
      expiresIn: 600,
      allowedAttempts: 5,
      storeOTP: "encrypted",
      resendStrategy: "rotate",
      disableSignUp: false,
      // A change needs a code from the current mailbox first; without it a stolen session could move the
      // account to an address the thief controls.
      changeEmail: { enabled: true, verifyCurrentEmail: true },
    });
    // The constants are the single source the docs and the email copy read from.
    expect([EMAIL_CODE_LENGTH, EMAIL_CODE_TTL_SECONDS, EMAIL_CODE_ALLOWED_ATTEMPTS]).toEqual([8, 600, 5]);
  });

  test("the parts of the base plugin we drop are inert with our options", () => {
    const base = createEmailOTPBase();
    // init only overrides email verification when overrideDefaultEmailVerification is set.
    expect(base.init({} as Parameters<typeof base.init>[0])).toBeUndefined();
    // The sign-up after-hook only fires with sendVerificationOnSignUp.
    const [afterHook] = base.hooks.after;
    expect(afterHook.matcher({ path: "/sign-up/email" } as Parameters<typeof afterHook.matcher>[0])).toBe(
      false
    );
    // And our plugin does not carry the base plugin's own hooks, init or rate-limit rules.
    const plugin = emailCodePlugin() as Record<string, unknown>;
    expect(plugin.init).toBeUndefined();
    expect(plugin.rateLimit).toBeUndefined();
  });

  /**
   * The send hook (`handleSendBefore` in guards.ts) copies Better Auth's own normalisation and format
   * check, and returns early for an address Better Auth will refuse, so that every malformed address gets
   * the same INVALID_EMAIL whether or not it has an account. If Better Auth changed either step, the hook
   * would decide admission on a different form than Better Auth checks, and that 400 could again appear
   * only for admitted addresses. So this runs the real endpoint, with our options, in-process.
   */
  describe("send-path email rule (guards.ts handleSendBefore copies it)", () => {
    const createAuth = () => {
      const db: Record<string, Record<string, unknown>[]> = {
        user: [],
        session: [],
        account: [],
        verification: [],
      };
      const auth = betterAuth({
        baseURL: "http://localhost:3000",
        secret: "email-code-plugin-contract-test-secret-0123456789",
        database: memoryAdapter(db),
        plugins: [createEmailOTPBase()],
      });
      return { auth, db };
    };

    beforeEach(() => {
      vi.mocked(sendEmailCodeGated).mockClear();
    });

    test.each([" person@example.com", "person@example.com ", "%@example.com", "per son@example.com", ""])(
      "refuses the malformed address %j with INVALID_EMAIL before storing or sending a code",
      async (email) => {
        const { auth, db } = createAuth();

        const error = await auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } }).then(
          () => null,
          (thrown: unknown) => thrown
        );

        expect(error).toBeInstanceOf(APIError);
        expect((error as APIError).body?.code).toBe("INVALID_EMAIL");
        expect(db.verification).toHaveLength(0);
        expect(sendEmailCodeGated).not.toHaveBeenCalled();
      }
    );

    test("lowercases the address before storing and sending the code, as the hook does", async () => {
      const { auth, db } = createAuth();

      await auth.api.sendVerificationOTP({ body: { email: "Person@Example.COM", type: "sign-in" } });

      expect(sendEmailCodeGated).toHaveBeenCalledOnce();
      expect(vi.mocked(sendEmailCodeGated).mock.calls[0][0]).toMatchObject({
        email: "person@example.com",
        type: "sign-in",
      });
      expect(db.verification.map((row) => row.identifier)).toEqual(["sign-in-otp-person@example.com"]);
    });

    test("is re-reviewed on every better-auth bump", () => {
      // better-auth's exports map hides package.json, so read it next to the resolved entry point.
      const { version } = JSON.parse(
        readFileSync(new URL("../package.json", import.meta.resolve("better-auth")), "utf8")
      ) as { version: string };
      expect(
        version,
        "better-auth changed: re-read sendVerificationOTP in better-auth/dist/plugins/email-otp/routes.mjs " +
          "(email.toLowerCase(), then z.email()) and make the early return in guards.ts handleSendBefore " +
          "match it exactly, then update this version"
      ).toBe("1.7.18");
    });
  });
});
