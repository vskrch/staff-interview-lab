import { getRuntime } from "@/lib/api/runtime";
import {
  asRecord,
  clientIdFrom,
  failure,
  json,
  readJson,
  toResponse,
} from "@/lib/api/http";
import { isClientEventType } from "@/lib/interview/events";

export const dynamic = "force-dynamic";

interface Params {
  params: Promise<{ id: string }>;
}

export async function POST(
  request: Request,
  context: Params,
): Promise<Response> {
  try {
    const { id } = await context.params;
    const { store } = getRuntime();
    const body = asRecord(await readJson(request));
    const clientId = clientIdFrom(request, body);
    const type = body.type;
    if (typeof type !== "string" || !isClientEventType(type)) {
      return failure(
        400,
        "invalid_request",
        "type must be a client event type",
      );
    }
    const eventId = body.eventId;
    if (typeof eventId !== "string") {
      return failure(400, "invalid_request", "eventId is required");
    }
    const expectedVersion =
      body.expectedVersion === undefined
        ? undefined
        : Number(body.expectedVersion);
    if (expectedVersion !== undefined && !Number.isInteger(expectedVersion)) {
      return failure(
        400,
        "invalid_request",
        "expectedVersion must be an integer",
      );
    }
    await store.beginRequest(id, clientId);
    const event = await store.append(id, {
      eventId,
      expectedVersion,
      type,
      payload: body.payload,
      origin: "client",
    });
    return json({ event });
  } catch (error) {
    return toResponse(error);
  }
}
