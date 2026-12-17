"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import * as React from "react";
import { toast } from "sonner";

import { DeleteChatDialog } from "@/components/delete-chat-dialog";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarInput,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
} from "@/components/ui/sidebar";
import { usePatient } from "@/contexts/patient-provider";
import { listChats, renameChat } from "@/lib/chat/actions";
import { onChatsChanged } from "@/lib/chat/events";
import { attempt } from "@/lib/result";
import { useScope } from "@/hooks/use-scope";
import { patientHref } from "@/lib/routes";
import type { ChatSummary } from "@/persistence/chat-repository";
import { ArrowOutwardIcon } from "@/components/ui/icons/arrow-outward";
import { DeleteIcon } from "@/components/ui/icons/delete";
import { EditIcon } from "@/components/ui/icons/edit";
import { ForumIcon } from "@/components/ui/icons/forum";
import { MoreHorizIcon } from "@/components/ui/icons/more-horiz";

type ChatsState =
  { status: "loading" } | { status: "loaded"; chats: ChatSummary[] } | { status: "error" };

function TreeMessage({ children }: { children: React.ReactNode }) {
  // A list item: it sits in the menu list among the entries it stands in for.
  return <li className="px-3 py-1 text-xs text-sidebar-foreground/60">{children}</li>;
}

type ChatMenuItem = {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  destructive?: boolean;
  /** Starts a new section of the menu. */
  separated?: boolean;
};

/**
 * Edits a chat's title in place. Enter or leaving the field saves; Escape, an empty title or an
 * unchanged one cancels.
 */
function ChatTitleInput({
  chat,
  onDone,
}: {
  chat: ChatSummary;
  /** Called once, with the new title, or `null` when cancelled. */
  onDone: (title: string | null) => void;
}) {
  const t = useTranslations("navChats");
  const done = React.useRef(false);
  const finish = (title: string | null) => {
    if (done.current) return;
    done.current = true;
    const trimmed = title?.trim();
    onDone(trimmed && trimmed !== chat.title ? trimmed : null);
  };

  return (
    <SidebarMenuItem>
      <SidebarInput
        aria-label={t("renameLabel")}
        defaultValue={chat.title}
        autoFocus
        onFocus={(event) => event.currentTarget.select()}
        onBlur={(event) => finish(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") finish(event.currentTarget.value);
          if (event.key === "Escape") finish(null);
        }}
      />
    </SidebarMenuItem>
  );
}

/** A chat in the list, with its menu on right-click and on a `⋯` button shown on hover. */
function ChatRow({
  chat,
  href,
  isActive,
  onRename,
  onDelete,
}: {
  chat: ChatSummary;
  href: string;
  isActive: boolean;
  onRename: (title: string) => void;
  onDelete: () => void;
}) {
  const t = useTranslations("navChats");
  const [renaming, setRenaming] = React.useState(false);

  if (renaming) {
    return (
      <ChatTitleInput
        chat={chat}
        onDone={(title) => {
          setRenaming(false);
          if (title) onRename(title);
        }}
      />
    );
  }

  const items: ChatMenuItem[] = [
    {
      label: t("openInNewTab"),
      icon: <ArrowOutwardIcon />,
      onClick: () => window.open(href, "_blank", "noopener"),
    },
    { label: t("rename"), icon: <EditIcon />, onClick: () => setRenaming(true) },
    {
      label: t("delete"),
      icon: <DeleteIcon />,
      onClick: onDelete,
      destructive: true,
      separated: true,
    },
  ];

  return (
    <ContextMenu>
      <ContextMenuTrigger render={<SidebarMenuItem />}>
        <SidebarMenuButton isActive={isActive} title={chat.title} render={<Link href={href} />}>
          <ForumIcon />
          <span className="truncate">{chat.title}</span>
        </SidebarMenuButton>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarMenuAction showOnHover aria-label={t("actions", { title: chat.title })} />
            }
          >
            <MoreHorizIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="start">
            {items.map((item) => (
              <React.Fragment key={item.label}>
                {item.separated && <DropdownMenuSeparator />}
                <DropdownMenuItem
                  variant={item.destructive ? "destructive" : "default"}
                  onClick={item.onClick}
                >
                  {item.icon}
                  {item.label}
                </DropdownMenuItem>
              </React.Fragment>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {items.map((item) => (
          <React.Fragment key={item.label}>
            {item.separated && <ContextMenuSeparator />}
            <ContextMenuItem
              variant={item.destructive ? "destructive" : "default"}
              onClick={item.onClick}
            >
              {item.icon}
              {item.label}
            </ContextMenuItem>
          </React.Fragment>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * "Chats" sidebar group: the active patient's saved chats, most-recent-first,
 * each linking back to its chat page to reopen and
 * continue the conversation. Keyed by patient in the sidebar, so switching
 * patients remounts it with fresh state; it also refetches when the open chat
 * changes so a just-continued chat resurfaces at the top.
 * - Each chat's menu, on right-click or its hover `⋯` button, opens it in a new tab, renames it
 *   in place, or deletes it.
 */
export function NavChats() {
  const { activePatient } = usePatient();
  const t = useTranslations("navChats");
  const params = useParams<{ id?: string }>();
  const scope = useScope();
  const patientId = activePatient?.registryKey ?? null;
  const currentId = params?.id;
  const router = useRouter();
  const [toDelete, setToDelete] = React.useState<ChatSummary | null>(null);

  const [state, setState] = React.useState<ChatsState>({ status: "loading" });
  // Bumped on a chat-list change event so the fetch effect re-runs.
  const [reloadKey, setReloadKey] = React.useState(0);

  // Refetch as soon as a chat is saved (e.g. a new chat's first message), so it
  // appears in the list without a reload.
  React.useEffect(() => onChatsChanged(() => setReloadKey((key) => key + 1)), []);

  React.useEffect(() => {
    if (!patientId) return;
    let cancelled = false;

    void (async () => {
      const res = await listChats(patientId);
      if (cancelled) return;
      setState(res.ok ? { status: "loaded", chats: res.data } : { status: "error" });
    })();

    return () => {
      cancelled = true;
    };
    // Also refetch when the open chat changes (keeps the active row correct) and
    // when a save event bumps reloadKey.
  }, [patientId, currentId, reloadKey]);

  if (!patientId) return null;

  const chatHref = (chatId: string) => patientHref(scope, patientId, `chats/${chatId}`);

  const setTitle = (chatId: string, title: string) =>
    setState((current) =>
      current.status === "loaded"
        ? {
            ...current,
            chats: current.chats.map((chat) =>
              chat.chatId === chatId ? { ...chat, title } : chat,
            ),
          }
        : current,
    );

  const handleRename = (chat: ChatSummary, title: string) => {
    setTitle(chat.chatId, title);
    void attempt(renameChat(patientId, chat.chatId, title)).then((result) => {
      if (result.ok) return setTitle(chat.chatId, result.data);
      setTitle(chat.chatId, chat.title);
      toast.error(t("renameFailed"));
    });
  };

  const handleDeleted = (chat: ChatSummary) => {
    setState((current) =>
      current.status === "loaded"
        ? { ...current, chats: current.chats.filter(({ chatId }) => chatId !== chat.chatId) }
        : current,
    );
    if (chat.chatId === currentId) router.push(patientHref(scope, patientId));
  };

  return (
    <SidebarGroup>
      <SidebarGroupLabel>{t("label")}</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          {state.status === "loading" && (
            <>
              <SidebarMenuSkeleton showIcon />
              <SidebarMenuSkeleton showIcon />
              <SidebarMenuSkeleton showIcon />
            </>
          )}
          {state.status === "error" && <TreeMessage>{t("loadError")}</TreeMessage>}
          {state.status === "loaded" && state.chats.length === 0 && (
            <TreeMessage>{t("empty")}</TreeMessage>
          )}
          {state.status === "loaded" &&
            state.chats.map((chat) => (
              <ChatRow
                key={chat.chatId}
                chat={chat}
                href={chatHref(chat.chatId)}
                isActive={chat.chatId === currentId}
                onRename={(title) => handleRename(chat, title)}
                onDelete={() => setToDelete(chat)}
              />
            ))}
        </SidebarMenu>
      </SidebarGroupContent>
      <DeleteChatDialog
        patientId={patientId}
        chat={toDelete}
        onOpenChange={(open) => {
          if (!open) setToDelete(null);
        }}
        onDeleted={handleDeleted}
      />
    </SidebarGroup>
  );
}
