// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useWorkspaces, WorkspaceProvider } from "@/components/workspace-provider";
import messages from "../../messages/en.json";

const actions = vi.hoisted(() => ({ listWorkspaces: vi.fn(), selectWorkspace: vi.fn() }));
vi.mock("@/lib/workspaces/actions", () => actions);
const navigation = vi.hoisted(() => ({ pathname: "/" }));
const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => router,
}));
const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

type Initial = React.ComponentProps<typeof WorkspaceProvider>["initial"];

const t = messages.workspaceGate;
const tSwitcher = messages.workspaceSwitcher;
const CONSOLE = "https://console.example.test";
const WORKSPACE = {
  id: "ws1",
  name: "Prod",
  url: "https://ws1.w.example.test",
  status: "active",
  org: { id: "org1", name: "Acme", slug: "acme" },
  issuable: true,
};
const listed = (
  workspaces: (typeof WORKSPACE)[],
  linked: { id: string; available: boolean } | null = null,
): Initial => ({
  ok: true,
  data: { workspaces, activeId: workspaces[0]?.id ?? null, consoleUrl: CONSOLE, linked },
});

function Status() {
  return <p>status: {useWorkspaces().status}</p>;
}

function Active() {
  const state = useWorkspaces();
  return <p>active: {state.status === "ready" ? state.active?.name : "none"}</p>;
}

function SelectButton({ workspaceId }: { workspaceId: string }) {
  const state = useWorkspaces();
  if (state.status !== "ready") return null;
  return <button onClick={() => state.select(workspaceId)}>select {workspaceId}</button>;
}

function renderProvider(initial: Initial) {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <WorkspaceProvider initial={initial}>
        <p>the app</p>
        <Status />
        <SelectButton workspaceId="ws2" />
      </WorkspaceProvider>
    </NextIntlClientProvider>,
  );
}

function stubUrl(url: string) {
  window.history.replaceState(null, "", url);
}

function stubLocation() {
  const assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, pathname: "/patients", search: "?q=1", assign });
  return assign;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  navigation.pathname = "/";
  stubUrl("/");
});

describe("WorkspaceProvider", () => {
  it("points to the console when the user has no workspace", () => {
    renderProvider(listed([]));

    const link = screen.getByRole("link", { name: t.createInConsole });
    expect(link.getAttribute("href")).toBe(CONSOLE);
    expect(screen.getByText(t.title)).toBeTruthy();
    expect(screen.queryByText("the app")).toBeNull();
  });

  it("shows the app, ready, on its first render when the user has a workspace", () => {
    renderProvider(listed([WORKSPACE]));

    expect(screen.getByText("the app")).toBeTruthy();
    expect(screen.getByText("status: ready")).toBeTruthy();
    expect(actions.listWorkspaces).not.toHaveBeenCalled();
  });

  it("shows the app when sign-in is disabled", () => {
    renderProvider({ ok: true, data: null });

    expect(screen.getByText("status: disabled")).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    ["the list cannot be read", "workspaces_unavailable", tSwitcher.listFailed],
    ["the list is rate limited", "workspaces_rate_limited", tSwitcher.listRateLimited],
  ] as const)("shows the app and a retry when %s", async (_, error, message) => {
    renderProvider({ ok: false, error });

    expect(screen.getByText("status: failed")).toBeTruthy();
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.error.mock.calls[0]?.[0]).toBe(message);

    actions.listWorkspaces.mockResolvedValue(listed([]));
    toast.error.mock.calls[0]?.[1].action.onClick();

    expect(await screen.findByText(t.title)).toBeTruthy();
  });

  it("fails again when the retry throws", async () => {
    renderProvider({ ok: false, error: "workspaces_unavailable" });
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    actions.listWorkspaces.mockRejectedValue(new Error("network"));

    toast.error.mock.calls[0]?.[1].action.onClick();

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    expect(screen.getByText("status: failed")).toBeTruthy();
  });

  it("sends the browser to sign-in when the session cannot read the list", async () => {
    const assign = stubLocation();

    renderProvider({ ok: false, error: "unauthenticated" });

    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith(
        `/auth/sign-in?returnTo=${encodeURIComponent("/patients?q=1")}`,
      ),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("fails instead of redirecting again right after a sign-in redirect", async () => {
    const assign = stubLocation();
    sessionStorage.setItem("studio.workspace-gate.reauth", String(Date.now()));

    renderProvider({ ok: false, error: "unauthenticated" });

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(assign).not.toHaveBeenCalled();
  });

  it("leaves the sign-in pages alone", () => {
    navigation.pathname = "/auth/sign-in/error";
    const assign = stubLocation();

    renderProvider({ ok: false, error: "unauthenticated" });

    expect(screen.getByText("the app")).toBeTruthy();
    expect(screen.getByText("status: disabled")).toBeTruthy();
    expect(assign).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("gates a path that only starts like the sign-in pages", () => {
    navigation.pathname = "/authors";

    renderProvider(listed([]));

    expect(screen.getByText(t.title)).toBeTruthy();
  });

  it("remembers the workspace a link opens, and drops the link's param", async () => {
    stubUrl("/patients?workspace=ws1&tab=chat");
    actions.selectWorkspace.mockResolvedValue({ ok: true, data: undefined });

    renderProvider(listed([WORKSPACE], { id: "ws1", available: true }));

    await waitFor(() => expect(actions.selectWorkspace).toHaveBeenCalledWith("ws1"));
    expect(`${window.location.pathname}${window.location.search}`).toBe("/patients?tab=chat");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("says when a link's workspace cannot be opened", async () => {
    stubUrl("/patients?workspace=ws9");

    renderProvider(listed([WORKSPACE], { id: "ws9", available: false }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(tSwitcher.linkUnavailable));
    expect(actions.selectWorkspace).not.toHaveBeenCalled();
    expect(window.location.search).toBe("");
  });

  it.each([
    ["renders the page again", "/ingestions", "refresh"],
    ["goes home from a patient", "/patients/mrn-1", "push"],
  ] as const)("%s after switching workspace", async (_, pathname, method) => {
    navigation.pathname = pathname;
    actions.selectWorkspace.mockResolvedValue({ ok: true, data: undefined });
    renderProvider(listed([WORKSPACE, { ...WORKSPACE, id: "ws2", name: "Staging" }]));

    fireEvent.click(screen.getByRole("button", { name: "select ws2" }));

    await waitFor(() => expect(router[method]).toHaveBeenCalled());
    if (method === "push") expect(router.push).toHaveBeenCalledWith("/");
    expect(router[method === "push" ? "refresh" : "push"]).not.toHaveBeenCalled();
  });

  it("offers a reload when a call is rejected because another tab switched workspace", async () => {
    renderProvider(listed([WORKSPACE]));

    window.dispatchEvent(new Event("studio:workspace-changed"));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        tSwitcher.changedElsewhere,
        expect.objectContaining({ action: expect.objectContaining({ label: tSwitcher.reload }) }),
      ),
    );
  });

  it("follows the workspace the server renders again for", () => {
    const STAGING = { ...WORKSPACE, id: "ws2", name: "Staging" };
    const view = (activeId: string) => (
      <NextIntlClientProvider locale="en" messages={messages}>
        <WorkspaceProvider
          initial={{
            ok: true,
            data: { workspaces: [WORKSPACE, STAGING], activeId, consoleUrl: CONSOLE, linked: null },
          }}
        >
          <Active />
        </WorkspaceProvider>
      </NextIntlClientProvider>
    );
    const { rerender } = render(view("ws1"));

    rerender(view("ws2"));

    expect(screen.getByText("active: Staging")).toBeTruthy();
  });
});
