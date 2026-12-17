import { defaults, type Options } from "@nosecone/next";

const NEXT_DIRECTIVES = defaults.contentSecurityPolicy.directives;

/**
 * Nosecone options for the security headers of every page; each `nosecone()` call makes a new nonce.
 * - The CSP runs only scripts carrying the request's nonce, and what they load (`'strict-dynamic'`).
 * - `connect-src` adds the origin of `faroUrl` when it is set.
 * - `img-src` adds the origins of `issuerUrl` and `avatarOrigins`, which serve users' avatars.
 * - Requests are not upgraded to https, so a studio served over plain http keeps working.
 */
export function securityHeaderOptions({
  faroUrl,
  issuerUrl,
  avatarOrigins = [],
}: {
  faroUrl?: string;
  issuerUrl?: string;
  avatarOrigins?: string[];
}): Options {
  const collector = originOf(faroUrl);
  const avatars = [issuerUrl, ...avatarOrigins].map(originOf).filter((origin) => !!origin);

  return {
    ...defaults,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        // Includes `'unsafe-eval'` in development, which React uses to rebuild server error stacks.
        scriptSrc: [...NEXT_DIRECTIVES.scriptSrc, "'strict-dynamic'"],
        styleSrc: NEXT_DIRECTIVES.styleSrc,
        imgSrc: [...NEXT_DIRECTIVES.imgSrc, ...new Set(avatars)],
        fontSrc: NEXT_DIRECTIVES.fontSrc,
        mediaSrc: NEXT_DIRECTIVES.mediaSrc,
        manifestSrc: NEXT_DIRECTIVES.manifestSrc,
        connectSrc: collector
          ? [...NEXT_DIRECTIVES.connectSrc, collector]
          : NEXT_DIRECTIVES.connectSrc,
        frameSrc: ["'self'"],
        workerSrc: NEXT_DIRECTIVES.workerSrc,
        objectSrc: NEXT_DIRECTIVES.objectSrc,
        baseUri: NEXT_DIRECTIVES.baseUri,
        frameAncestors: NEXT_DIRECTIVES.frameAncestors,
        upgradeInsecureRequests: false,
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
    referrerPolicy: { policy: ["strict-origin-when-cross-origin"] },
    xFrameOptions: { action: "deny" },
  };
}

function originOf(url: string | undefined): `${string}://${string}.${string}` | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).origin as `${string}://${string}.${string}`;
  } catch {
    return undefined;
  }
}
