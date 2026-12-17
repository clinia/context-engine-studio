import { describe, expect, it } from "vitest";

import WorkspacePage from "./page";

function open(
  params: { org: string; workspace: string },
  search: Record<string, string | string[] | undefined> = {},
) {
  return WorkspacePage({ params: Promise.resolve(params), searchParams: Promise.resolve(search) });
}

describe("WorkspacePage", () => {
  it("redirects to the workspace's patients list", async () => {
    await expect(open({ org: "acme", workspace: "ws1" })).rejects.toMatchObject({
      digest: expect.stringMatching(
        /^NEXT_REDIRECT;replace;\/acme\/workspaces\/ws1\/patients;307;/,
      ),
    });
  });

  it("keeps the query, repeated keys included", async () => {
    await expect(
      open({ org: "acme", workspace: "ws1" }, { unavailable: "inactive", tag: ["a", "b"] }),
    ).rejects.toMatchObject({
      digest: expect.stringContaining(
        ";/acme/workspaces/ws1/patients?unavailable=inactive&tag=a&tag=b;307;",
      ),
    });
  });

  it("keeps an encoded scope encoded once", async () => {
    await expect(open({ org: "a%2Fb", workspace: "w%20s" })).rejects.toMatchObject({
      digest: expect.stringContaining(";/a%2Fb/workspaces/w%20s/patients;"),
    });
  });
});
