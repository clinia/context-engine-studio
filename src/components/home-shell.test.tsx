import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { HomeShell } from "./home-shell";

const listPatients = vi.hoisted(() => vi.fn());
vi.mock("@/lib/context-engine-client/actions", () => ({ listPatients }));
const auth = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/core/driver", () => ({ getDriver: () => ({ getConfig: () => ({ auth }) }) }));
vi.mock("@/components/home-sidebar", () => ({ HomeSidebar: () => null }));
vi.mock("@/components/workspace-scope", () => ({
  WorkspaceContent: () => null,
  WorkspaceScope: () => null,
}));
vi.mock("@/contexts/patient-provider", () => ({ PatientProvider: () => null }));
vi.mock("@/components/shell-skeleton", () => ({ ShellSkeleton: () => null }));

/** Renders the shell's server child behind its Suspense boundary. */
function renderContent() {
  const shell = HomeShell({ children: null }) as ReactElement<{ children: ReactElement<object> }>;
  const content = shell.props.children;
  const render = content.type as (props: object) => Promise<unknown>;
  return render(content.props);
}

describe("HomeShell", () => {
  it("sends a workspace the engine refuses to the selection page", async () => {
    listPatients.mockResolvedValue({ ok: false, error: "engine_refused" });

    await expect(renderContent()).rejects.toMatchObject({
      digest: expect.stringMatching(/^NEXT_REDIRECT;.*;\/\?unavailable=forbidden;/),
    });
  });

  it("renders a refused workspace as unavailable with sign-in off, since / leads back to it", async () => {
    auth.enabled = false;
    listPatients.mockResolvedValue({ ok: false, error: "engine_refused" });

    await expect(renderContent()).resolves.toBeTruthy();
    auth.enabled = true;
  });

  it("renders when the list fails otherwise", async () => {
    listPatients.mockResolvedValue({ ok: false, error: "down" });

    await expect(renderContent()).resolves.toBeTruthy();
  });
});
