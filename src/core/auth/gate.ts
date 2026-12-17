import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";
import { pagePath } from "@/core/scope-resolution/scope-redirect";
import { COOKIE_PREFIX, SIGN_IN_PATH } from "./constants";

/**
 * The redirect to sign-in for a request without a session cookie; `undefined` with one. Checks the
 * cookie is present only; the session is validated where the request is handled.
 */
export function gate(request: NextRequest): NextResponse | undefined {
  if (getSessionCookie(request, { cookiePrefix: COOKIE_PREFIX })) return undefined;
  return redirectToSignIn(request);
}

/** Redirects to sign-in, with a `returnTo` of the requested path. */
export function redirectToSignIn(request: NextRequest): NextResponse {
  const signIn = new URL(SIGN_IN_PATH, request.url);
  signIn.searchParams.set("returnTo", pagePath(request));
  return NextResponse.redirect(signIn);
}
