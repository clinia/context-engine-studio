"use client";

import { useTranslations } from "next-intl";

import { ArrowOutwardIcon } from "@/components/ui/icons/arrow-outward";
import { cn } from "@/lib/utils";

/** New-tab arrow plus screen-reader text. Last child of a `target="_blank" rel="noreferrer"` link. */
export function ExternalLinkIcon({ className }: { className?: string }) {
  const t = useTranslations("externalLink");
  return (
    <>
      <ArrowOutwardIcon className={cn("text-muted-foreground ml-auto size-3!", className)} />{" "}
      <span className="sr-only">{t("opensInNewTab")}</span>
    </>
  );
}
