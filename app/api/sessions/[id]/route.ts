import { getRuntime } from "@/lib/api/runtime";
import { clientIdFrom, json, toResponse } from "@/lib/api/http";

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
    const { store, providerMode } = getRuntime();
    const clientId = clientIdFrom(request);
    const snapshot = await store.beginRequest(id, clientId);
    const { state, events } = store.get(id);
    return json({ state, events, recovered: snapshot.recovered, providerMode });
  } catch (error) {
    return toResponse(error);
  }
}

export async function DELETE(
  request: Request,
  context: Params,
): Promise<Response> {
  try {
    const { id } = await context.params;
    const { store } = getRuntime();
    clientIdFrom(request);
    await store.remove(id);
    return new Response(null, { status: 204 });
  } catch (error) {
    return toResponse(error);
  }
}
