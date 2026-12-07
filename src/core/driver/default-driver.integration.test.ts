import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, aroundEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runWithTenant } from "@/core/scope";
import type { Config } from "@/core/config";
import type { HealthReport } from "@/core/health/health-check";
import { migrate } from "drizzle-orm/pglite/migrator";
import { openPglite } from "@/persistence/postgres/database/connection";
import { silentLogger } from "@/persistence/postgres/database/testing";
import { DefaultDriver } from "./default-driver";

// The driver module reads the app's environment, and resolves `migrations` from the working
// directory, on import.
vi.hoisted(() => {
  vi.spyOn(process, "cwd").mockReturnValue(`${import.meta.dirname}/../../..`);
  process.env.CLINIA_CONTEXT_ENGINE_API_URL ??= "http://localhost:8080";
  process.env.CLINIA_CONTEXT_ENGINE_INSECURE ??= "true";
});

const MIGRATIONS = path.resolve(import.meta.dirname, "../../../migrations");

const config = (database: Config["database"]): Config => ({
  auth: { enabled: false, engine: { apiUrl: "http://localhost:8080", credentials: undefined } },
  database,
  secrets: { current: { key: crypto.randomBytes(32).toString("base64") }, previous: [] },
});

const PGLITE_BOOT_MS = 20_000;

// PGlite boots on the driver's first query, which can take longer than the check's timeout.
// Until it is up, the check answers `database unavailable`.
async function expectOnceBooted(driver: DefaultDriver, report: HealthReport): Promise<void> {
  await vi.waitFor(async () => expect(await driver.getHealthCheck().check()).toEqual(report), {
    timeout: PGLITE_BOOT_MS,
    interval: 100,
  });
}

describe("DefaultDriver health check", () => {
  let parent: string;
  let dataDir: string;

  beforeEach(() => {
    parent = fs.mkdtempSync(path.join(os.tmpdir(), "studio-db-"));
    dataDir = path.join(parent, "db");
  });

  afterEach(() => {
    fs.rmSync(parent, { recursive: true, force: true });
  });

  it(
    "fails the check against an unmigrated database",
    { timeout: PGLITE_BOOT_MS * 2 },
    async () => {
      const driver = new DefaultDriver(config({ driver: "pglite", dataDir }));
      try {
        await expectOnceBooted(driver, { healthy: false, problem: "database schema out of date" });
      } finally {
        await driver.close();
      }
    },
  );

  it("passes against a migrated database", { timeout: PGLITE_BOOT_MS * 2 }, async () => {
    {
      await using connection = openPglite(dataDir);
      await migrate(connection.db, { migrationsFolder: MIGRATIONS });
    }
    const driver = new DefaultDriver(config({ driver: "pglite", dataDir }));
    try {
      await expectOnceBooted(driver, { healthy: true });
    } finally {
      await driver.close();
    }
  });

  it("fails the check against an unreachable database", async () => {
    const driver = new DefaultDriver(
      config({ driver: "postgres", url: "postgres://postgres:postgres@127.0.0.1:1/studio" }),
    );
    try {
      expect(await driver.getHealthCheck().check()).toEqual({
        healthy: false,
        problem: "database unavailable",
      });
    } finally {
      await driver.close();
    }
  });
});

describe("DefaultDriver models", () => {
  aroundEach(async (runTest) => {
    await runWithTenant({ id: "t1" }, runTest);
  });

  let dataDir: string;

  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-models-"));
    await using connection = openPglite(dataDir);
    await migrate(connection.db, { migrationsFolder: MIGRATIONS });
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it(
    "fails while chat has no model, and builds once the registry binds it",
    { timeout: PGLITE_BOOT_MS },
    async () => {
      const driver = new DefaultDriver(config({ driver: "pglite", dataDir }), silentLogger);
      try {
        await Promise.all([driver.start(), driver.start()]);

        expect(await driver.getModels()).toMatchObject({
          success: false,
          error: { code: "FAILED_PRECONDITION", message: "no model is configured for chat" },
        });

        const registry = driver.getModelRegistry();
        await registry.saveConnection({
          connectionId: "anthropic",
          label: "Anthropic",
          settings: { kind: "anthropic", api_key: "test" },
        });
        await registry.saveBinding("chat", { connection: "anthropic", model: "claude-opus-4-8" });

        const models = await driver.getModels();
        expect(models.success && models.data.languageModel("chat").modelId).toBe("claude-opus-4-8");
      } finally {
        await driver.close();
      }
    },
  );

  it(
    "reuses the models while the registry is unchanged, and rebuilds them for a new connection",
    { timeout: PGLITE_BOOT_MS },
    async () => {
      const driver = new DefaultDriver(config({ driver: "pglite", dataDir }), silentLogger);
      try {
        await driver.start();
        const registry = driver.getModelRegistry();
        await registry.saveConnection({
          connectionId: "a",
          label: "A",
          settings: { kind: "anthropic", api_key: "test" },
        });
        await registry.saveBinding("chat", { connection: "a", model: "claude-opus-4-8" });
        const first = await driver.getModels();
        const again = await driver.getModels();
        expect(first.success && again.success && first.data === again.data).toBe(true);

        await registry.saveConnection({
          connectionId: "b",
          label: "B",
          settings: { kind: "openai", api_key: "test" },
        });
        const rebuilt = await driver.getModels();

        expect(
          rebuilt.success &&
            rebuilt.data.languageModel("chat", { connection: "b", model: "gpt-5" }).modelId,
        ).toBe("gpt-5");
      } finally {
        await driver.close();
      }
    },
  );

  it("refuses the model registry before start", () => {
    const driver = new DefaultDriver(config({ driver: "pglite", dataDir }), silentLogger);

    expect(() => driver.getModelRegistry()).toThrow(/driver not started/);
    return driver.close();
  });

  it("starts against an unreachable database, and the chat throws", async () => {
    const driver = new DefaultDriver(
      config({ driver: "postgres", url: "postgres://postgres:postgres@127.0.0.1:1/studio" }),
      silentLogger,
    );
    try {
      await driver.start();
      await expect(driver.getModels()).rejects.toThrow();
    } finally {
      await driver.close();
    }
  });
});
