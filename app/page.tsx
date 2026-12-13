import { Badge } from "@/components/ui/badge";
import { loadContent, publicCard } from "@/lib/interview/content";
import { SetupForm } from "./setup-form";

export const dynamic = "force-dynamic";

export default function HomePage() {
  const content = loadContent();
  const cards = content.cards.map(publicCard);
  const mock = (process.env.PROVIDER_MODE ?? "live") !== "live";
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-8 px-6 py-12">
      <header className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <h1 className="text-3xl font-semibold tracking-tight">
            Staff Interview Lab
          </h1>
          {mock ? <Badge>Mock provider</Badge> : null}
        </div>
        <p className="text-muted-foreground">
          Practice system design interviews locally with a validated interviewer
          and an evidence-backed debrief.
        </p>
      </header>
      <SetupForm
        cards={cards}
        modes={[
          { value: "interview", label: "Interview" },
          { value: "guided", label: "Guided (hints)" },
          { value: "drill", label: "Drill" },
        ]}
        drillDurations={[...content.policy.drill.durations]}
      />
    </main>
  );
}
