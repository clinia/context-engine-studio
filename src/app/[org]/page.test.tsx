import { describe, expect, it } from "vitest";

import OrgPage from "./page";

function open(org: string, search: Record<string, string | string[]> = {}) {
  return OrgPage({ params: Promise.resolve({ org }), searchParams: Promise.resolve(search) });
}

describe("OrgPage", () => {
  it("redirects to the organization's workspaces", async () => {
    await expect(open("acme")).rejects.toMatchObject({
      digest: expect.stringContaining(";/acme/workspaces;307;"),
    });
  });

  it("keeps the search and the organization's encoding", async () => {
    await expect(open("a%20b", { tab: ["1", "2"], q: "x" })).rejects.toMatchObject({
      digest: expect.stringContaining(";/a%20b/workspaces?tab=1&tab=2&q=x;307;"),
    });
  });
});
