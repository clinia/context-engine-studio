// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  installRenderedWorkspaceFetch,
  SESSION_UNCONFIRMED_EVENT,
  setRenderedWorkspace,
  WORKSPACE_CHANGED_EVENT,
} from "./rendered-workspace-fetch";

const sent = vi.hoisted(() => ({ response: () => new Response("ok"), calls: [] as Headers[] }));

beforeAll(() => {
  window.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    sent.calls.push(new Headers(init?.headers));
    return sent.response();
  });
  installRenderedWorkspaceFetch();
});

afterEach(() => {
  sent.calls = [];
  sent.response = () => new Response("ok");
  setRenderedWorkspace(null);
});

const rendered = () => sent.calls[0]?.get("x-studio-rendered-workspace") ?? null;

describe("installRenderedWorkspaceFetch", () => {
  it("tags a server action with the rendered workspace", async () => {
    setRenderedWorkspace("ws1");

    await window.fetch("", { method: "POST", headers: { "next-action": "abc", accept: "x" } });

    expect(rendered()).toBe("ws1");
    expect(sent.calls[0].get("accept")).toBe("x");
  });

  it("tags a call to a workspace's API", async () => {
    setRenderedWorkspace("ws1");

    await window.fetch("/acme/workspaces/ws1/api/patients/p/chat", { method: "POST" });

    expect(rendered()).toBe("ws1");
  });

  it.each([
    ["a page or RSC request", "/acme/workspaces/ws1/patients?_rsc=1"],
    ["an unscoped /api/ call", "/api/x"],
    ["another origin's workspace API", "https://elsewhere.test/acme/workspaces/ws1/api/x"],
  ])("leaves %s alone", async (_, url) => {
    setRenderedWorkspace("ws1");

    await window.fetch(url);

    expect(rendered()).toBeNull();
  });

  it("tags nothing before a workspace is rendered", async () => {
    await window.fetch("/acme/workspaces/ws1/api/x", { method: "POST" });

    expect(rendered()).toBeNull();
  });

  it("announces a rejection, and still returns it to the caller", async () => {
    setRenderedWorkspace("ws1");
    sent.response = () =>
      new Response("changed", { status: 409, headers: { "x-studio-workspace-changed": "1" } });
    const announced = vi.fn();
    window.addEventListener(WORKSPACE_CHANGED_EVENT, announced);

    const response = await window.fetch("/acme/workspaces/ws1/api/x", { method: "POST" });

    expect(response.status).toBe(409);
    expect(announced).toHaveBeenCalledTimes(1);
    window.removeEventListener(WORKSPACE_CHANGED_EVENT, announced);
  });

  it.each([
    ["with a rendered workspace", "ws1"],
    ["before a workspace is rendered", null],
  ])("announces a call refused until reload %s", async (_, workspaceId) => {
    setRenderedWorkspace(workspaceId);
    sent.response = () =>
      new Response("reload", { status: 401, headers: { "x-studio-session-unconfirmed": "1" } });
    const announced = vi.fn();
    window.addEventListener(SESSION_UNCONFIRMED_EVENT, announced);

    const response = await window.fetch("/acme/workspaces/ws1/api/x", { method: "POST" });

    expect(response.status).toBe(401);
    expect(announced).toHaveBeenCalledTimes(1);
    window.removeEventListener(SESSION_UNCONFIRMED_EVENT, announced);
  });

  it("ignores another 401", async () => {
    sent.response = () => new Response("no", { status: 401 });
    const announced = vi.fn();
    window.addEventListener(SESSION_UNCONFIRMED_EVENT, announced);

    await window.fetch("/acme/workspaces/ws1/api/x", { method: "POST" });

    expect(announced).not.toHaveBeenCalled();
    window.removeEventListener(SESSION_UNCONFIRMED_EVENT, announced);
  });

  it("ignores another 409", async () => {
    setRenderedWorkspace("ws1");
    sent.response = () => new Response("conflict", { status: 409 });
    const announced = vi.fn();
    window.addEventListener(WORKSPACE_CHANGED_EVENT, announced);

    await window.fetch("/acme/workspaces/ws1/api/x", { method: "POST" });

    expect(announced).not.toHaveBeenCalled();
    window.removeEventListener(WORKSPACE_CHANGED_EVENT, announced);
  });
});
