import crypto from "node:crypto";
import { aroundEach, describe, expect, it } from "vitest";
import { runWithTenant } from "@/core/scope";
import { SECRET_KEY_BYTES, SecretBox } from "@/core/secrets";
import { silentLogger, withPglite } from "@/persistence/postgres/database/testing";
import { PgModelRegistryRepository } from "@/persistence/postgres/pg-model-registry-repository";
import { modelConnectionsTable } from "@/persistence/postgres/schema";
import { EncryptedStudioModelRegistry } from "./studio-model-registry";

const newBox = () => new SecretBox(crypto.randomBytes(SECRET_KEY_BYTES));

describe("EncryptedStudioModelRegistry", () => {
  aroundEach(async (runTest) => {
    await runWithTenant({ id: "t1" }, runTest);
  });

  const db = withPglite();
  const repository = new PgModelRegistryRepository(db);

  const registry = (box = newBox()) =>
    new EncryptedStudioModelRegistry(repository, box, silentLogger);

  it("loads what it saved", async () => {
    const models = registry();
    await models.saveConnection({
      connectionId: "anthropic",
      label: "Anthropic",
      settings: { kind: "anthropic", api_key: "sk-ant" },
    });
    await models.saveBinding("chat", { connection: "anthropic", model: "claude-opus-4-8" });

    expect(await models.load()).toMatchObject({
      connections: { anthropic: { kind: "anthropic", api_key: "sk-ant" } },
      roles: { chat: { connection: "anthropic", model: "claude-opus-4-8", settings: {} } },
    });
    expect(await models.revision()).toBe("2");
  });

  it("stores every setting sealed, secrets of any kind included", async () => {
    const saved = await registry().saveConnection({
      connectionId: "bedrock",
      label: "Bedrock",
      settings: {
        kind: "bedrock",
        region: "us-east-1",
        credentials: {
          source: "aws-access-key",
          access_key_id: "AKIA-plain",
          secret_access_key: "secret-plain",
        },
      },
    });
    expect(saved.success).toBe(true);

    const rows = await db.select().from(modelConnectionsTable);

    expect(rows[0]?.sealedSettings.toString("latin1")).not.toMatch(/plain/);
    expect(rows[0]).toMatchObject({
      modelConnectionId: "bedrock",
      kind: "bedrock",
      label: "Bedrock",
    });
  });

  it("fails invalid settings with INVALID_ARGUMENT, and writes nothing", async () => {
    const saved = await registry().saveConnection({
      connectionId: "a",
      label: "a",
      settings: { kind: "anthropic" },
    });

    expect(saved).toMatchObject({
      success: false,
      error: { code: "INVALID_ARGUMENT", details: [{ field: "connections.a.api_key" }] },
    });
    expect(await repository.revision()).toBe("0");
  });

  it("fails a binding to a connection it does not hold", async () => {
    const saved = await registry().saveBinding("chat", { connection: "missing", model: "m" });

    expect(saved).toMatchObject({ success: false, error: { code: "INVALID_ARGUMENT" } });
  });

  it("leaves out a connection that does not open with the key, and its bindings", async () => {
    const before = registry();
    await before.saveConnection({
      connectionId: "a",
      label: "a",
      settings: { kind: "openai", api_key: "sk" },
    });
    await before.saveBinding("chat", { connection: "a", model: "gpt-5" });

    expect(await registry().load()).toMatchObject({ connections: {}, roles: {} });
  });

  it("seals stale connections again with the current key, once", async () => {
    const oldKey = crypto.randomBytes(SECRET_KEY_BYTES);
    const newKey = crypto.randomBytes(SECRET_KEY_BYTES);
    await registry(new SecretBox(oldKey)).saveConnection({
      connectionId: "a",
      label: "a",
      settings: { kind: "openai", api_key: "sk" },
    });
    const rotating = registry(new SecretBox(newKey, [oldKey]));

    expect(await rotating.resealStale()).toBe(1);
    expect(await rotating.resealStale()).toBe(0);
    expect(await registry(new SecretBox(newKey)).load()).toMatchObject({
      connections: { a: { kind: "openai", api_key: "sk" } },
    });
  });

  describe("acceptance", () => {
    const PLAINTEXT = "plaintext-api-credential-0001";

    const withAnthropic = async (models = registry()) => {
      await models.saveConnection({
        connectionId: "a",
        label: "Anthropic",
        settings: { kind: "anthropic", api_key: PLAINTEXT },
      });
      return models;
    };

    it("refuses a chat binding to a connection that serves no language model, keeping the revision", async () => {
      const models = await withAnthropic();
      await models.saveConnection({
        connectionId: "b",
        label: "Baseten",
        settings: { kind: "baseten", environment: "production", api_key: "bt" },
      });
      const before = await models.revision();

      const saved = await models.saveBinding("chat", { connection: "b", model: "m" });

      expect(saved).toMatchObject({
        success: false,
        error: { code: "INVALID_ARGUMENT", details: [{ field: "connection" }] },
      });
      expect(await models.revision()).toBe(before);
    });

    it("describes connections without their secrets", async () => {
      const models = await withAnthropic();
      await models.saveBinding("chat", {
        connection: "a",
        model: "claude-opus-4-8",
        settings: { provider_options: { anthropic: { thinking: { type: "adaptive" } } } },
      });

      const view = await models.describe();

      expect(JSON.stringify(view)).not.toContain(PLAINTEXT);
      expect(view).toMatchObject({
        connections: [
          {
            connectionId: "a",
            kind: "anthropic",
            label: "Anthropic",
            secrets: { api_key: "0001" },
            lastTest: { status: "untested" },
            opens: true,
            usedBy: ["chat"],
          },
        ],
        defaultChoice: { connectionId: "a", model: "claude-opus-4-8" },
      });
    });

    it("keeps the stored secret when an update leaves it empty", async () => {
      const models = await withAnthropic();

      const saved = await models.saveConnection({
        connectionId: "a",
        label: "Renamed",
        settings: { kind: "anthropic", api_key: "" },
      });

      expect(saved).toEqual({ success: true, data: undefined });
      expect(await models.load()).toMatchObject({ connections: { a: { api_key: PLAINTEXT } } });
    });

    it("refuses to change a connection's kind", async () => {
      const models = await withAnthropic();

      expect(
        await models.saveConnection({
          connectionId: "a",
          label: "a",
          settings: { kind: "openai", api_key: "sk" },
        }),
      ).toMatchObject({ success: false, error: { details: [{ field: "kind" }] } });
    });

    it("refuses invalid settings without echoing the submitted key", async () => {
      const saved = await registry().saveConnection({
        connectionId: "a",
        label: "a",
        settings: { kind: "anthropic", api_key: PLAINTEXT, region: PLAINTEXT },
      });

      expect(saved.success).toBe(false);
      expect(JSON.stringify(saved)).not.toContain(PLAINTEXT);
    });

    it("refuses an empty label", async () => {
      expect(
        await registry().saveConnection({
          connectionId: "a",
          label: " ",
          settings: { kind: "anthropic", api_key: PLAINTEXT },
        }),
      ).toMatchObject({ success: false, error: { details: [{ field: "label" }] } });
    });

    it("describes a connection that does not open, with no secret", async () => {
      await withAnthropic();

      expect(await registry().describe()).toMatchObject({
        connections: [{ connectionId: "a", opens: false, secrets: {} }],
      });
    });

    it("hints at no secret shorter than twelve characters", async () => {
      const models = registry();
      await models.saveConnection({
        connectionId: "a",
        label: "a",
        settings: { kind: "openai", api_key: "sk-short" },
      });

      expect((await models.describe()).connections[0]?.secrets).toEqual({ api_key: null });
    });
  });
});
