"use client";

import { useParams } from "next/navigation";
import * as React from "react";

import { decodeSegment, type Scope } from "@/lib/routes";

/**
 * The scope of the current page, from its `[org]` and `[workspace]` segments; the same object
 * until either segment changes.
 * - Call it only under `app/[org]/[workspace]/`.
 * - Keeps a segment as it is when its encoding is malformed.
 */
export function useScope(): Scope {
  const { org, workspace } = useParams<{ org: string; workspace: string }>();
  return React.useMemo(
    () => ({ org: decodeSegment(org) ?? org, workspace: decodeSegment(workspace) ?? workspace }),
    [org, workspace],
  );
}
