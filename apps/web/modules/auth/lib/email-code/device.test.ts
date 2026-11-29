import { describe, expect, test, vi } from "vitest";

/**
 * The trusted-device cookie name is derived from `AUTH_COOKIE_PREFIX`, which depends on the URL scheme
 * read at import time, so each case reloads the modules under a given AUTH_URL. The expected names are
 * written out in full: browsers that already hold a device cookie must keep presenting the same name.
 */
const constantsMock = {
  AUTH_URL: undefined as string | undefined,
  ENCRYPTION_KEY: "0".repeat(64),
};

vi.mock("@/lib/constants", () => constantsMock);
vi.mock("@/lib/env", () => ({ env: { WEBAPP_URL: undefined } }));

const load = async (authUrl: string) => {
  constantsMock.AUTH_URL = authUrl;
  vi.resetModules();
  return import("./device");
};

const address = "owner@example.com";

describe.each([
  ["https", "https://forms.example.test", "__Host-formbricks.email_code_device", true],
  ["http", "http://localhost:3000", "formbricks.email_code_device", false],
])("trusted-device cookie on %s", (_scheme, authUrl, expectedName, secure) => {
  test(`is named ${expectedName}`, async () => {
    const { getEmailCodeDeviceCookieName } = await load(authUrl);

    expect(getEmailCodeDeviceCookieName()).toBe(expectedName);
  });

  test("is set under that name, host-only and HttpOnly", async () => {
    const { setEmailCodeDeviceCookie } = await load(authUrl);
    const setCookie = vi.fn();

    setEmailCodeDeviceCookie({ setCookie }, address);

    expect(setCookie).toHaveBeenCalledWith(
      expectedName,
      expect.any(String),
      expect.objectContaining({ httpOnly: true, secure, path: "/", sameSite: "lax" })
    );
    expect(setCookie.mock.calls[0][2]).not.toHaveProperty("domain");
  });

  test("is read back under that name only", async () => {
    const { getEmailCodePool, setEmailCodeDeviceCookie } = await load(authUrl);
    const jar = new Map<string, string>();
    setEmailCodeDeviceCookie({ setCookie: (name, value) => jar.set(name, value) }, address);

    expect(getEmailCodePool({ getCookie: (name) => jar.get(name) }, address)).toBe("device");
    expect(getEmailCodePool({ getCookie: (name) => jar.get(name) }, "other@example.com")).toBe("shared");

    const otherName = expectedName.startsWith("__Host-")
      ? expectedName.slice("__Host-".length)
      : `__Host-${expectedName}`;
    const renamed = new Map([[otherName, jar.get(expectedName) ?? ""]]);
    expect(getEmailCodePool({ getCookie: (name) => renamed.get(name) }, address)).toBe("shared");
  });
});
