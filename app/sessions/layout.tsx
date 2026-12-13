import type React from "react";

/**
 * The history page fetches its rows in the browser. Prerendering its shell puts
 * build-time script tags in the HTML, and the per-request CSP nonce then blocks
 * every chunk. Rendering it per request keeps the nonce and the tags in sync.
 */
export const dynamic = "force-dynamic";

export default function SessionsLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
