import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { FORMBRICKS_LOGGED_IN_WITH_LS } from "@/lib/localStorage";
import { EmailCodeForm } from "@/modules/auth/login/components/email-code-form";
import { LoginForm } from "./login-form";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/modules/auth/lib/auth-client", () => ({
  authClient: { signIn: { email: vi.fn() }, twoFactor: { verifyTotp: vi.fn(), verifyBackupCode: vi.fn() } },
}));
vi.mock("@/modules/auth/login/components/email-code-form", () => ({
  EmailCodeForm: vi.fn(() => <div data-testid="email-code-form" />),
}));
// Enterprise components are mocked, never edited: only whether the login form renders them matters here.
vi.mock("@/modules/ee/sso/components/sso-options", () => ({ SSOOptions: () => null }));
vi.mock("@/modules/ee/two-factor-auth/components/two-factor", () => ({ TwoFactor: () => null }));
vi.mock("@/modules/ee/two-factor-auth/components/two-factor-backup", () => ({ TwoFactorBackup: () => null }));

const storage = new Map<string, string>();
const localStorageMock = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};

const baseProps = {
  emailAuthEnabled: true,
  publicSignUpEnabled: false,
  passwordResetEnabled: true,
  googleOAuthEnabled: false,
  githubOAuthEnabled: false,
  azureOAuthEnabled: false,
  oidcOAuthEnabled: false,
  isMultiOrgEnabled: false,
  isSsoEnabled: false,
  samlSsoEnabled: false,
  prefilledEmail: "ada@example.com",
  resolvedCallbackPath: "/invite?token=tok",
  resolvedCallbackUrl: "https://app.example.com/invite?token=tok",
};

const emailCodeFormProps = () => vi.mocked(EmailCodeForm).mock.lastCall?.[0];

describe("LoginForm", () => {
  beforeEach(() => {
    storage.clear();
    vi.stubGlobal("localStorage", localStorageMock);
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("with email code sign-in", () => {
    test("renders the code form, passing the email, callback and invite flag, and no password field", () => {
      render(<LoginForm {...baseProps} emailCodeAuthEnabled isInviteCallback />);

      expect(screen.getByTestId("email-code-form")).toBeInTheDocument();
      expect(emailCodeFormProps()).toEqual({
        prefilledEmail: "ada@example.com",
        resolvedCallbackPath: "/invite?token=tok",
        isInvite: true,
        lastUsed: false,
      });
      expect(screen.queryByRole("button", { name: "auth.login.login_with_email" })).not.toBeInTheDocument();
      expect(document.querySelector('input[type="password"]')).toBeNull();
    });

    test("tells the code form email was the last sign-in method on this browser", () => {
      storage.set(FORMBRICKS_LOGGED_IN_WITH_LS, "Email");

      render(<LoginForm {...baseProps} emailCodeAuthEnabled />);

      expect(emailCodeFormProps()?.lastUsed).toBe(true);
    });

    test("does not when another method was last", () => {
      storage.set(FORMBRICKS_LOGGED_IN_WITH_LS, "Google");

      render(<LoginForm {...baseProps} emailCodeAuthEnabled />);

      expect(emailCodeFormProps()?.lastUsed).toBe(false);
    });
  });

  describe("without email code sign-in", () => {
    test("renders the email and password form and no code form", () => {
      render(<LoginForm {...baseProps} emailCodeAuthEnabled={false} />);

      expect(EmailCodeForm).not.toHaveBeenCalled();
      expect(screen.queryByTestId("email-code-form")).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "auth.login.login_with_email" }));

      expect(screen.getByLabelText("common.email")).toHaveValue("ada@example.com");
      expect(document.querySelector('input[type="password"]')).not.toBeNull();
      expect(screen.getByRole("link", { name: "auth.login.forgot_your_password" })).toBeInTheDocument();
    });
  });
});
