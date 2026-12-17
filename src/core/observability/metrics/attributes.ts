import { TelemetryAttributes } from "../attributes";

/** Metric label keys. Never inline a label key at the instrument. */
export const MetricAttributes = {
  TENANT_ID: TelemetryAttributes.TENANT_ID,
  SLI_OUTCOME: "sli.outcome",
  /** Why a sign-in, refresh, switch or turn failed, from a fixed list per instrument. */
  ERROR_TYPE: TelemetryAttributes.ERROR_TYPE,
  SIGN_IN_START: "studio.sign_in.start",
  WORKSPACE_TOKEN_MINT: TelemetryAttributes.WORKSPACE_TOKEN_MINT,
  IDENTITY_CHECK: "studio.identity_check",
  CHAT_END: "studio.chat.end",
  CHAT_TOOLS: "studio.chat.tools",
} as const;

/**
 * Whether the studio did its job. `served` covers a correct rejection, such as an unknown
 * workspace or a malformed request.
 */
export const SliOutcome = {
  SERVED: "served",
  FAILED: "failed",
} as const;

export type SliOutcome = (typeof SliOutcome)[keyof typeof SliOutcome];

export type SignInStart = "redirected" | "provider_unavailable";

/** The `error` values a failed callback is labelled with; any other value is `other`. */
const SIGN_IN_ERROR_TYPES = [
  // From the identity provider (RFC 6749 and OpenID Connect).
  "access_denied",
  "invalid_request",
  "invalid_scope",
  "unauthorized_client",
  "server_error",
  "temporarily_unavailable",
  "login_required",
  "consent_required",
  "interaction_required",
  // From the callback's own checks.
  "invalid_callback_request",
  "state_not_found",
  "state_mismatch",
  "state_invalid",
  "internal_server_error",
  "no_code",
  "oauth_provider_not_found",
  "issuer_mismatch",
  "nonce_binding_missing",
  "invalid_code",
  "unable_to_get_user_info",
  "no_callback_url",
  "email_not_found",
  "email_not_verified",
  "signup_disabled",
  "unable_to_create_user",
  "unable_to_create_session",
  "unable_to_update_account",
  "account_not_linked",
  "account_ownership_conflict",
  "user_not_found",
  "unable_to_link_account",
  "email_does_not_match",
  "account_already_linked_to_different_user",
  "account_hook_binding_conflict",
  "user_hook_selection_conflict",
  "session_hook_user_conflict",
] as const;

export type SignInErrorType = (typeof SIGN_IN_ERROR_TYPES)[number] | "other";

export function signInErrorType(error: string | null): SignInErrorType {
  return SIGN_IN_ERROR_TYPES.find((known) => known === error) ?? "other";
}

/** Why a token refresh failed. `refused`: the identity provider refused it, and did not say why. */
export type TokenRefreshErrorType = "refused";

/**
 * Why a workspace token is minted.
 * - `initial`: the request carried no workspace token.
 * - `refresh`: the token is expiring, and is refreshed for its own workspace.
 * - `switch`: the token is for another workspace of the same organization.
 * - `switch_organization`: the token is for a workspace of another organization.
 * - `authorize`: a workspace grant for all the user's workspaces is exchanged for; carries no
 *   workspace.
 */
export type WorkspaceTokenMint =
  "initial" | "refresh" | "switch" | "switch_organization" | "authorize";

/** The OAuth `error` codes a refused mint is labelled with; any other refusal is `other`. */
const WORKSPACE_TOKEN_MINT_ERROR_TYPES = [
  "invalid_grant",
  "invalid_target",
  "invalid_client",
  "unauthorized_client",
  "invalid_scope",
  "invalid_request",
  "access_denied",
  "server_error",
  "temporarily_unavailable",
  "login_required",
  "consent_required",
  "interaction_required",
] as const;

/**
 * Why a workspace token mint failed: the identity provider's OAuth `error` code, `unreachable`
 * when no answer came, `other` for any other code or status.
 */
export type WorkspaceTokenMintErrorType =
  (typeof WORKSPACE_TOKEN_MINT_ERROR_TYPES)[number] | "unreachable" | "other";

export function workspaceTokenMintErrorType(
  oauthError: string | undefined,
): Exclude<WorkspaceTokenMintErrorType, "unreachable"> {
  return WORKSPACE_TOKEN_MINT_ERROR_TYPES.find((known) => known === oauthError) ?? "other";
}

/**
 * What a check of the user at the identity provider found.
 * - `confirmed`: the identity provider still has the user.
 * - `signed_out`: its session ended, so the studio session ended too.
 * - `user_changed`: it has another user; the studio session ended, and that user signs in.
 * - `unavailable`: the check could not run; the user stays on and is checked again within a minute.
 * - `unconfirmed`: checks failed for too long, or its answer was invalid; the studio session ended.
 */
export type IdentityCheckResult =
  "confirmed" | "signed_out" | "user_changed" | "unavailable" | "unconfirmed";

/**
 * How a chat turn ended.
 * - `completed`: the model finished.
 * - `aborted`: the browser went away.
 * - `rejected`: answered before the model ran, such as a malformed request.
 * - `errored`: the model or a tool failed.
 */
export type ChatEnd = "completed" | "aborted" | "rejected" | "errored";

export type ChatTools = "available" | "unavailable";
