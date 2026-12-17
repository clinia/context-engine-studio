"use server";

import { headers } from "next/headers";
import { consoleUrl } from "@/core/auth";
import { defineAction } from "@/core/request-scope";

export interface Account {
  name: string;
  email: string;
  image: string | null;
  /** The console's account pages. */
  profileUrl: string;
  securityUrl: string;
  /**
   * The console's sign-out page, which ends the console session; otherwise the next sign-in
   * would pass through the console silently.
   */
  signOutUrl: string;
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
    signOutUrl: consoleUrl(config.oauth.issuer, "signOut"),
  };
});
