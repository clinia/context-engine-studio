"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { useOrg } from "@/hooks/use-org";
import { isUnderPath, modelsHref } from "@/lib/routes";
import { cn } from "@/lib/utils";

export function ModelsTabs() {
  const t = useTranslations("models");
  const pathname = usePathname();
  const tabs = [{ href: modelsHref(useOrg()), label: t("connectionsTab") }];

  return (
    <nav aria-label={t("navLabel")} className="flex shrink-0 gap-6 border-b border-border px-6">
      {tabs.map((tab) => {
        const active = isUnderPath(pathname, tab.href);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "-mb-px border-b-2 py-3 text-sm font-medium transition-colors",
              active
                ? "border-accent text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
