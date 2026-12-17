import crypto from "node:crypto";
import path from "node:path";
import { SECRET_KEY_BYTES, type SecretKeyRingSource, type SecretKeySource } from "@/core/secrets";
import { CliniaError } from "@clinia/errorx";
import type { ClientCredentialsConfig } from "@clinia/context-engine-js";
import {
  parseDatabaseUrl,
  type DatabaseTarget,
} from "@/persistence/postgres/database/database-url";
import type { Env } from "./env";

/** The studio's configuration, built from the validated environment by {@link configFromEnv}. */
export type Config = {
  auth: AuthConfig;
  database: DatabaseTarget;
  /** The keys that seal secrets the studio stores. */
  secrets: SecretKeyRingSource;
};

export type SingleEngineConfig = {
  apiUrl: string;
  /** `undefined` when `CLINIA_CONTEXT_ENGINE_INSECURE=true`. */
  credentials: ClientCredentialsConfig | undefined;
  /** The first segment of every page's path; a placeholder when `undefined`. */
  orgSlug?: string;
};

/**
 * User sign-in at the Clinia identity provider; off unless `STUDIO_AUTH_ENABLED=true`.
 * - Off, the studio calls the one engine in `engine`.
 * - On, it calls each request's workspace.
 */
export type AuthConfig =
  | { enabled: false; engine: SingleEngineConfig }
  | {
      enabled: true;
      /** The studio's public origin; the redirect URI is derived from it. */
      baseUrl: string;
      cookieSecret: string;
      oauth: OAuthConfig;
      engine: WorkspaceEngineConfig;
    };

/** For development. */
export type WorkspaceEngineConfig = {
  /** Replaces the selected workspace's URL. */
  urlOverride: string | undefined;
  /** Carries the selected workspace's id on every engine request. */
  tenantHeader: string | undefined;
};

/** The studio's confidential client at the identity provider. */
export type OAuthConfig = {
  /** Discovery is `<issuer>/.well-known/openid-configuration`. */
  issuer: string;
  clientId: string;
  clientSecret: string;
};

/** @throws CliniaError `INTERNAL` when the database is a Postgres server and no secret key is set. */
export function configFromEnv(env: Env): Config {
  const database = parseDatabaseUrl(env.STUDIO_DATABASE_URL);
  return {
    auth: authFromEnv(env),
    database,
    secrets: secretKeyRingSource(env, database),
  };
}

function authFromEnv(env: Env): AuthConfig {
  if (!env.STUDIO_AUTH_ENABLED) {
    return {
      enabled: false,
      engine: {
        apiUrl: env.CLINIA_CONTEXT_ENGINE_API_URL,
        credentials: credentialsFromEnv(env),
        orgSlug: env.STUDIO_ORG_SLUG,
      },
    };
  }
  return {
    enabled: true,
    baseUrl: env.STUDIO_URL,
    cookieSecret: env.STUDIO_AUTH_COOKIE_SECRET,
    oauth: {
      issuer: env.STUDIO_AUTH_ISSUER,
      clientId: env.STUDIO_AUTH_CLIENT_ID,
      clientSecret: env.STUDIO_AUTH_CLIENT_SECRET,
    },
    engine: {
      urlOverride: env.CLINIA_CONTEXT_ENGINE_URL_OVERRIDE,
      tenantHeader: env.CLINIA_CONTEXT_ENGINE_TENANT_HEADER,
    },
  };
}

/**
 * `STUDIO_SECRET_KEY` and `STUDIO_SECRET_KEY_PREVIOUS`, as a key ring for `database`.
 * @throws CliniaError `INTERNAL` when the database is a Postgres server and no secret key is set.
 */
export function secretKeyRingSource(
  env: Pick<Env, "STUDIO_SECRET_KEY" | "STUDIO_SECRET_KEY_PREVIOUS">,
  database: DatabaseTarget,
): SecretKeyRingSource {
  return {
    current: secretKeySource(env.STUDIO_SECRET_KEY || undefined, database),
    previous: parsePreviousKeys(env.STUDIO_SECRET_KEY_PREVIOUS),
  };
}

/** Comma-separated keys; empty entries are ignored. */
export function parsePreviousKeys(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean);
}

/**
 * The configured key, else a key file beside a PGlite database, else a fresh key for an in-memory one.
 * - A Postgres server needs a configured key: a generated file would differ between replicas.
 */
function secretKeySource(key: string | undefined, database: DatabaseTarget): SecretKeySource {
  if (key) return { key };
  if (database.driver === "postgres") {
    throw new CliniaError(
      "INTERNAL",
      "STUDIO_SECRET_KEY is required when STUDIO_DATABASE_URL is a Postgres server",
    );
  }
  if (!database.dataDir) return { key: crypto.randomBytes(SECRET_KEY_BYTES).toString("base64") };
  return { keyFile: path.join(path.dirname(database.dataDir), "secret.key") };
}

function credentialsFromEnv(
  env: Extract<Env, { STUDIO_AUTH_ENABLED: false }>,
): ClientCredentialsConfig | undefined {
  if (env.CLINIA_CONTEXT_ENGINE_INSECURE) return undefined;

  const base = {
    clientId: env.CLINIA_CONTEXT_ENGINE_OAUTH_CLIENT_ID,
    clientSecret: env.CLINIA_CONTEXT_ENGINE_OAUTH_CLIENT_SECRET,
    resource: env.CLINIA_CONTEXT_ENGINE_OAUTH_RESOURCE,
    audience: env.CLINIA_CONTEXT_ENGINE_OAUTH_AUDIENCE,
    scope: env.CLINIA_CONTEXT_ENGINE_OAUTH_SCOPE,
  };

  // An issuer resolves the token endpoint by discovery; otherwise pass the token
  // endpoint through, which is `undefined` unless someone overrode it — the
  // client then applies Clinia's, along with the matching `resource`. The env
  // schema rejects both being set, so this order discards no real setting.
  const issuer = env.CLINIA_CONTEXT_ENGINE_OAUTH_ISSUER;
  return issuer
    ? { ...base, issuer }
    : { ...base, tokenUrl: env.CLINIA_CONTEXT_ENGINE_OAUTH_TOKEN_URL };
}
