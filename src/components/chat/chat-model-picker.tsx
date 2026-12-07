"use client";

import { useTranslations } from "next-intl";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { setDefaultChatModel } from "@/lib/models/actions";
import type { ChatModelChoice, ChatModelOptions } from "@/lib/models/types";

const SEPARATOR = "\u0000";

function toValue(choice: ChatModelChoice): string {
  return `${choice.connectionId}${SEPARATOR}${choice.model}`;
}

function fromValue(value: string): ChatModelChoice {
  const [connectionId = "", model = ""] = value.split(SEPARATOR);
  return { connectionId, model };
}

/**
 * Chooses the chat's connection and model from every configured connection's models.
 * - `options` is `null` while they load; renders nothing when there is no connection.
 * - A choice also becomes the default for the workspace's new chats.
 * - A `value` whose model is missing from the provider's list stays selectable.
 */
export function ChatModelPicker({
  options,
  value,
  onChange,
  disabled,
}: {
  options: ChatModelOptions | null;
  value: ChatModelChoice | null;
  onChange: (choice: ChatModelChoice) => void;
  disabled?: boolean;
}) {
  const t = useTranslations("chat");

  if (options?.connections.length === 0) return null;

  const groups = (options?.connections ?? []).map((connection) => ({
    ...connection,
    models:
      value?.connectionId === connection.connectionId && !connection.models.includes(value.model)
        ? [value.model, ...connection.models]
        : connection.models,
  }));
  const items = groups.flatMap((group) =>
    group.models.map((model) => ({
      value: toValue({ connectionId: group.connectionId, model }),
      label: model,
    })),
  );

  return (
    <Select
      items={items}
      value={value ? toValue(value) : null}
      onValueChange={(next) => {
        if (!next) return;
        const choice = fromValue(next);
        onChange(choice);
        void setDefaultChatModel(choice);
      }}
      disabled={disabled || !options}
    >
      <SelectTrigger size="sm" aria-label={t("model")} className="max-w-64">
        <SelectValue placeholder={t("modelLoading")} />
      </SelectTrigger>
      <SelectContent>
        {groups.map((group) => (
          <SelectGroup key={group.connectionId}>
            <SelectLabel>{group.label}</SelectLabel>
            {group.models.map((model) => (
              <SelectItem key={model} value={toValue({ connectionId: group.connectionId, model })}>
                {model}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}
