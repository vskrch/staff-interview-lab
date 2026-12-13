import { loadContent } from "@/lib/interview/content";
import { InterviewClient } from "./interview-client";

export const dynamic = "force-dynamic";

export default async function InterviewPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const content = loadContent();
  return (
    <InterviewClient sessionId={id} hangoverMs={content.voice.vad.hangoverMs} />
  );
}
