"use client";

import "./excalidraw-assets";
import { memo, useEffect, useRef } from "react";
import dynamic from "next/dynamic";
import "@excalidraw/excalidraw/index.css";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { RevisionBatcher } from "@/lib/interview/revisions";
import type { DiagramRevision } from "@/lib/interview/types";

const Excalidraw = dynamic(
  async () => (await import("@excalidraw/excalidraw")).Excalidraw,
  { ssr: false },
);

export const Whiteboard = memo(function Whiteboard({
  initialScene,
  initialClientSeq,
  onRevision,
  readOnly = false,
}: {
  initialScene: unknown[] | null;
  initialClientSeq: number;
  onRevision: (revision: DiagramRevision) => void;
  readOnly?: boolean;
}) {
  const onRevisionRef = useRef(onRevision);
  onRevisionRef.current = onRevision;
  const batcher = useRef<RevisionBatcher | null>(null);
  if (batcher.current === null) {
    batcher.current = new RevisionBatcher({
      initialScene,
      initialClientSeq,
      onRevision: (revision) => {
        onRevisionRef.current(revision);
      },
    });
  }

  useEffect(() => {
    const interval = setInterval(() => {
      batcher.current?.tick(Date.now());
    }, 250);
    return () => {
      clearInterval(interval);
    };
  }, []);

  return (
    <div className="h-full w-full" data-testid="whiteboard">
      <Excalidraw
        initialData={{
          elements: (initialScene ?? []) as never[],
          appState: { viewBackgroundColor: "#ffffff" },
          scrollToContent: true,
        }}
        viewModeEnabled={readOnly}
        onChange={(elements) => {
          // Only a structural change restarts the idle window; cursor and
          // hover events also fire onChange (SPEC §7: style/position ignored).
          batcher.current?.note(elements, Date.now());
        }}
      />
    </div>
  );
});

export type { ExcalidrawImperativeAPI };
