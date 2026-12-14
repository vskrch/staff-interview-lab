"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  AudioLines,
  Clock3,
  Plus,
  SquarePen,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { listSessions } from "@/lib/client/api";

interface Row {
  id: string;
  cardTitle: string;
  level: string;
  date: string;
  status: string;
  overall: number | null;
}

export default function SessionsPage() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setRows(null);
    setError(null);
    try {
      const result = await listSessions();
      setRows(result.sessions);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Cannot load sessions");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col px-5 py-6 sm:px-8">
      <header className="flex flex-wrap items-center gap-3 border-b border-border pb-5">
        <Link
          href="/"
          className="font-mono text-[11px] font-semibold uppercase tracking-[0.2em] text-foreground/80 transition-colors hover:text-primary"
        >
          Staff Interview Lab
        </Link>
        <span className="h-4 w-px bg-border" />
        <h1 className="font-display text-2xl">Sessions</h1>
        <Link
          href="/"
          className="ml-auto inline-flex h-9 items-center gap-1.5 rounded-full border border-border px-4 text-xs text-foreground/80 transition-colors hover:border-foreground/30 hover:bg-accent"
        >
          <Plus aria-hidden="true" className="size-3.5" />
          New session
        </Link>
      </header>

      <div className="flex flex-wrap items-end justify-between gap-4 py-10">
        <p className="font-display max-w-lg text-4xl leading-tight sm:text-5xl">
          The record of every room you have sat in.
        </p>
        <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground">
          {rows === null ? "reading ledger" : `${String(rows.length)} sessions`}
        </p>
      </div>

      {error ? (
        <div role="alert" className="mb-6 flex flex-wrap items-center gap-3">
          <p className="text-sm text-destructive">{error}</p>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      ) : null}

      {rows === null && error === null ? (
        <div role="status" className="flex flex-col">
          <span className="sr-only">Loading sessions</span>
          {[0, 1, 2].map((row) => (
            <div
              key={row}
              aria-hidden="true"
              className="flex items-center gap-4 border-b border-border py-5"
            >
              <span className="size-9 shrink-0 rounded-full bg-muted" />
              <span className="h-3 w-44 rounded-full bg-muted" />
              <span className="ml-auto hidden h-3 w-24 rounded-full bg-muted sm:block" />
            </div>
          ))}
        </div>
      ) : null}

      {rows !== null && rows.length === 0 ? (
        <div className="flex flex-col items-start gap-3 border-t border-border py-10">
          <p className="text-sm text-muted-foreground">No sessions yet.</p>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline"
          >
            Set up the first interview
            <ArrowUpRight aria-hidden="true" className="size-3.5" />
          </Link>
        </div>
      ) : null}

      {rows !== null && rows.length > 0 ? (
        <div className="flex flex-col">
          <div className="hidden grid-cols-[minmax(0,1fr)_140px_90px_180px] gap-4 border-b border-border pb-3 sm:grid">
            <p className="label">Scenario</p>
            <p className="label">Level</p>
            <p className="label">Score</p>
            <p className="label text-right">Date</p>
          </div>
          {rows.map((row) => (
            <Link
              key={row.id}
              href={`/sessions/${row.id}`}
              className="group grid gap-2 border-b border-border py-5 transition-colors hover:bg-accent/30 sm:grid-cols-[minmax(0,1fr)_140px_90px_180px] sm:items-center sm:gap-4"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-background/50 text-muted-foreground transition-colors group-hover:border-primary/40 group-hover:text-primary">
                  {row.status === "ended" ? (
                    <SquarePen aria-hidden="true" className="size-3.5" />
                  ) : (
                    <AudioLines aria-hidden="true" className="size-3.5" />
                  )}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium group-hover:text-primary">
                    {row.cardTitle}
                  </p>
                  <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">
                    {row.status} · {row.id.slice(0, 8)}
                  </p>
                </div>
              </div>
              <div className="pl-12 sm:pl-0">
                <span className="sr-only">Level: </span>
                <Badge variant="outline">{row.level}</Badge>
              </div>
              <p className="pl-12 font-mono text-sm tabular-nums sm:pl-0">
                <span className="sr-only">Score: </span>
                {row.overall === null ? "—" : `${row.overall.toFixed(1)} / 4`}
              </p>
              <p className="flex items-center gap-1.5 pl-12 font-mono text-[11px] text-muted-foreground sm:justify-end sm:pl-0">
                <Clock3 aria-hidden="true" className="size-3" />
                <span className="sr-only">Date: </span>
                {new Date(row.date).toLocaleDateString()}
              </p>
            </Link>
          ))}
        </div>
      ) : null}
    </main>
  );
}
