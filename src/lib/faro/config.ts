/** The server's runtime config the browser reads, rendered by the root layout. */
export type BrowserEnv = {
  FARO_URL: string;
  FARO_NAME: string;
  FARO_NAMESPACE: string;
  FARO_ENVIRONMENT: string;
  FARO_DEBUG: boolean;
  /** The studio's version, the `version` and `release` of every Faro event. */
  STUDIO_VERSION: string;
};

declare global {
  interface Window {
    __ENV__?: Partial<BrowserEnv>;
  }
}

/** The inline script that sets `window.__ENV__`, with `<` escaped so a value cannot end the tag. */
export function browserEnvScript(env: BrowserEnv): string {
  return `window.__ENV__=${JSON.stringify(env).replace(/</g, "\\u003c")}`;
}
