import path from "node:path";
import { describe, expect, it } from "vitest";
import { configFromEnv } from "./config";
import type { Env } from "./env";

const env = (overrides: Partial<Env>): Env =>
  ({
    CLINIA_CONTEXT_ENGINE_API_URL: "http://localhost:8000",
    CLINIA_CONTEXT_ENGINE_INSECURE: true,
    STUDIO_DATABASE_URL: "file:./.data/studio-db",
    ...overrides,
  }) as Env;

describe("configFromEnv secrets", () => {
  it("uses STUDIO_SECRET_KEY when set", () => {
    expect(configFromEnv(env({ STUDIO_SECRET_KEY: "k" })).secrets).toEqual({
      current: { key: "k" },
      previous: [],
    });
  });

  it("keeps the key file beside a PGlite database", () => {
    const config = configFromEnv(env({ STUDIO_DATABASE_URL: "file:./custom/db" }));

    expect(config.secrets.current).toEqual({ keyFile: path.resolve("custom/secret.key") });
  });

  it("reads comma-separated previous keys, ignoring empty entries", () => {
    const config = configFromEnv(
      env({ STUDIO_SECRET_KEY: "k", STUDIO_SECRET_KEY_PREVIOUS: "a, b,," }),
    );

    expect(config.secrets.previous).toEqual(["a", "b"]);
  });

  it("refuses a Postgres server without STUDIO_SECRET_KEY", () => {
    expect(() =>
      configFromEnv(env({ STUDIO_DATABASE_URL: "postgres://u:p@localhost:5432/studio" })),
    ).toThrow(/STUDIO_SECRET_KEY is required/);
  });
});

describe("configFromEnv engine", () => {
  it("carries the organization slug with sign-in off", () => {
    const { auth } = configFromEnv(env({ STUDIO_ORG_SLUG: "acme" }));

    expect(auth).toMatchObject({ enabled: false, engine: { orgSlug: "acme" } });
  });
});
