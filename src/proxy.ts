import { createAuth, type Auth } from "@/core/auth/auth";
import { handleProxyRequest } from "@/core/auth/proxy-handler";
import { UserInfoWorkspaceDirectory } from "@/core/auth/workspaces";
import { configFromEnv, env } from "@/core/config";
import { getProxyTelemetry } from "@/core/observability/proxy-telemetry";
import { NextResponse, type NextRequest } from "next/server";

// Reads the config instead of calling getDriver(): the proxy is bundled apart from the app, so
// it could build a second driver, which opens the database again. Auth keeps its state in cookies.
const { auth: authConfig } = configFromEnv(env);
let signIn: { auth: Auth; directory: UserInfoWorkspaceDirectory } | undefined;

/**
 * Sign-in gate, login and workspace token refresh, and workspace links; passes everything through
 * without sign-in.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  if (!authConfig.enabled) return NextResponse.next();
  const { metrics, logger } = getProxyTelemetry();
  // On the first request, so auth logs through the logger `register()` handed over.
  if (!signIn) {
    const auth = createAuth(authConfig, logger);
    signIn = { auth, directory: new UserInfoWorkspaceDirectory(auth, authConfig.oauth) };
  }
  return handleProxyRequest(signIn.auth, signIn.directory, request, { sli: metrics.sli, logger });
}

export const config = {
  // Everything but the auth routes (sign-in included), the health probes, Next's internals and
  // static assets. Browsers fetch the web manifest and its icons without cookies.
  matcher: [
    "/((?!auth/|healthz|livez|_next/|favicon|site\\.webmanifest|icon\\.svg|apple-icon\\.png|.*\\.svg$|fonts/).*)",
  ],
};
