/**
 * Host and Origin gate for every request (SPEC §11, PLAN T3).
 *
 * - Host must be a loopback name with an optional port, on every path. This
 *   blocks DNS rebinding to the local server.
 * - A mutating request (POST, PUT, PATCH, DELETE) to `/api/**` must carry a
 *   loopback Origin matching the Host. This stops another page open in the
 *   same browser from spending the API budget.
 * - The Origin rule is scoped to `/api/**` because route-handler tests in
 *   other lanes call the handlers with `new Request(...)` objects that have no
 *   Origin header; the Host rule still covers every path.
 *
 * `checkRequest` is pure so the rules can be tested without Next internals.
 */
import type { NextRequest } from "next/server";

export type DenialReason = "forbidden_host" | "forbidden_origin";

export interface Denial {
  status: 403;
  body: { error: DenialReason; message: string };
}

export interface RequestInfo {
  method: string;
  host: string | null;
  origin: string | null;
  /** Request path. Defaults to `/api` so the Origin rule applies when omitted. */
  pathname?: string;
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const LOOPBACK_PATTERN =
  /^(?:\[(::1|0:0:0:0:0:0:0:1)\]|(localhost|127\.0\.0\.1))(?::(\d{1,5}))?$/i;

interface ParsedHost {
  hostname: string;
  port: string | null;
}

function parseHost(value: string | null): ParsedHost | null {
  if (value === null) return null;
  const match = LOOPBACK_PATTERN.exec(value.trim());
  if (match === null) return null;
  const [, v6, name, port] = match;
  const hostname = v6 === undefined ? name?.toLowerCase() : "[::1]";
  if (hostname === undefined) return null;
  return { hostname, port: port ?? null };
}

function parseOrigin(origin: string): URL | null {
  const url = new URL(origin);
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return url;
}

function portMatches(host: ParsedHost, origin: URL): boolean {
  if (host.port === null) return true;
  if (origin.port !== "") return origin.port === host.port;
  // A default origin port (80/443) only matches a Host on that same port.
  return host.port === "80" || host.port === "443";
}

function hostAllowed(host: string | null): boolean {
  return parseHost(host) !== null;
}

function originAllowed(origin: string | null, host: string | null): boolean {
  if (origin === null) return false;
  const parsedHost = parseHost(host);
  if (parsedHost === null) return false;
  try {
    const parsedOrigin = parseOrigin(origin);
    if (parsedOrigin === null) return false;
    if (parsedOrigin.hostname.toLowerCase() !== parsedHost.hostname) {
      return false;
    }
    return portMatches(parsedHost, parsedOrigin);
  } catch {
    return false;
  }
}

function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

/**
 * Return the 403 to send, or `null` to let the request through.
 */
export function checkRequest({
  method,
  host,
  origin,
  pathname = "/api",
}: RequestInfo): Denial | null {
  if (!hostAllowed(host)) {
    return {
      status: 403,
      body: {
        error: "forbidden_host",
        message:
          "Host must be localhost or 127.0.0.1 (an optional port is allowed).",
      },
    };
  }

  if (
    MUTATING_METHODS.has(method.toUpperCase()) &&
    isApiPath(pathname) &&
    !originAllowed(origin, host)
  ) {
    return {
      status: 403,
      body: {
        error: "forbidden_origin",
        message:
          "Mutating API requests need a same-origin Origin header from localhost or 127.0.0.1.",
      },
    };
  }

  return null;
}

export function middleware(request: NextRequest): Response | undefined {
  const denial = checkRequest({
    method: request.method,
    host: request.headers.get("host"),
    origin: request.headers.get("origin"),
    pathname: request.nextUrl.pathname,
  });

  if (denial === null) return undefined;
  return Response.json(denial.body, { status: denial.status });
}

export const config = {
  // Every path except Next's immutable static assets and the favicon.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
