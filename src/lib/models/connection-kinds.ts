/** One input in a connection form. A `secret` field is write-only: an empty value keeps the stored one. */
export type ConnectionField = {
  name: string;
  type: "text" | "secret";
  required: boolean;
  placeholder?: string;
};

/** A connection kind the settings page offers. */
export type ConnectionKind = {
  kind: string;
  fields: readonly ConnectionField[];
  /** Model ids offered when the provider's model list cannot be read. */
  suggestedModels: readonly string[];
  /** AI SDK provider options every chat on the kind uses. */
  chatProviderOptions?: Record<string, Record<string, { type: string }>>;
};

/**
 * The connection kinds the studio offers; a kind left out is refused.
 * TODO(CCE-1611): import each kind's fields from @clinia/ai once it exports them.
 */
export const CONNECTION_KINDS = [
  {
    kind: "anthropic",
    fields: [{ name: "api_key", type: "secret", required: true, placeholder: "sk-ant-..." }],
    suggestedModels: [
      "claude-opus-4-8",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
    ],
    chatProviderOptions: { anthropic: { thinking: { type: "adaptive" } } },
  },
  {
    kind: "openai",
    fields: [{ name: "api_key", type: "secret", required: true, placeholder: "sk-..." }],
    suggestedModels: ["gpt-5", "gpt-5-mini"],
  },
] as const satisfies readonly [ConnectionKind, ...ConnectionKind[]];

export type ConnectionKindName = (typeof CONNECTION_KINDS)[number]["kind"];

export function connectionKind(kind: string): ConnectionKind | undefined {
  return CONNECTION_KINDS.find((candidate: ConnectionKind) => candidate.kind === kind);
}
