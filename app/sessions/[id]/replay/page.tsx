import { ReplayClient } from "./replay-client";

export const dynamic = "force-dynamic";

export default async function ReplayPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ReplayClient sessionId={id} />;
}
