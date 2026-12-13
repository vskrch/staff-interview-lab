import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extractGraph, graphDiffKeys, graphToText } from "../graph";
import type { GraphElement } from "../graph";

/**
 * Exported from the real Excalidraw editor through Playwright (T9):
 * two labelled rectangles joined by one bound arrow.
 */
function editorScene(): GraphElement[] {
  return JSON.parse(
    readFileSync(
      join(__dirname, "fixtures", "two-box-arrow.scene.json"),
      "utf8",
    ),
  ) as GraphElement[];
}

function rect(id: string, extra: Partial<GraphElement> = {}): GraphElement {
  return { id, type: "rectangle", ...extra };
}

function label(id: string, text: string, containerId: string): GraphElement {
  return { id, type: "text", text, containerId };
}

function arrow(
  id: string,
  startId: string | null,
  endId: string | null,
  extra: Partial<GraphElement> = {},
): GraphElement {
  return {
    id,
    type: "arrow",
    startBinding: startId === null ? null : { elementId: startId },
    endBinding: endId === null ? null : { elementId: endId },
    ...extra,
  };
}

function twoBoxScene(): GraphElement[] {
  return [
    rect("n1", { x: 0, y: 0 }),
    label("t1", "API gateway", "n1"),
    rect("n2", { type: "ellipse", x: 200, y: 0 }),
    label("t2", "Database", "n2"),
    arrow("a1", "n1", "n2", { endArrowhead: "arrow" }),
    label("t3", "query", "a1"),
  ];
}

describe("a scene drawn in the real editor", () => {
  it("extracts the two labelled nodes and one forward edge", () => {
    const graph = extractGraph(editorScene());

    expect(graph.nodes.map((node) => node.label)).toEqual([
      "Outbox",
      "Workers",
    ]);
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0]?.direction).toBe("forward");
    expect(graph.unknowns).toEqual([]);
    expect(graphToText(graph)).toContain(
      `edge ${graph.edges[0]?.from ?? ""} -> ${graph.edges[0]?.to ?? ""}`,
    );
  });

  it("renders the graph as text", () => {
    expect(graphToText(extractGraph(editorScene()))).toMatchSnapshot();
  });

  it("ignores a move: the scene file differs only in position", () => {
    const scene = editorScene();
    const moved = scene.map((element) => ({
      ...element,
      x: Number(element.x ?? 0) + 40,
      y: Number(element.y ?? 0) + 40,
    }));
    expect(graphDiffKeys(extractGraph(moved))).toEqual(
      graphDiffKeys(extractGraph(scene)),
    );
  });
});

describe("extractGraph nodes", () => {
  it("extracts a labeled rectangle", () => {
    const graph = extractGraph([rect("n1"), label("t1", "API gateway", "n1")]);

    expect(graph.nodes).toEqual([{ id: "n1", label: "API gateway" }]);
    expect(graph.edges).toEqual([]);
    expect(graph.unknowns).toEqual([]);
  });

  it("renames a node when its bound label text changes", () => {
    const before = [rect("n1"), label("t1", "API gateway", "n1")];
    const after = [rect("n1"), label("t1", "Edge gateway", "n1")];

    expect(extractGraph(after).nodes).toEqual([
      { id: "n1", label: "Edge gateway" },
    ]);
    expect(graphDiffKeys(extractGraph(after))).not.toEqual(
      graphDiffKeys(extractGraph(before)),
    );
    expect(graphDiffKeys(extractGraph(after))).toEqual([
      `node:${JSON.stringify(["n1", "Edge gateway"])}`,
    ]);
  });

  it("deletes a node when its element is marked deleted", () => {
    const scene = [rect("n1"), label("t1", "API gateway", "n1")].map(
      (element) => ({
        ...element,
        isDeleted: true,
      }),
    );

    expect(extractGraph(scene)).toEqual({ nodes: [], edges: [], unknowns: [] });
    expect(graphDiffKeys(extractGraph(scene))).toEqual([]);
  });

  it("turns a node into an unlabeled unknown when its label is deleted", () => {
    const graph = extractGraph([
      rect("n1"),
      { ...label("t1", "API gateway", "n1"), isDeleted: true },
    ]);

    expect(graph.nodes).toEqual([{ id: "n1", label: null }]);
    expect(graph.unknowns).toEqual([
      { kind: "node", id: "n1", detail: "no label" },
    ]);
  });

  it("restores the previous graph after an undo", () => {
    const previous = twoBoxScene();
    const edited = previous.map((element) =>
      element.id === "t1" ? { ...element, text: "Edge gateway" } : element,
    );

    const editedKeys = graphDiffKeys(extractGraph(edited));
    const restoredKeys = graphDiffKeys(extractGraph(previous));

    expect(editedKeys).not.toEqual(restoredKeys);
    expect(restoredKeys).toEqual(graphDiffKeys(extractGraph(twoBoxScene())));
  });

  it("treats blank bound text as no label", () => {
    const graph = extractGraph([rect("n1"), label("t1", "   ", "n1")]);

    expect(graph.nodes).toEqual([{ id: "n1", label: null }]);
    expect(graph.unknowns).toEqual([
      { kind: "node", id: "n1", detail: "no label" },
    ]);
  });

  it("picks the smallest text id when several texts bind to one node", () => {
    const graph = extractGraph([
      rect("n1"),
      label("t9", "Second", "n1"),
      label("t2", "First", "n1"),
    ]);

    expect(graph.nodes).toEqual([{ id: "n1", label: "First" }]);
  });
});

describe("extractGraph edges and direction", () => {
  function directionScene(
    startArrowhead: string | null,
    endArrowhead: string | null,
  ): GraphElement[] {
    return [
      rect("n1"),
      label("t1", "API gateway", "n1"),
      rect("n2", { type: "ellipse" }),
      label("t2", "Database", "n2"),
      arrow("a1", "n1", "n2", { startArrowhead, endArrowhead }),
    ];
  }

  it.each([
    ["forward", null, "arrow"],
    ["backward", "arrow", null],
    ["both", "arrow", "arrow"],
    ["none", null, null],
  ] as const)(
    "gives direction %s for start=%s end=%s",
    (direction, startArrowhead, endArrowhead) => {
      const graph = extractGraph(directionScene(startArrowhead, endArrowhead));

      expect(graph.edges).toEqual([
        { from: "n1", to: "n2", direction, label: null },
      ]);
      expect(graph.unknowns).toEqual([]);
    },
  );

  it("treats the string 'none' as an absent arrowhead", () => {
    const graph = extractGraph(directionScene("none", "none"));

    expect(graph.edges).toEqual([
      { from: "n1", to: "n2", direction: "none", label: null },
    ]);
  });

  it("takes an edge label from the text bound to the arrow", () => {
    const graph = extractGraph(twoBoxScene());

    expect(graph.edges).toEqual([
      { from: "n1", to: "n2", direction: "forward", label: "query" },
    ]);
  });

  it("renames an edge diff key when the bound edge label changes", () => {
    const edited = twoBoxScene().map((element) =>
      element.id === "t3" ? { ...element, text: "fetch" } : element,
    );

    const keys = graphDiffKeys(extractGraph(edited));
    expect(keys).toContain(
      `edge:${JSON.stringify(["n1", "n2", "forward", "fetch"])}`,
    );
    expect(keys).not.toContain(
      `edge:${JSON.stringify(["n1", "n2", "forward", "query"])}`,
    );
  });

  it("never infers an edge for an arrow missing a binding", () => {
    const graph = extractGraph([
      rect("n1"),
      label("t1", "API gateway", "n1"),
      arrow("a7", "n1", null, { endArrowhead: "arrow" }),
    ]);

    expect(graph.edges).toEqual([]);
    expect(graph.unknowns).toEqual([
      { kind: "arrow", id: "a7", detail: "end unbound" },
    ]);
    expect(graphToText(graph)).not.toContain("edge ");
  });

  it.each([
    ["a7", null, "n1", "start unbound"],
    ["a8", null, null, "start and end unbound"],
  ] as const)(
    "names the missing side for arrow %s",
    (id, startId, endId, detail) => {
      const graph = extractGraph([
        rect("n1"),
        label("t1", "API gateway", "n1"),
        arrow(id, startId, endId),
      ]);

      expect(graph.edges).toEqual([]);
      expect(graph.unknowns).toEqual([{ kind: "arrow", id, detail }]);
    },
  );

  it("treats a binding to a deleted node as unbound", () => {
    const graph = extractGraph([
      rect("n1"),
      label("t1", "API gateway", "n1"),
      rect("n2", { isDeleted: true }),
      arrow("a1", "n1", "n2"),
    ]);

    expect(graph.edges).toEqual([]);
    expect(graph.unknowns).toEqual([
      { kind: "arrow", id: "a1", detail: "end unbound" },
    ]);
  });
});

describe("extractGraph unknowns", () => {
  it("records free text as an unknown", () => {
    const graph = extractGraph([
      { id: "t5", type: "text", text: "remember the cache", containerId: null },
    ]);

    expect(graph.unknowns).toEqual([
      { kind: "text", id: "t5", detail: "not bound to a container" },
    ]);
  });

  it("records text whose container is missing as an unknown", () => {
    const graph = extractGraph([label("t5", "orphan", "gone")]);

    expect(graph.unknowns).toEqual([
      { kind: "text", id: "t5", detail: "not bound to a container" },
    ]);
  });

  it("records frames and group ids but does not interpret them", () => {
    const graph = extractGraph([
      { id: "f1", type: "frame" },
      rect("n1", { groupIds: ["g1"] }),
      label("t1", "API gateway", "n1"),
      rect("n2", { groupIds: ["g1"] }),
      label("t2", "Database", "n2"),
    ]);

    expect(graph.unknowns).toEqual([
      { kind: "frame", id: "f1", detail: "not interpreted in P0" },
      { kind: "group", id: "g1", detail: "not interpreted in P0" },
    ]);
  });

  it("ignores deleted elements, including their group ids", () => {
    const graph = extractGraph([
      rect("n1", { isDeleted: true, groupIds: ["g1"] }),
      { id: "f1", type: "frame", isDeleted: true },
      { id: "t1", type: "text", text: "gone", isDeleted: true },
    ]);

    expect(graph).toEqual({ nodes: [], edges: [], unknowns: [] });
  });

  it("does not record a text that labels a node or an arrow", () => {
    const graph = extractGraph(twoBoxScene());

    expect(graph.unknowns).toEqual([]);
  });
});

describe("graphDiffKeys", () => {
  it("does not change when only position or style changes", () => {
    const before = twoBoxScene();
    const after = before.map((element) => ({
      ...element,
      x: 42,
      y: -7,
      angle: 0.125,
      strokeColor: "#ff0000",
      backgroundColor: "#00ff00",
      strokeStyle: "dashed",
      roughness: 2,
      opacity: 50,
      seed: 123,
      version: 9,
    }));

    expect(graphDiffKeys(extractGraph(after))).toEqual(
      graphDiffKeys(extractGraph(before)),
    );
  });

  it("returns sorted keys that include node ids and labels", () => {
    const keys = graphDiffKeys(extractGraph(twoBoxScene()));

    expect(keys).toEqual([
      `edge:${JSON.stringify(["n1", "n2", "forward", "query"])}`,
      `node:${JSON.stringify(["n1", "API gateway"])}`,
      `node:${JSON.stringify(["n2", "Database"])}`,
    ]);
  });
});

describe("graphToText", () => {
  it("renders a two-box one-edge scene deterministically", () => {
    expect(graphToText(extractGraph(twoBoxScene()))).toBe(
      [
        'node n1 "API gateway"',
        'node n2 "Database"',
        'edge n1 -> n2 "query"',
      ].join("\n"),
    );
  });

  it("renders direction arrows for each direction", () => {
    const base = [
      rect("n1"),
      label("t1", "A", "n1"),
      rect("n2"),
      label("t2", "B", "n2"),
    ];
    const cases = [
      [null, "arrow", "->"],
      ["arrow", null, "<-"],
      ["arrow", "arrow", "<->"],
      [null, null, "--"],
    ] as const;

    for (const [startHead, endHead, rendered] of cases) {
      const graph = extractGraph([
        ...base,
        arrow("a1", "n1", "n2", {
          startArrowhead: startHead,
          endArrowhead: endHead,
        }),
      ]);
      expect(graphToText(graph).split("\n")[2]).toBe(`edge n1 ${rendered} n2`);
    }
  });

  it("renders sorted unknowns after nodes", () => {
    const graph = extractGraph([
      rect("n8"),
      { id: "t9", type: "text", text: "note", containerId: null },
      arrow("a7", "n8", null),
    ]);

    expect(graphToText(graph)).toBe(
      [
        "node n8",
        "unknown arrow a7: end unbound",
        "unknown node n8: no label",
        "unknown text t9: not bound to a container",
      ].join("\n"),
    );
  });

  it("renders an empty graph as empty text", () => {
    expect(graphToText({ nodes: [], edges: [], unknowns: [] })).toBe("");
  });
});
