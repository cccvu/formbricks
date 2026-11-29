import Link from "next/link";
import { isValidElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { verifyInviteToken } from "@/lib/jwt";
import { getInvite } from "@/modules/auth/invite/lib/invite";
import { getSession } from "@/modules/auth/lib/session";
import { InvitePage } from "./page";

const { flags } = vi.hoisted(() => ({ flags: { emailCodeAuthEnabled: false } }));

vi.mock("@/lib/constants", () => ({
  get EMAIL_CODE_AUTH_ENABLED() {
    return flags.emailCodeAuthEnabled;
  },
  WEBAPP_URL: "https://app.example.com",
}));
vi.mock("@/lib/jwt", () => ({ verifyInviteToken: vi.fn() }));
vi.mock("@/modules/auth/invite/lib/invite", () => ({ getInvite: vi.fn(), deleteInvite: vi.fn() }));
vi.mock("@/modules/auth/invite/lib/team", () => ({ createTeamMembership: vi.fn() }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/user/service", () => ({ getUser: vi.fn(), updateUser: vi.fn() }));
vi.mock("@/lib/membership/service", () => ({ createMembership: vi.fn() }));
vi.mock("@/modules/email", () => ({ sendInviteAcceptedEmail: vi.fn() }));
vi.mock("@/lingodotdev/server", () => ({ getTranslate: async () => (key: string) => key }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("./components/content-layout", () => ({ ContentLayout: () => null }));

type TElement = { type: unknown; props: Record<string, unknown> & { children?: unknown } };
const findElements = (node: unknown, match: (element: TElement) => boolean): TElement[] => {
  if (Array.isArray(node)) return node.flatMap((child) => findElements(child, match));
  if (!isValidElement(node)) return [];
  const element = node as unknown as TElement;
  return [...(match(element) ? [element] : []), ...findElements(element.props.children, match)];
};

const TOKEN = "tok.en";
const LOGIN_HREF = `/auth/login?callbackUrl=https://app.example.com/invite?token=${TOKEN}&email=ada%2Btest%40example.com`;

const renderSignedOut = async () => {
  const page = (await InvitePage({ searchParams: Promise.resolve({ token: TOKEN }) })) as unknown as TElement;
  const hrefs = findElements(page.props.children, (element) => element.type === Link).map(
    (link) => link.props.href
  );
  return { description: page.props.description, hrefs };
};

describe("InvitePage, signed out", () => {
  beforeEach(() => {
    flags.emailCodeAuthEnabled = false;
    vi.mocked(getSession).mockResolvedValue(null);
    vi.mocked(verifyInviteToken).mockReturnValue({ inviteId: "invite-1", email: "ada+test@example.com" });
    vi.mocked(getInvite).mockResolvedValue({
      expiresAt: new Date(Date.now() + 86_400_000),
    } as Awaited<ReturnType<typeof getInvite>>);
  });

  test("offers sign-up and sign-in when email code sign-in is off", async () => {
    const { description, hrefs } = await renderSignedOut();

    expect(description).toBe("auth.invite.happy_to_have_you_description");
    expect(hrefs).toEqual([`/auth/signup?inviteToken=${TOKEN}&email=ada%2Btest%40example.com`, LOGIN_HREF]);
  });

  // There is no sign-up form with email code sign-in: the invitee signs in by code with the invited address.
  test("offers sign-in only when email code sign-in is on", async () => {
    flags.emailCodeAuthEnabled = true;

    const { description, hrefs } = await renderSignedOut();

    expect(description).toBe("auth.invite.happy_to_have_you_sign_in_description");
    expect(hrefs).toEqual([LOGIN_HREF]);
  });
});
