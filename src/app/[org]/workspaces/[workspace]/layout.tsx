import { notFound } from "next/navigation";
import { decodeSegment } from "@/lib/routes";

/** A workspace segment must decode. */
export default async function WorkspaceLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ org: string; workspace: string }>;
}) {
  const { workspace } = await params;
  if (decodeSegment(workspace) === undefined) notFound();
  return children;
}
