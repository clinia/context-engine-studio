import { useTranslations } from "next-intl";

import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import { SidebarGroup, SidebarTrigger } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

const ROW_WIDTHS = ["w-3/4", "w-1/2", "w-2/3", "w-5/6", "w-3/5"];

function rowWidth(index: number) {
  return ROW_WIDTHS[index % ROW_WIDTHS.length];
}

/** Announces once to screen readers that the surrounding skeleton is loading. */
export function LoadingStatus() {
  const t = useTranslations("loading");
  return (
    <span role="status" className="sr-only">
      {t("label")}
    </span>
  );
}

/** A page header with the real sidebar trigger, then content rows. */
export function ContentBars({ className }: { className?: string }) {
  return (
    <div className={cn("flex h-svh min-h-0 flex-col", className)}>
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-3">
        <SidebarTrigger />
        <Separator
          orientation="vertical"
          className="mr-2 data-vertical:h-4 data-vertical:self-auto"
        />
        <Skeleton aria-hidden className="h-4 w-40" />
      </div>
      <div aria-hidden className="flex flex-col gap-3 p-6">
        <Skeleton className="h-8 w-1/3" />
        {ROW_WIDTHS.map((width) => (
          <Skeleton key={width} className={cn("h-4", width)} />
        ))}
        <Skeleton className="mt-3 h-40 w-full" />
      </div>
    </div>
  );
}

export function SidebarGroupBars({ rows, className }: { rows: number; className?: string }) {
  return (
    <SidebarGroup aria-hidden className={className}>
      <div className="flex h-8 items-center px-3">
        <Skeleton className="h-3 w-16" />
      </div>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex h-8 items-center gap-2 px-2">
          <Skeleton className="size-4 shrink-0 rounded-sm" />
          <Skeleton className={cn("h-4", rowWidth(index))} />
        </div>
      ))}
    </SidebarGroup>
  );
}

/** A page's content area while it loads: a header bar, then a few content rows. */
export function ContentSkeleton({ className }: { className?: string }) {
  return (
    <>
      <LoadingStatus />
      <ContentBars className={className} />
    </>
  );
}

/** Rows of patient avatars and names, while the patient list loads. */
export function PatientListSkeleton({
  rows = 5,
  className,
}: {
  rows?: number;
  className?: string;
}) {
  return (
    <div data-slot="patient-list-skeleton" className={cn("flex flex-col", className)}>
      <LoadingStatus />
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} aria-hidden className="flex h-8 items-center gap-2 px-2">
          <Skeleton className="size-5 shrink-0 rounded-full" />
          <Skeleton className={cn("h-4", rowWidth(index))} />
        </div>
      ))}
    </div>
  );
}

/** A sidebar group, with a label and menu items, while its entries load. */
export function SidebarGroupSkeleton({
  rows = 3,
  className,
}: {
  rows?: number;
  className?: string;
}) {
  return (
    <>
      <LoadingStatus />
      <SidebarGroupBars rows={rows} className={className} />
    </>
  );
}

/** A patient's avatar and name, while the patient loads. */
export function PatientHeaderSkeleton({ className }: { className?: string }) {
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <LoadingStatus />
      <Skeleton aria-hidden className="size-6 shrink-0 rounded-full" />
      <Skeleton aria-hidden className="h-4 w-32" />
    </div>
  );
}
