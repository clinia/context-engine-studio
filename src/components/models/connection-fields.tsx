"use client";

import { useTranslations } from "next-intl";

import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CONNECTION_KINDS, connectionKind } from "@/lib/models/connection-kinds";
import type {
  ConnectionInput,
  ConnectionView,
  FieldError as SaveFieldError,
} from "@/lib/models/types";

/** A connection form's state. Secret values start empty and are sent only when typed. */
export function emptyConnectionInput(existing?: ConnectionView): ConnectionInput {
  const kind = existing?.kind ?? CONNECTION_KINDS[0].kind;
  return { kind, label: existing?.label ?? "", values: { ...existing?.values } };
}

export function fieldErrorFor(errors: SaveFieldError[], field: string): string | undefined {
  return errors.find((error) => error.field === field)?.message;
}

/**
 * The kind, label and kind-specific inputs of a connection form.
 * - The kind is fixed when `existing` is set.
 * - A secret input is empty; leaving it empty keeps the stored secret.
 */
export function ConnectionFields({
  idPrefix,
  value,
  onChange,
  errors,
  existing,
  disabled,
}: {
  idPrefix: string;
  value: ConnectionInput;
  onChange: (value: ConnectionInput) => void;
  errors: SaveFieldError[];
  existing?: ConnectionView;
  disabled?: boolean;
}) {
  const t = useTranslations("modelSettings");
  const kind = connectionKind(value.kind);
  const kindItems = CONNECTION_KINDS.map(({ kind }) => ({
    value: kind,
    label: t(`kinds.${kind}`),
  }));

  return (
    <>
      <Field>
        <FieldLabel htmlFor={`${idPrefix}-kind`}>{t("kind")}</FieldLabel>
        <Select
          items={kindItems}
          value={value.kind}
          onValueChange={(next) => next && onChange({ ...value, kind: next, values: {} })}
          disabled={disabled || existing !== undefined}
        >
          <SelectTrigger id={`${idPrefix}-kind`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {kindItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field data-invalid={!!fieldErrorFor(errors, "label")}>
        <FieldLabel htmlFor={`${idPrefix}-label`}>{t("label")}</FieldLabel>
        <Input
          id={`${idPrefix}-label`}
          value={value.label}
          placeholder={t("labelPlaceholder")}
          onChange={(event) => onChange({ ...value, label: event.target.value })}
          aria-invalid={!!fieldErrorFor(errors, "label")}
          disabled={disabled}
        />
        <FieldError>{fieldErrorFor(errors, "label")}</FieldError>
      </Field>
      {kind?.fields.map((field) => {
        const id = `${idPrefix}-${field.name}`;
        const error = fieldErrorFor(errors, field.name);
        const secret = field.type === "secret";
        const stored = secret && existing?.opens && field.name in existing.secrets;
        const hint = existing?.secrets[field.name];
        return (
          <Field key={field.name} data-invalid={!!error}>
            <FieldLabel htmlFor={id}>{t(`fields.${field.name}`)}</FieldLabel>
            <Input
              id={id}
              type={secret ? "password" : "text"}
              autoComplete="off"
              spellCheck={false}
              placeholder={field.placeholder}
              value={value.values[field.name] ?? ""}
              onChange={(event) =>
                onChange({
                  ...value,
                  values: { ...value.values, [field.name]: event.target.value },
                })
              }
              aria-invalid={!!error}
              disabled={disabled}
            />
            {stored && (
              <FieldDescription>
                {hint ? t("secretUnchanged", { hint }) : t("secretUnchangedNoHint")}
              </FieldDescription>
            )}
            {existing && !existing.opens && secret && (
              <FieldDescription>{t("needsSecretHelp")}</FieldDescription>
            )}
            <FieldError>{error}</FieldError>
          </Field>
        );
      })}
    </>
  );
}
