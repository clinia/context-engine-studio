import "server-only";

import type { Auth } from "@/core/auth";
import { SIGN_IN_PATH } from "@/core/auth/constants";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { LOCAL_REQUEST_SCOPE, type RequestScope, type RequestScopeResolver } from "./request-scope";

/**
 * Resolves the user from the request's session cookies, as the identity provider's subject.
 * - Redirects to sign-in when the request has no valid session.
 * - Every user acts in {@link LOCAL_REQUEST_SCOPE}'s tenant.
 */
export class SessionRequestScopeResolver implements RequestScopeResolver {
  constructor(
    private readonly auth: Pick<Auth, "api">,
    private readonly requestHeaders: () => Promise<Headers> = headers,
  ) {}

  async resolve(): Promise<RequestScope> {
    const session = await this.auth.api.getSession({ headers: await this.requestHeaders() });
    if (!session) redirect(SIGN_IN_PATH);
    // TODO(CCE-1498): act in the tenant of the workspace the user selected.
    return { tenant: LOCAL_REQUEST_SCOPE.tenant, user: { id: session.user.subject } };
  }
}
