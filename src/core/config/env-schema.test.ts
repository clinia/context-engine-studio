import { describe, expect, it } from "vitest";
import { envSchema } from "./env-schema";

const SECRET_VALUE = "0123456789abcdef0123456789abcdef";

const required = {
  CLINIA_CONTEXT_ENGINE_API_URL: "https://engine.example.com",
};
const engineCredentials = {
  CLINIA_CONTEXT_ENGINE_OAUTH_CLIENT_ID: "id",
  CLINIA_CONTEXT_ENGINE_OAUTH_CLIENT_SECRET: "secret",
};
const signIn = {
  STUDIO_AUTH_ENABLED: "true",
  STUDIO_URL: "https://studio.example.com",
  STUDIO_AUTH_ISSUER: "https://idp.example.com",
  STUDIO_AUTH_CLIENT_ID: "studio",
  STUDIO_AUTH_CLIENT_SECRET: "secret",
  STUDIO_AUTH_COOKIE_SECRET: SECRET_VALUE,
};

/** The variables `envSchema` rejects, each with its message. */
function problems(env: Record<string, string>): Record<string, string> {
  const result = envSchema.safeParse(env);
  if (result.success) return {};
  return Object.fromEntries(result.error.issues.map((i) => [i.path.join("."), i.message]));
}

describe("envSchema", () => {
  describe("engine authentication", () => {
    it("requires the engine credentials", () => {
      const found = problems(required);
      expect(Object.keys(found)).toEqual([
        "CLINIA_CONTEXT_ENGINE_OAUTH_CLIENT_ID",
        "CLINIA_CONTEXT_ENGINE_OAUTH_CLIENT_SECRET",
      ]);
      expect(found.CLINIA_CONTEXT_ENGINE_OAUTH_CLIENT_ID).toContain(
        "CLINIA_CONTEXT_ENGINE_INSECURE=true",
      );
    });

    it("accepts the engine credentials", () => {
      const env = envSchema.parse({ ...required, ...engineCredentials });
      expect(env).toMatchObject({
        STUDIO_AUTH_ENABLED: false,
        CLINIA_CONTEXT_ENGINE_INSECURE: false,
      });
    });

    it("needs no credentials in insecure mode, and drops any that are set", () => {
      const env = envSchema.parse({
        ...required,
        ...engineCredentials,
        CLINIA_CONTEXT_ENGINE_INSECURE: "true",
      });
      expect(env).toMatchObject({ CLINIA_CONTEXT_ENGINE_INSECURE: true });
      expect(env).not.toHaveProperty("CLINIA_CONTEXT_ENGINE_OAUTH_CLIENT_ID");
    });

    it("requires the engine URL", () => {
      expect(Object.keys(problems({ CLINIA_CONTEXT_ENGINE_INSECURE: "true" }))).toEqual([
        "CLINIA_CONTEXT_ENGINE_API_URL",
      ]);
    });

    it("needs neither the engine URL nor its credentials with sign-in on", () => {
      expect(problems(signIn)).toEqual({});
      expect(envSchema.parse(signIn)).not.toHaveProperty("CLINIA_CONTEXT_ENGINE_API_URL");
    });

    it("rejects both an issuer and a token URL for the engine", () => {
      const found = problems({
        ...required,
        ...engineCredentials,
        CLINIA_CONTEXT_ENGINE_OAUTH_ISSUER: "https://idp.example.com",
        CLINIA_CONTEXT_ENGINE_OAUTH_TOKEN_URL: "https://idp.example.com/token",
      });
      expect(found.CLINIA_CONTEXT_ENGINE_OAUTH_TOKEN_URL).toContain("Ambiguous OAuth config");
    });
  });

  describe("sign-in", () => {
    const base = { ...required, ...engineCredentials };

    it("ignores better-auth's variables while off", () => {
      expect(problems({ ...base, BETTER_AUTH_SECRET: SECRET_VALUE })).toEqual({});
    });

    it("names every missing sign-in variable", () => {
      expect(Object.keys(problems({ ...base, STUDIO_AUTH_ENABLED: "true" }))).toEqual([
        "STUDIO_URL",
        "STUDIO_AUTH_ISSUER",
        "STUDIO_AUTH_CLIENT_ID",
        "STUDIO_AUTH_CLIENT_SECRET",
        "STUDIO_AUTH_COOKIE_SECRET",
      ]);
    });

    it("accepts a complete configuration, with the engine variables still set", () => {
      expect(problems({ ...base, ...signIn })).toEqual({});
    });

    it.each([
      ["BETTER_AUTH_SECRET", "STUDIO_AUTH_COOKIE_SECRET"],
      ["BETTER_AUTH_SECRETS", "STUDIO_AUTH_COOKIE_SECRET"],
      ["AUTH_SECRET", "STUDIO_AUTH_COOKIE_SECRET"],
      ["BETTER_AUTH_URL", "STUDIO_URL"],
      ["BETTER_AUTH_TRUSTED_ORIGINS", "STUDIO_URL"],
    ])("refuses %s, pointing at %s", (name, replacement) => {
      expect(problems({ ...base, ...signIn, [name]: "set" })).toEqual({
        [name]: `Unset it; the studio reads ${replacement}.`,
      });
    });
  });
});
