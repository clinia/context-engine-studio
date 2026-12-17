import {
  DEFAULT_STUDIO_DATABASE_URL,
  databaseUrlProblem,
} from "@/persistence/postgres/database/database-url";
import { decodeSecretKey } from "@/core/secrets";
import { RESERVED_FIRST_SEGMENTS } from "@/lib/routes";
import { parsePreviousKeys } from "./config";
import z from "zod";

/** Variables read in every configuration. */
export const serverShape = {
  /**
   * Database backing the studio's chat history (sidebar list + reopen).
   * - `postgres://` or `postgresql://` connects to a Postgres server.
   * - `file:<path>` opens an embedded PGlite database at `<path>`, which one
   *   process at a time can use.
   * - Defaults to PGlite in a gitignored directory under the package.
   */
  STUDIO_DATABASE_URL: z
    .string()
    .default(DEFAULT_STUDIO_DATABASE_URL)
    .superRefine((url, ctx) => {
      const problem = databaseUrlProblem(url);
      if (problem) ctx.addIssue({ code: "custom", message: problem });
    }),
  /**
   * Base64 of 32 random bytes, the key that seals secrets the studio stores.
   * - Required when `STUDIO_DATABASE_URL` is a Postgres server.
   * - Unset with PGlite, the studio generates `secret.key` beside the database.
   */
  STUDIO_SECRET_KEY: z
    .string()
    .optional()
    .refine((key) => !key || decodeSecretKey(key) !== undefined, {
      message: "expected the base64 encoding of exactly 32 bytes",
    }),
  /**
   * Comma-separated keys that sealed secrets before a rotation. They still open, and the studio
   * seals each such secret again with `STUDIO_SECRET_KEY` when it starts.
   */
  STUDIO_SECRET_KEY_PREVIOUS: z
    .string()
    .optional()
    .refine((keys) => parsePreviousKeys(keys).every((key) => decodeSecretKey(key)), {
      message: "expected comma-separated base64 encodings of exactly 32 bytes",
    }),
  /**
   * With sign-in off, the organization slug that starts every page's path; `local` when unset.
   * - Lowercase letters, digits and dashes.
   */
  STUDIO_ORG_SLUG: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
      message: "expected lowercase letters, digits and single dashes",
    })
    .refine((slug) => !RESERVED_FIRST_SEGMENTS.includes(slug), {
      message: "names a route of the studio; use the organization's slug",
    })
    .optional(),
  /**
   * Clinia's authorization server is the default, but the default lives in
   * `@clinia/context-engine-js` rather than here — the client applies it when
   * given neither a token URL nor an issuer, so a workspace needs only the
   * credentials. Left unset these stay `undefined` and the client decides,
   * which keeps one source of truth for the endpoint.
   *
   * Overriding them is not part of the documented configuration contract; they
   * exist for authenticating against a different authorization server during
   * development.
   */
  CLINIA_CONTEXT_ENGINE_OAUTH_TOKEN_URL: z.url().optional(),
  /** RFC 8707 `resource` indicator; defaults with the token URL, in the client. */
  CLINIA_CONTEXT_ENGINE_OAUTH_RESOURCE: z.string().min(1).optional(),
  /**
   * Escape hatches for a non-Clinia authorization server. Setting an issuer
   * resolves the token endpoint by OIDC discovery instead of using
   * {@link CLINIA_CONTEXT_ENGINE_OAUTH_TOKEN_URL}.
   */
  CLINIA_CONTEXT_ENGINE_OAUTH_ISSUER: z.url().optional(),
  CLINIA_CONTEXT_ENGINE_OAUTH_AUDIENCE: z.string().min(1).optional(),
  /**
   * Development affordance: with sign-in on, the base URL of every engine request, which still
   * carries the selected workspace's token. For an engine run locally.
   * - Not part of the public configuration contract.
   */
  CLINIA_CONTEXT_ENGINE_URL_OVERRIDE: z.url().optional(),
  /**
   * Development affordance: with sign-in on, the header every engine request carries the selected
   * workspace's id in, for an engine that resolves its tenant from a header (`x-tenant-id`).
   * - Not part of the public configuration contract.
   */
  CLINIA_CONTEXT_ENGINE_TENANT_HEADER: z.string().min(1).optional(),
  CLINIA_CONTEXT_ENGINE_OAUTH_SCOPE: z.string().min(1).optional(),
  /** Faro collector URL. Unset: no Faro code loads. Its origin joins the CSP's `connect-src`. */
  FARO_URL: z.url().optional(),
  /** Faro's app labels; unset, the defaults in `lib/faro` apply. */
  FARO_NAME: z.string().min(1).optional(),
  FARO_NAMESPACE: z.string().min(1).optional(),
  FARO_ENVIRONMENT: z.string().min(1).optional(),
  FARO_DEBUG: z.stringbool().default(false),
};

const on = z.literal("true").transform(() => true as const);
const off = z
  .literal("false")
  .optional()
  .transform(() => false as const);

/** A variable better-auth would read on its own. */
function unset(replacement: string) {
  return z.undefined({ error: `Unset it; the studio reads ${replacement}.` }).optional();
}

const engineCredential = z
  .string({
    error:
      "Set it, or set CLINIA_CONTEXT_ENGINE_INSECURE=true to talk to an unsecured server you run yourself.",
  })
  .min(1);

/**
 * The one engine the studio calls while sign-in is off, and how it authenticates.
 * - OAuth2 client credentials for the workspace, created in the Clinia Console with Read & Write
 *   access: the studio ingests data and creates patients.
 * - With `CLINIA_CONTEXT_ENGINE_INSECURE=true`, no `Authorization` header, for a locally-run
 *   Context Engine, which ships with `security.enabled: false`. A development affordance, not part
 *   of the public configuration contract: against a Clinia workspace it turns a startup failure
 *   into 401s on every request.
 */
const singleEngine = z.discriminatedUnion("CLINIA_CONTEXT_ENGINE_INSECURE", [
  z.object({
    STUDIO_AUTH_ENABLED: off,
    CLINIA_CONTEXT_ENGINE_API_URL: z.url(),
    CLINIA_CONTEXT_ENGINE_INSECURE: off,
    CLINIA_CONTEXT_ENGINE_OAUTH_CLIENT_ID: engineCredential,
    CLINIA_CONTEXT_ENGINE_OAUTH_CLIENT_SECRET: engineCredential,
  }),
  z.object({
    STUDIO_AUTH_ENABLED: off,
    CLINIA_CONTEXT_ENGINE_API_URL: z.url(),
    CLINIA_CONTEXT_ENGINE_INSECURE: on,
  }),
]);

/**
 * Signing users in with their Clinia account; off unless `STUDIO_AUTH_ENABLED=true`.
 * - Off: the studio calls {@link singleEngine}.
 * - On: every engine request goes to the selected workspace with the user's token for it, so the
 *   engine URL and credentials are not read.
 */
const signIn = z.discriminatedUnion("STUDIO_AUTH_ENABLED", [
  singleEngine,
  z.object({
    STUDIO_AUTH_ENABLED: on,
    /** The studio's public origin. The sign-in redirect URI is `<STUDIO_URL>/auth/callback/clinia`. */
    STUDIO_URL: z.url(),
    /** The Clinia identity provider. Discovery is `<issuer>/.well-known/openid-configuration`. */
    STUDIO_AUTH_ISSUER: z.url(),
    /** Comma-separated origins that serve users' avatars, when the issuer hosts them elsewhere. */
    STUDIO_AUTH_AVATAR_ORIGINS: z
      .string()
      .default("")
      .transform((value) =>
        value
          .split(",")
          .map((origin) => origin.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.url())),
    STUDIO_AUTH_CLIENT_ID: z.string().min(1),
    STUDIO_AUTH_CLIENT_SECRET: z.string().min(1),
    /** Encrypts and signs the session cookies. Changing it signs every user out. */
    STUDIO_AUTH_COOKIE_SECRET: z.string().min(32),
    // A stray BETTER_AUTH_SECRET, for one, would decrypt session cookies.
    BETTER_AUTH_SECRET: unset("STUDIO_AUTH_COOKIE_SECRET"),
    BETTER_AUTH_SECRETS: unset("STUDIO_AUTH_COOKIE_SECRET"),
    AUTH_SECRET: unset("STUDIO_AUTH_COOKIE_SECRET"),
    BETTER_AUTH_URL: unset("STUDIO_URL"),
    BETTER_AUTH_TRUSTED_ORIGINS: unset("STUDIO_URL"),
  }),
]);

/**
 * The studio's whole configuration contract.
 * - Sign-in off: the engine URL, and its client credentials unless
 *   `CLINIA_CONTEXT_ENGINE_INSECURE=true`.
 * - Sign-in on: the `STUDIO_AUTH_*` variables and `STUDIO_URL`, and the variables better-auth
 *   would read on its own unset.
 */
export const envSchema = z
  .object(serverShape)
  .refine(
    (env) => !(env.CLINIA_CONTEXT_ENGINE_OAUTH_ISSUER && env.CLINIA_CONTEXT_ENGINE_OAUTH_TOKEN_URL),
    {
      path: ["CLINIA_CONTEXT_ENGINE_OAUTH_TOKEN_URL"],
      message:
        "Ambiguous OAuth config: set either CLINIA_CONTEXT_ENGINE_OAUTH_ISSUER (token " +
        "endpoint resolved by discovery) or CLINIA_CONTEXT_ENGINE_OAUTH_TOKEN_URL, not both.",
    },
  )
  .and(signIn);
