"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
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
import { StacksIcon } from "@/components/ui/icons/stacks";
import type { Workspace, WorkspaceListError } from "@/core/auth";
import { AUTH_BASE_PATH, SIGN_IN_PATH } from "@/core/auth/constants";
import { attempt } from "@/lib/result";
import {
  isSelectionPath,
  parseOrgPath,
  parseScopedPath,
  patientsHref,
  scopeHref,
  UNAVAILABLE_CAUSES,
  UNAVAILABLE_PARAM,
  type UnavailableCause,
} from "@/lib/routes";
import {
  listWorkspaces,
  type WorkspaceList,
  type WorkspaceListResult,
} from "@/lib/workspaces/actions";
import {
  installRenderedWorkspaceFetch,
  setRenderedWorkspace,
  SESSION_UNCONFIRMED_EVENT,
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
      /** Already the target while a switch is in flight. */
      active: Workspace | null;
      /** The target while a switch is in flight, else `null`. */
      switching: Workspace | null;
      /** Does nothing for the active workspace, one not in `workspaces`, or while a switch is in flight. */
      select: (workspaceId: string) => void;
      consoleUrl: string;
    };

const WorkspaceContext = React.createContext<WorkspacesState>({ status: "disabled" });
const RenderedWorkspaceContext = React.createContext<string | null>(null);

export function useWorkspaces(): WorkspacesState {
  return React.useContext(WorkspaceContext);
}

/** `true` while a workspace switch is in flight; `false` outside a ready provider. */
export function useWorkspaceSwitching(): boolean {
  const state = useWorkspaces();
  return state.status === "ready" && state.switching !== null;
}

/**
 * The id to key workspace-scoped client state on: the workspace the path names, or `"default"`
 * without one or with sign-in disabled.
 * - Changes when the navigation to another workspace commits.
 */
export function useWorkspaceKey(): string {
  return React.useContext(RenderedWorkspaceContext) ?? "default";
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
 * Provides the request's workspace list to {@link useWorkspaces}; with none, shows a console link
 * instead of the page, except on the pages that list workspaces.
 * - A list error shows a toast with a retry, or sends the browser to sign-in once.
 * - Shows the toast for `?unavailable=<cause>`, then removes that param.
 * - Offers a reload when another tab switched workspace, or when the session needs confirming.
 *   Leaves the `/auth` pages alone.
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
  // The path names the workspace: the root layout keeps its first list across client navigations.
  const pathWorkspaceId = parseScopedPath(pathname)?.scope.workspace ?? null;
  const renderedId = initial.ok && initial.data ? pathWorkspaceId : null;

  // A layout effect, so the header is set before a new page's own effects fetch.
  React.useLayoutEffect(() => {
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
    const onUnconfirmed = () =>
      toast.error(t("sessionUnconfirmed"), {
        id: SESSION_UNCONFIRMED_EVENT,
        duration: Infinity,
        action: { label: t("reload"), onClick: () => window.location.reload() },
      });
    window.addEventListener(WORKSPACE_CHANGED_EVENT, onChanged);
    window.addEventListener(SESSION_UNCONFIRMED_EVENT, onUnconfirmed);
    return () => {
      window.removeEventListener(WORKSPACE_CHANGED_EVENT, onChanged);
      window.removeEventListener(SESSION_UNCONFIRMED_EVENT, onUnconfirmed);
    };
  }, [t]);

  const retry = React.useCallback(() => {
    setLoaded({ status: "loading" });
    void attempt(listWorkspaces(), () => "workspaces_unavailable" as const).then((result) =>
      setLoaded(fromResult(result)),
    );
  }, []);

  // The list is read once per page load; a workspace or organization added since is missing from it.
  const pathOrg = parseScopedPath(pathname)?.scope.org ?? parseOrgPath(pathname)?.org ?? null;
  const refreshedFor = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (loaded.status !== "ready" || refreshedFor.current === pathname) return;
    const { workspaces } = loaded.list;
    const missing =
      (pathWorkspaceId !== null && !workspaces.some(({ id }) => id === pathWorkspaceId)) ||
      (pathOrg !== null && !workspaces.some(({ org }) => org.slug === pathOrg));
    if (!missing) return;
    refreshedFor.current = pathname;
    void attempt(listWorkspaces()).then((result) => {
      if (result.ok) setLoaded(fromResult(result));
    });
  }, [loaded, pathname, pathWorkspaceId, pathOrg]);

  React.useEffect(() => {
    if (onAuthPage || loaded.status !== "failed") return;
    if (loaded.error === "unauthenticated" && startReauth()) return;
    // The selection page shows its own list error.
    if (isSelectionPath(pathname)) return;
    toast.error(t(loaded.error === "workspaces_rate_limited" ? "listRateLimited" : "listFailed"), {
      action: { label: t("retry"), onClick: retry },
    });
  }, [onAuthPage, loaded, pathname, retry, t]);

  const [pending, startTransition] = React.useTransition();
  const [switchingId, setSwitchingId] = React.useState<string | null>(null);
  const select = React.useCallback(
    (workspaceId: string) => {
      if (pending || loaded.status !== "ready" || workspaceId === pathWorkspaceId) return;
      const workspace = loaded.list.workspaces.find((candidate) => candidate.id === workspaceId);
      if (!workspace) return;
      setSwitchingId(workspaceId);
      const target = targetAfterSwitch(pathname, workspace);
      startTransition(() => router.push(target));
    },
    [loaded, pathname, pathWorkspaceId, pending, router],
  );

  const value = React.useMemo<WorkspacesState>(() => {
    if (onAuthPage) return { status: "disabled" };
    switch (loaded.status) {
      case "ready": {
        const { workspaces } = loaded.list;
        const switching =
          (pending && workspaces.find((workspace) => workspace.id === switchingId)) || null;
        return {
          status: "ready",
          workspaces,
          active:
            switching ?? workspaces.find((workspace) => workspace.id === pathWorkspaceId) ?? null,
          switching,
          select,
          consoleUrl: loaded.list.consoleUrl,
        };
      }
      case "failed":
        return { status: "failed", retry };
      default:
        return loaded;
    }
  }, [onAuthPage, loaded, pathWorkspaceId, pending, switchingId, select, retry]);

  if (onAuthPage) return children;
  if (
    loaded.status === "ready" &&
    loaded.list.workspaces.length === 0 &&
    pathname !== "/" &&
    !parseOrgPath(pathname)
  ) {
    return (
      <>
        <UnavailableToast />
        <NoWorkspaces consoleUrl={loaded.list.consoleUrl} />
      </>
    );
  }
  return (
    <WorkspaceContext.Provider value={value}>
      <RenderedWorkspaceContext.Provider value={renderedId}>
        <UnavailableToast />
        {children}
      </RenderedWorkspaceContext.Provider>
    </WorkspaceContext.Provider>
  );
}

/**
 * Where the browser goes after switching to `workspace` from `pathname`: the same page in the new
 * workspace, or its patients from a patient's page or from outside a workspace.
 */
export function targetAfterSwitch(pathname: string, workspace: Workspace): string {
  const scope = { org: workspace.org.slug, workspace: workspace.id };
  const scoped = parseScopedPath(pathname);
  // A patient belongs to one workspace.
  if (!scoped || scoped.rest === "" || scoped.rest.startsWith("/patients/")) {
    return patientsHref(scope);
  }
  return scopeHref(scope, scoped.rest);
}

/**
 * Says why a workspace could not be opened while the URL has `?unavailable=<cause>`, then removes
 * only that param.
 */
function UnavailableToast() {
  const t = useTranslations("workspaceSelection.unavailable");
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const cause = searchParams.get(UNAVAILABLE_PARAM);
  React.useEffect(() => {
    if (cause === null) return;
    const known = (UNAVAILABLE_CAUSES as readonly string[]).includes(cause);
    toast.error(t(known ? (cause as UnavailableCause) : "generic"), { id: UNAVAILABLE_PARAM });
    const rest = new URLSearchParams(searchParams);
    rest.delete(UNAVAILABLE_PARAM);
    router.replace(rest.size > 0 ? `${pathname}?${rest}` : pathname, { scroll: false });
  }, [cause, pathname, router, searchParams, t]);
  return null;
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
          </a>
        </EmptyContent>
      </Empty>
    </main>
  );
}
