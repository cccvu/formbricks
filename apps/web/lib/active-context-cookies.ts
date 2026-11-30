import "server-only";
import { USE_SECURE_COOKIES } from "@/modules/auth/lib/auth-cookies";

/**
 * On HTTPS the names start with `__Host-`: the browser stores such a cookie only when it is `Secure`,
 * has `Path=/` and no `Domain`, so a sibling subdomain cannot set (toss) it. Readers look up only these
 * exact names, so an unprefixed cookie of the same name is ignored.
 */
const PREFIX = USE_SECURE_COOKIES ? "__Host-" : "";

// Server-readable mirror of the "last active workspace". The proxy sets this from the
// /workspaces/[workspaceId] path so server components (e.g. the workspace-agnostic org-settings
// shell) can resolve the current workspace during render — localStorage is browser-only.
export const FORMBRICKS_WORKSPACE_ID_COOKIE = `${PREFIX}formbricks-workspace-id`;

// Server-readable "last active organization", set by the proxy from /organizations/[organizationId]
// paths and cleared again on any /workspaces/[workspaceId] visit. It only exists while the most recent
// org-scoped visit is newer than the last workspace visit — e.g. an organization with no workspace
// yet (its landing page) — which is exactly when the workspace cookie above names the wrong
// organization. Account settings, which carry no organization in the URL, read it first.
export const FORMBRICKS_ORGANIZATION_ID_COOKIE = `${PREFIX}formbricks-organization-id`;

export const ACTIVE_CONTEXT_COOKIE_OPTIONS = {
  path: "/",
  sameSite: "lax",
  httpOnly: true,
  secure: USE_SECURE_COOKIES,
  maxAge: 60 * 60 * 24 * 365,
} as const;

/** A clear reaches a `__Host-` cookie only when it is `Secure` with `Path=/`, like the set. */
export const ACTIVE_CONTEXT_COOKIE_CLEAR_OPTIONS = { path: "/", secure: USE_SECURE_COOKIES } as const;
