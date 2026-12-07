import { LRUCache } from "lru-cache";
import { afterEach, describe, expect, it, vi } from "vitest";
import { config, fakeIdp, signIn } from "./testing/fake-idp";
import { activeWorkspace, UserInfoWorkspaceDirectory, type Workspace } from "./workspaces";

const WORKSPACE: Workspace = {
  id: "ws1",
  name: "Workspace 1",
  url: "https://ws1.w.example.test",
  status: "ready",
  org: { id: "org1", name: "Org", slug: "org" },
  issuable: true,
};

async function setup(userinfo: () => Response, cache?: LRUCache<string, Workspace[]>) {
  const idp = fakeIdp(userinfo);
  const { auth, headers } = await signIn(idp);
  return { idp, headers, directory: new UserInfoWorkspaceDirectory(auth, config.oauth, cache) };
}

const listing = (workspaces: Workspace[]) => () => Response.json({ sub: "user-123", workspaces });

describe("UserInfoWorkspaceDirectory", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("lists the workspaces from UserInfo with the login token", async () => {
    const { idp, headers, directory } = await setup(listing([WORKSPACE]));

    expect(await directory.list(headers)).toEqual({ ok: true, data: [WORKSPACE] });
    expect(idp.userinfoCalls).toEqual(["Bearer login-access-token-1"]);
  });

  it("sorts by organization name, then workspace name", async () => {
    const ws = (id: string, org: string, name: string): Workspace => ({
      ...WORKSPACE,
      id,
      name,
      org: { ...WORKSPACE.org, name: org },
    });
    const { headers, directory } = await setup(
      listing([ws("a", "Zeta", "Alpha"), ws("b", "Acme", "Prod"), ws("c", "Acme", "Dev")]),
    );

    const listed = await directory.list(headers);

    expect(listed.ok && listed.data.map((w) => w.id)).toEqual(["c", "b", "a"]);
  });

  it("reads an empty list again once 10 seconds have passed", async () => {
    let now = 1;
    let workspaces: Workspace[] = [];
    const { idp, headers, directory } = await setup(
      () => listing(workspaces)(),
      new LRUCache<string, Workspace[]>({
        max: 10,
        ttl: 60_000,
        ttlResolution: 0,
        perf: { now: () => now },
      }),
    );

    expect(await directory.list(headers)).toEqual({ ok: true, data: [] });
    workspaces = [WORKSPACE];
    now = 10_000;
    expect(await directory.list(headers)).toEqual({ ok: true, data: [] });
    now = 10_002;
    expect(await directory.list(headers)).toEqual({ ok: true, data: [WORKSPACE] });
    expect(idp.userinfoCalls).toHaveLength(2);
  });

  it("bounds the UserInfo request, and fails as unavailable when it times out", async () => {
    const { idp, headers, directory } = await setup(() => {
      throw new DOMException("timed out", "TimeoutError");
    });

    expect(await directory.list(headers)).toEqual({ ok: false, error: "workspaces_unavailable" });
    expect(idp.userinfoSignals[0]).toBeInstanceOf(AbortSignal);
  });

  it("reads a list again only once the cached one expires", async () => {
    let now = 1;
    const { idp, headers, directory } = await setup(
      listing([WORKSPACE]),
      new LRUCache<string, Workspace[]>({
        max: 10,
        ttl: 60_000,
        ttlResolution: 0,
        perf: { now: () => now },
      }),
    );

    await directory.list(headers);
    now = 60_000;
    await directory.list(headers);
    expect(idp.userinfoCalls).toHaveLength(1);

    now = 60_002;
    await directory.list(headers);
    expect(idp.userinfoCalls).toHaveLength(2);
  });

  it.each([
    [401, "unauthenticated"],
    [429, "workspaces_rate_limited"],
    [503, "workspaces_unavailable"],
  ])("fails a UserInfo %i with %s", async (status, error) => {
    const { headers, directory } = await setup(() => Response.json({}, { status }));

    expect(await directory.list(headers)).toEqual({ ok: false, error });
  });

  it("fails when the claim is missing", async () => {
    const { headers, directory } = await setup(() => Response.json({ sub: "user-123" }));

    expect(await directory.list(headers)).toEqual({ ok: false, error: "workspaces_unavailable" });
  });

  it("does not cache a failure", async () => {
    let status = 503;
    const { idp, headers, directory } = await setup(() =>
      status === 200 ? listing([WORKSPACE])() : Response.json({}, { status }),
    );

    await directory.list(headers);
    status = 200;
    expect(await directory.list(headers)).toEqual({ ok: true, data: [WORKSPACE] });
    expect(idp.userinfoCalls).toHaveLength(2);
  });

  it("fails with unauthenticated without a session", async () => {
    const { idp, directory } = await setup(listing([WORKSPACE]));

    expect(await directory.list(new Headers())).toEqual({ ok: false, error: "unauthenticated" });
    expect(idp.userinfoCalls).toHaveLength(0);
  });
});

describe("activeWorkspace", () => {
  const blocked = { ...WORKSPACE, id: "ws0", issuable: false };
  const other = { ...WORKSPACE, id: "ws2" };

  it("is the selected workspace", () => {
    expect(activeWorkspace([WORKSPACE, other], "ws2")).toBe(other);
  });

  it("falls back to the first issuable workspace", () => {
    expect(activeWorkspace([blocked, WORKSPACE, other], undefined)).toBe(WORKSPACE);
    expect(activeWorkspace([blocked, WORKSPACE], "gone")).toBe(WORKSPACE);
  });

  it("never picks a workspace that cannot be issued", () => {
    expect(activeWorkspace([blocked, WORKSPACE], "ws0")).toBe(WORKSPACE);
    expect(activeWorkspace([blocked], "ws0")).toBeUndefined();
  });
});
