import "server-only";

import {
  SliOutcome,
  type ChatEnd,
  type ChatTools,
  type SliMetricsRecorder,
} from "@/core/observability/metrics";

export interface ChatTurnMetrics {
  /** Labels the turn with whether the engine's tools opened. */
  setTools(tools: ChatTools): void;
  /** Records the time to first token; only the first call records. */
  firstToken(): void;
  /**
   * Records the turn's duration; only the first call records.
   * - `outcome` defaults to `failed` for `errored` and to `served` for every other end.
   */
  end(end: ChatEnd, outcome?: SliOutcome): void;
}

export function startChatTurn(
  sli: SliMetricsRecorder,
  tenantId: string,
  now: () => number = () => performance.now(),
): ChatTurnMetrics {
  const startedAt = now();
  const seconds = () => (now() - startedAt) / 1000;
  let tools: ChatTools | undefined;
  let firstTokenSeen = false;
  let ended = false;
  return {
    setTools(value) {
      tools = value;
    },
    firstToken() {
      if (firstTokenSeen || !tools) return;
      firstTokenSeen = true;
      sli.recordChatTimeToFirstToken({ tenantId, tools, duration: seconds() });
    },
    end(end, outcome = end === "errored" ? SliOutcome.FAILED : SliOutcome.SERVED) {
      if (ended) return;
      ended = true;
      sli.recordChatTurn({ tenantId, end, outcome, tools, duration: seconds() });
    },
  };
}
