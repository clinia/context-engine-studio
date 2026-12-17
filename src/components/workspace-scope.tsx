"use client";

import * as React from "react";

import { useWorkspaceKey, useWorkspaceSwitching } from "@/components/workspace-provider";
import { ContentSkeleton } from "@/components/workspace-skeletons";

/** Remounts its children when the active workspace changes, so no client state outlives it. */
export function WorkspaceScope({ children }: { children: React.ReactNode }) {
  return <React.Fragment key={useWorkspaceKey()}>{children}</React.Fragment>;
}

/**
 * The page content, hidden behind a skeleton while a workspace switch is in flight.
 * - Hidden content keeps its state and stops its effects, so a failed switch shows it unchanged.
 */
export function WorkspaceContent({ children }: { children: React.ReactNode }) {
  const switching = useWorkspaceSwitching();
  return (
    <>
      <React.Activity mode={switching ? "hidden" : "visible"}>{children}</React.Activity>
      {switching && <ContentSkeleton />}
    </>
  );
}
