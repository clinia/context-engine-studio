"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";

import { ConnectionFormDialog } from "@/components/models/connection-form-dialog";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { deleteConnection, testConnection } from "@/lib/models/actions";
import { attempt, errorMessage } from "@/lib/result";
import { modelSettingsError, type ConnectionView } from "@/lib/models/types";

const STATUS_VARIANT = {
  ok: "success",
  failed: "destructive",
  untested: "outline",
} as const;

/** Every connection, with its key hint and last test, and actions to test, edit or delete it. */
export function ConnectionsList({ connections }: { connections: ConnectionView[] }) {
  const t = useTranslations("modelSettings");
  const router = useRouter();
  const [editing, setEditing] = React.useState<ConnectionView | null>(null);
  const [deleting, setDeleting] = React.useState<ConnectionView | null>(null);
  const [testing, setTesting] = React.useState<string | null>(null);

  const handleTest = async (connection: ConnectionView) => {
    setTesting(connection.connectionId);
    const result = await attempt(testConnection(connection.connectionId), (error) =>
      modelSettingsError(errorMessage(error)),
    );
    setTesting(null);
    if (!result.ok) {
      toast.error(t("testFailed"), { description: result.error.message });
    } else if (result.data.status === "ok") {
      toast.success(t("testPassed"));
    } else if (result.data.status === "untested") {
      toast.info(t("testOutdated"));
    } else {
      toast.error(t("testFailed"), { description: reasonText(t, result.data.reason) });
    }
    router.refresh();
  };

  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("columnLabel")}</TableHead>
            <TableHead>{t("columnKind")}</TableHead>
            <TableHead>{t("columnKey")}</TableHead>
            <TableHead>{t("columnTest")}</TableHead>
            <TableHead className="text-right">{t("columnActions")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {connections.map((connection) => (
            <TableRow key={connection.connectionId}>
              <TableCell>
                <div className="font-medium">{connection.label}</div>
                {connection.usedBy.includes("chat") && (
                  <div className="text-muted-foreground text-xs">{t("defaultForNewChats")}</div>
                )}
              </TableCell>
              <TableCell>{kindLabel(t, connection.kind)}</TableCell>
              <TableCell>
                <KeyCell connection={connection} />
              </TableCell>
              <TableCell>
                <Badge variant={STATUS_VARIANT[connection.lastTest.status]}>
                  {t(`status.${connection.lastTest.status}`)}
                </Badge>
                {connection.lastTest.status === "failed" && (
                  <div className="text-muted-foreground mt-1 max-w-56 text-xs whitespace-normal">
                    {reasonText(t, connection.lastTest.reason)}
                  </div>
                )}
              </TableCell>
              <TableCell className="text-right">
                <div className="flex justify-end gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleTest(connection)}
                    disabled={testing !== null || !connection.opens}
                  >
                    {testing === connection.connectionId ? t("testing") : t("test")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(connection)}>
                    {t("edit")}
                  </Button>
                  <Button size="sm" variant="destructive" onClick={() => setDeleting(connection)}>
                    {t("delete")}
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <ConnectionFormDialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        existing={editing ?? undefined}
      />
      <DeleteConnectionDialog
        key={deleting?.connectionId}
        connection={deleting}
        onClose={() => setDeleting(null)}
      />
    </>
  );
}

function KeyCell({ connection }: { connection: ConnectionView }) {
  const t = useTranslations("modelSettings");
  if (!connection.opens) return <Badge variant="warning">{t("needsSecret")}</Badge>;
  const hints = Object.values(connection.secrets);
  if (hints.length === 0) return <span className="text-muted-foreground">{t("keyMissing")}</span>;
  const hint = hints[0];
  return (
    <span className="text-muted-foreground font-mono text-xs">
      {hint ? t("keyHint", { hint }) : t("keySet")}
    </span>
  );
}

function DeleteConnectionDialog({
  connection,
  onClose,
}: {
  connection: ConnectionView | null;
  onClose: () => void;
}) {
  const t = useTranslations("modelSettings");
  const router = useRouter();
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const isDefault = connection?.usedBy.includes("chat") ?? false;

  const handleDelete = async () => {
    if (!connection) return;
    setPending(true);
    const result = await attempt(deleteConnection(connection.connectionId), (error) =>
      modelSettingsError(errorMessage(error)),
    );
    setPending(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    onClose();
    router.refresh();
  };

  return (
    <AlertDialog open={connection !== null} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("deleteTitle", { label: connection?.label ?? "" })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("deleteDescription")} {isDefault && t("deleteDefault")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t("cancel")}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={handleDelete} disabled={pending}>
            {pending ? t("deleting") : t("confirmDelete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

type Translate = ReturnType<typeof useTranslations<"modelSettings">>;

export function kindLabel(t: Translate, kind: string): string {
  return t.has(`kinds.${kind}`) ? t(`kinds.${kind}` as "kinds.anthropic") : kind;
}

function reasonText(t: Translate, reason: string | null): string {
  const key = `reason.${reason ?? "unknown"}`;
  return t.has(key) ? t(key as "reason.unknown") : t("reason.unknown");
}
