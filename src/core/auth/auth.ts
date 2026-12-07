import "server-only";
import type { LoggerAdapter } from "@clinia/observability/server";

import type { AuthConfig } from "@/core/config";
import { TelemetryAttributes } from "@/core/observability/attributes";
import { withTrailingSlash, withoutTrailingSlash } from "@/lib/url";
import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import {
  AUTH_BASE_PATH,
  COOKIE_PREFIX,
  OIDC_DISCOVERY_PATH,
  PROVIDER_ID,
  SCOPES,
  SIGN_IN_ERROR_PATH,
} from "./constants";
import { workspaceTokens } from "./workspace-token";

export type SignInConfig = Extract<AuthConfig, { enabled: true }>;

/**
 * Creates the better-auth instance that signs users in at the Clinia identity provider.
 * - No database: the session, the OAuth account, refresh token included, and the
 *   workspace grant and token live in encrypted cookies.
 * - Discovery runs on first use; a failed fetch is retried on the next sign-in.
 * - A failed callback, such as an expired authorization code, lands on the sign-in error page.
 * - Changing the cookie secret signs every user out.
 */
export function createAuth(config: SignInConfig, logger: LoggerAdapter) {
  const { baseUrl, cookieSecret, oauth } = config;
  const secure = new URL(baseUrl).protocol === "https:";
  // The client's only registered redirect URI; workspace authorizations share it.
  const callbackUrl = `${withoutTrailingSlash(baseUrl)}${AUTH_BASE_PATH}/callback/${PROVIDER_ID}`;
  return betterAuth({
    baseURL: baseUrl,
    basePath: AUTH_BASE_PATH,
    // `secret` also stops better-auth from decrypting with a BETTER_AUTH_SECRET or AUTH_SECRET
    // found in the environment.
    secret: cookieSecret,
    trustedOrigins: [new URL(baseUrl).origin],
    onAPIError: { errorURL: SIGN_IN_ERROR_PATH },
    user: {
      additionalFields: {
        // The identity provider's `sub`. Only fields marked `input` are read from the provider
        // profile; the endpoints that would let a browser set it answer 404 (route-handler.ts).
        subject: { type: "string", required: true, input: true },
      },
    },
    advanced: {
      cookiePrefix: COOKIE_PREFIX,
      useSecureCookies: secure,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure },
    },
    plugins: [
      genericOAuth({
        config: [
          {
            providerId: PROVIDER_ID,
            discoveryUrl: new URL(OIDC_DISCOVERY_PATH, withTrailingSlash(oauth.issuer)).href,
            clientId: oauth.clientId,
            clientSecret: oauth.clientSecret,
            authentication: "post",
            scopes: [...SCOPES],
            pkce: true,
            redirectURI: callbackUrl,
            mapProfileToUser: (profile) => ({ subject: String(profile.sub) }),
          },
        ],
      }),
      workspaceTokens(
        oauth,
        callbackUrl,
        logger.child({ [TelemetryAttributes.COMPONENT]: "workspace-token" }),
      ),
      // Writes the cookies `auth.api` calls set from server components and actions; must be last.
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
