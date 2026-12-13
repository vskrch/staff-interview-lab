"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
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

  useEffect(() => {
    listSessions()
      .then((result) => {
        setRows(result.sessions);
      })
      .catch((cause: unknown) => {
        setError(
          cause instanceof Error ? cause.message : "Cannot load sessions",
        );
      });
  }, []);

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-12">
      <header className="flex items-center gap-3">
        <h1 className="text-2xl font-semibold">Sessions</h1>
        <Link className="ml-auto text-sm underline" href="/">
          New session
        </Link>
      </header>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {rows === null && error === null ? (
        <p className="text-sm">Loading...</p>
      ) : null}

      {rows !== null && rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No sessions yet.</p>
      ) : null}

      <div className="flex flex-col gap-2">
        {rows?.map((row) => (
          <Card key={row.id} className="flex flex-wrap items-center gap-3 p-4">
            <Link
              className="font-medium underline"
              href={`/sessions/${row.id}`}
            >
              {row.cardTitle}
            </Link>
            <Badge variant="secondary">{row.level}</Badge>
            <Badge variant="secondary">{row.status}</Badge>
            <span className="text-sm text-muted-foreground">
              {row.overall === null
                ? "No score"
                : `${row.overall.toFixed(1)} / 4`}
            </span>
            <time
              className="ml-auto text-sm text-muted-foreground"
              dateTime={row.date}
            >
              {new Date(row.date).toLocaleString()}
            </time>
          </Card>
        ))}
      </div>
    </main>
  );
}
