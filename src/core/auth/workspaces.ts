import "server-only";

import { LRUCache } from "lru-cache";
import * as oauth from "oauth4webapi";
import * as z from "zod";
import { err, ok, type Result } from "@/lib/result";
import type { Auth } from "./auth";
import { IdentityProvider, oauthErrorStatus } from "./identity-provider";

const WorkspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The workspace's resource identifier at the identity provider. */
  url: z.string(),
  status: z.string(),
  org: z.object({ id: z.string(), name: z.string(), slug: z.string() }),
  /** Whether the studio can be issued a token for this workspace. */
  issuable: z.boolean(),
});

const EMPTY_TTL_MS = 10_000;

/** A workspace the signed-in user can open, as the identity provider lists it. */
export type Workspace = z.infer<typeof WorkspaceSchema>;

const UserInfoSchema = z.object({ workspaces: z.array(WorkspaceSchema) });

/** Why the workspace list could not be read. */
export type WorkspaceListError =
  "unauthenticated" | "workspaces_rate_limited" | "workspaces_unavailable";

/** The workspaces the signed-in user can open. */
export interface WorkspaceDirectory {
  /**
   * Sorted by organization name, then workspace name; never a partial list.
   * - Fails with `unauthenticated` when `headers` carry no session or no login token.
   * - Call it from a server action or route handler: an expired login token is refreshed, and
   *   the refreshed token is written back to the cookie.
   */
  list(headers: Headers): Promise<Result<Workspace[], WorkspaceListError>>;
}

/** {@link WorkspaceDirectory} reading the identity provider's UserInfo `workspaces` claim. */
export class UserInfoWorkspaceDirectory implements WorkspaceDirectory {
  private readonly idp: IdentityProvider;
  private readonly client: oauth.Client;

  /** `cache` holds each user's list, by subject, for a minute; an empty one for 10 seconds. */
  constructor(
    private readonly auth: Pick<Auth, "api">,
    { issuer, clientId }: { issuer: string; clientId: string },
    private readonly cache = new LRUCache<string, Workspace[]>({ max: 1000, ttl: 60_000 }),
  ) {
    this.idp = new IdentityProvider(issuer);
    this.client = { client_id: clientId };
  }

  async list(headers: Headers): Promise<Result<Workspace[], WorkspaceListError>> {
    const session = await this.auth.api.getSession({ headers });
    if (!session) return err("unauthenticated");
    const { subject } = session.user;
    const cached = this.cache.get(subject);
    if (cached) return ok(cached);

    const accessToken = await this.auth.api
      .getAccessToken({ body: { useAccountCookie: true }, headers })
      .then((tokens) => tokens.accessToken)
      .catch(() => undefined);
    if (!accessToken) return err("unauthenticated");

    try {
      const server = await this.idp.discover();
      const response = await oauth.userInfoRequest(
        server,
        this.client,
        accessToken,
        this.idp.options,
      );
      const claims = await oauth.processUserInfoResponse(server, this.client, subject, response);
      const parsed = UserInfoSchema.safeParse(claims);
      if (!parsed.success) return err("workspaces_unavailable");
      const workspaces = parsed.data.workspaces.toSorted(
        (a, b) => a.org.name.localeCompare(b.org.name) || a.name.localeCompare(b.name),
      );
      // Briefly when empty, so a workspace just created in the console shows soon.
      this.cache.set(
        subject,
        workspaces,
        workspaces.length > 0 ? undefined : { ttl: EMPTY_TTL_MS },
      );
      return ok(workspaces);
    } catch (error) {
      return err(listError(error));
    }
  }
}

function listError(error: unknown): WorkspaceListError {
  const status = oauthErrorStatus(error);
  if (status === 401) return "unauthenticated";
  if (status === 429) return "workspaces_rate_limited";
  return "workspaces_unavailable";
}

/** `selectedId` when it names an issuable workspace, else the first issuable one. */
export function activeWorkspace(
  workspaces: Workspace[],
  selectedId: string | undefined,
): Workspace | undefined {
  const issuable = workspaces.filter((workspace) => workspace.issuable);
  return issuable.find((workspace) => workspace.id === selectedId) ?? issuable[0];
}
