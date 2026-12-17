import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import PatientLayout from "./layout";

const listPatients = vi.hoisted(() => vi.fn());
vi.mock("@/lib/context-engine-client/actions", () => ({ listPatients }));
const auth = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/core/driver", () => ({ getDriver: () => ({ getConfig: () => ({ auth }) }) }));
vi.mock("@/components/app-sidebar", () => ({ AppSidebar: () => null }));
vi.mock("@/components/shell-skeleton", () => ({ ShellSkeleton: () => null }));
vi.mock("@/components/workspace-scope", () => ({
  WorkspaceContent: () => null,
  WorkspaceScope: () => null,
}));
vi.mock("@/contexts/patient-provider", () => ({ PatientProvider: () => null }));
vi.mock("@/contexts/vfs-listing-provider", () => ({ VfsListingProvider: () => null }));

/** Renders the layout, then the server child behind its Suspense boundary. */
async function renderShell(patientId: string) {
  const layout = (await PatientLayout({
    children: null,
    params: Promise.resolve({ org: "acme", workspace: "ws1", patientId }),
  })) as ReactElement<{ children: ReactElement<object> }>;
  const shell = layout.props.children;
  const render = shell.type as (props: object) => Promise<unknown>;
  return render(shell.props);
}

afterEach(() => vi.clearAllMocks());

describe("PatientLayout", () => {
  it("renders a listed patient", async () => {
    listPatients.mockResolvedValue({ ok: true, data: [{ registryKey: "p 1" }] });
    await expect(renderShell("p%201")).resolves.toBeTruthy();
  });

  it("is not found for a patient missing from the list", async () => {
    listPatients.mockResolvedValue({ ok: true, data: [{ registryKey: "p-1" }] });
    await expect(renderShell("p-2")).rejects.toMatchObject({
      digest: expect.stringContaining("404"),
    });
  });

  it("redirects to the patients list when there are none", async () => {
    listPatients.mockResolvedValue({ ok: true, data: [] });
    await expect(renderShell("p-1")).rejects.toMatchObject({
      digest: expect.stringMatching(/^NEXT_REDIRECT;.*;\/acme\/workspaces\/ws1\/patients;/),
    });
  });

  it("sends a workspace the engine refuses to the selection page", async () => {
    listPatients.mockResolvedValue({ ok: false, error: "engine_refused" });
    await expect(renderShell("p-1")).rejects.toMatchObject({
      digest: expect.stringMatching(/^NEXT_REDIRECT;.*;\/\?unavailable=forbidden;/),
    });
  });

  it("throws for a refused workspace with sign-in off, since / leads back to it", async () => {
    auth.enabled = false;
    listPatients.mockResolvedValue({ ok: false, error: "engine_refused" });
    await expect(renderShell("p-1")).rejects.toThrow("patients unavailable");
    auth.enabled = true;
  });

  it("throws when the list cannot be read", async () => {
    listPatients.mockResolvedValue({ ok: false, error: "down" });
    await expect(renderShell("p-1")).rejects.toThrow("patients unavailable");
  });
});
