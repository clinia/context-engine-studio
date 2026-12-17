import { redirect } from "next/navigation";

import { decodeSegment, patientsHref } from "@/lib/routes";

/** A workspace opens on its patients list; the query is kept. */
export default async function WorkspacePage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string; workspace: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ org, workspace }, search] = await Promise.all([params, searchParams]);
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
      query.append(key, item);
    }
  }
  const href = patientsHref({
    org: decodeSegment(org) ?? org,
    workspace: decodeSegment(workspace) ?? workspace,
  });
  redirect(query.size > 0 ? `${href}?${query}` : href);
}
