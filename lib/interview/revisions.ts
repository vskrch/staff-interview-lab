/**
 * Whiteboard revision batching (SPEC §7). Excalidraw emits onChange
 * continuously (cursor, hover), so a reset timer would never fire. The
 * batcher instead flushes once the graph has been idle for 1.5 s.
 */
import { extractGraph, graphDiffKeys, type GraphElement } from "./graph";
import type { DiagramRevision } from "./types";

export const REVISION_IDLE_MS = 1500;

export interface RevisionBatcherOptions {
  onRevision: (revision: DiagramRevision) => void;
  initialScene?: unknown[] | null;
  initialClientSeq?: number;
  idleMs?: number;
}

export class RevisionBatcher {
  private readonly idleMs: number;
  private readonly onRevision: (revision: DiagramRevision) => void;
  private pending: readonly GraphElement[] = [];
  private lastChangeAt: number | null = null;
  private lastKeys: string | null;
  private seenKeys: string | null;
  private lastSeq: number;

  constructor(options: RevisionBatcherOptions) {
    this.idleMs = options.idleMs ?? REVISION_IDLE_MS;
    this.onRevision = options.onRevision;
    this.lastSeq = options.initialClientSeq ?? 0;
    this.lastKeys = this.keysOf(options.initialScene ?? []);
    this.seenKeys = this.lastKeys;
  }

  private keysOf(elements: readonly unknown[]): string | null {
    if (elements.length === 0) return null;
    return graphDiffKeys(extractGraph(elements as GraphElement[])).join("|");
  }

  /** Records a scene whose graph keys changed; the idle timer starts over. */
  note(elements: readonly GraphElement[], now: number): void {
    const keys = this.keysOf(elements);
    if (keys === this.seenKeys) return;
    this.seenKeys = keys;
    this.pending = elements;
    this.lastChangeAt = now;
  }

  /** Flushes once the graph has been idle for `idleMs`. */
  tick(now: number): void {
    if (this.lastChangeAt === null) return;
    if (now - this.lastChangeAt < this.idleMs) return;
    this.lastChangeAt = null;
    this.flush();
  }

  private flush(): void {
    const elements = this.pending;
    const graph = extractGraph(elements);
    const keys = graphDiffKeys(graph).join("|");
    if (keys === this.lastKeys) return;
    this.lastKeys = keys;
    // SPEC §7: clientSeq orders revisions and the server drops any at or
    // below the last stored one. `getSceneVersion` is deprecated in 0.18.1
    // and `hashElementsVersion` is not monotonic, so the counter is seeded
    // from the stored revision and grows by one per append.
    this.lastSeq += 1;
    this.onRevision({
      clientSeq: this.lastSeq,
      scene: elements.filter((element) => element.isDeleted !== true),
      graph,
    });
  }
}
