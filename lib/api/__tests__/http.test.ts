/** @jest-environment node */
import { ApiError, toResponse } from "../http";

describe("toResponse", () => {
  it("does not expose an unexpected error's message", async () => {
    const response = toResponse(
      new Error("provider failed with sk-proj-abcdef123456"),
    );
    expect(response.status).toBe(500);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({
      error: "internal_error",
      message: "Unexpected error",
    });
    expect(JSON.stringify(body)).not.toContain("sk-proj");
  });

  it("passes typed API errors through unchanged", async () => {
    const response = toResponse(
      new ApiError(409, "session_paused", "Session is paused", {
        retry: false,
      }),
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "session_paused",
      message: "Session is paused",
      retry: false,
    });
  });
});
