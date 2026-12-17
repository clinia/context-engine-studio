import type { Faro } from "@grafana/faro-web-sdk";
import type { BrowserEnv } from "./config";
import { routePattern } from "./route-pattern";
import { scrubItem } from "./scrub";

type Sdk = typeof import("@grafana/faro-web-sdk");
type Tracing = typeof import("@grafana/faro-web-tracing");

export type FaroOptions = {
  env?: Partial<BrowserEnv>;
  location?: Location;
  /** Loads the SDK; called only when `FARO_URL` is set. */
  load?: () => Promise<[Sdk, Tracing]>;
};

let faro: Faro | undefined;
let started: Promise<void> | undefined;
// The route shown last, kept for a view set before the SDK has loaded.
let view: string | undefined;

function loadSdk() {
  return Promise.all([import("@grafana/faro-web-sdk"), import("@grafana/faro-web-tracing")]);
}

/**
 * Starts Grafana Faro once, from `window.__ENV__` by default.
 * - Without `FARO_URL`, loads no Faro code and sends nothing.
 * - Every event goes through {@link scrubItem}, and trace headers go to the page's own origin only.
 */
export function initialize(options: FaroOptions = {}): Promise<void> {
  return (started ??= start(options));
}

async function start({
  env = window.__ENV__,
  location = window.location,
  load = loadSdk,
}: FaroOptions): Promise<void> {
  const url = env?.FARO_URL;
  if (!url) return;

  const [sdk, { TracingInstrumentation }] = await load();
  // Already started by an earlier copy of this module, after a hot reload.
  if (sdk.isInternalFaroOnGlobalObject()) {
    faro = sdk.faro;
    return;
  }

  const version = env.STUDIO_VERSION || undefined;
  faro = sdk.initializeFaro({
    url,
    app: {
      name: env.FARO_NAME || "Clinia Context Engine Studio",
      namespace: env.FARO_NAMESPACE || "context-engine-studio",
      environment: env.FARO_ENVIRONMENT || process.env.NODE_ENV,
      version,
      release: version,
    },
    internalLoggerLevel:
      env.FARO_DEBUG === true ? sdk.InternalLoggerLevel.VERBOSE : sdk.InternalLoggerLevel.ERROR,
    instrumentations: [
      // Console output can hold patient data.
      ...sdk.getWebInstrumentations({ captureConsole: false }),
      new TracingInstrumentation(),
    ],
    pageTracking: { generatePageId: (page) => routePattern(page.href) },
    view: { name: view ?? routePattern(location.href) },
    trackGeolocation: false,
    beforeSend: scrubItem,
  });
}

/** Names the view after the route on screen, never its ids. Call it once the route has changed. */
export function setView(pathname: string): void {
  view = routePattern(pathname);
  faro?.api.setView({ name: view });
}

/**
 * Sends an error an `error.tsx` boundary caught: Faro only sees the errors nothing catches.
 * - Does nothing while Faro is off or still loading.
 */
export function reportError(error: Error): void {
  faro?.api.pushError(error);
}
