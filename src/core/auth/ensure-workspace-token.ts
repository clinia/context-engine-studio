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
  activeWorkspace,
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

/** Each refused refresh leaves its workspace out of the next try; bounds the tries per request. */
const MAX_SWITCH_ATTEMPTS = 3;

/**
 * Makes sure the request carries a fresh token for the first issuable workspace in `preferred`,
 * else the first issuable one.
 * - With `keepCurrent`, a request already carrying a token keeps its workspace, whatever
 *   `preferred` says; when that workspace's token cannot be refreshed, it fails as the refresh
 *   did, without the token, and never switches.
 * - A fresh token for that workspace is kept with no I/O; otherwise the workspace grant is
 *   refreshed for it.
 * - Fails with `authorization_required`, and the resources to authorize in `authorize`, when no
 *   workspace grant covers the workspace: only a browser redirect gets a grant.
 * - A workspace refused in the last minute is left out. A workspace refused while switching is
 *   left out too, and the next one is tried. A refused preferred workspace stops the fallback to
 *   the first issuable one, failing with `workspace_forbidden`.
 * - Fails with `workspace_not_found` when the user has no issuable workspace, with
 *   `unauthenticated` when the request carries no session or no OAuth account, and with
 *   `token_unavailable` when the login token could not be refreshed.
 * - On a failure to switch workspace, the token for the previous one is expired, so the request
 *   never reaches a workspace other than the one asked for.
 * - Each refresh rotates the refresh token: the caller sends `setCookies` to the browser, and
 *   uses `headers` for the rest of the request, whether it succeeded or not.
 * - Records every refresh on `sli`. Logs a switch at `info`, and a refused refresh at `warn`.
 */
export async function ensureWorkspaceToken(
  auth: WorkspaceTokenAuth,
  directory: WorkspaceDirectory,
  requestHeaders: Headers,
  preferred: readonly (string | undefined)[],
  {
    logger,
    sli,
    keepCurrent = false,
  }: { logger: LoggerAdapter; sli: SliMetricsRecorder; keepCurrent?: boolean },
): Promise<EnsuredWorkspaceToken> {
  const headers = new Headers(requestHeaders);
  const setCookies: string[] = [];
  const collect = (responseHeaders: Headers) => {
    const cookies = responseHeaders.getSetCookie();
    setCookies.push(...cookies);
    applySetCookies(headers, cookies);
  };
  let authorize: WorkspaceAuthorization | undefined;
  const done = (result: Result<{ workspaceId: string }, EnsureWorkspaceTokenError>) => ({
    ...result,
    headers,
    setCookies,
    ...(!result.ok && authorize && { authorize }),
  });
  const ids = preferred.filter((id): id is string => id !== undefined);

  const current = await auth.api.readWorkspaceToken({ headers });
  // A resource no workspace grant covers; not refreshed again for this request.
  let ungranted: string | undefined;
  if (current && (keepCurrent || (ids[0] ?? current.workspaceId) === current.workspaceId)) {
    if (isFresh(current)) return done(ok({ workspaceId: current.workspaceId }));
    const { workspaceId, organizationId, resource } = current;
    const refreshed = await mint({
      mint: "refresh",
      target: { workspaceId, organizationId, resource },
    });
    // A grant missing the workspace, or a lost membership, picks again below.
    if (
      refreshed.ok ||
      (refreshed.error !== "authorization_required" && refreshed.error !== "workspace_forbidden")
    ) {
      return done(refreshed);
    }
    if (keepCurrent) {
      collect((await auth.api.forgetWorkspaceToken({ headers, returnHeaders: true })).headers);
      return done(refreshed);
    }
    if (refreshed.error === "authorization_required") ungranted = resource;
  }

  const switched = await switchWorkspace();
  if (!switched.ok && current) {
    collect((await auth.api.forgetWorkspaceToken({ headers, returnHeaders: true })).headers);
  }
  return done(switched);

  async function switchWorkspace(): Promise<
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
    const issuable = listed.data.filter((workspace) => workspace.issuable);
    if (issuable.length === 0) return err("workspace_not_found");
    const refused = new Set(refusals);
    const isRefused = (workspace: Workspace) => refused.has(resourceKey(workspace.url));
    const preferredIssuable = ids.filter((id) => issuable.some((w) => w.id === id));

    for (let tries = 0; tries < MAX_SWITCH_ATTEMPTS; tries += 1) {
      const usable = issuable.filter((workspace) => !isRefused(workspace));
      const preferredId = preferredIssuable.find((id) => usable.some((w) => w.id === id));
      if (preferredId === undefined && preferredIssuable.length > 0) {
        return err("workspace_forbidden");
      }
      const workspace = activeWorkspace(usable, preferredId);
      if (!workspace) return err("workspace_forbidden");
      if (current?.workspaceId === workspace.id && isFresh(current)) {
        return ok({ workspaceId: workspace.id });
      }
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
        target.resource === ungranted
          ? err("authorization_required" as const)
          : await mint(refresh);
      if (minted.ok) return minted;
      if (minted.error === "authorization_required") {
        authorize = { resources: usable.map((w) => w.url), target };
        return minted;
      }
      if (minted.error !== "workspace_forbidden") return minted;
      refused.add(resourceKey(workspace.url));
    }
    return err("workspace_forbidden");
  }

  /** Refreshes the workspace grant; records the refresh when the identity provider was asked. */
  async function mint(
    refresh: RefreshTarget,
  ): Promise<Result<{ workspaceId: string }, EnsureWorkspaceTokenError>> {
    const refreshed = await auth.api.refreshWorkspaceToken({
      body: refresh.target,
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
 * identity provider. Logs a refusal at `warn` with the identity provider's OAuth error and the
 * workspaces and organizations involved.
 * - A grant the identity provider rejects (`authorization_required`), or a sign-in it asks for
 *   (`unauthenticated`), counts as served: the studio asks for a new grant, or the user signs in
 *   again.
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
