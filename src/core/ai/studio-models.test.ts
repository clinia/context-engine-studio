import { StaticModelRegistry } from "@clinia/ai";
import { describe, expect, it } from "vitest";
import { createStudioModels } from "./studio-models";

describe("createStudioModels", () => {
  it("binds the chat role to the registry's model", async () => {
    const models = await createStudioModels(
      new StaticModelRegistry({
        connections: { anthropic: { kind: "anthropic", api_key: "test" } },
        roles: { chat: { connection: "anthropic", model: "claude-opus-4-8" } },
      }),
    );

    const chat = models.languageModel("chat");

    expect(chat.modelId).toBe("claude-opus-4-8");
  });

  it("rejects a registry that leaves the chat role unbound", async () => {
    await expect(createStudioModels(new StaticModelRegistry({}))).rejects.toThrow(
      /Role "chat" is not bound/,
    );
  });
});
