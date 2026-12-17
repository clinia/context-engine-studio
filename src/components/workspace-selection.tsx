"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { OrgShell } from "@/components/org-shell";
import { PageHeader } from "@/components/page-header";
import { BreadcrumbItem, BreadcrumbList, BreadcrumbPage } from "@/components/ui/breadcrumb";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { ArrowForwardIcon } from "@/components/ui/icons/arrow-forward";
import { CloudOffIcon } from "@/components/ui/icons/cloud-off";
import { RefreshIcon } from "@/components/ui/icons/refresh";
import { StacksIcon } from "@/components/ui/icons/stacks";
import { isOpenable, WorkspaceStatusBadge } from "@/components/workspace-status";
import type { Workspace, WorkspaceListError } from "@/core/auth";
import {
  continuePath,
  orgWorkspacesHref,
  patientsHref,
  RESERVED_FIRST_SEGMENTS,
  scopeHref,
  withNext,
} from "@/lib/routes";
import type { WorkspaceList } from "@/lib/workspaces/actions";

/** Workspaces grouped by organization in list order, the ones a link can open first. */
function byOrganization(workspaces: Workspace[]): Workspace[][] {
  const groups = new Map<string, Workspace[]>();
  for (const workspace of workspaces) {
    const group = groups.get(workspace.org.id);
    if (group) group.push(workspace);
    else groups.set(workspace.org.id, [workspace]);
  }
  return [...groups.values()].map((group) => [
    ...group.filter(isOpenable),
    ...group.filter((workspace) => !isOpenable(workspace)),
  ]);
}

function isLinkableOrg(slug: string): boolean {
  return slug !== "" && !RESERVED_FIRST_SEGMENTS.includes(slug);
}

/**
 * The workspace selection page, on `/` and each organization's workspaces page, in
 * {@link OrgShell}: every organization with its workspaces, each one that can be opened a link to
 * its home, or to `next` in it.
 * - Never opens a workspace on its own.
 * - Shows an error with a retry when the list could not be read.
 */
export function WorkspaceSelection({
  list,
  next,
}: {
  list: { ok: true; data: WorkspaceList } | { ok: false; error: WorkspaceListError };
  next?: string;
}) {
  const t = useTranslations("workspaceSelection");
  const tNav = useTranslations("navWorkspaces");
  return (
    <OrgShell>
      <WorkspacesView breadcrumb={tNav("workspaces")}>
        {!list.ok ? (
          <WorkspaceListUnavailable error={list.error} />
        ) : list.data.workspaces.length === 0 ? (
          <NoWorkspace consoleUrl={list.data.consoleUrl} />
        ) : (
          <>
            <WorkspacesHeading title={t("title")} description={t("description")} />
            <WorkspaceGroups
              workspaces={list.data.workspaces}
              consoleUrl={list.data.consoleUrl}
              path={continuePath(next)}
            />
          </>
        )}
      </WorkspacesView>
    </OrgShell>
  );
}

/** The header bar and the centred column of a page listing workspaces. */
function WorkspacesView({
  breadcrumb,
  children,
}: {
  breadcrumb: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <PageHeader
        breadcrumb={
          <BreadcrumbList>
            <BreadcrumbItem>
              <BreadcrumbPage>{breadcrumb}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        }
      />
      <div className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-8 px-6 pt-6 pb-16 md:pt-12">
        {children}
      </div>
    </>
  );
}

function WorkspacesHeading({ title, description }: { title: string; description: string }) {
  return (
    <div className="flex flex-col gap-2">
      <h1 className="font-display text-title-xs">{title}</h1>
      <p className="text-sm text-muted-foreground">{description}</p>
    </div>
  );
}

/** The workspaces of each organization, under its name linked to its workspaces page, keeping `path`. */
function WorkspaceGroups({
  workspaces,
  consoleUrl,
  path,
}: {
  workspaces: Workspace[];
  consoleUrl: string;
  path: string;
}) {
  return byOrganization(workspaces).map((group) => {
    const { org } = group[0];
    const headingId = `org-${org.id}`;
    return (
      <section key={org.id} aria-labelledby={headingId} className="flex flex-col gap-2">
        <h2 id={headingId} className="text-xs font-medium text-muted-foreground">
          {isLinkableOrg(org.slug) ? (
            <Link
              href={withNext(orgWorkspacesHref(org.slug), path)}
              className="underline-offset-4 hover:text-foreground hover:underline"
            >
              {org.name}
            </Link>
          ) : (
            org.name
          )}
        </h2>
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
          {group.map((workspace) => (
            <li key={workspace.id}>
              <WorkspaceRow workspace={workspace} path={path} consoleUrl={consoleUrl} />
            </li>
          ))}
        </ul>
      </section>
    );
  });
}

function WorkspaceRow({
  workspace,
  path,
  consoleUrl,
}: {
  workspace: Workspace;
  path: string;
  consoleUrl: string;
}) {
  const t = useTranslations("workspaceSelection");
  const tile = (
    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
      <StacksIcon className="size-4" />
    </span>
  );
  if (isOpenable(workspace)) {
    const scope = { org: workspace.org.slug, workspace: workspace.id };
    return (
      <Link
        href={path ? scopeHref(scope, path) : patientsHref(scope)}
        // A prefetch would make the proxy sign in to the workspace.
        prefetch={false}
        className="flex items-center gap-3 px-4 py-3 text-sm font-medium outline-none hover:bg-foreground/4 focus-visible:bg-foreground/4 focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:ring-inset"
      >
        {tile}
        <span className="truncate">{workspace.name}</span>
        <ArrowForwardIcon className="ml-auto size-4 text-muted-foreground" />
      </Link>
    );
  }
  return (
    <div className="flex items-center gap-3 px-4 py-3 text-sm">
      <span className="opacity-50">{tile}</span>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate font-medium text-muted-foreground">{workspace.name}</span>
        {workspace.status === "active" && (
          <a
            href={consoleUrl}
            className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            {t("manageInConsole")}
          </a>
        )}
      </div>
      <WorkspaceStatusBadge workspace={workspace} className="ml-auto shrink-0" />
    </div>
  );
}

function NoWorkspace({ consoleUrl }: { consoleUrl: string }) {
  const t = useTranslations("rootPage");
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <StacksIcon />
        </EmptyMedia>
        <EmptyTitle render={<h1 />}>{t("title")}</EmptyTitle>
        <EmptyDescription>{t("description")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <a href={consoleUrl} className={buttonVariants()}>
          {t("openConsole")}
        </a>
      </EmptyContent>
    </Empty>
  );
}

/** Says the workspace list could not be read; the retry renders the page again. */
function WorkspaceListUnavailable({ error }: { error: WorkspaceListError }) {
  const t = useTranslations("workspaceSelection");
  const router = useRouter();
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CloudOffIcon />
        </EmptyMedia>
        <EmptyTitle render={<h1 />}>{t("listFailedTitle")}</EmptyTitle>
        <EmptyDescription>
          {t(error === "workspaces_rate_limited" ? "listRateLimited" : "listFailed")}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" onClick={() => router.refresh()}>
          <RefreshIcon />
          {t("retry")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}
