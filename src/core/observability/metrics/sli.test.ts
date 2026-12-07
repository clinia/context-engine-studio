import { describe, expect, it } from "vitest";
import { signInErrorType } from "./attributes";
import { capturingMetrics } from "./capture.fixture";
import { CHAT_TIME_TO_FIRST_TOKEN_BUCKETS, CHAT_TURN_DURATION_BUCKETS } from "./names";

describe("recordSignInStart", () => {
  it.each(["redirected", "provider_unavailable"] as const)("counts a %s start", async (start) => {
    const { metrics, counted } = capturingMetrics();

    metrics.sli.recordSignInStart({ start });

    await expect(counted()).resolves.toEqual([
      {
        name: "clinia.studio.auth.sign_in.starts",
        value: 1,
        attributes: { "studio.sign_in.start": start },
      },
    ]);
  });
});

describe("recordSignInCompletion", () => {
  it("counts a served callback without an error type", async () => {
    const { metrics, counted } = capturingMetrics();

    metrics.sli.recordSignInCompletion({ outcome: "served" });

    await expect(counted()).resolves.toEqual([
      {
        name: "clinia.studio.auth.sign_in.completions",
        value: 1,
        attributes: { "sli.outcome": "served" },
      },
    ]);
  });

  it("counts a failed callback with its error type", async () => {
    const { metrics, counted } = capturingMetrics();

    metrics.sli.recordSignInCompletion({ outcome: "failed", errorType: "state_mismatch" });

    await expect(counted()).resolves.toEqual([
      {
        name: "clinia.studio.auth.sign_in.completions",
        value: 1,
        attributes: { "sli.outcome": "failed", "error.type": "state_mismatch" },
      },
    ]);
  });
});

describe("recordTokenRefresh", () => {
  it("counts served and failed refreshes apart", async () => {
    const { metrics, counted } = capturingMetrics();

    metrics.sli.recordTokenRefresh({ outcome: "served" });
    metrics.sli.recordTokenRefresh({ outcome: "failed", errorType: "refused" });

    await expect(counted()).resolves.toEqual([
      {
        name: "clinia.studio.auth.token.refreshes",
        value: 1,
        attributes: { "sli.outcome": "served" },
      },
      {
        name: "clinia.studio.auth.token.refreshes",
        value: 1,
        attributes: { "sli.outcome": "failed", "error.type": "refused" },
      },
    ]);
  });
});

describe("recordWorkspaceSwitch", () => {
  it("labels a switch with the workspace it selected", async () => {
    const { metrics, counted } = capturingMetrics();

    metrics.sli.recordWorkspaceSwitch({ outcome: "served", tenantId: "ws1" });

    await expect(counted()).resolves.toEqual([
      {
        name: "clinia.studio.workspace.switches",
        value: 1,
        attributes: { "sli.outcome": "served", "tenant.id": "ws1" },
      },
    ]);
  });

  it("labels a rejected switch with no workspace, and a failed one with its error type", async () => {
    const { metrics, counted } = capturingMetrics();

    metrics.sli.recordWorkspaceSwitch({ outcome: "served" });
    metrics.sli.recordWorkspaceSwitch({ outcome: "failed", errorType: "workspaces_unavailable" });

    await expect(counted()).resolves.toEqual([
      expect.objectContaining({ attributes: { "sli.outcome": "served" } }),
      expect.objectContaining({
        attributes: { "sli.outcome": "failed", "error.type": "workspaces_unavailable" },
      }),
    ]);
  });
});

describe("recordChatTurn", () => {
  it("records a turn's duration under its tenant, end, outcome and tools", async () => {
    const { metrics, measured } = capturingMetrics();

    metrics.sli.recordChatTurn({
      tenantId: "ws1",
      end: "completed",
      outcome: "served",
      tools: "available",
      duration: 4.2,
    });

    await expect(measured()).resolves.toEqual([
      {
        name: "clinia.studio.chat.turn.duration",
        unit: "s",
        count: 1,
        sum: 4.2,
        boundaries: [...CHAT_TURN_DURATION_BUCKETS],
        attributes: {
          "tenant.id": "ws1",
          "studio.chat.end": "completed",
          "sli.outcome": "served",
          "studio.chat.tools": "available",
        },
      },
    ]);
  });

  it("leaves the tools label off a turn rejected before the tools opened", async () => {
    const { metrics, measured } = capturingMetrics();

    metrics.sli.recordChatTurn({
      tenantId: "ws1",
      end: "rejected",
      outcome: "served",
      duration: 0.01,
    });

    await expect(measured()).resolves.toEqual([
      expect.objectContaining({
        attributes: { "tenant.id": "ws1", "studio.chat.end": "rejected", "sli.outcome": "served" },
      }),
    ]);
  });
});

describe("recordChatTimeToFirstToken", () => {
  it("records the time to the first token under its tenant and tools", async () => {
    const { metrics, measured } = capturingMetrics();

    metrics.sli.recordChatTimeToFirstToken({
      tenantId: "ws1",
      tools: "unavailable",
      duration: 1.5,
    });

    await expect(measured()).resolves.toEqual([
      {
        name: "clinia.studio.chat.time_to_first_token",
        unit: "s",
        count: 1,
        sum: 1.5,
        boundaries: [...CHAT_TIME_TO_FIRST_TOKEN_BUCKETS],
        attributes: { "tenant.id": "ws1", "studio.chat.tools": "unavailable" },
      },
    ]);
  });
});

describe("signInErrorType", () => {
  it.each([
    ["access_denied", "access_denied"],
    ["state_mismatch", "state_mismatch"],
    ["invalid_callback_request", "invalid_callback_request"],
    ["internal_server_error", "internal_server_error"],
    ["account_hook_binding_conflict", "account_hook_binding_conflict"],
    ["user_hook_selection_conflict", "user_hook_selection_conflict"],
    ["session_hook_user_conflict", "session_hook_user_conflict"],
    ["invalid_callback", "other"],
    ["something_new", "other"],
    [null, "other"],
  ])("maps %s to %s", (error, expected) => {
    expect(signInErrorType(error)).toBe(expected);
  });
});
