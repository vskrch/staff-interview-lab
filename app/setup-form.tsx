"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  createSession,
  fetchBudget,
  type PublicCardView,
} from "@/lib/client/api";
import type { SessionMode } from "@/lib/interview/types";

const LEVELS = [
  { value: "senior", label: "Senior" },
  { value: "staff", label: "Staff" },
];
const DRILL_FOCUSES = [
  { value: "sizing", label: "Sizing" },
  { value: "api_data", label: "API and data" },
  { value: "reliability", label: "Reliability" },
  { value: "tradeoffs", label: "Trade-offs" },
] as const;

export function SetupForm({
  cards,
  modes,
  drillDurations,
}: {
  cards: PublicCardView[];
  modes: { value: SessionMode; label: string }[];
  drillDurations: number[];
}) {
  const router = useRouter();
  const [cardId, setCardId] = useState(cards[0]?.id ?? "");
  const [level, setLevel] = useState("senior");
  const [duration, setDuration] = useState(45);
  const [mode, setMode] = useState<SessionMode>("interview");
  const [focus, setFocus] =
    useState<(typeof DRILL_FOCUSES)[number]["value"]>("sizing");
  const durations = mode === "drill" ? drillDurations : [30, 45, 60];
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState<"text" | "voice">("text");
  const [budget, setBudget] = useState<{
    availableUsd: number;
    voiceAvailable: boolean;
    voiceUnavailableReason: string | null;
    stalePrices: { model: string; checked: string; ageDays: number }[];
  } | null>(null);

  useEffect(() => {
    fetchBudget()
      .then((result) => {
        setBudget(result);
      })
      .catch(() => {
        // The budget line is informational; a failure must not block setup.
      });
  }, []);

  async function start() {
    setPending(true);
    setError(null);
    try {
      const created = await createSession({
        cardId,
        level,
        durationMin: duration,
        input,
        mode,
        ...(mode === "drill" ? { focus } : {}),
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
        {budget ? (
          <div className="flex flex-col gap-1 text-sm text-muted-foreground">
            <p>Daily budget left: ${budget.availableUsd.toFixed(2)}</p>
            {budget.stalePrices.length > 0 ? (
              <p role="status" className="text-amber-700">
                Price data is stale for{" "}
                {budget.stalePrices.map((price) => price.model).join(", ")}.
                Costs are estimates.
              </p>
            ) : null}
          </div>
        ) : null}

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
              {durations.map((minutes) => (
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
                    setDuration(
                      option.value === "drill" ? (drillDurations[0] ?? 10) : 45,
                    );
                  }}
                />
                {option.label}
              </label>
            ))}
          </div>
        </fieldset>

        {mode === "drill" ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium">Drill focus</legend>
            <div className="flex flex-wrap gap-3">
              {DRILL_FOCUSES.map((option) => (
                <label
                  key={option.value}
                  className="flex items-center gap-2 text-sm"
                >
                  <input
                    type="radio"
                    name="focus"
                    value={option.value}
                    checked={focus === option.value}
                    onChange={() => {
                      setFocus(option.value);
                    }}
                  />
                  {option.label}
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}

        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">Input</legend>
          <div className="flex flex-wrap gap-3">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="input"
                value="text"
                checked={input === "text"}
                onChange={() => {
                  setInput("text");
                }}
              />
              Text
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="input"
                value="voice"
                checked={input === "voice"}
                disabled={budget !== null && !budget.voiceAvailable}
                onChange={() => {
                  setInput("voice");
                }}
              />
              Voice
            </label>
          </div>
          {budget && !budget.voiceAvailable ? (
            <p role="status" className="text-sm text-muted-foreground">
              Voice is off: {budget.voiceUnavailableReason} Text works as usual.
            </p>
          ) : null}
          {input === "voice" ? (
            <p className="text-sm text-muted-foreground">
              Use headphones so the interviewer voice does not reach the
              microphone.
            </p>
          ) : null}
        </fieldset>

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
