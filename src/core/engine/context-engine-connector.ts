import "server-only";

import type { Auth } from "@/core/auth";
import { LINKED_WORKSPACE_HEADER } from "@/core/auth/constants";
import { createContextEngineMcp, type ContextEngineMcp } from "@/lib/context-engine-client/mcp";
import { CliniaError } from "@clinia/errorx";
import {
  type ClientCredentialsConfig,
  ContextEngineClient,
  createClientCredentialsTokenProvider,
} from "@clinia/context-engine-js";
import { headers } from "next/headers";

/** The engine's REST client and MCP connector, for one request. */
export type ContextEngine = { client: ContextEngineClient; mcp: ContextEngineMcp };

/** Connects to the engine as the current request may. */
export interface ContextEngineConnector {
  /**
   * @throws CliniaError `UNAUTHENTICATED` when the request carries no workspace token, or one
   * for another workspace than its path.
   */
  connect(): Promise<ContextEngine>;
}

/**
 * Reaches one engine with the studio's own client credentials, or without authentication when
 * `credentials` is `undefined`. Every request shares the same clients and token cache.
 */
export class StaticContextEngineConnector implements ContextEngineConnector {
  private readonly engine: ContextEngine;

  constructor(apiUrl: string, credentials: ClientCredentialsConfig | undefined) {
    const tokenProvider = credentials && createClientCredentialsTokenProvider(credentials);
    this.engine = {
      client: new ContextEngineClient({ baseUrl: apiUrl, auth: tokenProvider }),
      mcp: createContextEngineMcp(apiUrl, tokenProvider),
    };
  }

  async connect(): Promise<ContextEngine> {
    return this.engine;
  }
}

/**
 * Reaches the signed-in user's selected workspace with the token in the request's cookies.
 * - Never refreshes the token: the proxy keeps it fresh before the request reaches the app.
 * - `urlOverride`, when set, is the engine's base URL; the token stays the workspace's.
 * - `tenantHeader`, when set, carries the workspace's id on every REST and MCP request.
 */
export class SessionContextEngineConnector implements ContextEngineConnector {
  constructor(
    private readonly auth: { api: Pick<Auth["api"], "readWorkspaceToken"> },
    private readonly options: { urlOverride?: string; tenantHeader?: string } = {},
    private readonly requestHeaders: () => Promise<Headers> = headers,
  ) {}

  async connect(): Promise<ContextEngine> {
    const requestHeaders = await this.requestHeaders();
    const token = await this.auth.api.readWorkspaceToken({ headers: requestHeaders });
    if (!token || token.expiresAt <= Date.now()) {
      throw new CliniaError("UNAUTHENTICATED", "the request carries no workspace token");
    }
    const linked = requestHeaders.get(LINKED_WORKSPACE_HEADER);
    if (linked !== null && token.workspaceId !== linked) {
      throw new CliniaError(
        "UNAUTHENTICATED",
        "the request's workspace token is for another workspace",
      );
    }
    const { accessToken, workspaceId } = token;
    const { urlOverride, tenantHeader } = this.options;
    const baseUrl = urlOverride ?? token.resource;
    const extraHeaders: Record<string, string> = tenantHeader
      ? { [tenantHeader]: workspaceId }
      : {};
    return {
      client: new ContextEngineClient({
        baseUrl,
        auth: () => accessToken,
        fetch: tenantHeader ? withHeaders(extraHeaders) : undefined,
      }),
      mcp: createContextEngineMcp(baseUrl, async () => accessToken, extraHeaders),
    };
  }
}

/** `fetch`, with `extra` set on every request. */
function withHeaders(extra: Record<string, string>): typeof fetch {
  return (input, init) => {
    const request = new Request(input, init);
    for (const [name, value] of Object.entries(extra)) request.headers.set(name, value);
    return fetch(request);
  };
}
