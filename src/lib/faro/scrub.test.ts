import type { TransportItem } from "@grafana/faro-web-sdk";
import { describe, expect, it } from "vitest";
import { REDACTED, scrubItem, scrubText } from "./scrub";

const ORIGIN = "https://studio.example.com";
const PATIENT_URL = `${ORIGIN}/acme/workspaces/ws_1/patients/MRN-0042?q=Jane%20Doe#facts`;
const PATIENT_ROUTE = "/[org]/workspaces/[workspace]/patients/[patientId]";
const JWT = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJqYW5lIn0.c2lnbmF0dXJl";
const CHAT_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

/** Every string anywhere in `value`. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}

function item(payload: unknown, page = PATIENT_URL): TransportItem {
  return {
    type: "exception",
    payload,
    meta: {
      app: { name: "Studio", version: "1.2.3" },
      page: { id: "page", url: page },
      view: { name: PATIENT_ROUTE },
      browser: { userAgent: "Mozilla/5.0 (Macintosh) Chrome/120.0.0.0 Safari/537.36" },
    },
  } as TransportItem;
}

describe("scrubText", () => {
  it.each([
    [PATIENT_URL, `${ORIGIN}${PATIENT_ROUTE}`],
    [
      "GET /acme/workspaces/ws_1/patients/MRN-0042/resolutions failed",
      "GET /[org]/workspaces/[workspace]/patients/[patientId]/resolutions failed",
    ],
    [
      `"/acme/workspaces/ws_1/patients/MRN-0042/chats/${CHAT_ID}"`,
      `"/[org]/workspaces/[workspace]/patients/[patientId]/chats/[id]"`,
    ],
    ["/acme/workspaces/ws_1/patients/Jane-Doe/notes", "/[unmatched]"],
    [`Bearer ${JWT}`, "Bearer [token]"],
    [`token ${JWT} expired`, "token [token] expired"],
    ["Basic YWxpY2U6c2VjcmV0", "Basic [token]"],
    ["sent to jane.doe+chart@example.org", "sent to [email]"],
    [`chat ${CHAT_ID} not found`, "chat [id] not found"],
    ["Patient/pat-12345 not found", "Patient/[id] not found"],
    [
      "GET:/acme/workspaces/prod/patients/p-777",
      "GET:/[org]/workspaces/[workspace]/patients/[patientId]",
    ],
    [
      "failed for acme/workspaces/prod/patients/p-777",
      "failed for [org]/workspaces/[workspace]/patients/[patientId]",
    ],
    [
      "next=%2Facme%2Fworkspaces%2Fprod%2Fpatients%2Fp-777",
      "next=/[org]/workspaces/[workspace]/patients/[patientId]",
    ],
    [
      "/_next/../acme/workspaces/prod/patients/p-777",
      "/[org]/workspaces/[workspace]/patients/[patientId]",
    ],
    ["record 5f8d0a3b9c1e2f4a6b7c8d9e", "record [id]"],
  ])("scrubs %j", (text, scrubbed) => {
    expect(scrubText(text)).toBe(scrubbed);
  });

  it("keeps Next's asset paths so stacks map to source, without their query", () => {
    expect(scrubText(`${ORIGIN}/_next/static/chunks/app/page-1a2b.js?dpl=abc`)).toBe(
      `${ORIGIN}/_next/static/chunks/app/page-1a2b.js`,
    );
  });

  it("keeps the hash in a Next chunk name", () => {
    const chunk = `${ORIGIN}/_next/static/chunks/app/%5Borg%5D/page-abc123def4567890.js`;
    expect(scrubText(chunk)).toBe(chunk);
  });

  it("leaves a route pattern as it is", () => {
    expect(scrubText("/[unmatched]")).toBe("/[unmatched]");
    expect(scrubText(PATIENT_ROUTE)).toBe(PATIENT_ROUTE);
  });

  it("leaves prose, ratios and user agents alone", () => {
    for (const text of ["Failed to load and/or parse", "50/50", "Chrome/120.0.0.0 Safari/537.36"]) {
      expect(scrubText(text)).toBe(text);
    }
  });

  it("keeps a third-party origin but none of its path", () => {
    expect(scrubText("https://idp.example.com/authorize/jane?state=abc")).toBe(
      "https://idp.example.com/[unmatched]",
    );
  });
});

describe("scrubItem", () => {
  it("drops an exception's message, and scrubs its stack and page", () => {
    const scrubbed = scrubItem(
      item({
        type: "Error",
        value: `Could not load ${PATIENT_URL} for jane.doe@example.org`,
        stacktrace: {
          frames: [
            {
              filename: `${ORIGIN}/_next/static/chunks/app/page.js`,
              function: "render",
              lineno: 1,
            },
          ],
        },
        context: { patientId: "MRN-0042", url: "/acme/workspaces/ws_1/patients/MRN-0042" },
      }),
    );

    expect(scrubbed.payload).toMatchObject({
      type: "Error",
      value: REDACTED,
      stacktrace: { frames: [{ filename: `${ORIGIN}/_next/static/chunks/app/page.js` }] },
      context: { url: PATIENT_ROUTE },
    });
    expect(scrubbed.meta.page?.url).toBe(`${ORIGIN}${PATIENT_ROUTE}`);
    expect(scrubbed.meta.browser?.userAgent).toContain("Chrome/120.0.0.0");
  });

  it("redacts values under credential-like keys", () => {
    const scrubbed = scrubItem(
      item({
        name: "fetch",
        attributes: {
          cookie: "session=abc",
          Authorization: "Bearer abc",
          "x-access-token": "abc",
          status: "401",
        },
      }),
    );

    expect(scrubbed.payload).toMatchObject({
      attributes: {
        cookie: REDACTED,
        Authorization: REDACTED,
        "x-access-token": REDACTED,
        status: "401",
      },
    });
  });

  it("scrubs span attributes in OTLP form", () => {
    const scrubbed = scrubItem(
      item({
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
                    attributes: [
                      { key: "http.url", value: { stringValue: PATIENT_URL } },
                      { key: "http.request.header.cookie", value: { stringValue: "a=b" } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }),
    );

    const span = (scrubbed.payload as { resourceSpans: [{ scopeSpans: [{ spans: [object] }] }] })
      .resourceSpans[0].scopeSpans[0].spans[0];
    expect(span).toEqual({
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      attributes: [
        { key: "http.url", value: { stringValue: `${ORIGIN}${PATIENT_ROUTE}` } },
        { key: "http.request.header.cookie", value: { stringValue: REDACTED } },
      ],
    });
  });

  it("scrubs keys as well as values", () => {
    const scrubbed = scrubItem(
      item({ attributes: { "/acme/workspaces/prod/patients/p-777": "x" } }),
    );

    expect(scrubbed.payload).toEqual({ attributes: { [PATIENT_ROUTE]: "x" } });
  });

  it("keeps only the element names of a web-vitals selector", () => {
    const payload = {
      element: "html>body>div#patient-Jane-Doe>span.name",
      interaction_target: "button[aria-label='Open Jane Doe']",
      largest_shift_target: "main>ul.list:nth-child(2)",
    };
    expect(scrubItem(item(payload)).payload).toEqual({
      element: "html>body>div>span",
      interaction_target: "button",
      largest_shift_target: "main>ul:nth-child(2)",
    });
  });

  it("leaves span timestamps as they are", () => {
    const span = {
      startTimeUnixNano: "1765998000123456789",
      endTimeUnixNano: "1765998000223456789",
    };
    expect(scrubItem(item({ span })).payload).toEqual({ span });
  });

  it("leaves trace and span ids as they are", () => {
    const scrubbed = scrubItem(
      item({ traceId: "4bf92f3577b34da6a3ce929d0e0e4736", spanId: "00f067aa0ba902b7" }),
    );

    expect(scrubbed.payload).toEqual({
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7",
    });
  });

  it("leaves no id, name, email or token anywhere in the item", () => {
    const scrubbed = scrubItem(
      item(
        {
          type: "Error",
          value: `Chat ${CHAT_ID} for MRN-0042 failed: Diabetes type 2, ${JWT}`,
          context: {
            href: `${ORIGIN}/acme/workspaces/ws_1/patients/MRN-0042/chats/${CHAT_ID}`,
            email: "jane.doe@example.org",
          },
        },
        `${ORIGIN}/acme/workspaces/ws_1/patients/MRN-0042/chats/${CHAT_ID}?q=Jane`,
      ),
    );

    const text = strings(scrubbed).join("\n");
    for (const leak of [
      CHAT_ID,
      JWT,
      "MRN-0042",
      "Diabetes",
      "jane.doe",
      "Jane",
      "acme",
      "ws_1",
      "q=",
    ]) {
      expect(text).not.toContain(leak);
    }
  });
});
