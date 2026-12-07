import { describe, expect, it, vi } from "vitest";
import { listProviderModels } from "./provider-models";

const respond = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("listProviderModels", () => {
  it("lists Anthropic's models with the key in the x-api-key header", async () => {
    const fetchFn = respond(200, { data: [{ id: "claude-new" }, { id: "claude-old" }] });

    expect(await listProviderModels({ kind: "anthropic", api_key: "sk-ant" }, fetchFn)).toEqual([
      "claude-new",
      "claude-old",
    ]);
    expect(fetchFn).toHaveBeenCalledWith(
      expect.stringContaining("api.anthropic.com/v1/models"),
      expect.objectContaining({ headers: expect.objectContaining({ "x-api-key": "sk-ant" }) }),
    );
  });

  it("keeps OpenAI's chat models only, newest first", async () => {
    const fetchFn = respond(200, {
      data: [
        { id: "gpt-old", created: 1 },
        { id: "text-embedding-3-large", created: 3 },
        { id: "gpt-new", created: 2 },
        { id: "gpt-realtime", created: 4 },
        { id: "o4-mini", created: 0 },
      ],
    });

    expect(await listProviderModels({ kind: "openai", api_key: "sk" }, fetchFn)).toEqual([
      "gpt-new",
      "gpt-old",
      "o4-mini",
    ]);
  });

  it("throws when the provider refuses the key", async () => {
    await expect(
      listProviderModels({ kind: "openai", api_key: "sk" }, respond(401, {})),
    ).rejects.toThrow(/401/);
  });

  it("returns null for a kind with no model listing", async () => {
    expect(
      await listProviderModels(
        { kind: "baseten", environment: "production", api_key: "k" },
        respond(200, {}),
      ),
    ).toBeNull();
  });
});
