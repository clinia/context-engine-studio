import crypto from "node:crypto";
import path from "node:path";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterEach, aroundEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runWithTenant } from "@/core/scope";
import { SECRET_KEY_BYTES, SecretBox } from "@/core/secrets";
import { openPglite } from "@/persistence/postgres/database/connection";
import { silentLogger } from "@/persistence/postgres/database/testing";
import { PgModelRegistryRepository } from "@/persistence/postgres/pg-model-registry-repository";
import { RegistryChatModels } from "./chat-models";
import { EncryptedStudioModelRegistry } from "./studio-model-registry";

const MIGRATIONS = path.resolve(import.meta.dirname, "../../../migrations");

describe("RegistryChatModels", () => {
  aroundEach(async (runTest) => {
    await runWithTenant({ id: "t1" }, runTest);
  });

  let opened: ReturnType<typeof openPglite>;
  let registry: EncryptedStudioModelRegistry;
  let clock: number;
  const listModels = vi.fn();

  const chatModels = () =>
    new RegistryChatModels(registry, silentLogger, { listModels, now: () => clock });

  const addConnection = (connectionId: string, kind = "anthropic") =>
    registry.saveConnection({
      connectionId,
      label: connectionId.toUpperCase(),
      settings: { kind, api_key: `key-${connectionId}` },
    });

  beforeEach(async () => {
    opened = openPglite();
    await migrate(opened.db, { migrationsFolder: MIGRATIONS });
    registry = new EncryptedStudioModelRegistry(
      new PgModelRegistryRepository(opened.db),
      new SecretBox(crypto.randomBytes(SECRET_KEY_BYTES)),
      silentLogger,
    );
    clock = 0;
    listModels.mockReset();
    listModels.mockResolvedValue(["claude-new", "claude-old"]);
  });

  afterEach(async () => {
    await opened.close();
  });

  it("lists each connection's models, and the default", async () => {
    await addConnection("a");
    const models = chatModels();
    await models.ensureDefault("a");

    expect(await models.options()).toEqual({
      connections: [
        { connectionId: "a", label: "A", kind: "anthropic", models: ["claude-new", "claude-old"] },
      ],
      defaultChoice: { connectionId: "a", model: "claude-new" },
    });
  });

  it("caches a connection's models for ten minutes", async () => {
    await addConnection("a");
    const models = chatModels();

    await models.options();
    clock = 9 * 60_000;
    await models.options();
    expect(listModels).toHaveBeenCalledTimes(1);

    clock = 11 * 60_000;
    await models.options();
    expect(listModels).toHaveBeenCalledTimes(2);
  });

  it("lists the kind's suggested models when the provider's list cannot be read", async () => {
    listModels.mockRejectedValue(new Error("HTTP 401"));
    await addConnection("a");

    const [connection] = (await chatModels().options()).connections;

    expect(connection?.models).toContain("claude-opus-4-8");
  });

  it("sets the default only when new chats have none", async () => {
    await addConnection("a");
    await addConnection("b");
    const models = chatModels();

    await models.ensureDefault("a");
    await models.ensureDefault("b");

    expect((await registry.describe()).defaultChoice).toEqual({
      connectionId: "a",
      model: "claude-new",
    });
  });

  it("stores the default without provider options", async () => {
    await addConnection("a");
    await chatModels().setDefault({ connectionId: "a", model: "claude-x" });

    expect((await registry.load()).roles.chat).toMatchObject({ model: "claude-x", settings: {} });
  });

  it("moves the default to another connection when its connection is deleted", async () => {
    await addConnection("a");
    await addConnection("b", "openai");
    const models = chatModels();
    await models.ensureDefault("a");

    expect(await models.deleteConnection("a")).toEqual({ success: true, data: undefined });
    expect((await registry.describe()).defaultChoice).toEqual({
      connectionId: "b",
      model: "claude-new",
    });
  });

  it("clears the default when its connection was the last one", async () => {
    await addConnection("a");
    const models = chatModels();
    await models.ensureDefault("a");

    await models.deleteConnection("a");

    expect(await registry.describe()).toEqual({ connections: [], defaultChoice: null });
  });

  it("resolves a choice while its connection is configured, else the default", async () => {
    await addConnection("a");
    await addConnection("b", "openai");
    const models = chatModels();

    expect(await models.resolve({ connectionId: "b", model: "m" })).toEqual({
      connectionId: "b",
      model: "m",
      kind: "openai",
    });
    expect(await models.resolve({ connectionId: "gone", model: "m" })).toBeUndefined();

    await models.setDefault({ connectionId: "a", model: "claude-x" });
    const fallback = { connectionId: "a", model: "claude-x", kind: "anthropic" };
    expect(await models.resolve({ connectionId: "gone", model: "m" })).toEqual(fallback);
    expect(await models.resolve(undefined)).toEqual(fallback);
  });

  it("keeps each workspace's connections and default apart", async () => {
    await addConnection("a");
    await chatModels().ensureDefault("a");

    const other = await runWithTenant({ id: "t2" }, () => chatModels().options());

    expect(other).toEqual({ connections: [], defaultChoice: null });
    expect((await chatModels().options()).defaultChoice).toEqual({
      connectionId: "a",
      model: "claude-new",
    });
  });
});
