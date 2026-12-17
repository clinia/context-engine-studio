// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  targetAfterSwitch,
  useWorkspaceKey,
  useWorkspaces,
  WorkspaceProvider,
} from "@/components/workspace-provider";
import messages from "../../messages/en.json";

const actions = vi.hoisted(() => ({ listWorkspaces: vi.fn() }));
vi.mock("@/lib/workspaces/actions", () => actions);
const navigation = vi.hoisted(() => ({ pathname: "/" }));
const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

type Initial = React.ComponentProps<typeof WorkspaceProvider>["initial"];

const t = messages.workspaceGate;
const tSwitcher = messages.workspaceSwitcher;
const tUnavailable = messages.workspaceSelection.unavailable;
const CONSOLE = "https://console.example.test";
const WORKSPACE = {
  id: "ws1",
  name: "Prod",
  url: "https://ws1.w.example.test",
  status: "active",
  org: { id: "org1", name: "Acme", slug: "acme" },
  issuable: true,
};
const STAGING = {
  ...WORKSPACE,
  id: "ws2",
  name: "Staging",
  org: { ...WORKSPACE.org, slug: "beta" },
};
const listed = (workspaces: (typeof WORKSPACE)[]): Initial => ({
  ok: true,
  data: { workspaces, activeId: workspaces[0]?.id ?? null, consoleUrl: CONSOLE, linked: null },
});

function Status() {
  return <p>status: {useWorkspaces().status}</p>;
}

function Active() {
  const state = useWorkspaces();
  return <p>active: {state.status === "ready" ? state.active?.name : "none"}</p>;
}

function Switching() {
  const state = useWorkspaces();
  return <p>switching: {state.status === "ready" ? (state.switching?.name ?? "none") : "none"}</p>;
}

function Key() {
  return <p>key: {useWorkspaceKey()}</p>;
}

function SelectButton({ workspaceId }: { workspaceId: string }) {
  const state = useWorkspaces();
  if (state.status !== "ready") return null;
  return <button onClick={() => state.select(workspaceId)}>select {workspaceId}</button>;
}

function renderProvider(initial: Initial) {
  const tree = () => (
    <NextIntlClientProvider locale="en" messages={messages}>
      <WorkspaceProvider initial={initial}>
        <p>the app</p>
        <Status />
        <Active />
        <Switching />
        <Key />
        <SelectButton workspaceId="ws1" />
        <SelectButton workspaceId="ws2" />
        <SelectButton workspaceId="ws3" />
      </WorkspaceProvider>
    </NextIntlClientProvider>
  );
  const view = render(tree());
  return { rerender: () => view.rerender(tree()) };
}

function stubUrl(url: string) {
  window.history.replaceState(null, "", url);
}

function stubLocation() {
  const assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, pathname: "/patients", search: "?q=1", assign });
  return assign;
}

beforeEach(() => {
  actions.listWorkspaces.mockResolvedValue({ ok: false, error: "workspaces_unavailable" });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  router.push.mockReset();
  router.refresh.mockReset();
  router.replace.mockReset();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  navigation.pathname = "/";
  stubUrl("/");
});

describe("WorkspaceProvider", () => {
  it("points to the console when the user has no workspace", () => {
    navigation.pathname = "/acme/workspaces/ws1";
    renderProvider(listed([]));

    const link = screen.getByRole("link", { name: t.createInConsole });
    expect(link.getAttribute("href")).toBe(CONSOLE);
    expect(link.getAttribute("target")).toBeNull();
    expect(link.querySelector("svg")).toBeNull();
    expect(screen.getByText(t.title)).toBeTruthy();
    expect(screen.queryByText("the app")).toBeNull();
  });

  it.each(["/", "/acme", "/acme/workspaces", "/acme/models"])(
    "leaves %s, which lists no workspace, to show its own page without workspaces",
    (pathname) => {
      navigation.pathname = pathname;
      renderProvider(listed([]));

      expect(screen.getByText("the app")).toBeTruthy();
      expect(screen.queryByText(t.title)).toBeNull();
    },
  );

  it("shows the app, ready, on its first render when the user has a workspace", () => {
    renderProvider(listed([WORKSPACE]));

    expect(screen.getByText("the app")).toBeTruthy();
    expect(screen.getByText("status: ready")).toBeTruthy();
    expect(actions.listWorkspaces).not.toHaveBeenCalled();
  });

  it("reads the list again, once, for a workspace added since it was read", async () => {
    navigation.pathname = "/beta/workspaces/ws2/patients";
    actions.listWorkspaces.mockResolvedValue(listed([WORKSPACE, STAGING]));
    const view = renderProvider(listed([WORKSPACE]));

    expect(await screen.findByText("active: Staging")).toBeTruthy();
    view.rerender();
    expect(actions.listWorkspaces).toHaveBeenCalledTimes(1);
  });

  it("reads the list again only once when the path's organization is still missing", async () => {
    navigation.pathname = "/gamma/workspaces";
    actions.listWorkspaces.mockResolvedValue(listed([WORKSPACE]));
    renderProvider(listed([WORKSPACE]));

    await waitFor(() => expect(actions.listWorkspaces).toHaveBeenCalledTimes(1));
    expect(screen.getByText("status: ready")).toBeTruthy();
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
    navigation.pathname = "/acme/workspaces/ws1";
    renderProvider({ ok: false, error });

    expect(screen.getByText("status: failed")).toBeTruthy();
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.error.mock.calls[0]?.[0]).toBe(message);

    actions.listWorkspaces.mockResolvedValue(listed([]));
    toast.error.mock.calls[0]?.[1].action.onClick();

    expect(await screen.findByText(t.title)).toBeTruthy();
  });

  it.each(["/", "/acme/workspaces"])("leaves the list failure to the page at %s", (pathname) => {
    navigation.pathname = pathname;
    renderProvider({ ok: false, error: "workspaces_unavailable" });

    expect(screen.getByText("status: failed")).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("fails again when the retry throws", async () => {
    navigation.pathname = "/acme/workspaces/ws1";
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
    navigation.pathname = "/acme/workspaces/ws1";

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
    navigation.pathname = "/authors/workspaces/ws1";

    renderProvider(listed([]));

    expect(screen.getByText(t.title)).toBeTruthy();
  });

  it.each(Object.entries(tUnavailable).filter(([cause]) => cause !== "generic"))(
    "says why the workspace could not be opened for %s",
    async (cause, message) => {
      stubUrl(`/?unavailable=${cause}`);

      renderProvider(listed([WORKSPACE]));

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message, { id: "unavailable" }));
      expect(toast.error).toHaveBeenCalledTimes(1);
    },
  );

  it("says so generically for an unknown cause", async () => {
    stubUrl("/?unavailable=nope");

    renderProvider(listed([WORKSPACE]));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(tUnavailable.generic, { id: "unavailable" }),
    );
  });

  it("removes only the cause from the URL, keeping the path to continue to", async () => {
    stubUrl("/?unavailable=not_found&next=%2Fpatients%2Fmrn-1");

    renderProvider(listed([WORKSPACE]));

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/?next=%2Fpatients%2Fmrn-1", { scroll: false }),
    );
  });

  it("removes the param to an empty search", async () => {
    stubUrl("/?unavailable=inactive");

    renderProvider(listed([WORKSPACE]));

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/", { scroll: false }));
  });

  it("says why when only the search changes", async () => {
    const view = renderProvider(listed([WORKSPACE]));
    expect(toast.error).not.toHaveBeenCalled();

    stubUrl("/?unavailable=forbidden");
    view.rerender();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(tUnavailable.forbidden, { id: "unavailable" }),
    );
  });

  it("says why on an organization's page", async () => {
    navigation.pathname = "/acme/workspaces";
    stubUrl("/acme/workspaces?unavailable=org_not_found");

    renderProvider(listed([WORKSPACE]));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(tUnavailable.org_not_found, { id: "unavailable" }),
    );
    expect(router.replace).toHaveBeenCalledWith("/acme/workspaces", { scroll: false });
  });

  it("says why on the page for a user without workspaces", async () => {
    stubUrl("/?unavailable=not_found");

    renderProvider(listed([]));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(tUnavailable.not_found, { id: "unavailable" }),
    );
  });

  it("says nothing without the unavailable param", () => {
    stubUrl("/acme/workspaces/ws1/patients?next=%2Fmodels");

    renderProvider(listed([WORKSPACE]));

    expect(toast.error).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it.each([
    [
      "opens the same page in the new workspace",
      "/acme/workspaces/ws1/patients",
      "/beta/workspaces/ws2/patients",
    ],
    [
      "goes to the new workspace's patients from a patient",
      "/acme/workspaces/ws1/patients/mrn-1",
      "/beta/workspaces/ws2/patients",
    ],
  ])("%s after switching workspace", async (_, pathname, href) => {
    navigation.pathname = pathname;
    renderProvider(listed([WORKSPACE, STAGING]));

    fireEvent.click(screen.getByRole("button", { name: "select ws2" }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith(href));
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("ignores a second select until the switch commits", async () => {
    navigation.pathname = "/acme/workspaces/ws1";
    const THIRD = { ...WORKSPACE, id: "ws3", name: "Third" };
    // The navigation suspends, so the transition stays pending as it does while a payload loads.
    let hold: (promise: Promise<void>) => void = () => {};
    function Hold() {
      const [promise, setPromise] = React.useState<Promise<void> | null>(null);
      React.useEffect(() => {
        hold = setPromise;
      }, []);
      if (promise) React.use(promise);
      return null;
    }
    router.push.mockImplementation(() => hold(new Promise(() => {})));
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <WorkspaceProvider initial={listed([WORKSPACE, STAGING, THIRD])}>
          <Active />
          <Switching />
          <SelectButton workspaceId="ws2" />
          <SelectButton workspaceId="ws3" />
          <React.Suspense>
            <Hold />
          </React.Suspense>
        </WorkspaceProvider>
      </NextIntlClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "select ws2" }));
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "select ws3" }));

    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith("/beta/workspaces/ws2/patients");
    expect(screen.getByText("switching: Staging")).toBeTruthy();
    expect(screen.getByText("active: Staging")).toBeTruthy();
  });

  it("marks the switch in flight until the navigation commits, without a server action", async () => {
    navigation.pathname = "/acme/workspaces/ws1";
    renderProvider(listed([WORKSPACE, STAGING]));

    fireEvent.click(screen.getByRole("button", { name: "select ws2" }));

    expect(screen.getByText("key: ws1")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("switching: none")).toBeTruthy());
    expect(router.push).toHaveBeenCalledWith("/beta/workspaces/ws2/patients");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("does nothing when the active workspace is selected", () => {
    navigation.pathname = "/acme/workspaces/ws1";
    renderProvider(listed([WORKSPACE, STAGING]));

    fireEvent.click(screen.getByRole("button", { name: "select ws1" }));

    expect(screen.getByText("switching: none")).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("keys workspace state on the default key without sign-in", () => {
    navigation.pathname = "/local/workspaces/default";
    renderProvider({ ok: true, data: null });

    expect(screen.getByText("key: default")).toBeTruthy();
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

  it("follows the workspace in the path across client navigations", () => {
    navigation.pathname = "/acme/workspaces/ws1/patients";
    const view = renderProvider(listed([WORKSPACE, STAGING]));
    expect(screen.getByText("active: Prod")).toBeTruthy();
    expect(screen.getByText("key: ws1")).toBeTruthy();

    // The root layout does not render again, so `initial` still names the first workspace.
    navigation.pathname = "/beta/workspaces/ws2";
    view.rerender();

    expect(screen.getByText("active: Staging")).toBeTruthy();
    expect(screen.getByText("key: ws2")).toBeTruthy();
  });

  it("has no active workspace outside a workspace path", () => {
    navigation.pathname = "/acme/workspaces";
    renderProvider(listed([WORKSPACE, STAGING]));

    expect(screen.getByText("active:")).toBeTruthy();
    expect(screen.getByText("key: default")).toBeTruthy();
  });
});

describe("targetAfterSwitch", () => {
  it.each([
    ["the home page", "/acme/workspaces/ws1", "/beta/workspaces/ws2/patients"],
    ["a trailing slash", "/acme/workspaces/ws1/", "/beta/workspaces/ws2/patients"],
    ["the patients list", "/acme/workspaces/ws1/patients", "/beta/workspaces/ws2/patients"],
    ["the models page", "/acme/models", "/beta/workspaces/ws2/patients"],
    ["a patient", "/acme/workspaces/ws1/patients/mrn-1", "/beta/workspaces/ws2/patients"],
    [
      "a patient's sub-page",
      "/acme/workspaces/ws1/patients/mrn-1/chats/c1",
      "/beta/workspaces/ws2/patients",
    ],
    ["an unscoped path", "/", "/beta/workspaces/ws2/patients"],
    ["a reserved path", "/onboarding", "/beta/workspaces/ws2/patients"],
  ])("from %s", (_, pathname, href) => {
    expect(targetAfterSwitch(pathname, STAGING)).toBe(href);
  });

  it("encodes the new scope", () => {
    const workspace = { ...STAGING, id: "w s", org: { ...STAGING.org, slug: "a/b" } };
    expect(targetAfterSwitch("/acme/workspaces/ws1", workspace)).toBe(
      "/a%2Fb/workspaces/w%20s/patients",
    );
  });
});
