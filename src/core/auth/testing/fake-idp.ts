import { silentLogger } from "@/persistence/postgres/database/testing";
import { noopSliMetricsRecorder } from "@/core/observability/metrics";
import { vi } from "vitest";
import { createAuth, type SignInConfig } from "../auth";
import { startSignIn } from "../sign-in";

export const ISSUER = "https://idp.test";
export const STUDIO = "https://studio.test";

export const config: SignInConfig = {
  enabled: true,
  baseUrl: STUDIO,
  cookieSecret: "first-0123456789abcdef0123456789abcdef",
  oauth: { issuer: ISSUER, clientId: "studio-client", clientSecret: "studio-secret" },
  engine: { urlOverride: undefined, tenantHeader: undefined },
};

function idToken(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode({ iss: ISSUER, aud: "studio-client", ...claims })}.`;
}

/**
 * An OIDC provider whose UserInfo answers with `userinfo()`.
 * - Each token response carries generation `n`: `login-access-token-<n>`, `login-refresh-token-<n>`.
 * - Rotates refresh tokens: only the latest one refreshes; any other answers `invalid_grant`.
 * - Access tokens expire after `expiresIn` seconds.
 * - `authorize` answers a `prompt=none` workspace authorization with a code, or with
 *   `login_required` once `endConsoleSession` was called. Exchanging the code for one of its
 *   resources gives `workspace-access-token-<n>` and `workspace-refresh-token-<n>`, which
 *   refreshes for one resource at a time. A resource in `nonMembers` is refused with
 *   `invalid_target`, as for a user outside the workspace's organization: the whole exchange, or
 *   the refresh for it.
 * - A rotated workspace refresh token used again answers `invalid_grant`, is kept in
 *   `workspaceReplays`, and revokes every workspace refresh token, the newest included.
 */
export function fakeIdp(
  userinfo: () => Response = () => new Response(null, { status: 500 }),
  { expiresIn = 3600 }: { expiresIn?: number } = {},
) {
  const userinfoCalls: string[] = [];
  const userinfoSignals: (AbortSignal | null | undefined)[] = [];
  const refreshGrants: string[] = [];
  const nonMembers = new Set<string>();
  const workspaceReplays: string[] = [];
  let workspaceFamilyRevoked = false;
  const codes = new Map<string, string[]>();
  let consoleSession = true;
  let workspaceGeneration = 0;
  let generation = 0;
  const authorize = (url: URL) => {
    const callback = new URL(url.searchParams.get("redirect_uri") ?? "");
    callback.searchParams.set("state", url.searchParams.get("state") ?? "");
    if (!consoleSession) {
      callback.searchParams.set("error", "login_required");
    } else {
      const code = `workspace-code-${codes.size + 1}-0123456789`;
      codes.set(code, url.searchParams.getAll("resource"));
      callback.searchParams.set("code", code);
    }
    return new Response(null, { status: 302, headers: { Location: callback.href } });
  };
  const tokens = () => {
    generation += 1;
    return Response.json({
      access_token: `login-access-token-${generation}`,
      refresh_token: `login-refresh-token-${generation}`,
      id_token: idToken({ sub: "user-123", email: "ada@example.com" }),
      token_type: "Bearer",
      expires_in: expiresIn,
    });
  };
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    switch (`${url.origin}${url.pathname}`) {
      case `${ISSUER}/.well-known/openid-configuration`:
        return Response.json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/api/auth/oauth2/authorize`,
          token_endpoint: `${ISSUER}/api/auth/oauth2/token`,
          userinfo_endpoint: `${ISSUER}/api/auth/oauth2/userinfo`,
          id_token_signing_alg_values_supported: ["RS256"],
        });
      case `${ISSUER}/api/auth/oauth2/token`: {
        const body = new URLSearchParams(
          input instanceof Request ? await input.text() : String(init?.body ?? ""),
        );
        const notMember = (resource: string) =>
          Response.json(
            {
              error: "invalid_target",
              error_description: `user is not a member of the organization owning ${resource}`,
            },
            { status: 400 },
          );
        const issueWorkspaceTokens = () => {
          workspaceGeneration += 1;
          return Response.json({
            access_token: `workspace-access-token-${workspaceGeneration}`,
            refresh_token: `workspace-refresh-token-${workspaceGeneration}`,
            token_type: "Bearer",
            expires_in: expiresIn,
          });
        };
        const presentedRefresh = body.get("refresh_token") ?? "";
        if (presentedRefresh.startsWith("workspace-refresh-token-")) {
          const latest = presentedRefresh === `workspace-refresh-token-${workspaceGeneration}`;
          if (!latest) {
            workspaceReplays.push(presentedRefresh);
            workspaceFamilyRevoked = true;
          }
          if (!latest || workspaceFamilyRevoked) {
            return Response.json({ error: "invalid_grant" }, { status: 400 });
          }
          const resource = body.get("resource") ?? "";
          return nonMembers.has(resource) ? notMember(resource) : issueWorkspaceTokens();
        }
        const code = body.get("code") ?? "";
        const resources = codes.get(code);
        if (resources !== undefined && resources.includes(body.get("resource") ?? "")) {
          codes.delete(code);
          const lost = resources.find((resource) => nonMembers.has(resource));
          if (lost !== undefined) return notMember(lost);
          workspaceFamilyRevoked = false;
          return issueWorkspaceTokens();
        }
        if (body.get("grant_type") !== "refresh_token") return tokens();
        const presented = body.get("refresh_token") ?? "";
        refreshGrants.push(presented);
        if (presented !== `login-refresh-token-${generation}`) {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        return tokens();
      }
      case `${ISSUER}/api/auth/oauth2/userinfo`: {
        const headers = input instanceof Request ? input.headers : new Headers(init?.headers);
        userinfoCalls.push(headers.get("Authorization") ?? "");
        userinfoSignals.push(input instanceof Request ? input.signal : init?.signal);
        return userinfo();
      }
      default:
        return new Response("not found", { status: 404 });
    }
  });
  return {
    fetch,
    authorize,
    userinfoCalls,
    userinfoSignals,
    refreshGrants,
    nonMembers,
    workspaceReplays,
    endConsoleSession: () => {
      consoleSession = false;
    },
  };
}

/** The `Cookie` header a browser sends back for `setCookies`, without deleted cookies. */
export function cookieHeader(setCookies: string[]): string {
  return setCookies
    .map((c) => c.split(";")[0])
    .filter((pair) => !pair.endsWith("="))
    .join("; ");
}

/** Signs in through `idp`, stubbed as `fetch`; returns the signed-in request headers. */
export async function signIn(idp: ReturnType<typeof fakeIdp>) {
  vi.stubGlobal("fetch", idp.fetch);
  const auth = createAuth(config, silentLogger);
  const start = await startSignIn(auth, "/", noopSliMetricsRecorder);
  const location = start.headers.get("Location");
  if (!location) throw new Error("sign-in did not redirect to the identity provider");
  const state = new URL(location).searchParams.get("state");
  const callback = await auth.handler(
    new Request(`${STUDIO}/auth/callback/clinia?code=c&state=${state}`, {
      headers: { cookie: cookieHeader(start.headers.getSetCookie()) },
    }),
  );
  const headers = new Headers({ cookie: cookieHeader(callback.headers.getSetCookie()) });
  return { auth, headers };
}
