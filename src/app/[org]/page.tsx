import { redirect } from "next/navigation";

import { decodeSegment, orgWorkspacesHref } from "@/lib/routes";

/** `/<org>` opens the organization's workspaces, with the same search. */
export default async function OrgPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ org }, search] = await Promise.all([params, searchParams]);
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    for (const item of [value ?? []].flat()) query.append(key, item);
  }
  const href = orgWorkspacesHref(decodeSegment(org) ?? org);
  redirect(query.size > 0 ? `${href}?${query}` : href);
}
