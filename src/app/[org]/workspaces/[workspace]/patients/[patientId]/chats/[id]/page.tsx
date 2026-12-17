import { notFound } from "next/navigation";

import { ChatPanel } from "@/components/chat/chat-panel";
import { loadChatMessages, loadChatModelChoice } from "@/lib/chat/actions";
import { decodeSegment } from "@/lib/routes";

export default async function ChatPage({
  params,
}: {
  params: Promise<{ patientId: string; id: string }>;
}) {
  const { patientId: rawPatientId, id } = await params;
  const patientId = decodeSegment(rawPatientId);
  if (patientId === undefined) notFound();

  // Seed the chat with its persisted transcript from the studio-local store; an
  // error (or a brand-new chat) still yields an empty, usable chat.
  const [loaded, model] = await Promise.all([
    loadChatMessages(patientId, id),
    loadChatModelChoice(patientId, id),
  ]);
  const initialMessages = loaded.ok ? loaded.data : [];

  return (
    <div className="h-svh min-h-0">
      <ChatPanel
        patientId={patientId}
        chatId={id}
        initialMessages={initialMessages}
        initialModel={model.ok ? model.data : null}
      />
    </div>
  );
}
