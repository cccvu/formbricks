import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, test } from "vitest";
import type { TOrganization } from "@formbricks/types/organizations";
import type { TWorkspace } from "@formbricks/types/workspace";
import type { TDeploymentInfo } from "@/lib/ai/availability";
import {
  WorkspaceContextWrapper,
  useDeploymentInfo,
  useOptionalWorkspaceContext,
  useOrganization,
  useWorkspace,
  useWorkspaceContext,
} from "./workspace-context";

const workspace = { id: "ws-1", organizationId: "org-1", name: "Workspace" } as unknown as TWorkspace;
const organization = { id: "org-1", name: "Organization" } as unknown as TOrganization;
const deployment = {
  isFormbricksCloud: false,
  enterpriseLicenseRequestFormUrl: "https://example.com/license",
} as TDeploymentInfo;

const wrapperFor = (currentWorkspace: TWorkspace | null) => {
  const Wrapper = ({ children }: Readonly<{ children: ReactNode }>) => (
    <WorkspaceContextWrapper workspace={currentWorkspace} organization={organization} deployment={deployment}>
      {children}
    </WorkspaceContextWrapper>
  );
  return Wrapper;
};

const useAllContextHooks = () => ({
  workspace: useWorkspace(),
  organization: useOrganization(),
  deployment: useDeploymentInfo(),
  optional: useOptionalWorkspaceContext(),
});

describe("WorkspaceContextWrapper", () => {
  test("with a null workspace, every hook returns what it returns outside a wrapper", () => {
    const outside = renderHook(useAllContextHooks).result.current;
    const withNull = renderHook(useAllContextHooks, { wrapper: wrapperFor(null) }).result.current;

    expect(withNull).toEqual(outside);
    expect(withNull).toEqual({
      workspace: { workspace: null },
      organization: { organization: null },
      deployment: null,
      optional: null,
    });
    expect(() => renderHook(useWorkspaceContext, { wrapper: wrapperFor(null) })).toThrow(
      "useWorkspaceContext must be used within a WorkspaceContextWrapper"
    );
  });

  test("with a workspace, provides it with its organization and deployment", () => {
    const { result } = renderHook(useWorkspaceContext, { wrapper: wrapperFor(workspace) });

    expect(result.current).toEqual({ workspace, organization, organizationId: "org-1", deployment });
    expect(renderHook(useWorkspace, { wrapper: wrapperFor(workspace) }).result.current).toEqual({
      workspace,
    });
    expect(renderHook(useDeploymentInfo, { wrapper: wrapperFor(workspace) }).result.current).toBe(deployment);
  });
});
