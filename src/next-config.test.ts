import { describe, expect, it } from "vitest";

import nextConfig from "../next.config";

describe("next config redirects", () => {
  it("sends the old settings routes to /models", async () => {
    const redirects = (await nextConfig.redirects?.()) ?? [];

    for (const source of ["/settings", "/settings/models"]) {
      expect(redirects).toContainEqual(
        expect.objectContaining({ source, destination: "/models", permanent: false }),
      );
    }
  });
});
