import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { FORMBRICKS_CLIENT_IP_HEADER } from "@/lib/utils/client-ip";
import { INGEST_REQUEST_BODY_LIMIT_BYTES, config, proxy } from "./proxy";

const { mockGetProxySession, mockIsPublicDomainConfigured, mockIsRequestFromPublicDomain } = vi.hoisted(
  () => ({
    mockGetProxySession: vi.fn(),
    mockIsPublicDomainConfigured: vi.fn(),
    mockIsRequestFromPublicDomain: vi.fn(),
  })
);

// Pins the cookie scheme, so the cookie names asserted below do not depend on the local `.env`.
const authCookiesMock = vi.hoisted(() => ({ USE_SECURE_COOKIES: false }));

vi.mock("@/modules/auth/lib/auth-cookies", () => authCookiesMock);

vi.mock("@/modules/auth/lib/proxy-session", () => ({
  getProxySession: mockGetProxySession,
}));

vi.mock("@/app/middleware/domain-utils", () => ({
  isPublicDomainConfigured: mockIsPublicDomainConfigured,
  isRequestFromPublicDomain: mockIsRequestFromPublicDomain,
}));

vi.mock("@/app/middleware/endpoint-validator", () => ({
  isAuthProtectedRoute: (url: string) => url.startsWith("/environments"),
  isRouteAllowedForDomain: vi.fn(() => true),
}));

vi.mock("@/lib/constants", () => ({
  TRUSTED_PROXY_HOP_COUNT: 1,
  WEBAPP_URL: "http://localhost:3000",
}));

vi.mock("@/lib/utils/url", () => ({
  getValidatedCallbackUrl: (url: string | null, webAppUrl: string) => {
    if (!url) {
      return null;
    }

    try {
      const parsedWebAppUrl = new URL(webAppUrl);
      const parsedUrl = new URL(url, parsedWebAppUrl.origin);
      return parsedUrl.origin === parsedWebAppUrl.origin ? parsedUrl.toString() : null;
    } catch {
      return null;
    }
  },
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

describe("proxy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsPublicDomainConfigured.mockReturnValue(false);
    mockIsRequestFromPublicDomain.mockReturnValue(false);
  });

  test("redirects unauthenticated protected routes to login with callbackUrl", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const response = await proxy(new NextRequest("http://localhost:3000/environments/test"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/auth/login?callbackUrl=http%3A%2F%2Flocalhost%3A3000%2Fenvironments%2Ftest"
    );
  });

  test("rewrites ID-free marketing links to the single marketing-links route, keeping the query", async () => {
    mockGetProxySession.mockResolvedValue({ userId: "user-1", expires: new Date(Date.now() + 60_000) });

    const response = await proxy(new NextRequest("http://localhost:3000/contacts/segments?utm_source=x"));

    expect(response.headers.get("x-middleware-rewrite")).toBe(
      "http://localhost:3000/marketing-links/contacts/segments?utm_source=x"
    );
  });

  test("does not rewrite paths that only share a prefix with a marketing link", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const response = await proxy(new NextRequest("http://localhost:3000/billing-confirmation"));

    expect(response.headers.get("x-middleware-rewrite")).toBeNull();
  });

  test("rejects invalid callback URLs", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const response = await proxy(
      new NextRequest("http://localhost:3000/auth/login?callbackUrl=https%3A%2F%2Fevil.example")
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Invalid callback URL" });
  });

  test("rejects callback URLs that only match the hostname on a different port", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const response = await proxy(
      new NextRequest(
        "http://localhost:3000/auth/login?callbackUrl=http%3A%2F%2Flocalhost%3A4000%2Fenvironments%2Ftest"
      )
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Invalid callback URL" });
  });

  test("redirects authenticated callback requests to the callback URL", async () => {
    mockGetProxySession.mockResolvedValue({
      userId: "user-1",
      expires: new Date(Date.now() + 60_000),
    });

    const response = await proxy(
      new NextRequest(
        "http://localhost:3000/auth/login?callbackUrl=http%3A%2F%2Flocalhost%3A3000%2Fenvironments%2Ftest"
      )
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost:3000/environments/test");
  });

  test("sets the active-workspace cookie from a /workspaces/[workspaceId] path", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const response = await proxy(new NextRequest("http://localhost:3000/workspaces/ws-123/surveys"));

    expect(response.cookies.get("formbricks-workspace-id")?.value).toBe("ws-123");
  });

  test("does not set the active-workspace cookie on non-workspace paths", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const response = await proxy(
      new NextRequest("http://localhost:3000/organizations/org-1/settings/general")
    );

    expect(response.cookies.get("formbricks-workspace-id")).toBeUndefined();
  });

  test("does not re-set the active-workspace cookie when the request already carries the same value", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const request = new NextRequest("http://localhost:3000/workspaces/ws-123/surveys");
    request.cookies.set("formbricks-workspace-id", "ws-123");

    const response = await proxy(request);

    expect(response.cookies.get("formbricks-workspace-id")).toBeUndefined();
  });

  test("updates the active-workspace cookie when navigating to a different workspace", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const request = new NextRequest("http://localhost:3000/workspaces/ws-456/surveys");
    request.cookies.set("formbricks-workspace-id", "ws-123");

    const response = await proxy(request);

    expect(response.cookies.get("formbricks-workspace-id")?.value).toBe("ws-456");
  });

  test.each([
    ["next-router-prefetch"],
    ["next-router-segment-prefetch"],
    ["next-instant-navigation-testing-prefetch"],
  ])("leaves the active-workspace cookie alone on a %s request", async (prefetchHeader) => {
    mockGetProxySession.mockResolvedValue(null);

    // The router keeps prefetching the links of a tree it rendered earlier, so after a workspace is
    // deleted it still prefetches that workspace's links. Honouring one would overwrite the
    // surviving workspace the delete action stored with a workspace that no longer exists.
    // In a running server Next.js strips `next-router-prefetch` and `next-router-segment-prefetch`
    // before Proxy runs, so these cases exercise only the guard, not production behaviour.
    const request = new NextRequest("http://localhost:3000/workspaces/ws-deleted/settings/workspace/tags", {
      headers: { [prefetchHeader]: "1" },
    });
    request.cookies.set("formbricks-workspace-id", "ws-surviving");

    const response = await proxy(request);

    expect(response.cookies.get("formbricks-workspace-id")).toBeUndefined();
  });

  test("still sets the active-workspace cookie on a client-side navigation to a workspace", async () => {
    mockGetProxySession.mockResolvedValue(null);

    // A soft navigation is an RSC request too; only the prefetch headers separate it from a
    // prefetch, so excluding prefetches must not stop the cookie from following a real route change.
    const request = new NextRequest("http://localhost:3000/workspaces/ws-456/surveys", {
      headers: { rsc: "1", "next-router-state-tree": "%5B%22%22%5D" },
    });
    request.cookies.set("formbricks-workspace-id", "ws-123");

    const response = await proxy(request);

    expect(response.cookies.get("formbricks-workspace-id")?.value).toBe("ws-456");
  });

  test("sets the active-organization cookie from an /organizations/[organizationId] path", async () => {
    mockGetProxySession.mockResolvedValue({
      userId: "user-1",
      expires: new Date(Date.now() + 60_000),
    });

    // An organization with no workspace lands here; without this cookie, account settings would
    // follow the workspace cookie back into the previously visited organization.
    const request = new NextRequest("http://localhost:3000/organizations/org-2/landing");
    request.cookies.set("formbricks-workspace-id", "ws-of-org-1");

    const response = await proxy(request);

    expect(response.cookies.get("formbricks-organization-id")?.value).toBe("org-2");
    expect(response.cookies.get("formbricks-workspace-id")).toBeUndefined();
  });

  test("does not re-set the active-organization cookie when the request already carries the same value", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const request = new NextRequest("http://localhost:3000/organizations/org-2/settings/general");
    request.cookies.set("formbricks-organization-id", "org-2");

    const response = await proxy(request);

    expect(response.cookies.get("formbricks-organization-id")).toBeUndefined();
  });

  test("clears the active-organization cookie when a workspace is visited", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const request = new NextRequest("http://localhost:3000/workspaces/ws-1/surveys");
    request.cookies.set("formbricks-organization-id", "org-2");

    const response = await proxy(request);

    // A deletion is a Set-Cookie with an empty value that has already expired.
    expect(response.cookies.get("formbricks-organization-id")?.value).toBe("");
    expect(response.cookies.get("formbricks-workspace-id")?.value).toBe("ws-1");
  });

  test("writes no organization cookie on a workspace request whose cookies are already current", async () => {
    mockGetProxySession.mockResolvedValue(null);

    // A Set-Cookie on a server-action POST forces a router refresh; with no organization cookie to
    // clear and the workspace cookie unchanged, the response must not carry one.
    const request = new NextRequest("http://localhost:3000/workspaces/ws-1/surveys");
    request.cookies.set("formbricks-workspace-id", "ws-1");

    const response = await proxy(request);

    expect(response.cookies.get("formbricks-organization-id")).toBeUndefined();
    expect(response.cookies.get("formbricks-workspace-id")).toBeUndefined();
  });

  test("leaves the active-organization cookie alone on a prefetch", async () => {
    mockGetProxySession.mockResolvedValue(null);

    // Exercises only the guard: Next.js strips this header before Proxy runs in a running server.
    const request = new NextRequest("http://localhost:3000/organizations/org-2/settings/general", {
      headers: { "next-router-prefetch": "1" },
    });

    const response = await proxy(request);

    expect(response.cookies.get("formbricks-organization-id")).toBeUndefined();
  });

  describe("server-action requests", () => {
    // A server action POSTs to the page's own URL. A Set-Cookie on its response makes Next.js mark the
    // action revalidated and refresh the whole router tree, which can drop client state the action
    // just returned, so an action must never write these cookies.
    const serverAction = (path: string, cookies: Record<string, string>) => {
      const request = new NextRequest(`http://localhost:3000${path}`, {
        method: "POST",
        headers: { "next-action": "server-action-id" },
      });
      for (const [name, value] of Object.entries(cookies)) request.cookies.set(name, value);
      return proxy(request);
    };

    test.each([
      ["absent", {}],
      ["different", { "formbricks-organization-id": "org-other" }],
    ])(
      "writes no cookie on an /organizations action when the organization cookie is %s",
      async (_, cookies) => {
        mockGetProxySession.mockResolvedValue(null);

        const response = await serverAction("/organizations/org-1/settings/api-keys", cookies);

        expect(response.headers.get("set-cookie")).toBeNull();
      }
    );

    test("writes no cookie on a /workspaces action with a stale workspace and an organization cookie", async () => {
      mockGetProxySession.mockResolvedValue(null);

      const response = await serverAction("/workspaces/ws-1/surveys", {
        "formbricks-workspace-id": "ws-stale",
        "formbricks-organization-id": "org-1",
      });

      expect(response.headers.get("set-cookie")).toBeNull();
    });

    test.each(["GET", "HEAD"])("still records the context on a %s visit", async (method) => {
      mockGetProxySession.mockResolvedValue(null);

      const workspaceVisit = new NextRequest("http://localhost:3000/workspaces/ws-1/surveys", { method });
      workspaceVisit.cookies.set("formbricks-workspace-id", "ws-stale");
      workspaceVisit.cookies.set("formbricks-organization-id", "org-1");
      const workspaceResponse = await proxy(workspaceVisit);

      expect(workspaceResponse.cookies.get("formbricks-workspace-id")?.value).toBe("ws-1");
      expect(workspaceResponse.cookies.get("formbricks-organization-id")?.value).toBe("");

      const organizationVisit = new NextRequest("http://localhost:3000/organizations/org-1/landing", {
        method,
      });
      const organizationResponse = await proxy(organizationVisit);

      expect(organizationResponse.cookies.get("formbricks-organization-id")?.value).toBe("org-1");
    });
  });

  describe("active-context cookies over HTTPS", () => {
    // A sibling subdomain can set a `Domain=` cookie under a plain name, but never a `__Host-` one.
    let httpsProxy: typeof proxy;

    beforeAll(async () => {
      authCookiesMock.USE_SECURE_COOKIES = true;
      vi.resetModules();
      ({ proxy: httpsProxy } = await import("./proxy"));
    });

    afterAll(() => {
      authCookiesMock.USE_SECURE_COOKIES = false;
    });

    const setCookieAttributes = (response: Response, name: string) =>
      response.headers
        .getSetCookie()
        .find((cookie) => cookie.startsWith(`${name}=`))
        ?.split("; ");

    test("sets the workspace cookie under a __Host- name with Secure and Path=/", async () => {
      mockGetProxySession.mockResolvedValue(null);

      const response = await httpsProxy(new NextRequest("https://localhost:3000/workspaces/ws-1/surveys"));

      const attributes = setCookieAttributes(response, "__Host-formbricks-workspace-id");
      expect(attributes?.[0]).toBe("__Host-formbricks-workspace-id=ws-1");
      expect(attributes).toEqual(expect.arrayContaining(["Path=/", "Secure", "HttpOnly", "SameSite=lax"]));
      expect(attributes?.some((attribute) => attribute.startsWith("Domain="))).toBe(false);
      expect(setCookieAttributes(response, "formbricks-workspace-id")).toBeUndefined();
    });

    test("sets the organization cookie under a __Host- name with Secure and Path=/", async () => {
      mockGetProxySession.mockResolvedValue(null);

      const response = await httpsProxy(
        new NextRequest("https://localhost:3000/organizations/org-1/landing")
      );

      const attributes = setCookieAttributes(response, "__Host-formbricks-organization-id");
      expect(attributes?.[0]).toBe("__Host-formbricks-organization-id=org-1");
      expect(attributes).toEqual(expect.arrayContaining(["Path=/", "Secure", "HttpOnly", "SameSite=lax"]));
    });

    test("clears the organization cookie with Secure and Path=/, or the browser would ignore the clear", async () => {
      mockGetProxySession.mockResolvedValue(null);

      const request = new NextRequest("https://localhost:3000/workspaces/ws-1/surveys");
      request.cookies.set("__Host-formbricks-organization-id", "org-2");

      const response = await httpsProxy(request);

      const attributes = setCookieAttributes(response, "__Host-formbricks-organization-id");
      expect(attributes?.[0]).toBe("__Host-formbricks-organization-id=");
      expect(attributes).toEqual(
        expect.arrayContaining(["Path=/", "Secure", "Expires=Thu, 01 Jan 1970 00:00:00 GMT"])
      );
    });

    test("ignores the unprefixed cookies: their value is not trusted and they are not cleared", async () => {
      mockGetProxySession.mockResolvedValue(null);

      // The value a sibling subdomain could plant must not stand in for the current cookie.
      const request = new NextRequest("https://localhost:3000/workspaces/ws-1/surveys");
      request.cookies.set("formbricks-workspace-id", "ws-1");
      request.cookies.set("formbricks-organization-id", "org-2");

      const response = await httpsProxy(request);

      expect(setCookieAttributes(response, "__Host-formbricks-workspace-id")?.[0]).toBe(
        "__Host-formbricks-workspace-id=ws-1"
      );
      expect(response.headers.getSetCookie()).toHaveLength(1);
    });

    test("writes no cookie on a server action", async () => {
      mockGetProxySession.mockResolvedValue(null);

      const request = new NextRequest("https://localhost:3000/workspaces/ws-1/surveys", {
        method: "POST",
        headers: { "next-action": "server-action-id" },
      });
      request.cookies.set("__Host-formbricks-workspace-id", "ws-stale");
      request.cookies.set("__Host-formbricks-organization-id", "org-1");

      const response = await httpsProxy(request);

      expect(response.headers.get("set-cookie")).toBeNull();
    });
  });

  test("overwrites a caller-supplied private IP header with the canonical trusted hop", async () => {
    mockGetProxySession.mockResolvedValue(null);
    const request = new NextRequest("http://localhost:3000/api/auth/sign-in/email", {
      headers: {
        [FORMBRICKS_CLIENT_IP_HEADER]: "198.51.100.99",
        "x-forwarded-for": "198.51.100.10, 203.0.113.7:54321",
      },
    });

    const response = await proxy(request);

    expect(response.headers.get(`x-middleware-request-${FORMBRICKS_CLIENT_IP_HEADER}`)).toBe("203.0.113.7");
    expect(response.headers.get(FORMBRICKS_CLIENT_IP_HEADER)).toBeNull();
  });

  test("forwards no cookie whose name is not a token, so no parser can trim it into the __Host- name", async () => {
    mockGetProxySession.mockResolvedValue(null);
    const request = new NextRequest("http://localhost:3000/api/auth/get-session", {
      headers: {
        cookie: "\u00A0__Host-formbricks.session_token=planted; __Host-formbricks.session_token=real; a=1",
      },
    });

    const response = await proxy(request);

    expect(response.headers.get("x-middleware-request-cookie")).toBe(
      "__Host-formbricks.session_token=real; a=1"
    );
    const proxiedRequest = mockGetProxySession.mock.calls[0][0] as NextRequest;
    expect(proxiedRequest.headers.get("cookie")).toBe("__Host-formbricks.session_token=real; a=1");
  });

  test("forwards no Cookie header when the only cookie is a planted non-token __Host- name", async () => {
    // Signed out, with only the sibling-subdomain cookie: the login-CSRF case. Downstream must see no
    // cookie at all, or a name-trimming parser would sign the browser into the planted session.
    mockGetProxySession.mockResolvedValue(null);
    const request = new NextRequest("http://localhost:3000/api/auth/get-session", {
      headers: { cookie: " __Host-formbricks.session_token=planted" },
    });

    const response = await proxy(request);

    expect(response.headers.get("x-middleware-request-cookie")).toBeNull();
    expect(response.headers.get("x-middleware-override-headers")?.split(",")).not.toContain("cookie");
    const proxiedRequest = mockGetProxySession.mock.calls[0][0] as NextRequest;
    expect(proxiedRequest.headers.get("cookie")).toBeNull();
  });

  test("forwards a valid Cookie header unchanged", async () => {
    mockGetProxySession.mockResolvedValue(null);
    const cookie = "__Host-formbricks.session_token=real;a=1";
    const request = new NextRequest("http://localhost:3000/api/auth/get-session", { headers: { cookie } });

    const response = await proxy(request);

    expect(response.headers.get("x-middleware-request-cookie")).toBe(cookie);
  });

  test("removes a caller-supplied private IP header when trusted-hop resolution fails", async () => {
    mockGetProxySession.mockResolvedValue(null);
    const request = new NextRequest("http://localhost:3000/api/auth/sign-in/email", {
      headers: {
        [FORMBRICKS_CLIENT_IP_HEADER]: "198.51.100.99",
        "x-forwarded-for": "not-an-ip",
      },
    });

    const response = await proxy(request);

    expect(response.headers.get(`x-middleware-request-${FORMBRICKS_CLIENT_IP_HEADER}`)).toBeNull();
    expect(response.headers.get("x-middleware-override-headers")?.split(",")).not.toContain(
      FORMBRICKS_CLIENT_IP_HEADER
    );
    expect(response.headers.get(FORMBRICKS_CLIENT_IP_HEADER)).toBeNull();
  });

  describe("PostHog /ingest body limit", () => {
    const ingest = (path: string, headers: Record<string, string>) =>
      proxy(new NextRequest(`http://localhost:3000${path}`, { method: "POST", headers }));

    test("refuses a declared body over the limit with 413", async () => {
      const response = await ingest("/ingest/s/", {
        "content-length": String(INGEST_REQUEST_BODY_LIMIT_BYTES + 1),
      });

      expect(response.status).toBe(413);
    });

    test("refuses a Content-Length that does not parse with 413", async () => {
      const response = await ingest("/ingest/e/", { "content-length": "lots" });

      expect(response.status).toBe(413);
    });

    test.each(["/ingest/e/", "/INGEST/e", "/InGeSt/batch", "/Ingest"])(
      "refuses a body of undeclared length to %s with 411",
      async (path) => {
        // Next's rewrite matches any case of the path, so the bound has to as well.
        const response = await ingest(path, { "transfer-encoding": "chunked" });

        expect(response.status).toBe(411);
      }
    );

    test("forwards a body up to the limit", async () => {
      mockGetProxySession.mockResolvedValue(null);
      const response = await ingest("/ingest/e/", {
        "content-length": String(INGEST_REQUEST_BODY_LIMIT_BYTES),
      });

      expect(response.headers.get("x-middleware-next")).toBe("1");
    });

    test.each(["/ingestion", "/api/v1/management/responses"])(
      "leaves %s to its own route's limits",
      async (path) => {
        mockGetProxySession.mockResolvedValue(null);
        const response = await ingest(path, { "transfer-encoding": "chunked" });

        expect(response.headers.get("x-middleware-next")).toBe("1");
      }
    );
  });
});

describe("proxy matcher", () => {
  test.each([
    "/api/auth/sign-in/email",
    "/api/auth/sso-recovery/request",
    "/api/auth/sso-recovery/consume/token",
    "/api/v1/client/workspace-1/responses",
    "/api/v2/client/workspace-1/responses",
  ])("includes client-IP consumer %s", (url) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
  });

  test.each(["/jsonresponse", "/iconscustom", "/publicapi/foo"])(
    "includes dynamic route with asset-like prefix %s",
    (url) => {
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
    }
  );

  test("includes server-action requests", () => {
    expect(
      unstable_doesMiddlewareMatch({
        config,
        url: "/workspaces/workspace-1/surveys",
        headers: { "next-action": "server-action-id" },
      })
    ).toBe(true);
  });

  test.each(["/_next/static/chunks/app.js", "/_next/image", "/images/logo.svg", "/favicon.ico"])(
    "excludes static asset %s",
    (url) => {
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
    }
  );
});
