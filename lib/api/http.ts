/** Small server helpers shared by API routes. */
import { createLogger } from "@/lib/logger";
import { ContentError } from "@/lib/interview/content";
import { LedgerError } from "@/lib/interview/store";

const log = createLogger();

export function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

export function failure(
  status: number,
  error: string,
  message: string,
  extra: Record<string, unknown> = {},
): Response {
  return json({ error, message, ...extra }, status);
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export async function readJson(request: Request): Promise<unknown> {
  let text: string;
  try {
    text = await request.text();
  } catch {
    throw new ApiError(400, "invalid_request", "Cannot read the request body");
  }
  if (text.trim() === "") {
    throw new ApiError(400, "invalid_request", "A JSON body is required");
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError(400, "invalid_request", "The body is not valid JSON");
  }
}

export function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ApiError(
      400,
      "invalid_request",
      "The body must be a JSON object",
    );
  }
  return value as Record<string, unknown>;
}

export function requireString(
  record: Record<string, unknown>,
  field: string,
): string {
  const value = record[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new ApiError(
      400,
      "invalid_request",
      `${field} must be a non-empty string`,
    );
  }
  return value;
}

export function optionalString(
  record: Record<string, unknown>,
  field: string,
): string | undefined {
  const value = record[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new ApiError(
      400,
      "invalid_request",
      `${field} must be a non-empty string`,
    );
  }
  return value;
}

export function clientIdFrom(
  request: Request,
  body?: Record<string, unknown>,
): string {
  const url = new URL(request.url);
  const fromQuery = url.searchParams.get("clientId");
  const fromBody = body?.clientId;
  const value =
    fromQuery ?? (typeof fromBody === "string" ? fromBody : undefined);
  if (!value) {
    throw new ApiError(400, "invalid_request", "clientId is required");
  }
  return value;
}

/** Map a known domain error to the SPEC §13 error shape. */
export function toResponse(error: unknown): Response {
  if (error instanceof ApiError) {
    return failure(error.status, error.code, error.message, error.extra);
  }
  if (error instanceof LedgerError) {
    return failure(error.status, error.code, error.message, error.extra);
  }
  if (error instanceof ContentError) {
    return failure(400, "invalid_request", error.message);
  }
  log.error("api_unhandled_error", {
    error: error instanceof Error ? error : String(error),
  });
  return failure(500, "internal_error", "Unexpected error");
}
