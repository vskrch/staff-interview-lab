import { loadContent } from "@/lib/interview/content";
import { DebriefClient } from "./debrief-client";

export const dynamic = "force-dynamic";

export default async function SessionPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const content = loadContent();
  return (
    <DebriefClient sessionId={id} hangoverMs={content.voice.vad.hangoverMs} />
  );
}
