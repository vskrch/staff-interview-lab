import { DebriefClient } from "./debrief-client";

export const dynamic = "force-dynamic";

export default async function SessionPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <DebriefClient sessionId={id} />;
}
