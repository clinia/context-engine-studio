import type { Attributes, Meter } from "@opentelemetry/api";
import {
  type ChatEnd,
  type ChatTools,
  type IdentityCheckResult,
  MetricAttributes,
  type SignInErrorType,
  type SignInStart,
  SliOutcome,
  type TokenRefreshErrorType,
  type WorkspaceTokenMint,
  type WorkspaceTokenMintErrorType,
} from "./attributes";
import {
  CHAT_TIME_TO_FIRST_TOKEN_BUCKETS,
  CHAT_TIME_TO_FIRST_TOKEN_NAME,
  CHAT_TURN_DURATION_BUCKETS,
  CHAT_TURN_DURATION_NAME,
  DURATION_UNIT,
  IDENTITY_CHECKS_NAME,
  SIGN_IN_COMPLETIONS_NAME,
  SIGN_IN_STARTS_NAME,
  SLI_METER_NAME,
  TOKEN_REFRESHES_NAME,
  WORKSPACE_TOKEN_MINTS_NAME,
} from "./names";

export type Outcome<ErrorType extends string> =
  | { outcome: typeof SliOutcome.SERVED }
  | { outcome: typeof SliOutcome.FAILED; errorType: ErrorType };

/** A workspace token mint; `tenantId` is the workspace it was minted for. */
export type WorkspaceTokenMintSli = Outcome<WorkspaceTokenMintErrorType> & {
  mint: WorkspaceTokenMint;
  /** Absent for an `authorize` mint, which covers several workspaces. */
  tenantId?: string;
};

export interface SignInStartSli {
  start: SignInStart;
}

export interface ChatTurnSli {
  tenantId: string;
  end: ChatEnd;
  outcome: SliOutcome;
  /** Absent for a turn rejected before the engine's tools were opened. */
  tools?: ChatTools;
  /** In seconds. */
  duration: number;
}

export interface ChatTimeToFirstTokenSli {
  tenantId: string;
  tools: ChatTools;
  /** In seconds. */
  duration: number;
}

/** Every method is total: it never throws. */
export interface SliMetricsRecorder {
  readonly meterName: typeof SLI_METER_NAME;

  recordSignInStart(input: SignInStartSli): void;
  recordSignInCompletion(input: Outcome<SignInErrorType>): void;
  /** Call once per refresh of an expired login token, never for a token still valid. */
  recordTokenRefresh(input: Outcome<TokenRefreshErrorType>): void;
  /** Call once per mint request to the identity provider, never for a token kept fresh. */
  recordWorkspaceTokenMint(input: WorkspaceTokenMintSli): void;
  /** Call once per identity check, when it ends or cannot start. */
  recordIdentityCheck(input: { result: IdentityCheckResult }): void;
  /** Call once per chat request, when its stream ends or it is answered early. */
  recordChatTurn(input: ChatTurnSli): void;
  /** Call once per chat request, on the first text streamed. */
  recordChatTimeToFirstToken(input: ChatTimeToFirstTokenSli): void;
}

function outcomeLabels(input: Outcome<string>): Attributes {
  return {
    [MetricAttributes.SLI_OUTCOME]: input.outcome,
    ...(input.outcome === SliOutcome.FAILED && { [MetricAttributes.ERROR_TYPE]: input.errorType }),
  };
}

export function createSliMetricsRecorder(meter: Meter): SliMetricsRecorder {
  const signInStarts = meter.createCounter(SIGN_IN_STARTS_NAME);
  const signInCompletions = meter.createCounter(SIGN_IN_COMPLETIONS_NAME);
  const tokenRefreshes = meter.createCounter(TOKEN_REFRESHES_NAME);
  const workspaceTokenMints = meter.createCounter(WORKSPACE_TOKEN_MINTS_NAME);
  const identityChecks = meter.createCounter(IDENTITY_CHECKS_NAME);
  const chatTurnDuration = meter.createHistogram(CHAT_TURN_DURATION_NAME, {
    unit: DURATION_UNIT,
    advice: { explicitBucketBoundaries: [...CHAT_TURN_DURATION_BUCKETS] },
  });
  const chatTimeToFirstToken = meter.createHistogram(CHAT_TIME_TO_FIRST_TOKEN_NAME, {
    unit: DURATION_UNIT,
    advice: { explicitBucketBoundaries: [...CHAT_TIME_TO_FIRST_TOKEN_BUCKETS] },
  });

  return {
    meterName: SLI_METER_NAME,

    recordSignInStart({ start }) {
      signInStarts.add(1, { [MetricAttributes.SIGN_IN_START]: start });
    },

    recordSignInCompletion(input) {
      signInCompletions.add(1, outcomeLabels(input));
    },

    recordTokenRefresh(input) {
      tokenRefreshes.add(1, outcomeLabels(input));
    },

    recordWorkspaceTokenMint(input) {
      workspaceTokenMints.add(1, {
        ...outcomeLabels(input),
        [MetricAttributes.WORKSPACE_TOKEN_MINT]: input.mint,
        ...(input.tenantId !== undefined && { [MetricAttributes.TENANT_ID]: input.tenantId }),
      });
    },

    recordIdentityCheck({ result }) {
      identityChecks.add(1, {
        [MetricAttributes.SLI_OUTCOME]:
          result === "unavailable" || result === "unconfirmed"
            ? SliOutcome.FAILED
            : SliOutcome.SERVED,
        [MetricAttributes.IDENTITY_CHECK]: result,
      });
    },

    recordChatTurn({ tenantId, end, outcome, tools, duration }) {
      chatTurnDuration.record(duration, {
        [MetricAttributes.TENANT_ID]: tenantId,
        [MetricAttributes.CHAT_END]: end,
        [MetricAttributes.SLI_OUTCOME]: outcome,
        ...(tools !== undefined && { [MetricAttributes.CHAT_TOOLS]: tools }),
      });
    },

    recordChatTimeToFirstToken({ tenantId, tools, duration }) {
      chatTimeToFirstToken.record(duration, {
        [MetricAttributes.TENANT_ID]: tenantId,
        [MetricAttributes.CHAT_TOOLS]: tools,
      });
    },
  };
}

export const noopSliMetricsRecorder: SliMetricsRecorder = {
  meterName: SLI_METER_NAME,
  recordSignInStart: () => {},
  recordSignInCompletion: () => {},
  recordTokenRefresh: () => {},
  recordWorkspaceTokenMint: () => {},
  recordIdentityCheck: () => {},
  recordChatTurn: () => {},
  recordChatTimeToFirstToken: () => {},
};
