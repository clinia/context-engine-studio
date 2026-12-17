import { notFound } from "next/navigation";
import { parseOrgPath } from "@/lib/routes";

/** A first segment that cannot be an organization, such as a reserved or dotted one, is not found. */
export default async function OrgLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ org: string }>;
}) {
  const { org } = await params;
  if (!parseOrgPath(`/${org}`)) notFound();
  return children;
}
