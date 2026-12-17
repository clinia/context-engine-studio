// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceSelection } from "@/components/workspace-selection";
import messages from "../../messages/en.json";

vi.mock("@/components/org-shell", () => ({
  OrgShell: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="shell">{children}</div>
  ),
}));
vi.mock("@/components/page-header", () => ({
  PageHeader: ({ breadcrumb }: { breadcrumb: React.ReactNode }) => (
    <header aria-hidden data-testid="page-header">
      {breadcrumb}
    </header>
  ),
}));
const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("next/link", () => ({
  default: ({ prefetch, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean | null }) => (
    <a data-prefetch={String(prefetch)} {...props} />
  ),
}));

const t = messages.workspaceSelection;
const CONSOLE = "https://console.example.test";
const ACME = { id: "org1", name: "Acme", slug: "acme" };
const BETA = { id: "org2", name: "Beta", slug: "beta" };
const workspace = (
  id: string,
  name: string,
  org = ACME,
  { status = "active", issuable = true }: { status?: string; issuable?: boolean } = {},
) => ({ id, name, url: `https://${id}.w.example.test`, status, org, issuable });

type List = React.ComponentProps<typeof WorkspaceSelection>["list"];
const listed = (workspaces: ReturnType<typeof workspace>[]): List => ({
  ok: true,
  data: { workspaces, activeId: null, consoleUrl: CONSOLE, linked: null },
});

function renderSelection(list: List, next?: string) {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <WorkspaceSelection list={list} next={next} />
    </NextIntlClientProvider>,
  );
}

function section(org: string) {
  return screen.getByRole("region", { name: org });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("WorkspaceSelection", () => {
  it("groups the workspaces under their organization", () => {
    renderSelection(
      listed([
        workspace("ws1", "Prod"),
        workspace("ws2", "Staging"),
        workspace("ws3", "Main", BETA),
      ]),
    );

    expect(screen.getByRole("heading", { level: 1, name: t.title })).toBeTruthy();
    const acme = within(section("Acme")).getAllByRole("listitem");
    expect(acme.map((item) => item.textContent)).toEqual(["Prod", "Staging"]);
    expect(within(section("Beta")).getByRole("link", { name: "Main" }).getAttribute("href")).toBe(
      "/beta/workspaces/ws3/patients",
    );
  });

  it("links each organization heading to its workspaces page", () => {
    renderSelection(listed([workspace("ws1", "Prod"), workspace("ws3", "Main", BETA)]));

    expect(within(section("Acme")).getByRole("link", { name: "Acme" }).getAttribute("href")).toBe(
      "/acme/workspaces",
    );
    expect(within(section("Beta")).getByRole("link", { name: "Beta" }).getAttribute("href")).toBe(
      "/beta/workspaces",
    );
  });

  it("does not link an organization a path cannot start with", () => {
    renderSelection(listed([workspace("ws1", "Odd", { ...ACME, slug: "api" })]));

    expect(within(section("Acme")).queryByRole("link", { name: "Acme" })).toBeNull();
  });

  it("never prefetches a workspace, which would sign in to it", () => {
    renderSelection(listed([workspace("ws1", "Prod"), workspace("ws3", "Main", BETA)]));

    expect(screen.getByRole("link", { name: "Prod" }).dataset.prefetch).toBe("false");
    expect(screen.getByRole("link", { name: "Main" }).dataset.prefetch).toBe("false");
    expect(screen.getByRole("link", { name: "Acme" }).dataset.prefetch).toBe("undefined");
  });

  it("links an active workspace to its patients", () => {
    renderSelection(listed([workspace("ws1", "Prod")]));

    expect(screen.getByRole("link", { name: "Prod" }).getAttribute("href")).toBe(
      "/acme/workspaces/ws1/patients",
    );
  });

  it("shows a workspace Studio cannot open, with the console", () => {
    renderSelection(listed([workspace("ws1", "Sandbox", ACME, { issuable: false })]));

    expect(screen.queryByRole("link", { name: /Sandbox/ })).toBeNull();
    const row = screen.getByRole("listitem");
    expect(row.textContent).toContain(t.notInStudio);
    const consoleLink = within(row).getByRole("link", { name: t.manageInConsole });
    expect(consoleLink.getAttribute("href")).toBe(CONSOLE);
    expect(consoleLink.getAttribute("target")).toBeNull();
    expect(consoleLink.querySelector("svg")).toBeNull();
  });

  it("shows a workspace under an organization a path cannot start with as not in Studio", () => {
    renderSelection(listed([workspace("ws1", "Odd", { ...ACME, slug: "api" })]));

    expect(screen.queryByRole("link", { name: /Odd/ })).toBeNull();
    expect(screen.getByRole("listitem").textContent).toContain(t.notInStudio);
  });

  it("shows a disabled workspace as disabled", () => {
    renderSelection(listed([workspace("ws1", "Old", ACME, { status: "disabled" })]));

    const row = screen.getByRole("listitem");
    expect(within(row).queryAllByRole("link")).toHaveLength(0);
    expect(row.textContent).toContain(t.statusDisabled);
    expect(row.textContent).not.toContain(t.notInStudio);
  });

  it("shows a workspace with an unknown status as unavailable", () => {
    renderSelection(listed([workspace("ws1", "Odd", ACME, { status: "archived" })]));

    const row = screen.getByRole("listitem");
    expect(within(row).queryAllByRole("link")).toHaveLength(0);
    expect(row.textContent).toContain(t.statusUnavailable);
  });

  it("lists the workspaces it can open first in each organization", () => {
    renderSelection(
      listed([
        workspace("ws1", "Alpha", ACME, { status: "disabled" }),
        workspace("ws2", "Bravo", ACME, { issuable: false }),
        workspace("ws3", "Charlie"),
      ]),
    );

    const names = within(section("Acme"))
      .getAllByRole("listitem")
      .map((item) => item.textContent?.split(/Not|Unavailable|Disabled|Manage/)[0]);
    expect(names).toEqual(["Charlie", "Alpha", "Bravo"]);
  });

  it("opens nothing on its own, even with a single workspace", () => {
    renderSelection(listed([workspace("ws1", "Prod")]));

    expect(router.push).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("continues to the path in `next` in the picked workspace", () => {
    renderSelection(listed([workspace("ws1", "Prod")]), "/patients/mrn-1/chats/c1");

    expect(screen.getByRole("link", { name: "Prod" }).getAttribute("href")).toBe(
      "/acme/workspaces/ws1/patients/mrn-1/chats/c1",
    );
    expect(screen.getByRole("link", { name: "Acme" }).getAttribute("href")).toBe(
      "/acme/workspaces?next=%2Fpatients%2Fmrn-1%2Fchats%2Fc1",
    );
  });

  it.each([
    ["an absolute URL", "https://example.test/x"],
    ["a protocol-relative URL", "//example.test/x"],
    ["a backslash path", "/\\example.test"],
    ["a scoped path", "/other/workspaces/ws9/patients"],
    ["a relative path", "patients"],
    ["an organization path", "/other"],
    ["an organization's Models path", "/other/models"],
  ])("drops `next` when it is %s", (_, next) => {
    renderSelection(listed([workspace("ws1", "Prod")]), next);

    expect(screen.getByRole("link", { name: "Prod" }).getAttribute("href")).toBe(
      "/acme/workspaces/ws1/patients",
    );
  });

  it("points to the console when there is no workspace", () => {
    renderSelection(listed([]));

    expect(screen.getByText(messages.rootPage.title)).toBeTruthy();
    const link = screen.getByRole("link", { name: messages.rootPage.openConsole });
    expect(link.getAttribute("href")).toBe(CONSOLE);
    expect(link.getAttribute("target")).toBeNull();
    expect(link.querySelector("svg")).toBeNull();
  });

  it.each([
    ["workspaces_unavailable", t.listFailed],
    ["workspaces_rate_limited", t.listRateLimited],
  ] as const)("offers a retry when the list fails with %s", (error, message) => {
    renderSelection({ ok: false, error });

    expect(screen.getByText(t.listFailedTitle)).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t.retry }));
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it("renders in the shell outside a workspace, under the Workspaces breadcrumb", () => {
    renderSelection(listed([workspace("ws1", "Prod")]));

    const shell = screen.getByTestId("shell");
    expect(within(shell).getByTestId("page-header").textContent).toBe(
      messages.navWorkspaces.workspaces,
    );
    expect(within(shell).getByRole("link", { name: "Prod" })).toBeTruthy();
  });
});
