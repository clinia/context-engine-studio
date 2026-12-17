import type { Metadata } from "next";

import { nonce } from "@nosecone/next";
import { connection } from "next/server";
import { NextIntlClientProvider } from "next-intl";
import { Suspense } from "react";

import { Toaster } from "@/components/ui/sonner";
import { WorkspaceGate } from "@/components/workspace-gate";
import { env } from "@/core/config";
import { SERVICE_NAME, SERVICE_VERSION } from "@/core/observability/otlp";
import { FaroView } from "@/lib/faro";
import { browserEnvScript } from "@/lib/faro/config";
import "./globals.css";

export const metadata: Metadata = {
  title: "Clinia Studio",
  description:
    "Clinia Studio is a web application for managing and visualizing patient data, including facts, memories, relationships, and clinical events. It provides tools for browsing, searching, and analyzing patient information in a structured and narrative format.",
  manifest: "/site.webmanifest",
  // Clinia's favicon package: a light and a dark tile, picked by the browser's colour scheme.
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "48x48" },
      ...(["light", "dark"] as const).flatMap((theme) =>
        [16, 32].map((size) => ({
          url: `/favicon/${theme}/favicon-${size}x${size}.png`,
          type: "image/png",
          sizes: `${size}x${size}`,
          media: `(prefers-color-scheme: ${theme})`,
        })),
      ),
    ],
    apple: { url: "/favicon/light/apple-touch-icon.png", sizes: "180x180" },
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // A page rendered at build time has no request, so no CSP nonce, and the policy would block its
  // scripts; it would also bake in the build's `FARO_*` values.
  await connection();
  const cspNonce = await nonce();

  return (
    <html lang="en" className="h-full antialiased">
      <head>
        <script
          nonce={cspNonce}
          dangerouslySetInnerHTML={{
            __html: browserEnvScript({
              FARO_URL: env.FARO_URL ?? "",
              FARO_NAME: env.FARO_NAME ?? SERVICE_NAME,
              FARO_NAMESPACE: env.FARO_NAMESPACE ?? "",
              FARO_ENVIRONMENT: env.FARO_ENVIRONMENT ?? "",
              FARO_DEBUG: env.FARO_DEBUG,
              STUDIO_VERSION: SERVICE_VERSION,
            }),
          }}
        />
      </head>
      <body className="min-h-full">
        <NextIntlClientProvider>
          <Suspense>
            <WorkspaceGate>{children}</WorkspaceGate>
          </Suspense>
          {/* At the root so a toast raised just before a navigation outlives it. */}
          <Toaster closeButton />
        </NextIntlClientProvider>
        <Suspense>
          <FaroView />
        </Suspense>
      </body>
    </html>
  );
}
