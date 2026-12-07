import "server-only";

import * as oauth from "oauth4webapi";

/** Per request to the identity provider; a timeout rejects the call. */
const IDP_REQUEST_TIMEOUT_MS = 5_000;

/** The Clinia identity provider's metadata and request options, for `oauth4webapi` calls. */
export class IdentityProvider {
  readonly options: { [oauth.allowInsecureRequests]: boolean; signal: () => AbortSignal };
  private readonly issuer: URL;
  private server: Promise<oauth.AuthorizationServer> | undefined;

  constructor(issuer: string) {
    this.issuer = new URL(issuer);
    this.options = {
      [oauth.allowInsecureRequests]: this.issuer.protocol === "http:",
      signal: () => AbortSignal.timeout(IDP_REQUEST_TIMEOUT_MS),
    };
  }

  /** Discovery runs on first use; a failed one is retried on the next call. */
  discover(): Promise<oauth.AuthorizationServer> {
    this.server ??= oauth
      .discoveryRequest(this.issuer, this.options)
      .then((response) => oauth.processDiscoveryResponse(this.issuer, response))
      .catch((error: unknown) => {
        this.server = undefined;
        throw error;
      });
    return this.server;
  }
}

/** The HTTP status of a failed `oauth4webapi` call, when the server answered. */
export function oauthErrorStatus(error: unknown): number | undefined {
  if (error instanceof oauth.WWWAuthenticateChallengeError) return error.status;
  if (error instanceof oauth.ResponseBodyError) return error.status;
  if (error instanceof oauth.OperationProcessingError && error.cause instanceof Response) {
    return error.cause.status;
  }
  return undefined;
}
