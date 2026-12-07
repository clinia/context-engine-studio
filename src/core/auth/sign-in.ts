import "server-only";

import type { SliMetricsRecorder } from "@/core/observability/metrics";
import { isAPIError } from "better-auth/api";
import type { Auth } from "./auth";
import { PROVIDER_ID, SIGN_IN_ERROR_PATH } from "./constants";

/**
 * `value` when it is a path on this origin other than the sign-in error page, `/` otherwise.
 * - Rejects ASCII control characters: URL parsing drops tab, CR and LF, so `/\t/host` reads as
 *   `//host`.
 */
export function safeReturnTo(value: string | null): string {
  if (!value?.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "/";
  if (Array.from(value).some((char) => char < " " || char === "\u007f")) return "/";
  const pathname = new URL(value, "http://localhost").pathname
    .replace(/\/{2,}/g, "/")
    .replace(/\/+$/, "");
  if (pathname === SIGN_IN_ERROR_PATH) return "/";
  return value;
}

/**
 * Redirects the browser to the identity provider's authorize endpoint, with the cookies that
 * tie the callback to this browser (state, PKCE verifier).
 * - Redirects to the sign-in error page when the provider is unavailable, such as when
 *   discovery failed.
 */
export async function startSignIn(
  auth: Pick<Auth, "api">,
  returnTo: string,
  sli: SliMetricsRecorder,
): Promise<Response> {
  try {
    // better-auth answers this POST-only endpoint with a JSON body; its headers already carry
    // the authorize URL in `Location` and the cookies.
    const { headers } = await auth.api.signInSocial({
      body: { provider: PROVIDER_ID, callbackURL: returnTo, errorCallbackURL: SIGN_IN_ERROR_PATH },
      returnHeaders: true,
    });
    sli.recordSignInStart({ start: "redirected" });
    return new Response(null, { status: 302, headers });
  } catch (error) {
    if (!isAPIError(error)) throw error;
    sli.recordSignInStart({ start: "provider_unavailable" });
    return new Response(null, {
      status: 302,
      headers: { Location: `${SIGN_IN_ERROR_PATH}?error=provider_unavailable` },
    });
  }
}
