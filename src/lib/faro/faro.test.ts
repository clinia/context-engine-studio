import { describe, expect, it, vi } from "vitest";
import type { BrowserEnv } from "./config";
import type { FaroOptions } from "./faro";

type FaroConfig = {
  instrumentations: { options?: unknown }[];
  beforeSend: unknown;
  pageTracking: { generatePageId: (location: URL) => string };
  view: { name: string };
};

const PATIENT_URL = "https://studio.example.com/acme/workspaces/ws_1/patients/MRN-0042?q=Jane";
const PATIENT_ROUTE = "/[org]/workspaces/[workspace]/patients/[patientId]";

function fakeSdk() {
  const setView = vi.fn();
  const pushError = vi.fn();
  const initializeFaro = vi.fn<
    (config: FaroConfig) => { api: { setView: typeof setView; pushError: typeof pushError } }
  >(() => ({ api: { setView, pushError } }));
  const tracingOptions = vi.fn();
  const sdk = {
    initializeFaro,
    isInternalFaroOnGlobalObject: () => false,
    getWebInstrumentations: (options: unknown) => [{ name: "web", options }],
    InternalLoggerLevel: { ERROR: 1, VERBOSE: 4 },
  };
  const tracing = {
    TracingInstrumentation: class {
      constructor(options?: unknown) {
        tracingOptions(options);
      }
    },
  };
  const load = vi.fn(
    async () => [sdk, tracing] as unknown as Awaited<ReturnType<NonNullable<FaroOptions["load"]>>>,
  );
  return { load, initializeFaro, setView, pushError, tracingOptions };
}

/** A fresh copy of the module, since it starts Faro once per page. */
async function freshFaro() {
  vi.resetModules();
  return import("./faro");
}

function options(env: Partial<BrowserEnv>, load: FaroOptions["load"]): FaroOptions {
  return { env, location: new URL(PATIENT_URL) as unknown as Location, load };
}

const withUrl: Partial<BrowserEnv> = {
  FARO_URL: "http://localhost:12347/collect",
  STUDIO_VERSION: "1.2.3",
  FARO_ENVIRONMENT: "test",
};

describe("initialize", () => {
  it.each([
    ["no Faro config", {}],
    ["an empty FARO_URL", { FARO_URL: "" }],
  ])("loads no Faro code and sends nothing with %s", async (_, env) => {
    const faro = await freshFaro();
    const sdk = fakeSdk();

    await faro.initialize(options(env, sdk.load));
    faro.setView("/acme/workspaces/ws_1/patients/MRN-0042");

    expect(sdk.load).not.toHaveBeenCalled();
    expect(sdk.setView).not.toHaveBeenCalled();
  });

  it("starts once, tagged with the studio's version and named by route", async () => {
    const faro = await freshFaro();
    const sdk = fakeSdk();

    await Promise.all([
      faro.initialize(options(withUrl, sdk.load)),
      faro.initialize(options(withUrl, sdk.load)),
    ]);

    expect(sdk.initializeFaro).toHaveBeenCalledOnce();
    expect(sdk.initializeFaro.mock.calls[0][0]).toMatchObject({
      url: "http://localhost:12347/collect",
      app: { version: "1.2.3", release: "1.2.3", environment: "test" },
      view: { name: PATIENT_ROUTE },
      trackGeolocation: false,
    });
  });

  it("captures no console output, scrubs every event and names pages by route", async () => {
    const faro = await freshFaro();
    const sdk = fakeSdk();
    await faro.initialize(options(withUrl, sdk.load));
    const config = sdk.initializeFaro.mock.calls[0][0];

    expect(config.instrumentations[0].options).toEqual({ captureConsole: false });
    expect(config.beforeSend).toBeTypeOf("function");
    expect(config.pageTracking.generatePageId(new URL(PATIENT_URL))).toBe(PATIENT_ROUTE);
  });

  it("propagates trace headers to no other origin", async () => {
    const faro = await freshFaro();
    const sdk = fakeSdk();
    await faro.initialize(options(withUrl, sdk.load));

    expect(sdk.tracingOptions).toHaveBeenCalledWith(undefined);
  });

  it("reuses the Faro an earlier copy of the module started, after a hot reload", async () => {
    const faro = await freshFaro();
    const sdk = fakeSdk();
    const setView = vi.fn();
    const [loadedSdk, tracing] = await sdk.load();
    const started = {
      ...loadedSdk,
      isInternalFaroOnGlobalObject: () => true,
      faro: { api: { setView } },
    };
    await faro.initialize(options(withUrl, async () => [started, tracing] as never));
    faro.setView("/acme/workspaces/ws_1/patients/MRN-0042");

    expect(sdk.initializeFaro).not.toHaveBeenCalled();
    expect(setView).toHaveBeenCalledWith({ name: PATIENT_ROUTE });
  });

  it("names views after the route, not its ids", async () => {
    const faro = await freshFaro();
    const sdk = fakeSdk();
    await faro.initialize(options(withUrl, sdk.load));
    faro.setView("/acme/workspaces/ws_1/patients/MRN-0042/chats/abc");

    expect(sdk.setView).toHaveBeenCalledWith({ name: `${PATIENT_ROUTE}/chats/[id]` });
  });

  it("starts on the route shown before the SDK loaded", async () => {
    const faro = await freshFaro();
    const sdk = fakeSdk();
    faro.setView("/acme/workspaces/ws_1/patients/MRN-0042/chats/abc");
    await faro.initialize(options(withUrl, sdk.load));

    expect(sdk.initializeFaro.mock.calls[0]?.[0].view).toEqual({
      name: `${PATIENT_ROUTE}/chats/[id]`,
    });
  });

  it("reports an error a boundary caught", async () => {
    const faro = await freshFaro();
    const sdk = fakeSdk();
    const error = new Error("render failed");
    faro.reportError(error);
    await faro.initialize(options(withUrl, sdk.load));
    faro.reportError(error);

    expect(sdk.pushError).toHaveBeenCalledOnce();
    expect(sdk.pushError).toHaveBeenCalledWith(error);
  });
});
