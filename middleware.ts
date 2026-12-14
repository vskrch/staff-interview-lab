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
import { NextResponse, type NextRequest } from "next/server";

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

const PROVIDER_ORIGINS = "https://api.openai.com";

/** SPEC §11: scripts, fonts and connections are limited to the app itself. */
function contentSecurityPolicy(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self' ${PROVIDER_ORIGINS}`,
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; ");
}

export function middleware(request: NextRequest): Response | undefined {
  const denial = checkRequest({
    method: request.method,
    host: request.headers.get("host"),
    origin: request.headers.get("origin"),
    pathname: request.nextUrl.pathname,
  });

  if (denial !== null)
    return Response.json(denial.body, { status: denial.status });

  const nonce = crypto.randomUUID().replaceAll("-", "");
  const csp = contentSecurityPolicy(nonce);
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("content-security-policy", csp);
  requestHeaders.set("x-nonce", nonce);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("content-security-policy", csp);
  response.headers.set("x-frame-options", "DENY");
  response.headers.set("x-content-type-options", "nosniff");
  response.headers.set("referrer-policy", "no-referrer");
  response.headers.set(
    "permissions-policy",
    "microphone=(self), camera=(), geolocation=()",
  );
  return response;
}

export const config = {
  // Every path except Next's immutable static assets and the favicon.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
