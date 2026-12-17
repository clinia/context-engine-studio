import { CliniaError } from "@clinia/errorx";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ driver: undefined as unknown }));
vi.mock("@/core/request-scope", () => ({
  defineAction:
    (fn: (driver: unknown, ...args: unknown[]) => unknown) =>
    (...args: unknown[]) =>
      fn(state.driver, ...args),
}));

const { listPatients } = await import("./patients");

/** A driver whose engine answers the patient list with `status`, or fails to connect. */
function engineAnswering(status: number | Error) {
  state.driver = {
    getContextEngine: async () => {
      if (status instanceof Error) throw status;
      return {
        client: {
          http: {
            GET: async () => ({
              response: new Response(null, { status }),
              ...(status === 200
                ? { data: { data: [{ registryKey: "p1" }] } }
                : { error: { message: `status ${status}` } }),
            }),
          },
        },
      };
    },
  };
}

describe("listPatients", () => {
  it("lists the patients", async () => {
    engineAnswering(200);

    await expect(listPatients()).resolves.toEqual({ ok: true, data: [{ registryKey: "p1" }] });
  });

  it.each([
    ["a 401", 401],
    ["a 403", 403],
    ["no workspace token", new CliniaError("UNAUTHENTICATED", "no token")],
    ["a denied permission", new CliniaError("PERMISSION_DENIED", "denied")],
  ])("fails with engine_refused on %s", async (_, answer) => {
    engineAnswering(answer);

    await expect(listPatients()).resolves.toEqual({ ok: false, error: "engine_refused" });
  });

  it.each([
    ["a 500", 500],
    ["an unreachable engine", new Error("unreachable")],
  ])("fails with the message on %s", async (_, answer) => {
    engineAnswering(answer);

    await expect(listPatients()).resolves.toMatchObject({
      ok: false,
      error: expect.not.stringMatching(/^engine_refused$/),
    });
  });
});
