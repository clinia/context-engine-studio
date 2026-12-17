import { describe, expect, it } from "vitest";
import { postgresPoolConfig } from "./connection";

describe("postgresPoolConfig", () => {
  it("names the Studio's sessions clinia-ce-studio", () => {
    expect(postgresPoolConfig("postgres://studio@localhost:5432/studio")).toEqual({
      connectionString: "postgres://studio@localhost:5432/studio",
      fallback_application_name: "clinia-ce-studio",
    });
  });
});
