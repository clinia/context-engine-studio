import { describe, expect, it } from "vitest";

import {
  continuePath,
  isLinkable,
  isUnderPath,
  modelsHref,
  orgHref,
  orgWorkspacesHref,
  parseOrgPath,
  parseScopedPath,
  patientHref,
  patientsHref,
  renamePatientPage,
  RESERVED_FIRST_SEGMENTS,
  scopeHref,
  isSelectionPath,
  withNext,
} from "./routes";

const SCOPE = { org: "acme", workspace: "ws1" };

describe("scopeHref", () => {
  it("prefixes the path with the scope", () => {
    expect(scopeHref(SCOPE)).toBe("/acme/workspaces/ws1");
    expect(scopeHref(SCOPE, "/patients")).toBe("/acme/workspaces/ws1/patients");
  });

  it("encodes each segment of the scope", () => {
    expect(scopeHref({ org: "a/b", workspace: "w s?" }, "/x")).toBe("/a%2Fb/workspaces/w%20s%3F/x");
  });
});

describe("patientsHref", () => {
  it("is the scope's patients list", () => {
    expect(patientsHref(SCOPE)).toBe("/acme/workspaces/ws1/patients");
  });
});

describe("patientHref", () => {
  it("is the patient root without a page", () => {
    expect(patientHref(SCOPE, "p1")).toBe("/acme/workspaces/ws1/patients/p1");
  });

  it.each([
    ["ingestions", "/acme/workspaces/ws1/patients/p1/ingestions"],
    ["resolutions", "/acme/workspaces/ws1/patients/p1/resolutions"],
    ["chats/c1", "/acme/workspaces/ws1/patients/p1/chats/c1"],
  ] as const)("opens the %s page", (page, href) => {
    expect(patientHref(SCOPE, "p1", page)).toBe(href);
  });

  it("encodes the registry key", () => {
    expect(patientHref(SCOPE, "mrn/1 2", "ingestions")).toBe(
      "/acme/workspaces/ws1/patients/mrn%2F1%202/ingestions",
    );
  });
});

describe("modelsHref", () => {
  it("is the organization's models page", () => {
    expect(modelsHref("acme")).toBe("/acme/models");
    expect(modelsHref("a b")).toBe("/a%20b/models");
  });
});

describe("parseScopedPath", () => {
  it.each([
    ["/acme/workspaces/ws1", ""],
    ["/acme/workspaces/ws1/", ""],
    ["/acme/workspaces/ws1/patients", "/patients"],
    ["/acme/workspaces/ws1/patients/p1/chats/c1", "/patients/p1/chats/c1"],
    ["/acme/workspaces/ws1/patients/", "/patients/"],
  ])("splits %s", (pathname, rest) => {
    expect(parseScopedPath(pathname)).toEqual({ scope: SCOPE, rest });
  });

  it("decodes the scope", () => {
    expect(parseScopedPath("/a%2Fb/workspaces/w%20s/patients")).toEqual({
      scope: { org: "a/b", workspace: "w s" },
      rest: "/patients",
    });
  });

  it.each([
    "/",
    "",
    "/acme",
    "/acme/",
    "/acme/ws1",
    "/acme/ws1/patients",
    "/acme/workspaces",
    "/acme/models",
    "acme/workspaces/ws1",
    "//workspaces/ws1",
    "/a%/workspaces/b",
    "/acme/workspaces/w%zz",
    "/.well-known/appspecific/com.chrome.devtools.json",
    "/.hidden/workspaces/ws1",
    "/robots.txt/workspaces/ws1",
  ])("is null for %j", (pathname) => {
    expect(parseScopedPath(pathname)).toBeNull();
  });

  it.each(RESERVED_FIRST_SEGMENTS)("is null under the reserved segment %s", (segment) => {
    expect(parseScopedPath(`/${segment}/workspaces/y`)).toBeNull();
  });

  it("round-trips scopeHref", () => {
    const scope = { org: "a b", workspace: "w/1" };
    expect(parseScopedPath(scopeHref(scope, "/patients"))).toEqual({ scope, rest: "/patients" });
  });
});

describe("orgHref", () => {
  it("is the organization's page", () => {
    expect(orgHref("a b")).toBe("/a%20b");
  });
});

describe("orgWorkspacesHref", () => {
  it("is the organization's workspaces page", () => {
    expect(orgWorkspacesHref("a b")).toBe("/a%20b/workspaces");
  });

  it("parses back as an organization path", () => {
    expect(parseOrgPath(orgWorkspacesHref("a b"))).toEqual({ org: "a b", rest: "/workspaces" });
    expect(parseScopedPath(orgWorkspacesHref("a b"))).toBeNull();
  });
});

describe("parseOrgPath", () => {
  it.each([
    ["/acme", { org: "acme", rest: "" }],
    ["/acme/", { org: "acme", rest: "" }],
    ["/acme/workspaces", { org: "acme", rest: "/workspaces" }],
    ["/acme/workspaces/", { org: "acme", rest: "/workspaces" }],
    ["/acme/models", { org: "acme", rest: "/models" }],
    ["/acme/models/connections", { org: "acme", rest: "/models/connections" }],
    ["/a%20b", { org: "a b", rest: "" }],
  ])("splits %s", (pathname, parsed) => {
    expect(parseOrgPath(pathname)).toEqual(parsed);
  });

  it.each([
    "/",
    "/acme/workspaces/ws1",
    "/acme/workspaces-x",
    "/acme/ws1",
    "/acme/models-x",
    "/a%",
    "/.hidden",
    "/robots.txt",
    "/sitemap.xml",
    "/a%2Eb",
  ])("is null for %j", (pathname) => {
    expect(parseOrgPath(pathname)).toBeNull();
  });

  it.each(RESERVED_FIRST_SEGMENTS)("is null for the reserved segment %s", (segment) => {
    expect(parseOrgPath(`/${segment}`)).toBeNull();
  });
});

describe("isLinkable", () => {
  const workspace = (slug: string, issuable = true) => ({ issuable, org: { slug } });

  it("accepts an issuable workspace under a slug", () => {
    expect(isLinkable(workspace("acme"))).toBe(true);
  });

  it.each([
    ["not issuable", workspace("acme", false)],
    ["under an empty slug", workspace("")],
    ["under a reserved slug", workspace("patients")],
    ["under a dotted slug", workspace("a.b")],
  ])("refuses a workspace %s", (_, candidate) => {
    expect(isLinkable(candidate)).toBe(false);
  });
});

describe("continuePath", () => {
  it.each(["/patients", "/patients/p1/ingestions", "/patients?q=a"])("keeps %s", (next) => {
    expect(continuePath(next)).toBe(next);
  });

  it.each([
    undefined,
    "",
    "/",
    "patients",
    "//example.test/x",
    "https://example.test/x",
    "/\\example.test",
    "/x?to=https://example.test",
    "/other",
    "/other/models",
    "/other/workspaces",
    "/other/workspaces/ws9/patients",
  ])("drops %j", (next) => {
    expect(continuePath(next)).toBe("");
  });
});

describe("isUnderPath", () => {
  it("matches the path and the paths below it", () => {
    expect(isUnderPath("/models", "/models")).toBe(true);
    expect(isUnderPath("/models/connections", "/models")).toBe(true);
  });

  it("does not match a sibling that shares the prefix", () => {
    expect(isUnderPath("/models-archive", "/models")).toBe(false);
    expect(isUnderPath("/", "/models")).toBe(false);
  });
});

describe("renamePatientPage", () => {
  it.each([
    ["/patients/p1/chat/c1", "/patients/p1/chats/c1"],
    ["/patients/p%201/chat/c1/x", "/patients/p%201/chats/c1/x"],
    ["/patients/p1/resolution", "/patients/p1/resolutions"],
    ["/patients/p1/resolution/x", "/patients/p1/resolutions/x"],
  ])("renames %s to %s", (rest, renamed) => {
    expect(renamePatientPage(rest)).toBe(renamed);
  });

  it.each([
    "/patients/p1/chats/c1",
    "/patients/p1/resolutions",
    "/patients/p1/chatter",
    "/patients/chat",
    "/patients/p1",
    "/api/patients/p1/chat",
    "",
  ])("leaves %s alone", (rest) => {
    expect(renamePatientPage(rest)).toBeNull();
  });
});

describe("isSelectionPath", () => {
  it.each([
    ["/", true],
    ["/acme/workspaces", true],
    ["/acme", false],
    ["/acme/models", false],
    ["/acme/workspaces/ws1/patients", false],
  ])("%s → %s", (path, expected) => {
    expect(isSelectionPath(path)).toBe(expected);
  });
});

describe("withNext", () => {
  it("adds a path the selection page can continue to", () => {
    expect(withNext("/acme/workspaces", "/patients/p1")).toBe(
      "/acme/workspaces?next=%2Fpatients%2Fp1",
    );
  });

  it.each([null, "", "//evil.example", "/acme/workspaces/ws1"])("leaves out %s", (next) => {
    expect(withNext("/", next)).toBe("/");
  });
});
