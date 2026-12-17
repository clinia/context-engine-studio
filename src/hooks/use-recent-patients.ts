"use client";

import * as React from "react";

import { parseRecentPatients, storedRecentPatients } from "@/lib/recent-patients";
import type { Scope } from "@/lib/routes";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

/**
 * Registry keys of the patients last opened in the workspace in this browser.
 * - `null` until the browser storage is read, on the server and during hydration.
 */
export function useRecentPatients(scope: Scope): string[] | null {
  const stored = React.useSyncExternalStore(
    subscribe,
    () => storedRecentPatients(scope),
    () => undefined,
  );
  return React.useMemo(() => (stored === undefined ? null : parseRecentPatients(stored)), [stored]);
}
