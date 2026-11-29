import type { BetterAuthOptions } from "better-auth";
import { createCookieGetter } from "better-auth/cookies";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { GUARDED_AUTH_COOKIES } from "./auth-cookie-guard";

/**
 * The cookie names and attributes come from Better Auth's own getter, run over the shared settings
 * `auth.ts` passes it. A Better Auth upgrade that changes how they are derived (it would only take
 * `useSecureCookies` being honoured differently) fails here rather than in a browser.
 */
const { constantsMock, envMock } = vi.hoisted(() => ({
  constantsMock: { AUTH_URL: undefined as string | undefined },
  envMock: { WEBAPP_URL: undefined as string | undefined },
}));

vi.mock("@/lib/constants", () => constantsMock);
vi.mock("@/lib/env", () => ({ env: envMock }));

const BASE_URL = "https://forms.example.test";

const load = async (authUrl: string) => {
  constantsMock.AUTH_URL = authUrl;
  vi.resetModules();
  const cookies = await import("./auth-cookies");
  const guard = await import("./auth-cookie-guard");
  return { ...cookies, ...guard };
};

/** The cookie part of `auth.ts`'s `advanced` options. */
const authOptions = (
  cookies: Awaited<ReturnType<typeof load>>,
  advanced: BetterAuthOptions["advanced"] = {}
): BetterAuthOptions => ({
  baseURL: BASE_URL,
  advanced: {
    useSecureCookies: false,
    cookiePrefix: cookies.AUTH_COOKIE_PREFIX,
    defaultCookieAttributes: cookies.AUTH_DEFAULT_COOKIE_ATTRIBUTES,
    cookies: { state: { attributes: { maxAge: 600 } } },
    ...advanced,
  },
});

beforeEach(() => {
  envMock.WEBAPP_URL = undefined;
});

const HTTP_URL = "http://localhost:3000";

// Whether the list is complete is checked against a running Better Auth instance, in
// auth-host-cookie.integration.test.ts (its core cookies and every Set-Cookie it sends).
describe("Better Auth cookies on https", () => {
  test.each(GUARDED_AUTH_COOKIES)("%s is a valid __Host- cookie", async (cookieName) => {
    const cookies = await load(BASE_URL);

    const { name, attributes } = createCookieGetter(authOptions(cookies))(cookieName);

    expect(name).toBe(`__Host-formbricks.${cookieName}`);
    expect(name).not.toContain("__Secure-");
    expect(attributes.secure).toBe(true);
    expect(attributes.path).toBe("/");
    expect(attributes.domain).toBeUndefined();
  });

  test("the session cookie Better Auth sets is the one the proxy reads", async () => {
    const cookies = await load(BASE_URL);

    expect(createCookieGetter(authOptions(cookies))("session_token").name).toBe(
      cookies.SESSION_TOKEN_COOKIE_NAME
    );
  });
});

describe("assertHostPrefixedAuthCookies", () => {
  test("accepts the configuration auth.ts uses", async () => {
    const cookies = await load(BASE_URL);

    expect(() => cookies.assertHostPrefixedAuthCookies(authOptions(cookies))).not.toThrow();
  });

  test("refuses useSecureCookies, which prepends __Secure- to the __Host- prefix", async () => {
    const cookies = await load(BASE_URL);

    expect(() =>
      cookies.assertHostPrefixedAuthCookies(authOptions(cookies, { useSecureCookies: true }))
    ).toThrow(/__Secure-__Host-formbricks\.session_token: name is not __Host- prefixed/);
  });

  test("refuses a cookie name outside the __Host- prefix", async () => {
    const cookies = await load(BASE_URL);

    expect(() =>
      cookies.assertHostPrefixedAuthCookies(authOptions(cookies, { cookiePrefix: "formbricks" }))
    ).toThrow(/formbricks\.session_token: name is not __Host- prefixed/);
  });

  test("refuses a cookie that is not Secure", async () => {
    const cookies = await load(BASE_URL);
    const options = authOptions(cookies, {
      defaultCookieAttributes: { ...cookies.AUTH_DEFAULT_COOKIE_ATTRIBUTES, secure: false },
    });

    expect(() => cookies.assertHostPrefixedAuthCookies(options)).toThrow(/not Secure/);
  });

  test("refuses a path other than /", async () => {
    const cookies = await load(BASE_URL);
    const options = authOptions(cookies, {
      cookies: { state: { attributes: { maxAge: 600, path: "/api/auth" } } },
    });

    expect(() => cookies.assertHostPrefixedAuthCookies(options)).toThrow(
      /__Host-formbricks\.state: Path=\/api\/auth/
    );
  });

  test("refuses a Domain, which would let every subdomain read and set the cookie", async () => {
    const cookies = await load(BASE_URL);
    const options = authOptions(cookies, {
      crossSubDomainCookies: { enabled: true, domain: "example.test" },
    });

    expect(() => cookies.assertHostPrefixedAuthCookies(options)).toThrow(/Domain=example\.test/);
  });

  test("refuses a __Host- session cookie the proxy does not read", async () => {
    const cookies = await load(BASE_URL);

    expect(() =>
      cookies.assertHostPrefixedAuthCookies(authOptions(cookies, { cookiePrefix: "__Host-other" }))
    ).toThrow(
      /session cookie is __Host-other\.session_token, but the proxy only reads __Host-formbricks\.session_token/
    );
  });

  test("accepts the configuration auth.ts uses over http", async () => {
    const cookies = await load(HTTP_URL);

    expect(cookies.AUTH_COOKIE_PREFIX).toBe("formbricks");
    expect(createCookieGetter(authOptions(cookies))("session_token").name).toBe(
      cookies.SESSION_TOKEN_COOKIE_NAME
    );
    expect(() => cookies.assertHostPrefixedAuthCookies(authOptions(cookies))).not.toThrow();
  });

  test("skips the __Host- checks over http, where no cookie can be Secure", async () => {
    const cookies = await load(HTTP_URL);
    const options = authOptions(cookies, {
      crossSubDomainCookies: { enabled: true, domain: "example.test" },
    });

    expect(() => cookies.assertHostPrefixedAuthCookies(options)).not.toThrow();
  });

  test("refuses a session cookie the proxy does not read over http too", async () => {
    const cookies = await load(HTTP_URL);

    expect(() =>
      cookies.assertHostPrefixedAuthCookies(authOptions(cookies, { cookiePrefix: "other" }))
    ).toThrow(/session cookie is other\.session_token, but the proxy only reads formbricks\.session_token/);
  });

  test("refuses useSecureCookies over http, which renames the session cookie to __Secure-", async () => {
    const cookies = await load(HTTP_URL);

    expect(() =>
      cookies.assertHostPrefixedAuthCookies(authOptions(cookies, { useSecureCookies: true }))
    ).toThrow(/session cookie is __Secure-formbricks\.session_token/);
  });
});
