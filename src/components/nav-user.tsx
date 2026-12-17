"use client";

import * as React from "react";
import { useTranslations } from "next-intl";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LogoutIcon } from "@/components/ui/icons/logout";
import { PersonIcon } from "@/components/ui/icons/person";
import { ShieldIcon } from "@/components/ui/icons/shield";
import { UnfoldMoreIcon } from "@/components/ui/icons/unfold-more";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { useSignOut } from "@/hooks/use-sign-out";
import { getAccount, type Account } from "@/lib/account/actions";

function initials(label: string): string {
  return label
    .split(/[\s@.]+/)
    .filter(Boolean)
    .map((word) => word[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

function UserSummary({ account }: { account: Account }) {
  const label = account.name || account.email;
  return (
    <>
      <Avatar aria-hidden className="size-8 rounded-lg">
        {account.image && <AvatarImage src={account.image} alt="" />}
        <AvatarFallback className="rounded-lg text-xs">{initials(label)}</AvatarFallback>
      </Avatar>
      <div className="grid flex-1 text-left text-sm leading-tight">
        <span className="truncate font-medium">{label}</span>
        {account.name && <span className="truncate text-xs">{account.email}</span>}
      </div>
    </>
  );
}

/** The last account read, so a remounted menu shows at once while it reads it again. */
let lastAccount: Account | null = null;

/**
 * The signed-in user's menu; renders nothing until the account is first read, and when sign-in is
 * disabled.
 */
export function NavUser() {
  const t = useTranslations("navUser");
  const { isMobile } = useSidebar();
  const [account, setAccount] = React.useState<Account | null>(() => lastAccount);
  const { signingOut, signOut } = useSignOut(account?.signOutUrl);

  React.useEffect(() => {
    let cancelled = false;
    getAccount().then(
      (next) => {
        lastAccount = next;
        if (!cancelled) setAccount(next);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);

  if (!account) return null;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarMenuButton
                size="lg"
                data-testid="nav-user-trigger"
                className="data-open:bg-sidebar-accent data-open:text-sidebar-accent-foreground"
              />
            }
          >
            <UserSummary account={account} />
            <UnfoldMoreIcon className="ml-auto opacity-50" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-(--anchor-width) min-w-56 rounded-lg"
            side={isMobile ? "bottom" : "right"}
            align="end"
            sideOffset={4}
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel className="p-0 font-normal">
                <div className="flex items-center gap-2 px-1 py-1.5">
                  <UserSummary account={account} />
                </div>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem render={<a href={account.profileUrl} />}>
                <PersonIcon />
                {t("profile")}
              </DropdownMenuItem>
              <DropdownMenuItem render={<a href={account.securityUrl} />}>
                <ShieldIcon />
                {t("security")}
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={signingOut} onClick={signOut}>
              <LogoutIcon />
              {signingOut ? t("signingOut") : t("signOut")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
