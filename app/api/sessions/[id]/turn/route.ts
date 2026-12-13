import { getRuntime } from "@/lib/api/runtime";
import {
  asRecord,
  clientIdFrom,
  failure,
  json,
  readJson,
  toResponse,
} from "@/lib/api/http";

export const dynamic = "force-dynamic";

interface Params {
  params: Promise<{ id: string }>;
}

function flag(value: unknown, field: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") {
    throw new Error(`${field} must be a boolean`);
  }
  return value;
}

export async function POST(
  request: Request,
  context: Params,
): Promise<Response> {
  try {
    const { id } = await context.params;
    const { engine } = getRuntime();
    const body = asRecord(await readJson(request));
    const clientId = clientIdFrom(request, body);
    let flags;
    try {
      flags = {
        candidateSpeaking: flag(body.candidateSpeaking, "candidateSpeaking"),
        interviewerSpeaking: flag(
          body.interviewerSpeaking,
          "interviewerSpeaking",
        ),
        explicitRequest: flag(body.explicitRequest, "explicitRequest"),
      };
    } catch (error) {
      return failure(400, "invalid_request", (error as Error).message);
    }
    const result = await engine.turn(id, clientId, flags);
    return json({
      gate: result.gate,
      interviewerTurn: result.interviewerTurn,
      ended: result.ended,
      stale: result.stale ?? false,
    });
  } catch (error) {
    return toResponse(error);
  }
}
