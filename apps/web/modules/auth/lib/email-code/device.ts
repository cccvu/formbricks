import "server-only";
import { AUTH_COOKIE_PREFIX, USE_SECURE_COOKIES } from "../auth-cookies";
import { EMAIL_CODE_DEVICE_COOKIE_SUFFIX, EMAIL_CODE_DEVICE_TTL_SECONDS } from "./constants";
import type { TEmailCodePool } from "./limits";
import { createDeviceToken, isValidDeviceToken } from "./tokens";

/**
 * Named like the Better Auth cookies, so it is `__Host-` over HTTPS (Secure, Path=/, no Domain: no sibling
 * subdomain can set or read it) and follows any change to `AUTH_COOKIE_PREFIX`.
 */
export const getEmailCodeDeviceCookieName = (): string =>
  `${AUTH_COOKIE_PREFIX}.${EMAIL_CODE_DEVICE_COOKIE_SUFFIX}`;

type TCookieReader = { getCookie?: (name: string) => string | null | undefined } | undefined;
type TCookieWriter = {
  setCookie: (name: string, value: string, options: Record<string, unknown>) => unknown;
};

export const getEmailCodePool = (ctx: TCookieReader, email: string): TEmailCodePool => {
  const token = ctx?.getCookie?.(getEmailCodeDeviceCookieName());
  return isValidDeviceToken(token, email) ? "device" : "shared";
};

export const setEmailCodeDeviceCookie = (ctx: TCookieWriter, email: string): void => {
  ctx.setCookie(getEmailCodeDeviceCookieName(), createDeviceToken(email), {
    httpOnly: true,
    secure: USE_SECURE_COOKIES,
    sameSite: "lax",
    path: "/",
    maxAge: EMAIL_CODE_DEVICE_TTL_SECONDS,
  });
};
