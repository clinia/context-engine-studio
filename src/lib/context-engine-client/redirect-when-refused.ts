import "server-only";

import { redirect } from "next/navigation";

import { getDriver } from "@/core/driver";
import { ENGINE_REFUSED } from "@/lib/context-engine-client/actions/to-result";
import type { Result } from "@/lib/result";
import { selectionHref } from "@/lib/routes";

/**
 * Sends a request the engine refused to the selection page, with `forbidden`, when sign-in is on.
 * - With sign-in off, `/` leads back to the one workspace, so the caller shows the failure instead.
 */
export function redirectWhenRefused(listed: Result<unknown>): void {
  if (listed.ok || listed.error !== ENGINE_REFUSED) return;
  if (getDriver().getConfig().auth.enabled) redirect(selectionHref({ cause: "forbidden" }));
}
