import "server-only";

import { isAPIError } from "better-auth/api";
import { applySetCookies } from "better-auth/cookies";
import type { LoggerAdapter } from "@clinia/observability/server";
import { TelemetryAttributes } from "@/core/observability/attributes";
import {
  type SliMetricsRecorder,
  SliOutcome,
  type WorkspaceTokenMint,
  type WorkspaceTokenMintErrorType,
  workspaceTokenMintErrorType,
} from "@/core/observability/metrics";
import { attempt, err, errorMessage, ok, type Result } from "@/lib/result";
import type { Scope } from "@/lib/routes";
import type { Auth } from "./auth";
import {
  isFresh,
  resourceKey,
  type MintOutcome,
  type MintRefusal,
  type WorkspaceTarget,
  type WorkspaceToken,
  type WorkspaceTokenError,
} from "./workspace-token";
import {
  isOpenable,
  type Workspace,
  type WorkspaceDirectory,
  type WorkspaceListError,
} from "./workspaces";

export type EnsuredWorkspaceToken = Result<{ workspaceId: string }, EnsureWorkspaceTokenError> & {
  /** The request's headers, with the cookies in `setCookies` applied. */
  headers: Headers;
  /** For the browser, on success or failure; empty when nothing changed. */
  setCookies: string[];
  /**
   * With `authorization_required`: the resources a new workspace grant would cover, and the
   * workspace the request needs a token for.
   */
  authorize?: WorkspaceAuthorization;
};

export type EnsureWorkspaceTokenError =
  WorkspaceTokenError | WorkspaceListError | "workspace_not_found";

/**
 * What a mint was for. An authorization covers several workspaces, so it names none; a refresh
 * names its workspace and, when the request carried a token for another one, that token's.
 */
export type MintTarget =
  | { mint: "authorize" }
  | {
      mint: Exclude<WorkspaceTokenMint, "authorize">;
      target: WorkspaceTarget;
      previous?: Pick<WorkspaceTarget, "workspaceId" | "organizationId">;
    };

type RefreshTarget = Exclude<MintTarget, { mint: "authorize" }>;

type WorkspaceTokenAuth = {
  api: Pick<
    Auth["api"],
    | "getSession"
    | "getAccessToken"
    | "refreshWorkspaceToken"
    | "readWorkspaceToken"
    | "readWorkspaceRefusals"
    | "forgetWorkspaceToken"
  >;
};

/** Asked by a page that needs a workspace grant. */
export type WorkspaceAuthorization = { resources: string[]; target: WorkspaceTarget };

/**
 * Makes sure the request carries a fresh token for `scope`'s workspace, on `path`, and never one
 * for another workspace; a fresh one is kept with no I/O.
 * - `path` is the request's own `/<org>/workspaces/<ws>` prefix, as the browser sent it.
 * - `authorization_required` carries the resources to authorize in `authorize`.
 * - On a failure, a token for another workspace, or a refused one, is expired.
 * - Send `setCookies` to the browser and use `headers` for the rest of the request, either way.
 */
export async function ensureWorkspaceToken(
  auth: WorkspaceTokenAuth,
  directory: WorkspaceDirectory,
  requestHeaders: Headers,
  scope: Scope,
  path: string,
  { logger, sli }: { logger: LoggerAdapter; sli: SliMetricsRecorder },
): Promise<EnsuredWorkspaceToken> {
  const headers = new Headers(requestHeaders);
  const setCookies: string[] = [];
  const collect = (responseHeaders: Headers) => {
    const cookies = responseHeaders.getSetCookie();
    setCookies.push(...cookies);
    applySetCookies(headers, cookies);
  };
  let authorize: WorkspaceAuthorization | undefined;

  const current = await auth.api.readWorkspaceToken({ headers });
  const own = current?.workspaceId === scope.workspace ? current : null;
  // A resource no workspace grant covers; not refreshed again for this request.
  let ungranted: string | undefined;
  let result: Result<{ workspaceId: string }, EnsureWorkspaceTokenError> | undefined;
  if (own) {
    if (isFresh(own)) return done(ok({ workspaceId: own.workspaceId }));
    const { workspaceId, organizationId, resource } = own;
    const refreshed = await mint({
      mint: "refresh",
      target: { workspaceId, organizationId, resource },
    });
    // A grant missing the workspace gets it from the list below.
    if (refreshed.ok || refreshed.error !== "authorization_required") result = refreshed;
    else ungranted = resource;
  }
  result ??= await mintFromList();
  if (
    !result.ok &&
    current &&
    (current !== own ||
      result.error === "authorization_required" ||
      result.error === "workspace_forbidden")
  ) {
    // The token read may be the one at `/` rather than the scope's.
    for (const at of [path, "/"]) {
      const forgot = await auth.api.forgetWorkspaceToken({
        body: { path: at },
        headers,
        returnHeaders: true,
      });
      collect(forgot.headers);
    }
  }
  return done(result);

  function done(result: Result<{ workspaceId: string }, EnsureWorkspaceTokenError>) {
    return { ...result, headers, setCookies, ...(!result.ok && authorize && { authorize }) };
  }

  async function mintFromList(): Promise<
    Result<{ workspaceId: string }, EnsureWorkspaceTokenError>
  > {
    // Without a session, getting the login token fails with an error that carries no message.
    if (!(await auth.api.getSession({ headers }))) return err("unauthenticated");
    // The workspace list needs a valid login token.
    const login = await attempt(
      auth.api
        .getAccessToken({ body: { useAccountCookie: true }, headers, returnHeaders: true })
        .then(ok),
      loginTokenError,
    );
    if (!login.ok) {
      if (login.error === "unauthenticated") return err("unauthenticated");
      logger.warn("login token unavailable", login.error);
      return err("token_unavailable");
    }
    collect(login.data.headers);
    const [listed, refusals] = await Promise.all([
      directory.list(headers),
      auth.api.readWorkspaceRefusals({ headers }),
    ]);
    if (!listed.ok) return listed;
    const openable = listed.data.filter(isOpenable);
    const workspace = openable.find(({ id }) => id === scope.workspace);
    if (!workspace || workspace.org.slug !== scope.org) return err("workspace_not_found");
    const refused = new Set(refusals);
    const usable = openable.filter((w) => !refused.has(resourceKey(w.url)));
    if (!usable.includes(workspace)) return err("workspace_forbidden");
    const target = targetOf(workspace);
    const refresh: RefreshTarget = {
      mint: mintKind(current, workspace),
      target,
      ...(current &&
        current.workspaceId !== workspace.id && {
          previous: { workspaceId: current.workspaceId, organizationId: current.organizationId },
        }),
    };
    if (refresh.mint === "switch" || refresh.mint === "switch_organization") {
      logger.info("switching workspace token", mintAttributes(refresh));
    }
    const minted =
      target.resource === ungranted ? err("authorization_required" as const) : await mint(refresh);
    if (!minted.ok && minted.error === "authorization_required") {
      authorize = { resources: usable.map((w) => w.url), target };
    }
    return minted;
  }

  /** Refreshes the workspace grant; records the refresh when the identity provider was asked. */
  async function mint(
    refresh: RefreshTarget,
  ): Promise<Result<{ workspaceId: string }, EnsureWorkspaceTokenError>> {
    const refreshed = await auth.api.refreshWorkspaceToken({
      body: { ...refresh.target, path },
      headers,
      returnHeaders: true,
    });
    collect(refreshed.headers);
    const response = refreshed.response;
    if (!("ungranted" in response)) recordWorkspaceTokenMint({ logger, sli }, refresh, response);
    return response.ok ? ok({ workspaceId: refresh.target.workspaceId }) : err(response.error);
  }
}

/**
 * Records a workspace token or grant obtained or refused on `sli`, once per token request to the
 * identity provider; logs a refusal at `warn`.
 * - `authorization_required` and `unauthenticated` count as served: a new grant or a sign-in
 *   fixes them.
 */
export function recordWorkspaceTokenMint(
  { logger, sli }: { logger: LoggerAdapter; sli: SliMetricsRecorder },
  target: MintTarget,
  result: MintOutcome,
): void {
  const labels = {
    mint: target.mint,
    ...(target.mint !== "authorize" && { tenantId: target.target.workspaceId }),
  };
  if (result.ok) {
    sli.recordWorkspaceTokenMint({ outcome: SliOutcome.SERVED, ...labels });
    return;
  }
  sli.recordWorkspaceTokenMint(
    result.error === "unauthenticated" || result.error === "authorization_required"
      ? { outcome: SliOutcome.SERVED, ...labels }
      : { outcome: SliOutcome.FAILED, errorType: mintErrorType(result.refusal), ...labels },
  );
  logger.warn("workspace token mint refused", {
    ...mintAttributes(target),
    ...refusalAttributes(result.refusal),
    [TelemetryAttributes.ERROR_TYPE]: result.error,
  });
}

/** The code `getAccessToken` fails with when the request carries no OAuth account. */
const ACCOUNT_NOT_FOUND = "ACCOUNT_NOT_FOUND";

/**
 * `unauthenticated` when the request carries no OAuth account, so signing in again is the fix;
 * otherwise the error's attributes, its message falling back to its code or status.
 */
function loginTokenError(error: unknown): "unauthenticated" | Record<string, string> {
  if (!isAPIError(error)) {
    return { [TelemetryAttributes.ERROR_MESSAGE]: errorMessage(error) };
  }
  const code = typeof error.body?.code === "string" ? error.body.code : undefined;
  if (code === ACCOUNT_NOT_FOUND || error.status === "UNAUTHORIZED") return "unauthenticated";
  return {
    [TelemetryAttributes.ERROR_MESSAGE]: error.message || code || String(error.status),
    ...(code !== undefined && { [TelemetryAttributes.ERROR_TYPE]: code }),
  };
}

function targetOf(workspace: Workspace): WorkspaceTarget {
  return { workspaceId: workspace.id, organizationId: workspace.org.id, resource: workspace.url };
}

function mintKind(current: WorkspaceToken | null, workspace: Workspace): RefreshTarget["mint"] {
  if (!current) return "initial";
  if (current.workspaceId === workspace.id) return "refresh";
  if (current.organizationId !== workspace.org.id) return "switch_organization";
  return "switch";
}

function mintErrorType(refusal: MintRefusal): WorkspaceTokenMintErrorType {
  if (refusal.oauthError !== undefined) return workspaceTokenMintErrorType(refusal.oauthError);
  return refusal.status === undefined ? "unreachable" : "other";
}

function mintAttributes(target: MintTarget): Record<string, string> {
  const attributes = { [TelemetryAttributes.WORKSPACE_TOKEN_MINT]: target.mint };
  if (target.mint === "authorize") return attributes;
  const { target: workspace, previous } = target;
  return {
    ...attributes,
    [TelemetryAttributes.TENANT_ID]: workspace.workspaceId,
    [TelemetryAttributes.WORKSPACE_RESOURCE]: workspace.resource,
    [TelemetryAttributes.ORGANIZATION_ID]: workspace.organizationId,
    ...(previous && {
      [TelemetryAttributes.PREVIOUS_TENANT_ID]: previous.workspaceId,
      [TelemetryAttributes.PREVIOUS_ORGANIZATION_ID]: previous.organizationId,
    }),
  };
}

function refusalAttributes(refusal: MintRefusal): Record<string, string | number> {
  return {
    [TelemetryAttributes.ERROR_MESSAGE]: refusal.message,
    ...(refusal.oauthError !== undefined && {
      [TelemetryAttributes.OAUTH_ERROR]: refusal.oauthError,
    }),
    ...(refusal.description !== undefined && {
      [TelemetryAttributes.OAUTH_ERROR_DESCRIPTION]: refusal.description,
    }),
    ...(refusal.status !== undefined && {
      [TelemetryAttributes.HTTP_RESPONSE_STATUS_CODE]: refusal.status,
    }),
  };
}
