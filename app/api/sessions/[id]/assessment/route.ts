import { getRuntime } from "@/lib/api/runtime";
import {
  asRecord,
  clientIdFrom,
  json,
  readJson,
  toResponse,
} from "@/lib/api/http";
import { assessSession, AssessmentError } from "@/lib/interview/assessment";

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
    const runtime = getRuntime();
    const body = asRecord(await readJson(request));
    const clientId = clientIdFrom(request, body);
    const result = await assessSession(
      {
        content: runtime.content,
        store: runtime.store,
        evaluator: runtime.evaluator,
        model: runtime.evaluatorModel,
      },
      id,
      clientId,
    );
    return json({ assessment: result.assessment, stored: result.stored });
  } catch (error) {
    if (error instanceof AssessmentError) {
      return json({ error: error.code, message: error.message }, error.status);
    }
    return toResponse(error);
  }
}
