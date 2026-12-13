"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { createSession, type PublicCardView } from "@/lib/client/api";
import type { SessionMode } from "@/lib/interview/types";

const LEVELS = [
  { value: "senior", label: "Senior" },
  { value: "staff", label: "Staff" },
];
const DURATIONS = [30, 45, 60];

export function SetupForm({
  cards,
  modes,
}: {
  cards: PublicCardView[];
  modes: { value: SessionMode; label: string }[];
}) {
  const router = useRouter();
  const [cardId, setCardId] = useState(cards[0]?.id ?? "");
  const [level, setLevel] = useState("senior");
  const [duration, setDuration] = useState(45);
  const [mode, setMode] = useState<SessionMode>("interview");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setPending(true);
    setError(null);
    try {
      const created = await createSession({
        cardId,
        level,
        durationMin: duration,
        input: "text",
        mode,
      });
      router.push(`/interview/${created.sessionId}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not start");
      setPending(false);
    }
  }

  return (
    <Card className="w-full max-w-2xl p-6">
      <form
        className="flex flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          void start();
        }}
      >
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">Card</legend>
          <div className="flex flex-col gap-2">
            {cards.map((card) => (
              <label
                key={card.id}
                className={`flex cursor-pointer flex-col gap-1 rounded-md border p-3 ${
                  cardId === card.id
                    ? "border-primary bg-muted"
                    : "border-border"
                }`}
              >
                <span className="flex items-center gap-2 font-medium">
                  <input
                    type="radio"
                    name="card"
                    value={card.id}
                    checked={cardId === card.id}
                    onChange={() => {
                      setCardId(card.id);
                    }}
                  />
                  {card.title}
                </span>
                <span className="text-sm text-muted-foreground">
                  {card.prompt}
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-2">
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium">Level</legend>
            <div className="flex gap-2">
              {LEVELS.map((option) => (
                <label
                  key={option.value}
                  className="flex items-center gap-2 text-sm"
                >
                  <input
                    type="radio"
                    name="level"
                    value={option.value}
                    checked={level === option.value}
                    onChange={() => {
                      setLevel(option.value);
                    }}
                  />
                  {option.label}
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium">Duration</legend>
            <div className="flex gap-2">
              {DURATIONS.map((minutes) => (
                <label
                  key={minutes}
                  className="flex items-center gap-2 text-sm"
                >
                  <input
                    type="radio"
                    name="duration"
                    value={minutes}
                    checked={duration === minutes}
                    onChange={() => {
                      setDuration(minutes);
                    }}
                  />
                  {minutes} min
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">Mode</legend>
          <div className="flex flex-wrap gap-3">
            {modes.map((option) => (
              <label
                key={option.value}
                className="flex items-center gap-2 text-sm"
              >
                <input
                  type="radio"
                  name="mode"
                  value={option.value}
                  checked={mode === option.value}
                  onChange={() => {
                    setMode(option.value);
                  }}
                />
                {option.label}
              </label>
            ))}
          </div>
        </fieldset>

        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">Input</span>
          <p className="text-sm text-muted-foreground">
            Text for now. Voice is unavailable in this build.
          </p>
        </div>

        <p className="text-sm text-muted-foreground">
          Transcripts stay on this machine. Audio is not recorded.
        </p>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <Button type="submit" disabled={pending || cardId === ""}>
          {pending ? "Starting..." : "Start interview"}
        </Button>
      </form>
    </Card>
  );
}
