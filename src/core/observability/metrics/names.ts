// `clinia.studio` prefixes every name.

export const SLI_METER_NAME = "clinia.studio.sli" as const;

/** One answer to a sign-in start, labelled by whether it reached the identity provider. */
export const SIGN_IN_STARTS_NAME = "clinia.studio.auth.sign_in.starts" as const;

/**
 * One identity provider callback answered. Served when it signs the user in; failed, with the
 * reason, when it lands on the sign-in error page.
 */
export const SIGN_IN_COMPLETIONS_NAME = "clinia.studio.auth.sign_in.completions" as const;

/**
 * One refresh of an expired login token, counted once however many requests share it. A token
 * still valid counts nothing.
 */
export const TOKEN_REFRESHES_NAME = "clinia.studio.auth.token.refreshes" as const;

/**
 * One workspace token minted or refused by the identity provider, labelled by why it was minted.
 * A token kept fresh counts nothing.
 */
export const WORKSPACE_TOKEN_MINTS_NAME = "clinia.studio.auth.workspace_token.mints" as const;

/**
 * One check of the user at the identity provider, labelled by what it found. Failed when it could
 * not run.
 */
export const IDENTITY_CHECKS_NAME = "clinia.studio.auth.identity.checks" as const;

/**
 * One chat request, from the handler's entry to the end of its stream, or to its early answer.
 * - `tenant.id` is the request scope's tenant.
 */
export const CHAT_TURN_DURATION_NAME = "clinia.studio.chat.turn.duration" as const;

/** One chat request, from the handler's entry to the first text streamed. Absent when no text came. */
export const CHAT_TIME_TO_FIRST_TOKEN_NAME = "clinia.studio.chat.time_to_first_token" as const;

/** Seconds, the unit semconv measures durations in. */
export const DURATION_UNIT = "s" as const;

/**
 * Semconv's `http.server.request.duration` boundaries extended to the chat route's 120 s
 * `maxDuration`.
 */
export const CHAT_TURN_DURATION_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10, 15, 30, 60, 120,
] as const;

/** Semconv's `http.server.request.duration` boundaries extended to 30 s. */
export const CHAT_TIME_TO_FIRST_TOKEN_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10, 15, 30,
] as const;
