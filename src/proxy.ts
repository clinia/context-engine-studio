import { createAuth, type Auth } from "@/core/auth/auth";
import { handleProxyRequest } from "@/core/auth/proxy-handler";
import { UserInfoWorkspaceDirectory } from "@/core/auth/workspaces";
import { configFromEnv, env } from "@/core/config";
import { getProxyTelemetry } from "@/core/observability/proxy-telemetry";
import { createScopeResolver } from "@/core/scope-resolution/scope-resolver";
import { redirectToResolvedScope } from "@/core/scope-resolution/scope-redirect";
import type { Scope } from "@/lib/routes";
import { securityHeaderOptions } from "@/lib/security-headers";
import { createClientCredentialsTokenProvider } from "@clinia/context-engine-js";
import { nosecone } from "@nosecone/next";
import { NextRequest, NextResponse } from "next/server";

// Reads the config instead of calling getDriver(): the proxy is bundled apart from the app, so
// it could build a second driver, which opens the database again. Auth keeps its state in cookies.
const { auth: authConfig } = configFromEnv(env);
let resolveScope: (() => Promise<Scope>) | undefined;
let signIn: { auth: Auth; directory: UserInfoWorkspaceDirectory } | undefined;
const securityOptions = securityHeaderOptions({
  faroUrl: env.FARO_URL,
  ...("STUDIO_AUTH_ISSUER" in env && {
    issuerUrl: env.STUDIO_AUTH_ISSUER,
    avatarOrigins: env.STUDIO_AUTH_AVATAR_ORIGINS,
  }),
});

/**
 * Sign-in gate, login and workspace token refresh, and workspace links; without sign-in, sends
 * every page to the engine's scope. Every response carries the security headers, with a fresh
 * CSP nonce.
 * - The auth routes, sign-in included, only get the headers.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const security = nosecone(securityOptions);
  // Next reads the nonce for its own scripts from the request's CSP, and so does `nonce()`.
  const headers = new Headers(request.headers);
  headers.set("content-security-policy", security.get("content-security-policy") ?? "");
  const response = request.nextUrl.pathname.startsWith("/auth/")
    ? NextResponse.next({ request: { headers } })
    : await route(new NextRequest(request, { headers }));
  security.forEach((value, name) => response.headers.set(name, value));
  return response;
}

async function route(request: NextRequest): Promise<NextResponse> {
  if (!authConfig.enabled) {
    // A token provider of its own, with its own cache: the app's driver is out of reach.
    resolveScope ??= createScopeResolver({
      apiUrl: authConfig.engine.apiUrl,
      orgSlug: authConfig.engine.orgSlug,
      token:
        authConfig.engine.credentials &&
        createClientCredentialsTokenProvider(authConfig.engine.credentials),
    });
    return (
      (await redirectToResolvedScope(request, resolveScope)) ??
      NextResponse.next({ request: { headers: request.headers } })
    );
  }
  const { metrics, logger } = getProxyTelemetry();
  // On the first request, so auth logs through the logger `register()` handed over.
  if (!signIn) {
    const auth = createAuth(authConfig, logger);
    signIn = { auth, directory: new UserInfoWorkspaceDirectory(auth, authConfig.oauth) };
  }
  return handleProxyRequest(signIn.auth, signIn.directory, request, { sli: metrics.sli, logger });
}

export const config = {
  // Everything but the health probes, Next's internals and static assets. Browsers fetch the web
  // manifest and its icons without cookies.
  matcher: [
    "/((?!\\.well-known/|healthz(?:/|$)|livez(?:/|$)|_next/|favicon(?:\\.ico|/)|site\\.webmanifest|icon\\.svg|apple-icon\\.png|.*\\.svg$|fonts/).*)",
  ],
};
