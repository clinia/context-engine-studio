import { withTrailingSlash } from "@/lib/url";

/** Console pages, relative to the issuer, which is also the console's base URL. */
const CONSOLE_PAGES = {
  home: "",
  account: "account",
  security: "account/security",
  signOut: "auth/sign-out",
} as const;

/** A console page's URL; keeps any path on `issuer`. */
export function consoleUrl(issuer: string, page: keyof typeof CONSOLE_PAGES = "home"): string {
  return new URL(CONSOLE_PAGES[page], withTrailingSlash(issuer)).href;
}
