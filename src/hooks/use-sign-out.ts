"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { AUTH_BASE_PATH } from "@/core/auth/constants";

/**
 * Ends the studio session, then sends the browser to `signOutUrl`, the console's sign-out page; a
 * toast says when the studio session cannot be ended.
 * - Posts to the auth route, which the proxy never refuses, so it works however long ago the user
 *   was last confirmed.
 */
export function useSignOut(signOutUrl: string | undefined): {
  signingOut: boolean;
  signOut: () => void;
} {
  const t = useTranslations("navUser");
  const [signingOut, setSigningOut] = React.useState(false);
  const start = React.useCallback(() => {
    if (!signOutUrl) return;
    setSigningOut(true);
    void fetch(`${AUTH_BASE_PATH}/sign-out`, { method: "POST" })
      .then(
        (response) => response.ok,
        () => false,
      )
      .then((signedOut) => {
        if (signedOut) return window.location.assign(signOutUrl);
        setSigningOut(false);
        toast.error(t("signOutFailed"));
      });
  }, [signOutUrl, t]);
  return { signingOut, signOut: start };
}
