import { getRuntime } from "@/lib/api/runtime";
import { clientIdFrom, failure, toResponse } from "@/lib/api/http";
import {
  clientVisibleEvents,
  toJson,
  toMarkdown,
} from "@/lib/interview/export";

export const dynamic = "force-dynamic";

interface Params {
  params: Promise<{ id: string }>;
}

export async function GET(
  request: Request,
  context: Params,
): Promise<Response> {
  try {
    const { id } = await context.params;
    const runtime = getRuntime();
    const format = new URL(request.url).searchParams.get("format") ?? "json";
    if (format !== "json" && format !== "md") {
      return failure(400, "invalid_request", "format must be json or md");
    }
    const clientId = clientIdFrom(request);
    await runtime.store.beginRequest(id, clientId);
    const state = runtime.store.state(id);
    const events = runtime.store.events(id);
    const visible = clientVisibleEvents(state.status, events);
    const filename = `interview-${id.slice(0, 8)}.${format}`;
    if (format === "json") {
      return Response.json(toJson(id, visible, new Date()), {
        headers: {
          "cache-control": "no-store",
          "content-disposition": `attachment; filename="${filename}"`,
        },
      });
    }
    return new Response(
      toMarkdown({ content: runtime.content, state, events: visible }),
      {
        headers: {
          "cache-control": "no-store",
          "content-type": "text/markdown; charset=utf-8",
          "content-disposition": `attachment; filename="${filename}"`,
        },
      },
    );
  } catch (error) {
    return toResponse(error);
  }
}
