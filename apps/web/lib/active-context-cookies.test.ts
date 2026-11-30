import { beforeEach, describe, expect, test, vi } from "vitest";

const authCookiesMock = { USE_SECURE_COOKIES: false };

vi.mock("@/modules/auth/lib/auth-cookies", () => authCookiesMock);

const load = async () => {
  vi.resetModules();
  return await import("./active-context-cookies");
};

describe("active-context cookies", () => {
  beforeEach(() => {
    authCookiesMock.USE_SECURE_COOKIES = false;
  });

  test("use the plain names without Secure over http", async () => {
    const cookies = await load();

    expect(cookies.FORMBRICKS_WORKSPACE_ID_COOKIE).toBe("formbricks-workspace-id");
    expect(cookies.FORMBRICKS_ORGANIZATION_ID_COOKIE).toBe("formbricks-organization-id");
    expect(cookies.ACTIVE_CONTEXT_COOKIE_OPTIONS).toEqual({
      path: "/",
      sameSite: "lax",
      httpOnly: true,
      secure: false,
      maxAge: 60 * 60 * 24 * 365,
    });
    expect(cookies.ACTIVE_CONTEXT_COOKIE_CLEAR_OPTIONS).toEqual({ path: "/", secure: false });
  });

  test("use __Host- names with Secure over https, so a sibling subdomain cannot set them", async () => {
    authCookiesMock.USE_SECURE_COOKIES = true;

    const cookies = await load();

    expect(cookies.FORMBRICKS_WORKSPACE_ID_COOKIE).toBe("__Host-formbricks-workspace-id");
    expect(cookies.FORMBRICKS_ORGANIZATION_ID_COOKIE).toBe("__Host-formbricks-organization-id");
    expect(cookies.ACTIVE_CONTEXT_COOKIE_OPTIONS).toEqual({
      path: "/",
      sameSite: "lax",
      httpOnly: true,
      secure: true,
      maxAge: 60 * 60 * 24 * 365,
    });
    expect(cookies.ACTIVE_CONTEXT_COOKIE_OPTIONS).not.toHaveProperty("domain");
    // A browser ignores a clear of a __Host- cookie unless it is Secure with Path=/.
    expect(cookies.ACTIVE_CONTEXT_COOKIE_CLEAR_OPTIONS).toEqual({ path: "/", secure: true });
  });
});
