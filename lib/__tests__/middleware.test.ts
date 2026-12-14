/**
 * @jest-environment node
 */
import { checkRequest, middleware } from "../../middleware";

type MiddlewareRequest = Parameters<typeof middleware>[0];

function request({
  method = "GET",
  host,
  origin,
  pathname = "/",
}: {
  method?: string;
  host?: string | null;
  origin?: string | null;
  pathname?: string;
}): MiddlewareRequest {
  const headers = new Headers();
  if (host !== undefined && host !== null) headers.set("host", host);
  if (origin !== undefined && origin !== null) headers.set("origin", origin);
  return {
    method,
    headers,
    nextUrl: { pathname },
  } as unknown as MiddlewareRequest;
}

describe("Host rule (every path)", () => {
  it("rejects evil.example:3000", () => {
    expect(
      checkRequest({ method: "GET", host: "evil.example:3000", origin: null }),
    ).toEqual(expect.objectContaining({ status: 403 }));
  });

  it("rejects a rebinding host that embeds the loopback name", () => {
    expect(
      checkRequest({
        method: "GET",
        host: "127.0.0.1.evil.example:3000",
        origin: null,
      }),
    ).toMatchObject({ body: { error: "forbidden_host" } });
  });

  it("rejects a missing Host", () => {
    expect(
      checkRequest({ method: "GET", host: null, origin: null }),
    ).toMatchObject({
      body: { error: "forbidden_host" },
    });
  });

  it.each([
    "localhost:3000",
    "127.0.0.1:3000",
    "localhost",
    "127.0.0.1",
    "[::1]:3000",
    "[::1]",
  ])("passes %s", (host) => {
    expect(checkRequest({ method: "GET", host, origin: null })).toBeNull();
  });

  it("applies to non-API pages too", () => {
    expect(
      checkRequest({
        method: "GET",
        host: "evil.example:3000",
        origin: null,
        pathname: "/",
      }),
    ).toMatchObject({ body: { error: "forbidden_host" } });
  });

  it("does not check Origin on GET", () => {
    expect(
      checkRequest({
        method: "GET",
        host: "127.0.0.1:3000",
        origin: "https://evil.example",
        pathname: "/api/sessions",
      }),
    ).toBeNull();
  });
});

describe("Origin rule (/api mutations only)", () => {
  it("rejects a POST with a foreign Origin", () => {
    expect(
      checkRequest({
        method: "POST",
        host: "127.0.0.1:3000",
        origin: "https://evil.example",
        pathname: "/api/sessions",
      }),
    ).toMatchObject({ status: 403, body: { error: "forbidden_origin" } });
  });

  it("rejects a POST with no Origin", () => {
    expect(
      checkRequest({
        method: "POST",
        host: "127.0.0.1:3000",
        origin: null,
        pathname: "/api/sessions",
      }),
    ).toMatchObject({ body: { error: "forbidden_origin" } });
  });

  it("rejects a DELETE with a foreign Origin", () => {
    expect(
      checkRequest({
        method: "DELETE",
        host: "127.0.0.1:3000",
        origin: "http://localhost:3000",
        pathname: "/api/sessions/abc",
      }),
    ).not.toBeNull();
    expect(
      checkRequest({
        method: "DELETE",
        host: "127.0.0.1:3000",
        origin: "https://evil.example",
        pathname: "/api/sessions/abc",
      }),
    ).toMatchObject({ body: { error: "forbidden_origin" } });
  });

  it.each(["PUT", "PATCH"])("rejects a %s with a foreign Origin", (method) => {
    expect(
      checkRequest({
        method,
        host: "127.0.0.1:3000",
        origin: "https://evil.example",
        pathname: "/api/sessions/abc",
      }),
    ).not.toBeNull();
  });

  it("rejects a loopback Origin on a different port", () => {
    expect(
      checkRequest({
        method: "POST",
        host: "127.0.0.1:3000",
        origin: "http://127.0.0.1:8080",
        pathname: "/api/sessions",
      }),
    ).toMatchObject({ body: { error: "forbidden_origin" } });
  });

  it('rejects an opaque "null" Origin', () => {
    expect(
      checkRequest({
        method: "POST",
        host: "127.0.0.1:3000",
        origin: "null",
        pathname: "/api/sessions",
      }),
    ).not.toBeNull();
  });

  it.each([
    "http://127.0.0.1:3000",
    "http://localhost:3000",
    "http://[::1]:3000",
  ])("accepts a matching loopback Origin %s", (origin) => {
    const host = new URL(origin).host;
    expect(
      checkRequest({ method: "POST", host, origin, pathname: "/api/sessions" }),
    ).toBeNull();
  });

  it("applies to every HTTP method that mutates, but not to GET", () => {
    expect(
      checkRequest({
        method: "POST",
        host: "localhost:3000",
        origin: "https://evil.example",
        pathname: "/api/sessions",
      }),
    ).not.toBeNull();
    expect(
      checkRequest({
        method: "GET",
        host: "localhost:3000",
        origin: "https://evil.example",
        pathname: "/api/sessions",
      }),
    ).toBeNull();
  });

  it("does not apply outside /api, so route tests can POST without Origin", () => {
    expect(
      checkRequest({
        method: "POST",
        host: "127.0.0.1:3000",
        origin: null,
        pathname: "/interview/abc",
      }),
    ).toBeNull();
    expect(
      checkRequest({
        method: "POST",
        host: "127.0.0.1:3000",
        origin: "https://evil.example",
        pathname: "/",
      }),
    ).toBeNull();
  });

  it("does not treat /apiary as an API path", () => {
    expect(
      checkRequest({
        method: "POST",
        host: "127.0.0.1:3000",
        origin: null,
        pathname: "/apiary",
      }),
    ).toBeNull();
  });

  it("defaults the path to /api so a caller cannot skip the Origin rule", () => {
    expect(
      checkRequest({ method: "POST", host: "127.0.0.1:3000", origin: null }),
    ).toMatchObject({ body: { error: "forbidden_origin" } });
  });
});

describe("middleware", () => {
  it("returns a 403 JSON response for a foreign Host", async () => {
    const response = middleware(request({ host: "evil.example:3000" }));

    expect(response).toBeInstanceOf(Response);
    expect(response?.status).toBe(403);
    await expect(response?.json()).resolves.toMatchObject({
      error: "forbidden_host",
    });
  });

  it("returns a 403 for an API POST without Origin", async () => {
    const response = middleware(
      request({
        method: "POST",
        host: "127.0.0.1:3000",
        pathname: "/api/sessions",
      }),
    );

    expect(response?.status).toBe(403);
    await expect(response?.json()).resolves.toMatchObject({
      error: "forbidden_origin",
    });
  });

  it("passes a same-origin API POST through with a CSP nonce", () => {
    const response = middleware(
      request({
        method: "POST",
        host: "127.0.0.1:3000",
        origin: "http://127.0.0.1:3000",
        pathname: "/api/sessions",
      }),
    );
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-security-policy")).toContain(
      "script-src 'self' 'nonce-",
    );
    expect(response?.headers.get("content-security-policy")).toContain(
      "font-src 'self'",
    );
    expect(response?.headers.get("x-frame-options")).toBe("DENY");
    expect(response?.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response?.headers.get("permissions-policy")).toBe(
      "microphone=(self), camera=(), geolocation=()",
    );
  });

  it("allows only self and the provider origins in the CSP", () => {
    const response = middleware(
      request({ pathname: "/api/sessions", host: "127.0.0.1:3000" }),
    );
    const csp = response?.headers.get("content-security-policy") ?? "";
    const directive = (name: string): string[] => {
      const found = csp
        .split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${name} `));
      return found ? found.split(/\s+/).slice(1) : [];
    };
    expect(directive("font-src")).toEqual(["'self'"]);
    const script = directive("script-src");
    expect(script[0]).toBe("'self'");
    expect(script.filter((token) => token.startsWith("'nonce-"))).toHaveLength(
      1,
    );
    expect(script.filter((token) => token.startsWith("http"))).toEqual([]);
    expect(script.filter((token) => token.startsWith("'strict"))).toEqual([
      "'strict-dynamic'",
    ]);
    const connect = directive("connect-src");
    expect(connect[0]).toBe("'self'");
    expect(connect.slice(1).sort()).toEqual(["https://api.openai.com"]);
  });
});
