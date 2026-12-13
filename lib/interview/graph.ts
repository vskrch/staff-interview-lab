/**
 * Whiteboard graph extraction (SPEC §7).
 *
 * The input is a structural subset of Excalidraw's scene elements, so this
 * module needs no `@excalidraw` types and runs in tests without a canvas.
 */
import type {
  DiagramEdge,
  DiagramGraph,
  DiagramNode,
  DiagramUnknown,
  EdgeDirection,
} from "./types";

export interface GraphBinding {
  elementId: string;
}

/**
 * The fields extraction reads from a scene element. Extra Excalidraw fields
 * (position, style, seed, version, …) are accepted and ignored so that moving
 * or restyling an element never changes the graph.
 */
export interface GraphElement {
  id: string;
  type: string;
  isDeleted?: boolean;
  text?: string;
  containerId?: string | null;
  startBinding?: GraphBinding | null;
  endBinding?: GraphBinding | null;
  startArrowhead?: string | null;
  endArrowhead?: string | null;
  groupIds?: readonly string[];
  [key: string]: unknown;
}

const NODE_TYPES = new Set(["rectangle", "ellipse", "diamond"]);

const DIRECTION_ARROW: Record<EdgeDirection, string> = {
  forward: "->",
  backward: "<-",
  both: "<->",
  none: "--",
};

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Bound text becomes a label; blank text is treated as absent. */
function normalizeLabel(text: string | undefined): string | null {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function hasArrowhead(value: string | null | undefined): boolean {
  return typeof value === "string" && value.length > 0 && value !== "none";
}

function directionOf(startHead: boolean, endHead: boolean): EdgeDirection {
  if (startHead && endHead) return "both";
  if (startHead) return "backward";
  if (endHead) return "forward";
  return "none";
}

/**
 * Labels by container id. If several texts are bound to one container the
 * lexicographically smallest text id wins, so scene order never matters.
 */
function boundLabels(elements: readonly GraphElement[]): Map<string, string> {
  const labels = new Map<string, string>();
  const source = new Map<string, string>();

  for (const element of elements) {
    if (element.type !== "text") continue;
    if (element.containerId === undefined || element.containerId === null)
      continue;

    const label = normalizeLabel(element.text);
    if (label === null) continue;

    const current = source.get(element.containerId);
    if (current === undefined || element.id < current) {
      source.set(element.containerId, element.id);
      labels.set(element.containerId, label);
    }
  }

  return labels;
}

function addUnknown(
  unknowns: Map<string, DiagramUnknown>,
  unknown: DiagramUnknown,
): void {
  const key = `${unknown.kind}\u0000${unknown.id}`;
  if (!unknowns.has(key)) unknowns.set(key, unknown);
}

/** Extracts nodes, edges and recorded-but-uninterpreted unknowns. */
export function extractGraph(elements: readonly GraphElement[]): DiagramGraph {
  const live = elements.filter((element) => element.isDeleted !== true);
  const liveIds = new Set(live.map((element) => element.id));
  const labels = boundLabels(live);
  const unknowns = new Map<string, DiagramUnknown>();

  const nodesById = new Map<string, DiagramNode>();
  for (const element of live) {
    if (!NODE_TYPES.has(element.type)) continue;
    nodesById.set(element.id, {
      id: element.id,
      label: labels.get(element.id) ?? null,
    });
  }

  const edges: DiagramEdge[] = [];
  for (const element of live) {
    if (element.type !== "arrow") continue;

    const startId = element.startBinding?.elementId;
    const endId = element.endBinding?.elementId;
    const missingStart = startId === undefined || !nodesById.has(startId);
    const missingEnd = endId === undefined || !nodesById.has(endId);

    if (
      startId !== undefined &&
      endId !== undefined &&
      nodesById.has(startId) &&
      nodesById.has(endId)
    ) {
      // Bindings always describe from=start, to=end; the arrowheads set the
      // direction so the renderer can show `<-`, `<->` or `--`.
      edges.push({
        from: startId,
        to: endId,
        direction: directionOf(
          hasArrowhead(element.startArrowhead),
          hasArrowhead(element.endArrowhead),
        ),
        label: labels.get(element.id) ?? null,
      });
      continue;
    }

    // Never infer an edge from a partial binding.
    let detail: string;
    if (missingStart && missingEnd) detail = "start and end unbound";
    else if (missingStart) detail = "start unbound";
    else detail = "end unbound";
    addUnknown(unknowns, { kind: "arrow", id: element.id, detail });
  }

  for (const element of live) {
    switch (element.type) {
      case "rectangle":
      case "ellipse":
      case "diamond": {
        if (labels.get(element.id) === undefined) {
          addUnknown(unknowns, {
            kind: "node",
            id: element.id,
            detail: "no label",
          });
        }
        break;
      }
      case "text": {
        const containerId = element.containerId;
        const bound =
          containerId !== undefined &&
          containerId !== null &&
          liveIds.has(containerId);
        if (!bound) {
          addUnknown(unknowns, {
            kind: "text",
            id: element.id,
            detail: "not bound to a container",
          });
        }
        break;
      }
      case "frame": {
        addUnknown(unknowns, {
          kind: "frame",
          id: element.id,
          detail: "not interpreted in P0",
        });
        break;
      }
      case "arrow":
        break;
      default:
        break;
    }

    for (const groupId of element.groupIds ?? []) {
      if (groupId.length === 0) continue;
      addUnknown(unknowns, {
        kind: "group",
        id: groupId,
        detail: "not interpreted in P0",
      });
    }
  }

  const nodes = [...nodesById.values()].sort((a, b) =>
    compareStrings(a.id, b.id),
  );
  const edgeKey = (edge: DiagramEdge): string =>
    [edge.from, edge.to, edge.direction, edge.label ?? ""].join("\u0000");
  edges.sort((a, b) => compareStrings(edgeKey(a), edgeKey(b)));

  const unknownList = [...unknowns.values()].sort(
    (a, b) =>
      compareStrings(a.kind, b.kind) ||
      compareStrings(a.id, b.id) ||
      compareStrings(a.detail, b.detail),
  );

  return { nodes, edges, unknowns: unknownList };
}

/**
 * Stable structural keys for change detection: a node is its id and label, an
 * edge is from, to, direction and label. Position and style never appear.
 */
export function graphDiffKeys(graph: DiagramGraph): string[] {
  const keys = new Set<string>();
  for (const node of graph.nodes) {
    keys.add(`node:${JSON.stringify([node.id, node.label])}`);
  }
  for (const edge of graph.edges) {
    keys.add(
      `edge:${JSON.stringify([edge.from, edge.to, edge.direction, edge.label])}`,
    );
  }
  return [...keys].sort(compareStrings);
}

function withLabel(label: string | null): string {
  return label === null ? "" : ` ${JSON.stringify(label)}`;
}

/**
 * The brain's view of the diagram (SPEC §7): one deterministic line per node,
 * edge and unknown, with labels quoted only when present.
 */
export function graphToText(graph: DiagramGraph): string {
  const lines: string[] = [];

  const nodes = [...graph.nodes].sort((a, b) => compareStrings(a.id, b.id));
  for (const node of nodes) {
    lines.push(`node ${node.id}${withLabel(node.label)}`);
  }

  const edges = [...graph.edges].sort(
    (a, b) =>
      compareStrings(a.from, b.from) ||
      compareStrings(a.to, b.to) ||
      compareStrings(a.direction, b.direction) ||
      compareStrings(a.label ?? "", b.label ?? ""),
  );
  for (const edge of edges) {
    lines.push(
      `edge ${edge.from} ${DIRECTION_ARROW[edge.direction]} ${edge.to}${withLabel(edge.label)}`,
    );
  }

  const unknowns = [...graph.unknowns].sort(
    (a, b) =>
      compareStrings(a.kind, b.kind) ||
      compareStrings(a.id, b.id) ||
      compareStrings(a.detail, b.detail),
  );
  for (const unknown of unknowns) {
    lines.push(`unknown ${unknown.kind} ${unknown.id}: ${unknown.detail}`);
  }

  return lines.join("\n");
}
