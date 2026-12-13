import type { GraphElement } from "../graph";
import { RevisionBatcher } from "../revisions";

function rect(id: string): GraphElement {
  return { id, type: "rectangle" };
}

function label(id: string, text: string, containerId: string): GraphElement {
  return { id, type: "text", text, containerId };
}

function scene(text: string): GraphElement[] {
  return [rect("n1"), label("t1", text, "n1")];
}

describe("RevisionBatcher", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-12T10:00:00Z"));
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("edits within 1.5 s of each other produce one revision", () => {
    const onRevision = jest.fn();
    const batcher = new RevisionBatcher({ onRevision, initialClientSeq: 7 });

    batcher.note(scene("Outbox"), Date.now());
    jest.advanceTimersByTime(500);
    batcher.tick(Date.now());
    batcher.note(scene("Workers"), Date.now());
    jest.advanceTimersByTime(1000);
    batcher.tick(Date.now());
    expect(onRevision).not.toHaveBeenCalled();

    jest.advanceTimersByTime(500);
    batcher.tick(Date.now());
    expect(onRevision).toHaveBeenCalledTimes(1);
    const revision = onRevision.mock.calls[0]![0] as {
      clientSeq: number;
      graph: { nodes: { label: string | null }[] };
    };
    expect(revision.clientSeq).toBe(8);
    expect(revision.graph.nodes[0]?.label).toBe("Workers");
  });

  it("ignores position-only and style-only changes", () => {
    const onRevision = jest.fn();
    const batcher = new RevisionBatcher({
      onRevision,
      initialScene: scene("Outbox"),
    });

    batcher.note(
      scene("Outbox").map((element) => ({
        ...element,
        x: 400,
        y: 250,
        strokeColor: "#ff0000",
      })),
      Date.now(),
    );
    jest.advanceTimersByTime(2000);
    batcher.tick(Date.now());

    expect(onRevision).not.toHaveBeenCalled();
  });

  it("keeps clientSeq above the stored revision and grows per append", () => {
    const onRevision = jest.fn();
    const batcher = new RevisionBatcher({
      onRevision,
      initialScene: scene("Outbox"),
      initialClientSeq: 41,
    });

    batcher.note(scene("One"), Date.now());
    jest.advanceTimersByTime(1600);
    batcher.tick(Date.now());
    batcher.note(scene("Two"), Date.now());
    jest.advanceTimersByTime(1600);
    batcher.tick(Date.now());

    const seqs = onRevision.mock.calls.map(
      (call) => (call[0] as { clientSeq: number }).clientSeq,
    );
    expect(seqs).toEqual([42, 43]);
  });

  it("drops deleted elements from the stored scene", () => {
    const onRevision = jest.fn();
    const batcher = new RevisionBatcher({ onRevision });

    batcher.note(
      [...scene("Outbox"), { id: "gone", type: "rectangle", isDeleted: true }],
      Date.now(),
    );
    jest.advanceTimersByTime(1600);
    batcher.tick(Date.now());

    const revision = onRevision.mock.calls[0]![0] as {
      scene: { id: string }[];
    };
    expect(revision.scene.map((element) => element.id)).not.toContain("gone");
  });

  it("does not flush when nothing changed", () => {
    const onRevision = jest.fn();
    const batcher = new RevisionBatcher({ onRevision });

    batcher.note(scene("Outbox"), Date.now());
    jest.advanceTimersByTime(2000);
    batcher.tick(Date.now());
    batcher.tick(Date.now() + 5000);

    expect(onRevision).toHaveBeenCalledTimes(1);
  });
});
