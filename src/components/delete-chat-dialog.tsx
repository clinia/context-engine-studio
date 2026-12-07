"use client";

import { useTranslations } from "next-intl";
import * as React from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { deleteChat } from "@/lib/chat/actions";
import { attempt } from "@/lib/result";
import type { ChatSummary } from "@/persistence/chat-repository";

/**
 * Confirms, then deletes `chat` and its messages.
 * - Calls `onDeleted` and closes on success; shows the error and stays open on failure.
 */
export function DeleteChatDialog({
  patientId,
  chat,
  onOpenChange,
  onDeleted,
}: {
  patientId: string;
  /** The chat to delete; the dialog is open while set. */
  chat: ChatSummary | null;
  onOpenChange: (open: boolean) => void;
  onDeleted: (chat: ChatSummary) => void;
}) {
  const t = useTranslations("navChats");
  const [isDeleting, setIsDeleting] = React.useState(false);
  const [failed, setFailed] = React.useState(false);

  const handleOpenChange = (open: boolean) => {
    if (!open) setFailed(false);
    onOpenChange(open);
  };

  const handleDelete = async () => {
    if (!chat) return;
    setIsDeleting(true);
    setFailed(false);
    const result = await attempt(deleteChat(patientId, chat.chatId));
    setIsDeleting(false);
    if (!result.ok) {
      setFailed(true);
      return;
    }
    onDeleted(chat);
    handleOpenChange(false);
  };

  return (
    <AlertDialog open={chat !== null} onOpenChange={handleOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("deleteTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("deleteDescription", { title: chat?.title ?? "" })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failed && <p className="text-sm text-destructive">{t("deleteFailed")}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isDeleting}>{t("cancel")}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={handleDelete} disabled={isDeleting}>
            {isDeleting ? t("deleting") : t("confirmDelete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
