import type { ReactElement } from "react";
import { describe, expect, test, vi } from "vitest";
import { WorkspaceContextWrapper } from "@/app/(app)/workspaces/[workspaceId]/context/workspace-context";
import type { TSettingsLayoutData } from "@/modules/settings/lib/navigation-data";
import { SettingsShell } from "./settings-shell";

vi.mock("@/lib/constants", () => ({
  ENTERPRISE_LICENSE_REQUEST_FORM_URL: "https://example.com/license",
  IS_FORMBRICKS_CLOUD: false,
  IS_FORMBRICKS_SURVEYS_CONFIGURED: false,
}));
vi.mock("@/app/(app)/workspaces/[workspaceId]/components/TopControlBar", () => ({
  TopControlBar: () => null,
}));
vi.mock("@/modules/settings/components/settings-navigation", () => ({
  SettingsNavigation: () => null,
}));
vi.mock("@/modules/ui/components/limits-reached-banner", () => ({
  LimitsReachedBanner: () => null,
}));
vi.mock("@/modules/ui/components/pending-downgrade-banner", () => ({
  PendingDowngradeBanner: () => null,
}));
vi.mock("@/modules/ee/license-check/lib/license", () => ({
  getPendingDowngradeSchedule: () => ({}),
}));

const workspace = { id: "ws-1", name: "Workspace", organizationId: "org-1" };

const layoutData = (currentWorkspace: typeof workspace | null) =>
  ({
    user: { id: "user-1", locale: "en-US" },
    organization: { id: "org-1", name: "Organization" },
    license: { lastChecked: null, isPendingDowngrade: false, active: true, status: "active" },
    isFormbricksCloud: false,
    isMultiOrgEnabled: false,
    organizationWorkspacesLimit: 3,
    isOwnerOrManager: true,
    isAccessControlAllowed: true,
    membershipRole: "owner",
    responseCount: 0,
    backUrl: "/",
    currentWorkspace,
  }) as unknown as TSettingsLayoutData;

const renderShell = (currentWorkspace: typeof workspace | null) =>
  SettingsShell({ data: layoutData(currentWorkspace), children: null }) as ReactElement<{
    workspace: unknown;
  }>;

describe("SettingsShell", () => {
  // React keeps a subtree across a router refresh only while its element types stay the same. If the
  // root depended on whether a workspace resolved, a refresh that resolved one when the page load had
  // not (or the reverse) would remount the page and lose its client state.
  test("roots the shell in the workspace context wrapper whether or not a workspace is current", () => {
    const withWorkspace = renderShell(workspace);
    const withoutWorkspace = renderShell(null);

    expect(withWorkspace.type).toBe(WorkspaceContextWrapper);
    expect(withoutWorkspace.type).toBe(WorkspaceContextWrapper);
    expect(withWorkspace.props.workspace).toBe(workspace);
    expect(withoutWorkspace.props.workspace).toBeNull();
  });
});
