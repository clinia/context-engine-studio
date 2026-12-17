"use client";

import * as React from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { useTranslations } from "next-intl";
import Link from "next/link";

import { ChatMessage, MessageRow, sumUsage, TokenUsage } from "@/components/chat/chat-message";
import { ChatModelPicker } from "@/components/chat/chat-model-picker";
import { Composer } from "@/components/chat/composer";
import { ToolInspectorProvider } from "@/components/chat/tool-inspector";
import { PageHeader } from "@/components/page-header";
import { PatientBreadcrumb } from "@/components/patient-breadcrumb";
import { PatientPageActions } from "@/components/patient-page-actions";
import { saveChat } from "@/lib/chat/actions";
import { emitChatsChanged } from "@/lib/chat/events";
import type { ChatUIMessage } from "@/lib/chat-types";
import { listChatModels } from "@/lib/models/actions";
import type { ChatModelChoice, ChatModelOptions } from "@/lib/models/types";
import { useScope } from "@/hooks/use-scope";
import { modelsHref, patientChatHref } from "@/lib/routes";
import { WandStarsIcon } from "@/components/ui/icons/wand-stars";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { ErrorIcon } from "@/components/ui/icons/error";
import { SmartToyIcon } from "@/components/ui/icons/smart-toy";

type ChatPanelProps = {
  /** Patient that scopes the chat endpoint and the MCP tools. */
  patientId: string;
  /** Also the id of the engine session the chat is recorded as. */
  chatId: string;
  /** Transcript loaded from the persisted chat (empty for a fresh chat). */
  initialMessages: ChatUIMessage[];
  /** The chat's stored model; null starts it on the default for new chats. */
  initialModel: ChatModelChoice | null;
};

/** Three pulsing dots, shown while the assistant turn is still forming. */
function TypingDots() {
  return (
    <div className="flex items-center gap-1 pt-1">
      {[0, 150, 300].map((delay) => (
        <span
          key={delay}
          className="size-2 animate-pulse rounded-full bg-muted-foreground"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </div>
  );
}

export function ChatPanel({ patientId, chatId, initialMessages, initialModel }: ChatPanelProps) {
  const t = useTranslations("chat");
  const [input, setInput] = React.useState("");
  const [model, setModel] = React.useState(initialModel);
  const [modelOptions, setModelOptions] = React.useState<ChatModelOptions | null>(null);
  const scope = useScope();
  const setUpModelHref = modelsHref(scope.org);
  const bottomRef = React.useRef<HTMLDivElement>(null);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  // Whether the viewport is pinned to the bottom; drives whether we auto-follow.
  const atBottomRef = React.useRef(true);

  const transport = React.useMemo(
    () =>
      new DefaultChatTransport({
        api: patientChatHref(scope, patientId),
        body: { chatId },
      }),
    [scope, patientId, chatId],
  );

  const { messages, sendMessage, status, error, stop } = useChat<ChatUIMessage>({
    id: chatId,
    messages: initialMessages,
    transport,
  });

  const isBusy = status === "submitted" || status === "streaming";
  const noConnection = modelOptions?.connections.length === 0;

  React.useEffect(() => {
    let cancelled = false;
    void listChatModels().then((result) => {
      if (cancelled || !result.ok) return;
      setModelOptions(result.data);
      const { defaultChoice } = result.data;
      if (defaultChoice) setModel((current) => current ?? defaultChoice);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Persist the transcript to the studio-local chat store on the two status
  // transitions that bound a turn:
  //   • turn start (idle → submitted): `messages` already holds the new user
  //     message, so the chat row + title are created and the sidebar shows the
  //     chat immediately — no waiting on the (possibly long, tool-using) reply.
  //   • turn end (busy → ready): `messages` holds the full list incl. the
  //     assistant reply and its token metadata, so reopen/sidebar reflect it.
  // The ref guard limits writes to those transitions rather than every streaming
  // delta; each successful save nudges the sidebar to refetch.
  const prevStatusRef = React.useRef(status);
  React.useEffect(() => {
    const prevStatus = prevStatusRef.current;
    prevStatusRef.current = status;
    const wasBusy = prevStatus === "submitted" || prevStatus === "streaming";
    const isBusyNow = status === "submitted" || status === "streaming";
    const turnStarted = !wasBusy && isBusyNow;
    const turnEnded = wasBusy && status === "ready";
    if ((turnStarted || turnEnded) && messages.length > 0) {
      void saveChat(patientId, chatId, messages, model ?? undefined).then((result) => {
        if (result.ok) emitChatsChanged();
      });
    }
  }, [status, messages, patientId, chatId, model]);

  const usage = sumUsage(messages.flatMap((message) => message.metadata?.steps ?? []));
  const turns = messages.reduce((count, message) => count + (message.role === "user" ? 1 : 0), 0);

  // Follow the latest content as the conversation grows or streams, but only
  // while the user is already at the bottom — otherwise leave their scroll
  // position alone so they can read back during generation.
  React.useEffect(() => {
    if (!atBottomRef.current) return;
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, status]);

  // Track whether the viewport is pinned to the bottom. A small threshold keeps
  // us "at bottom" through the smooth-scroll animation and sub-pixel rounding.
  const handleScroll = React.useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, []);

  const handleSubmit = () => {
    const text = input.trim();
    if (!text || isBusy || noConnection) return;
    setInput("");
    void sendMessage({ text }, { body: { model } });
  };

  const stats =
    messages.length > 0 ? (
      <span className="font-mono text-eyebrow-s tracking-widest text-muted-foreground uppercase">
        {t("turns", { count: turns })}
        {usage.inputTokens + usage.outputTokens > 0 ? (
          <>
            {" · "}
            <TokenUsage usage={usage} />
          </>
        ) : null}
      </span>
    ) : null;

  return (
    <ToolInspectorProvider>
      <div className="flex h-full min-w-0 flex-1 flex-col">
        <PageHeader
          breadcrumb={<PatientBreadcrumb />}
          actions={
            <>
              {stats}
              <ChatModelPicker
                options={modelOptions}
                value={model}
                onChange={setModel}
                disabled={isBusy}
              />
              <PatientPageActions />
            </>
          }
        />

        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="scrollbar-visible flex-1 overflow-y-auto"
        >
          <div className="mx-auto w-full max-w-3xl px-6 py-8">
            {messages.length === 0 && noConnection ? (
              <Empty className="pt-10">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <SmartToyIcon />
                  </EmptyMedia>
                  <EmptyTitle>{t("noConnectionTitle")}</EmptyTitle>
                  <EmptyDescription>{t("noConnectionDescription")}</EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Link href={setUpModelHref} className={buttonVariants()}>
                    {t("noModelAction")}
                  </Link>
                </EmptyContent>
              </Empty>
            ) : messages.length === 0 ? (
              <div className="pt-10">
                <p className="mb-2 font-mono text-eyebrow-s font-medium tracking-widest text-muted-foreground uppercase">
                  {"// sandbox"}
                </p>
                <p className="text-body-m font-medium text-muted-foreground">{t("empty")}</p>
              </div>
            ) : (
              <div className="flex flex-col">
                {messages.map((message) => (
                  <ChatMessage key={message.id} message={message} />
                ))}
              </div>
            )}

            {status === "submitted" ? (
              <MessageRow
                icon={<WandStarsIcon className="size-3.5" />}
                iconClassName="bg-foreground text-background"
                label={t("assistant")}
              >
                <TypingDots />
              </MessageRow>
            ) : null}

            {(error && isNoModelError(error)) || (noConnection && messages.length > 0) ? (
              <Alert role="note" className="my-4">
                <ErrorIcon />
                <AlertDescription>
                  {t("noModel")}{" "}
                  <Link href={setUpModelHref} className="underline underline-offset-4">
                    {t("noModelAction")}
                  </Link>
                </AlertDescription>
              </Alert>
            ) : error ? (
              <Alert variant="destructive" role="note" className="my-4">
                <ErrorIcon />
                <AlertDescription>{t("error")}</AlertDescription>
              </Alert>
            ) : null}

            <div ref={bottomRef} />
          </div>
        </div>

        <Composer
          value={input}
          onChange={setInput}
          onSubmit={handleSubmit}
          onStop={stop}
          isBusy={isBusy}
          disabledReason={noConnection ? t("noConnectionPlaceholder") : undefined}
        />
      </div>
    </ToolInspectorProvider>
  );
}

/** Whether the chat route refused the message because no model is configured for chat. */
function isNoModelError(error: Error): boolean {
  try {
    return (JSON.parse(error.message) as { code?: unknown }).code === "FAILED_PRECONDITION";
  } catch {
    return false;
  }
}
