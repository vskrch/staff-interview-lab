import { AudioLines, PenLine, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { loadContent, publicCard } from "@/lib/interview/content";
import { SetupForm } from "./setup-form";

export const dynamic = "force-dynamic";

export default function HomePage() {
  const content = loadContent();
  const cards = content.cards.map(publicCard);
  const mock = (process.env.PROVIDER_MODE ?? "live") !== "live";
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-[1480px] flex-col px-5 py-6 sm:px-8 lg:px-12">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="font-mono text-[11px] font-semibold uppercase tracking-[0.24em]">
          Staff Interview Lab
        </h1>
        {mock ? <Badge variant="outline">Mock provider</Badge> : null}
        <span className="ml-auto flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
          <span
            aria-hidden="true"
            className="size-1.5 rounded-full bg-primary"
          />
          AI interviewer · voice first
        </span>
      </header>

      <div className="grid flex-1 items-start gap-10 py-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,610px)] lg:gap-16 lg:py-16">
        <section className="flex h-full flex-col justify-between gap-12">
          <div className="max-w-2xl">
            <p className="label">A practice room for system design</p>
            <p className="font-display mt-5 text-[clamp(3rem,6vw,5.9rem)] leading-[0.94]">
              Sit across from an interviewer who listens.
            </p>
            <p className="mt-7 max-w-xl text-lg leading-relaxed text-foreground/75">
              Speak through a real design problem while you draw. The
              interviewer follows your reasoning, pushes on the weak parts, and
              writes a debrief where every score cites what you actually said.
            </p>

            <div className="mt-10 grid gap-5 sm:grid-cols-3">
              <div className="flex flex-col gap-2 border-t border-border pt-4">
                <AudioLines
                  aria-hidden="true"
                  className="size-5 text-primary"
                />
                <p className="text-sm font-medium">
                  Speak, don&apos;t fill a form
                </p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Live transcription, natural turn-taking, interruptions and a
                  voice that talks back.
                </p>
              </div>
              <div className="flex flex-col gap-2 border-t border-border pt-4">
                <PenLine aria-hidden="true" className="size-5 text-primary" />
                <p className="text-sm font-medium">A shared whiteboard</p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Sketch the system while the interviewer reads the graph and
                  probes the edges you left unclear.
                </p>
              </div>
              <div className="flex flex-col gap-2 border-t border-border pt-4">
                <ShieldCheck
                  aria-hidden="true"
                  className="size-5 text-primary"
                />
                <p className="text-sm font-medium">Evidence, not vibes</p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Every dimension score quotes a turn or a diagram label. No
                  quote, no credit.
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground">
            <span>{cards.length} scenarios</span>
            <span>30 / 45 / 60 min</span>
            <span>Senior + staff</span>
            <span className="flex items-center gap-2">
              <span className="size-1 rounded-full bg-primary" />
              Local only
            </span>
          </div>
        </section>

        <SetupForm
          cards={cards}
          modes={[
            { value: "interview", label: "Interview" },
            { value: "guided", label: "Guided (hints)" },
            { value: "drill", label: "Drill" },
          ]}
          drillDurations={[...content.policy.drill.durations]}
        />
      </div>
    </main>
  );
}
