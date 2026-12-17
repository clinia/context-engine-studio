"use client";

import { useParams } from "next/navigation";

import { decodeSegment } from "@/lib/routes";

/**
 * The organization of the current page, from its `[org]` segment.
 * - Call it only under `app/[org]/`.
 * - Keeps the segment as it is when its encoding is malformed.
 */
export function useOrg(): string {
  const { org } = useParams<{ org: string }>();
  return decodeSegment(org) ?? org;
}

/** {@link useOrg}, or `null` on a page outside an organization, such as `/`. */
export function useOptionalOrg(): string | null {
  const { org } = useParams<{ org?: string }>();
  return org === undefined ? null : (decodeSegment(org) ?? org);
}
