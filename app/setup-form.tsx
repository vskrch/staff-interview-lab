"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowUpRight,
  AudioLines,
  BookOpen,
  Clock3,
  Mic,
  SquarePen,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
const MODE_NOTES: Record<SessionMode, string> = {
  interview: "A full, unassisted interview.",
  guided: "Hints when you ask for them.",
  drill: "One skill, ten or fifteen minutes.",
};

function Choice({
  name,
  value,
  checked,
  onChange,
  children,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChange: () => void;
  children: React.ReactNode;
}) {
  return (
    <label
      className={`relative flex cursor-pointer items-center gap-2.5 rounded-full border px-3.5 py-2 text-sm transition-colors focus-within:ring-2 focus-within:ring-primary ${
        checked
          ? "border-primary/60 bg-primary/10 text-foreground"
          : "border-border text-muted-foreground hover:border-foreground/25 hover:text-foreground"
      }`}
    >
      <input
        className="absolute inset-0 z-10 size-full cursor-pointer opacity-0"
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={onChange}
      />
      <span
        aria-hidden="true"
        className={`size-1.5 rounded-full ${
          checked ? "bg-primary" : "bg-border"
        }`}
      />
      {children}
    </label>
  );
}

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
  const search = useSearchParams();
  const requestedMode = search.get("mode");
  const initialMode: SessionMode = modes.some(
    (option) => option.value === requestedMode,
  )
    ? (requestedMode as SessionMode)
    : "interview";
  const requestedDuration = Number(search.get("durationMin"));
  const initialDuration =
    initialMode === "drill"
      ? drillDurations.includes(requestedDuration)
        ? requestedDuration
        : (drillDurations[0] ?? 10)
      : [30, 45, 60].includes(requestedDuration)
        ? requestedDuration
        : 45;
  const [cardId, setCardId] = useState(
    () =>
      cards.find((card) => card.id === search.get("card"))?.id ??
      cards[0]?.id ??
      "",
  );
  const [level, setLevel] = useState(
    search.get("level") === "staff" ? "staff" : "senior",
  );
  const [duration, setDuration] = useState(initialDuration);
  const [mode, setMode] = useState<SessionMode>(initialMode);
  const [focus, setFocus] = useState<(typeof DRILL_FOCUSES)[number]["value"]>(
    DRILL_FOCUSES.find((option) => option.value === search.get("focus"))
      ?.value ?? "sizing",
  );
  const durations = mode === "drill" ? drillDurations : [30, 45, 60];
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState<"text" | "voice">("voice");
  const [budget, setBudget] = useState<{
    availableUsd: number;
    voiceAvailable: boolean;
    voiceUnavailableReason: string | null;
    providerMode: "live" | "mock";
    stalePrices: { model: string; checked: string; ageDays: number }[];
  } | null>(null);

  useEffect(() => {
    fetchBudget()
      .then((result) => {
        setBudget(result);
        if (!result.voiceAvailable) {
          setInput("text");
        }
      })
      .catch(() => {
        // The budget line is informational; a failure must not block setup.
      });
  }, []);

  const selectedCard = cards.find((card) => card.id === cardId);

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
    <form
      className="surface flex flex-col gap-7 p-6 sm:p-8"
      onSubmit={(event) => {
        event.preventDefault();
        void start();
      }}
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="label">Call sheet</p>
          <h2 className="font-display mt-2 text-3xl">Set the room.</h2>
        </div>
        <div className="flex flex-col items-end gap-2">
          {budget ? (
            <Badge variant="outline">
              <span
                className={`size-1.5 rounded-full ${
                  budget.providerMode === "live" ? "bg-primary" : "bg-chart-2"
                }`}
              />
              {budget.providerMode === "live" ? "Live models" : "Mock room"}
            </Badge>
          ) : null}
          {budget ? (
            <p className="font-mono text-xs text-muted-foreground">
              Daily budget left: ${budget.availableUsd.toFixed(2)}
            </p>
          ) : null}
        </div>
      </div>

      {budget && budget.stalePrices.length > 0 ? (
        <p role="status" className="text-xs text-chart-2">
          Price data is stale for{" "}
          {budget.stalePrices.map((price) => price.model).join(", ")}. Costs are
          estimates.
        </p>
      ) : null}

      <fieldset className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between">
          <legend className="label">01 / Scenario</legend>
          <span className="font-mono text-[11px] text-muted-foreground">
            {cards.length} cards
          </span>
        </div>
        <div
          role="group"
          aria-label="Scenarios"
          tabIndex={0}
          className="flex max-h-[290px] flex-col gap-1 overflow-y-auto pr-1 focus-visible:ring-2 focus-visible:ring-primary"
        >
          {cards.map((card, index) => {
            const checked = cardId === card.id;
            return (
              <label
                key={card.id}
                className={`group relative flex cursor-pointer items-start gap-3 rounded-xl border px-3 py-2.5 transition-colors focus-within:ring-2 focus-within:ring-primary ${
                  checked
                    ? "border-primary/50 bg-primary/[0.06]"
                    : "border-transparent hover:bg-accent/60"
                }`}
              >
                <input
                  className="absolute inset-0 z-10 size-full cursor-pointer opacity-0"
                  type="radio"
                  name="card"
                  value={card.id}
                  checked={checked}
                  onChange={() => {
                    setCardId(card.id);
                  }}
                />
                <span className="mt-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <span className="min-w-0">
                  <span
                    className={`block text-sm font-medium ${
                      checked ? "text-foreground" : "text-foreground/80"
                    }`}
                  >
                    {card.title}
                  </span>
                  <span className="mt-0.5 line-clamp-1 block text-xs text-muted-foreground">
                    {card.prompt}
                  </span>
                </span>
                {checked ? (
                  <span className="ml-auto mt-1 size-1.5 shrink-0 rounded-full bg-primary" />
                ) : null}
              </label>
            );
          })}
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-3">
        <legend className="label">02 / Format</legend>
        <div className="flex flex-wrap gap-2">
          {modes.map((option) => (
            <Choice
              key={option.value}
              name="mode"
              value={option.value}
              checked={mode === option.value}
              onChange={() => {
                setMode(option.value);
                setDuration(
                  option.value === "drill" ? (drillDurations[0] ?? 10) : 45,
                );
              }}
            >
              {option.label}
            </Choice>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{MODE_NOTES[mode]}</p>
        {mode === "drill" ? (
          <div className="flex flex-wrap gap-2">
            {DRILL_FOCUSES.map((option) => (
              <Choice
                key={option.value}
                name="focus"
                value={option.value}
                checked={focus === option.value}
                onChange={() => {
                  setFocus(option.value);
                }}
              >
                {option.label}
              </Choice>
            ))}
          </div>
        ) : null}
      </fieldset>

      <div className="grid gap-6 border-t border-border pt-6 sm:grid-cols-2">
        <fieldset className="flex flex-col gap-3">
          <legend className="label">03 / Level</legend>
          <div className="flex flex-wrap gap-2">
            {LEVELS.map((option) => (
              <Choice
                key={option.value}
                name="level"
                value={option.value}
                checked={level === option.value}
                onChange={() => {
                  setLevel(option.value);
                }}
              >
                {option.label}
              </Choice>
            ))}
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-3">
          <legend className="label">04 / Clock</legend>
          <div className="flex flex-wrap gap-2">
            {durations.map((minutes) => (
              <Choice
                key={minutes}
                name="duration"
                value={String(minutes)}
                checked={duration === minutes}
                onChange={() => {
                  setDuration(minutes);
                }}
              >
                {minutes} min
              </Choice>
            ))}
          </div>
        </fieldset>
      </div>

      <fieldset className="flex flex-col gap-3 border-t border-border pt-6">
        <legend className="label">05 / Channel</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          <label
            className={`relative flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition-colors focus-within:ring-2 focus-within:ring-primary ${
              input === "voice"
                ? "border-primary/50 bg-primary/[0.06]"
                : "border-border hover:border-foreground/25"
            }`}
          >
            <input
              className="absolute inset-0 z-10 size-full cursor-pointer opacity-0"
              type="radio"
              name="input"
              value="voice"
              aria-label="Voice"
              checked={input === "voice"}
              disabled={budget !== null && !budget.voiceAvailable}
              onChange={() => {
                setInput("voice");
              }}
            />
            <AudioLines
              aria-hidden="true"
              className={`mt-0.5 size-4 ${
                input === "voice" ? "text-primary" : "text-muted-foreground"
              }`}
            />
            <span>
              <span className="block text-sm font-medium">Voice</span>
              <span className="text-xs text-muted-foreground">
                Speak naturally. Headphones recommended.
              </span>
            </span>
          </label>
          <label
            className={`relative flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition-colors focus-within:ring-2 focus-within:ring-primary ${
              input === "text"
                ? "border-primary/50 bg-primary/[0.06]"
                : "border-border hover:border-foreground/25"
            }`}
          >
            <input
              className="absolute inset-0 z-10 size-full cursor-pointer opacity-0"
              type="radio"
              name="input"
              value="text"
              aria-label="Text"
              checked={input === "text"}
              onChange={() => {
                setInput("text");
              }}
            />
            <SquarePen
              aria-hidden="true"
              className={`mt-0.5 size-4 ${
                input === "text" ? "text-primary" : "text-muted-foreground"
              }`}
            />
            <span>
              <span className="block text-sm font-medium">Text</span>
              <span className="text-xs text-muted-foreground">
                Type answers; keep the whiteboard.
              </span>
            </span>
          </label>
        </div>
        {budget && !budget.voiceAvailable ? (
          <p role="status" className="text-xs text-muted-foreground">
            Voice is off: {budget.voiceUnavailableReason} Text works as usual.
          </p>
        ) : null}
        {input === "voice" ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Mic aria-hidden="true" className="size-3.5" />
            Use headphones so the interviewer&apos;s voice does not reach your
            microphone.
          </p>
        ) : null}
      </fieldset>

      {selectedCard ? (
        <div className="flex items-start gap-3 border-l-2 border-border/70 pl-4">
          <BookOpen
            aria-hidden="true"
            className="mt-0.5 size-4 text-muted-foreground"
          />
          <div>
            <p className="label">On the table</p>
            <p className="mt-1.5 text-sm leading-relaxed text-foreground/85">
              {selectedCard.prompt}
            </p>
          </div>
        </div>
      ) : null}

      {budget && budget.providerMode === "mock" ? (
        <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground">
          Mock provider · deterministic audio and scoring · no key needed
        </p>
      ) : null}

      <div className="flex flex-col gap-3">
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <Button
          className="h-14 w-full justify-between px-6 text-base"
          type="submit"
          disabled={pending || cardId === ""}
          size="lg"
        >
          <span className="flex items-center gap-3">
            <Clock3 aria-hidden="true" className="size-4" />
            {pending ? "Opening the room..." : "Start interview"}
          </span>
          <ArrowUpRight aria-hidden="true" className="size-5" />
        </Button>
        <p className="text-center text-xs text-muted-foreground">
          {duration} minutes · {level} level · transcripts stay on this machine.
          Audio is not recorded.
        </p>
      </div>
    </form>
  );
}
