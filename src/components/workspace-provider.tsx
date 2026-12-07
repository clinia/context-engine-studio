"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { ArrowOutwardIcon } from "@/components/ui/icons/arrow-outward";
import { StacksIcon } from "@/components/ui/icons/stacks";
import type { Workspace, WorkspaceListError } from "@/core/auth";
import { AUTH_BASE_PATH, SIGN_IN_PATH, WORKSPACE_PARAM } from "@/core/auth/constants";
import { attempt } from "@/lib/result";
import {
  listWorkspaces,
  selectWorkspace,
  type WorkspaceList,
  type WorkspaceListResult,
} from "@/lib/workspaces/actions";
import {
  installRenderedWorkspaceFetch,
  setRenderedWorkspace,
  WORKSPACE_CHANGED_EVENT,
} from "@/lib/workspaces/rendered-workspace-fetch";

/**
 * - `disabled`: outside a {@link WorkspaceProvider}, on the `/auth` pages, or with sign-in disabled.
 * - `loading`: while a retry reads the list again.
 * - `failed`: the list could not be read; `retry` reads it again.
 */
export type WorkspacesState =
  | { status: "disabled" }
  | { status: "loading" }
  | { status: "failed"; retry: () => void }
  | {
      status: "ready";
      workspaces: Workspace[];
      active: Workspace | null;
      select: (workspaceId: string) => void;
      consoleUrl: string;
    };

const WorkspaceContext = React.createContext<WorkspacesState>({ status: "disabled" });

export function useWorkspaces(): WorkspacesState {
  return React.useContext(WorkspaceContext);
}

type Loaded =
  | { status: "loading" }
  | { status: "disabled" }
  | { status: "failed"; error: WorkspaceListError }
  | { status: "ready"; list: WorkspaceList };

/** Within this window after a sign-in redirect, another `unauthenticated` fails instead of looping. */
const REAUTH_WINDOW_MS = 60_000;
const REAUTH_STORAGE_ITEM = "studio.workspace-gate.reauth";

/**
 * Provides the workspace list read for this request to {@link useWorkspaces}, or shows a page
 * pointing to the console when there are none.
 * - When the list could not be read, renders `children`, shows a toast with a retry, or sends the
 *   browser to sign-in when the session can no longer read it.
 * - After a `?workspace=` link, remembers the linked workspace, or says it cannot be opened, then
 *   removes the param from the URL so a later switch holds on reload.
 * - Tags server action and route handler calls with the workspace this page was rendered for, and
 *   offers a reload when one is rejected because another tab switched workspace.
 * - Follows `initial` when the server renders again, such as after `router.refresh()`.
 * - Leaves the `/auth` pages alone.
 */
export function WorkspaceProvider({
  initial,
  children,
}: {
  initial: WorkspaceListResult;
  children: React.ReactNode;
}) {
  const t = useTranslations("workspaceSwitcher");
  const pathname = usePathname();
  const router = useRouter();
  const onAuthPage = pathname === AUTH_BASE_PATH || pathname.startsWith(`${AUTH_BASE_PATH}/`);
  const [loaded, setLoaded] = React.useState<Loaded>(() => fromResult(initial));
  const [rendered, setRendered] = React.useState(initial);
  if (rendered !== initial) {
    setRendered(initial);
    setLoaded(fromResult(initial));
  }
  const renderedId = initial.ok ? (initial.data?.activeId ?? null) : null;

  React.useEffect(() => {
    installRenderedWorkspaceFetch();
    setRenderedWorkspace(renderedId);
  }, [renderedId]);

  React.useEffect(() => {
    const onChanged = () =>
      toast.error(t("changedElsewhere"), {
        id: WORKSPACE_CHANGED_EVENT,
        duration: Infinity,
        action: { label: t("reload"), onClick: () => window.location.reload() },
      });
    window.addEventListener(WORKSPACE_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(WORKSPACE_CHANGED_EVENT, onChanged);
  }, [t]);
  const [linked] = React.useState(() => (initial.ok ? (initial.data?.linked ?? null) : null));

  const retry = React.useCallback(() => {
    setLoaded({ status: "loading" });
    void attempt(listWorkspaces(), () => "workspaces_unavailable" as const).then((result) =>
      setLoaded(fromResult(result)),
    );
  }, []);

  React.useEffect(() => {
    if (onAuthPage || loaded.status !== "failed") return;
    if (loaded.error === "unauthenticated" && startReauth()) return;
    toast.error(t(loaded.error === "workspaces_rate_limited" ? "listRateLimited" : "listFailed"), {
      action: { label: t("retry"), onClick: retry },
    });
  }, [onAuthPage, loaded, retry, t]);

  React.useEffect(() => {
    if (!linked) return;
    const url = new URL(window.location.href);
    url.searchParams.delete(WORKSPACE_PARAM);
    window.history.replaceState(null, "", url);
    if (!linked.available) {
      toast.error(t("linkUnavailable"));
      return;
    }
    void attempt(selectWorkspace(linked.id)).then((result) => {
      if (!result.ok) toast.error(t("selectFailed"));
    });
  }, [linked, t]);

  const activeId = loaded.status === "ready" ? loaded.list.activeId : null;
  const select = React.useCallback(
    (workspaceId: string) => {
      const previous = activeId;
      setActiveId(setLoaded, workspaceId);
      void attempt(selectWorkspace(workspaceId)).then((result) => {
        if (result.ok) {
          // A patient belongs to one workspace; other pages render again against the new one.
          if (pathname.startsWith("/patients/")) router.push("/");
          else router.refresh();
          return;
        }
        setActiveId(setLoaded, previous);
        toast.error(t("selectFailed"));
      });
    },
    [activeId, pathname, router, t],
  );

  const value = React.useMemo<WorkspacesState>(() => {
    if (onAuthPage) return { status: "disabled" };
    switch (loaded.status) {
      case "ready":
        return {
          status: "ready",
          workspaces: loaded.list.workspaces,
          active:
            loaded.list.workspaces.find((workspace) => workspace.id === loaded.list.activeId) ??
            null,
          select,
          consoleUrl: loaded.list.consoleUrl,
        };
      case "failed":
        return { status: "failed", retry };
      default:
        return loaded;
    }
  }, [onAuthPage, loaded, select, retry]);

  if (onAuthPage) return children;
  if (loaded.status === "ready" && loaded.list.workspaces.length === 0) {
    return <NoWorkspaces consoleUrl={loaded.list.consoleUrl} />;
  }
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

function fromResult(result: WorkspaceListResult): Loaded {
  if (!result.ok) return { status: "failed", error: result.error };
  return result.data ? { status: "ready", list: result.data } : { status: "disabled" };
}

/** Redirects to sign-in, back to this page; `false` when one already ran within the window. */
function startReauth(): boolean {
  try {
    const last = Number(sessionStorage.getItem(REAUTH_STORAGE_ITEM));
    if (Date.now() - last < REAUTH_WINDOW_MS) return false;
    sessionStorage.setItem(REAUTH_STORAGE_ITEM, String(Date.now()));
  } catch {
    // Without storage there is no loop guard; redirect anyway.
  }
  const returnTo = `${window.location.pathname}${window.location.search}`;
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a route handler that redirects to the identity provider
  window.location.assign(`${SIGN_IN_PATH}?returnTo=${encodeURIComponent(returnTo)}`);
  return true;
}

function setActiveId(
  setLoaded: React.Dispatch<React.SetStateAction<Loaded>>,
  activeId: string | null,
) {
  setLoaded((current) =>
    current.status === "ready" ? { ...current, list: { ...current.list, activeId } } : current,
  );
}

function NoWorkspaces({ consoleUrl }: { consoleUrl: string }) {
  const t = useTranslations("workspaceGate");
  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <Empty className="max-w-md">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <StacksIcon />
          </EmptyMedia>
          <EmptyTitle>{t("title")}</EmptyTitle>
          <EmptyDescription>{t("description")}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <a href={consoleUrl} className={buttonVariants()}>
            {t("createInConsole")}
            <ArrowOutwardIcon />
          </a>
        </EmptyContent>
      </Empty>
    </main>
  );
}
