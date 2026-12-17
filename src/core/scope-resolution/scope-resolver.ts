import type { TokenProvider } from "@clinia/context-engine-js";
import type { Scope } from "@/lib/routes";

export const DEFAULT_ORG = "local";

export const DEFAULT_WORKSPACE = "default";

const WORKSPACE_HOST_SUFFIX = ".w.clinia.cloud";

const TOKEN_FAILURE_TTL_MS = 30_000;

export type ScopeSources = {
  apiUrl: string;
  orgSlug: string | undefined;
  /** The engine's client-credentials token; `undefined` for an engine without authentication. */
  token: TokenProvider | undefined;
};

/**
 * The scope of the one engine the studio calls while sign-in is off.
 * - Workspace: the token's `workspace_id` claim, else the first label of an engine host under
 *   `.w.clinia.cloud`, else {@link DEFAULT_WORKSPACE}.
 * - Resolves once and keeps the scope; when the token cannot be obtained, keeps the fallback for
 *   30 seconds, then asks again.
 */
export function createScopeResolver(
  { apiUrl, orgSlug, token }: ScopeSources,
  now: () => number = Date.now,
): () => Promise<Scope> {
  let cached: { scope: Promise<Scope>; expiresAt: number } | undefined;
  const resolve = async (): Promise<{ scope: Scope; tokenFailed: boolean }> => {
    let claimed: string | undefined;
    let tokenFailed = false;
    if (token) {
      try {
        claimed = workspaceIdClaim(await token());
      } catch {
        tokenFailed = true;
      }
    }
    const workspace = claimed ?? workspaceIdFromApiUrl(apiUrl) ?? DEFAULT_WORKSPACE;
    return { scope: { org: orgSlug ?? DEFAULT_ORG, workspace }, tokenFailed };
  };
  return () => {
    if (cached && cached.expiresAt > now()) return cached.scope;
    const entry: { scope: Promise<Scope>; expiresAt: number } = {
      scope: resolve().then(
        ({ scope, tokenFailed }) => {
          if (tokenFailed) entry.expiresAt = now() + TOKEN_FAILURE_TTL_MS;
          return scope;
        },
        (error: unknown) => {
          if (cached === entry) cached = undefined;
          throw error;
        },
      ),
      expiresAt: Infinity,
    };
    cached = entry;
    return entry.scope;
  };
}

/** The `workspace_id` claim of a JWT, read without verifying it; `undefined` when absent. */
export function workspaceIdClaim(jwt: string): string | undefined {
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8"),
    );
    const claim =
      payload && typeof payload === "object" && "workspace_id" in payload
        ? payload.workspace_id
        : undefined;
    return typeof claim === "string" && claim !== "" ? claim : undefined;
  } catch {
    return undefined;
  }
}

/** The first label of a workspace host under `.w.clinia.cloud`; `undefined` for any other URL. */
export function workspaceIdFromApiUrl(apiUrl: string): string | undefined {
  const { hostname } = new URL(apiUrl);
  if (!hostname.endsWith(WORKSPACE_HOST_SUFFIX)) return undefined;
  const label = hostname.slice(0, -WORKSPACE_HOST_SUFFIX.length);
  return label && !label.includes(".") ? label : undefined;
}
