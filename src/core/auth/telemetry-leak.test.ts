import { CliniaLogger } from "@clinia/observability/server";
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from "@opentelemetry/sdk-logs";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { applySetCookies } from "better-auth/cookies";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { capturingMetrics } from "@/core/observability/metrics/capture.fixture";
import { studioSpanProcessors } from "@/core/observability/span-processors";
import { createAuth } from "./auth";
import { handleProxyRequest } from "./proxy-handler";
import { handleAuthRequest } from "./route-handler";
import { startSignIn } from "./sign-in";
import { config, cookieHeader, fakeIdp, STUDIO } from "./testing/fake-idp";
import type { AuthTelemetry } from "./telemetry";
import type { Workspace, WorkspaceDirectory } from "./workspaces";
import { ok } from "@/lib/result";

const HOUR_MS = 60 * 60 * 1000;
const CODE = "authorization-code-0123456789";

/** Leaves workspace tokens out: the user has no workspace to mint one for. */
const noWorkspaces: WorkspaceDirectory = { list: async () => ok([]) };

function workspace(id: string): Workspace {
  return {
    id,
    name: id,
    url: `https://${id}.w.example.test`,
    status: "active",
    org: { id: "org1", name: "org1", slug: "org1" },
    issuable: true,
  };
}

/** The studio's span processors, logger and recorders, over in-memory exporters. */
function inMemoryTelemetry() {
  const spans = new InMemorySpanExporter();
  const tracer = new BasicTracerProvider({
    spanProcessors: [...studioSpanProcessors(), new SimpleSpanProcessor(spans)],
  }).getTracer("next.js");
  const logs = new InMemoryLogRecordExporter();
  const loggerProvider = new LoggerProvider({
    processors: [new SimpleLogRecordProcessor({ exporter: logs })],
  });
  const logger = new CliniaLogger(
    loggerProvider.getLogger("clinia.studio") as ConstructorParameters<typeof CliniaLogger>[0],
  );
  const { metrics, counted } = capturingMetrics();
  const telemetry: AuthTelemetry = { sli: metrics.sli, logger };

  const flush = () => loggerProvider.forceFlush();
  /** Every exported name, attribute and log body, as one string. */
  const exported = async () =>
    JSON.stringify({
      spans: spans.getFinishedSpans().map((span) => ({
        name: span.name,
        attributes: span.attributes,
        events: span.events,
      })),
      logs: logs.getFinishedLogRecords().map((record) => ({
        body: record.body,
        attributes: record.attributes,
      })),
      metrics: await counted(),
    });
  return { tracer, telemetry, spans, logs, flush, exported };
}

/** A request handled under a span shaped as Next's inbound one, which carries the path and query. */
async function asNext<T>(
  tracer: ReturnType<BasicTracerProvider["getTracer"]>,
  url: string,
  handle: () => Promise<T>,
): Promise<T> {
  const { pathname, search } = new URL(url);
  const span = tracer.startSpan("GET", {
    attributes: { "http.method": "GET", "http.target": `${pathname}${search}` },
  });
  try {
    return await handle();
  } finally {
    span.end();
  }
}

const cookieValues = (setCookies: string[]) =>
  setCookies.map((c) => c.split(";")[0].split("=").slice(1).join("=")).filter(Boolean);

describe("telemetry of the sign-in and refresh flows", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("exports no token, authorization code, state or cookie value", async () => {
    const idp = fakeIdp();
    vi.stubGlobal("fetch", idp.fetch);
    const { tracer, telemetry, spans, logs, flush, exported } = inMemoryTelemetry();
    const auth = createAuth(config, telemetry.logger);
    // The refreshes below run hours apart, with no page load to confirm the user in between.
    vi.spyOn(auth.api, "identityStale").mockResolvedValue(false);
    const secrets: string[] = [CODE, config.cookieSecret, config.oauth.clientSecret];

    const start = await startSignIn(auth, "/", telemetry.sli);
    const state = new URL(start.headers.get("Location")!).searchParams.get("state")!;
    secrets.push(state, ...cookieValues(start.headers.getSetCookie()));
    const callbackUrl = `${STUDIO}/auth/callback/clinia?code=${CODE}&state=${state}`;
    const callback = await asNext(tracer, callbackUrl, () =>
      handleAuthRequest(
        auth,
        new Request(callbackUrl, {
          headers: { cookie: cookieHeader(start.headers.getSetCookie()) },
        }),
        telemetry,
      ),
    );
    secrets.push(...cookieValues(callback.headers.getSetCookie()));
    const signedIn = cookieHeader(callback.headers.getSetCookie());

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + HOUR_MS);
    const refreshed = await asNext(tracer, `${STUDIO}/org1/workspaces/ws1/patients`, () =>
      handleProxyRequest(
        auth,
        noWorkspaces,
        new NextRequest(`${STUDIO}/org1/workspaces/ws1/patients`, {
          method: "POST",
          headers: { cookie: signedIn, "next-action": "abc" },
        }),
        telemetry,
      ),
    );
    secrets.push(...cookieValues(refreshed.headers.getSetCookie()));
    const afterRefresh = new Headers({ cookie: signedIn });
    applySetCookies(afterRefresh, refreshed.headers.getSetCookie());
    vi.setSystemTime(Date.now() + 2 * HOUR_MS);
    idp.fetch.mockImplementation(async () =>
      Response.json({ error: "invalid_grant" }, { status: 400 }),
    );
    await asNext(tracer, `${STUDIO}/org1/workspaces/ws1/patients?tab=chat`, () =>
      handleProxyRequest(
        auth,
        noWorkspaces,
        new NextRequest(`${STUDIO}/org1/workspaces/ws1/patients?tab=chat`, {
          method: "POST",
          headers: { cookie: afterRefresh.get("cookie")!, "next-action": "abc" },
        }),
        telemetry,
      ),
    );
    secrets.push(
      "login-access-token-1",
      "login-refresh-token-1",
      "login-access-token-2",
      "login-refresh-token-2",
    );

    await flush();
    expect(spans.getFinishedSpans().map((span) => span.attributes["http.target"])).toEqual([
      "/auth/callback/clinia",
      "/org1/workspaces/ws1/patients",
      "/org1/workspaces/ws1/patients?tab=chat",
    ]);
    expect(logs.getFinishedLogRecords().map((record) => record.body)).toEqual([
      "forwarding without a workspace token",
      "login token refresh failed",
      "login token unavailable",
      "forwarding without a workspace token",
    ]);
    const telemetryText = await exported();
    expect(telemetryText).toContain("clinia.studio.auth.token.refreshes");
    for (const secret of secrets) {
      expect(secret.length).toBeGreaterThan(8);
      expect(telemetryText).not.toContain(secret);
    }
  });

  it("exports no token, code, state or cookie value of a workspace authorization", async () => {
    const idp = fakeIdp();
    vi.stubGlobal("fetch", idp.fetch);
    const { tracer, telemetry, spans, logs, flush, exported } = inMemoryTelemetry();
    const auth = createAuth(config, telemetry.logger);
    const workspaces = [workspace("ws1"), workspace("ws2"), workspace("ws3")];
    const directory: WorkspaceDirectory = { list: async () => ok(workspaces) };
    idp.nonMembers.add(workspaces[1].url);
    const secrets: string[] = [config.cookieSecret, config.oauth.clientSecret];
    const start = await startSignIn(auth, "/", telemetry.sli);
    const signInState = new URL(start.headers.get("Location")!).searchParams.get("state")!;
    const signedIn = await auth.handler(
      new Request(`${STUDIO}/auth/callback/clinia?code=${CODE}&state=${signInState}`, {
        headers: { cookie: cookieHeader(start.headers.getSetCookie()) },
      }),
    );
    const browser = new Headers({ cookie: cookieHeader(signedIn.headers.getSetCookie()) });
    secrets.push(...cookieValues(signedIn.headers.getSetCookie()));

    // Refused for ws2, then granted for ws1 and ws3.
    for (const path of ["/org1/workspaces/ws1/patients", "/org1/workspaces/ws1/patients"]) {
      const redirect = await asNext(tracer, `${STUDIO}${path}`, () =>
        handleProxyRequest(
          auth,
          directory,
          new NextRequest(`${STUDIO}${path}`, { headers: browser }),
          telemetry,
        ),
      );
      applySetCookies(browser, redirect.headers.getSetCookie());
      const authorize = new URL(redirect.headers.get("Location")!);
      const callbackUrl = idp.authorize(authorize).headers.get("Location")!;
      const callbackParams = new URL(callbackUrl).searchParams;
      secrets.push(
        authorize.searchParams.get("state")!,
        authorize.searchParams.get("code_challenge")!,
        callbackParams.get("code")!,
        ...cookieValues(redirect.headers.getSetCookie()),
      );
      const callback = await asNext(tracer, callbackUrl, () =>
        handleAuthRequest(auth, new Request(callbackUrl, { headers: browser }), telemetry),
      );
      applySetCookies(browser, callback.headers.getSetCookie());
      secrets.push(...cookieValues(callback.headers.getSetCookie()));
    }
    const switched = await asNext(tracer, `${STUDIO}/org1/workspaces/ws3/patients`, () =>
      handleProxyRequest(
        auth,
        directory,
        new NextRequest(`${STUDIO}/org1/workspaces/ws3/patients`, { headers: browser }),
        telemetry,
      ),
    );
    expect(switched.headers.get("x-middleware-next")).toBe("1");
    expect(idp.workspaceReplays).toEqual([]);
    secrets.push(
      ...cookieValues(switched.headers.getSetCookie()),
      "workspace-access-token-1",
      "workspace-refresh-token-1",
      "workspace-access-token-2",
      "workspace-refresh-token-2",
    );

    await flush();
    expect(spans.getFinishedSpans().map((span) => span.attributes["http.target"])).toEqual([
      "/org1/workspaces/ws1/patients",
      "/auth/callback/clinia",
      "/org1/workspaces/ws1/patients",
      "/auth/callback/clinia",
      "/org1/workspaces/ws3/patients",
    ]);
    expect(logs.getFinishedLogRecords().map((record) => record.body)).toEqual([
      "workspace token mint refused",
      "switching workspace token",
    ]);
    const telemetryText = await exported();
    expect(telemetryText).toContain("clinia.studio.auth.workspace_token.mints");
    for (const secret of secrets) {
      expect(secret.length).toBeGreaterThan(8);
      expect(telemetryText).not.toContain(secret);
    }
  });

  it("strips the callback's query when the target is set after the span starts", async () => {
    const { tracer, spans } = inMemoryTelemetry();

    const span = tracer.startSpan("GET");
    span.setAttribute("http.target", `/auth/callback/clinia?code=${CODE}&state=some-state-value`);
    span.end();

    expect(spans.getFinishedSpans().map((ended) => ended.attributes["http.target"])).toEqual([
      "/auth/callback/clinia",
    ]);
  });
});
