"use client";

import { useTranslations } from "next-intl";
import * as React from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { CheckIcon } from "@/components/ui/icons/check";
import { LinkIcon } from "@/components/ui/icons/link";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { WORKSPACE_PARAM } from "@/core/auth/constants";
import { UNAVAILABLE_PARAM } from "@/lib/routes";

/** How long the button shows the check after a copy; a new copy starts it again. */
const COPIED_MS = 2_000;

/** Params that only mean something to the studio on the way in; never shared. */
const INTERNAL_PARAMS = ["_rsc", WORKSPACE_PARAM, UNAVAILABLE_PARAM];

/** The current page's full URL, search and hash included, without {@link INTERNAL_PARAMS}. */
function shareableUrl(): string {
  const url = new URL(window.location.href);
  for (const param of INTERNAL_PARAMS) url.searchParams.delete(param);
  return url.href;
}

/** Copies the current page's shareable URL to the clipboard. */
export function CopyLinkButton() {
  const t = useTranslations("copyLink");
  const [copied, setCopied] = React.useState(false);
  const timer = React.useRef<number | undefined>(undefined);

  React.useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shareableUrl());
    } catch {
      toast.error(t("failed"));
      return;
    }
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
    toast.success(t("copied"));
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("label")}
            onClick={() => void copy()}
          />
        }
      >
        {copied ? (
          <CheckIcon data-testid="copy-link-copied" />
        ) : (
          <LinkIcon data-testid="copy-link-idle" />
        )}
      </TooltipTrigger>
      <TooltipContent>{t("label")}</TooltipContent>
    </Tooltip>
  );
}
