"use server";

import { cookies, headers } from "next/headers";
import { consoleUrl, WORKSPACE_COOKIE } from "@/core/auth";
import { TelemetryAttributes } from "@/core/observability/attributes";
import { defineAction } from "@/core/request-scope";
import { err, errorMessage, ok, type Result } from "@/lib/result";

export interface Account {
  name: string;
  email: string;
  image: string | null;
  /** The console's account pages. */
  profileUrl: string;
  securityUrl: string;
}

/** The signed-in user; `null` when sign-in is disabled. */
export const getAccount = defineAction(async (driver): Promise<Account | null> => {
  const auth = driver.getAuth();
  const { auth: config } = driver.getConfig();
  if (!auth || !config.enabled) return null;
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;
  return {
    name: session.user.name,
    email: session.user.email,
    image: session.user.image ?? null,
    profileUrl: consoleUrl(config.oauth.issuer, "account"),
    securityUrl: consoleUrl(config.oauth.issuer, "security"),
  };
});

/**
 * Ends the studio session and forgets the selected workspace, then returns the console's sign-out
 * page, which ends the console session; otherwise the next sign-in would pass through the console
 * silently.
 * - Fails with `sign_out_failed`, and keeps the console session, when the studio session cannot be
 *   ended.
 */
export const signOut = defineAction(async (driver): Promise<Result<string, "sign_out_failed">> => {
  const auth = driver.getAuth();
  const { auth: config } = driver.getConfig();
  if (!auth || !config.enabled) return ok("/");
  try {
    await auth.api.signOut({ headers: await headers() });
  } catch (error) {
    driver
      .getLogger()
      .child({ [TelemetryAttributes.COMPONENT]: "account" })
      .error("studio sign-out failed", {
        [TelemetryAttributes.EXCEPTION_MESSAGE]: errorMessage(error),
      });
    return err("sign_out_failed");
  }
  (await cookies()).delete(WORKSPACE_COOKIE);
  return ok(consoleUrl(config.oauth.issuer, "signOut"));
});
