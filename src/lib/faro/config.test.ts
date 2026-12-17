import { describe, expect, it } from "vitest";
import { browserEnvScript } from "./config";

describe("browserEnvScript", () => {
  it("sets window.__ENV__ without letting a value close the script tag", () => {
    const script = browserEnvScript({
      FARO_URL: "",
      FARO_NAME: "</script><script>alert(1)</script>",
      FARO_NAMESPACE: "",
      FARO_ENVIRONMENT: "",
      FARO_DEBUG: false,
      STUDIO_VERSION: "1.2.3",
    });

    expect(script).not.toContain("</script>");
    const window: { __ENV__?: unknown } = {};
    new Function("window", script)(window);
    expect(window.__ENV__).toMatchObject({ FARO_NAME: "</script><script>alert(1)</script>" });
  });
});
