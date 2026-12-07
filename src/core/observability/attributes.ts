/** Attribute keys shared by spans, log records and metric labels. Never inline one. */
export const TelemetryAttributes = {
  TENANT_ID: "tenant.id",
  /** Which stream a log record belongs to, for a collector to route it on. */
  AUDIENCE: "audience",
  COMPONENT: "component",
  CHAT_ID: "chat.id",
  COOKIE_SIZE: "cookie.size",
  COOKIE_MAX_SIZE: "cookie.max_size",
  ERROR_MESSAGE: "error.message",
  ERROR_TYPE: "error.type",
  EXCEPTION_MESSAGE: "exception.message",
  HTTP_REQUEST_METHOD: "http.request.method",
  HTTP_RESPONSE_STATUS_CODE: "http.response.status_code",
  /** The `error` code of an OAuth error response (RFC 6749 §5.2), such as `invalid_target`. */
  OAUTH_ERROR: "oauth.error",
  /** The `error_description` of an OAuth error response. */
  OAUTH_ERROR_DESCRIPTION: "oauth.error_description",
  /** The organization owning the workspace a token is minted for. */
  ORGANIZATION_ID: "studio.organization.id",
  /** The workspace of the token a switch replaces. */
  PREVIOUS_TENANT_ID: "studio.workspace.previous.id",
  /** The organization owning the workspace of the token a switch replaces. */
  PREVIOUS_ORGANIZATION_ID: "studio.organization.previous.id",
  /** A workspace's resource identifier at the identity provider, also the engine's base URL. */
  WORKSPACE_RESOURCE: "studio.workspace.resource",
  /** Why a workspace token is minted; see `WorkspaceTokenMint`. */
  WORKSPACE_TOKEN_MINT: "studio.workspace_token.mint",
  URL_PATH: "url.path",
} as const;

export const LogAudience = {
  APPLICATION: "application",
} as const;
