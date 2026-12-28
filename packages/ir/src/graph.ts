import { hashOf } from "./canonical.ts";
import type { Design, DesignSection } from "./design.ts";

/**
 * Build graph. Each node declares exactly which IR sections and which upstream
 * artifacts it reads. Its input key is a hash over those, the tool version and
 * its parameters. That key is the only definition of "current":
 *   same key      -> the existing artifact or evidence still applies
 *   different key -> it is stale and must be rebuilt
 */
export type EngineName = "eda" | "cad" | "firmware" | "control";

export type NodeKind =
  | "eda.schematic" | "eda.pcb" | "eda.fab" | "cad.enclosure" | "fw.build"
  | "verify.requirements" | "verify.electrical" | "verify.erc" | "verify.drc" | "verify.netlist" | "verify.geometry" | "verify.firmware" | "verify.consistency"
  | "sim.electrical" | "package";

export interface GraphNode {
  kind: NodeKind;
  engine: EngineName;
  title: string;
  /** Which system owns the result. The generator never owns verification. */
  owner: "generation" | "verification";
  sections: DesignSection[];
  /** Narrow projection of the IR so cosmetic edits do not invalidate unrelated work. */
  project?: (d: Design) => unknown;
  needs: NodeKind[];
  timeoutS: number;
  /** Bump when the node's own logic changes in a way that must invalidate caches. */
  rev: number;
}

const partElectrical = (d: Design) =>
  Object.fromEntries(Object.entries(d.parts).map(([id, p]) => [id, { pins: p.pins, electrical: p.electrical, kicad: p.kicad, value: p.value, mpn: p.mpn, manufacturer: p.manufacturer, onBoard: p.onBoard }]));
const partGeometry = (d: Design) => Object.fromEntries(Object.entries(d.parts).map(([id, p]) => [id, { mechanical: p.mechanical, category: p.category, kicad: p.kicad }]));
const boardGeometry = (d: Design) => ({ board: d.board, components: d.components, geometry: partGeometry(d) });
const electricalInputs = (d: Design) => {
  const { pins, i2c, display, sensors, matrix } = d.firmware;
  return {
    components: d.components, nets: d.nets, architecture: d.architecture, parts: d.parts,
    deviceClass: d.product.deviceClass, hasKeyGrid: !!d.board.keyGrid,
    pins, i2c, matrix, display: display && { ref: display.ref, address: display.address, driver: display.driver },
    sensors: sensors.map(({ ref, address, driver }) => ({ ref, address, driver })),
  };
};
const mechanicalShape = (d: Design) => {
  const { color: _color, finish: _finish, decal: _decal, ...shape } = d.mechanical;
  return shape;
};

export const GRAPH: GraphNode[] = [
  { kind: "eda.schematic", engine: "eda", title: "Draw schematic", owner: "generation", sections: ["components", "nets"], project: (d) => ({ c: d.components, n: d.nets, p: partElectrical(d), t: d.product.name }), needs: [], timeoutS: 120, rev: 1 },
  { kind: "verify.erc", engine: "eda", title: "Electrical rule check", owner: "verification", sections: [], needs: ["eda.schematic"], timeoutS: 120, rev: 1 },
  { kind: "eda.pcb", engine: "eda", title: "Place and route board", owner: "generation", sections: ["components", "nets", "board"], project: (d) => ({ n: d.nets, b: boardGeometry(d), p: partElectrical(d) }), needs: ["eda.schematic"], timeoutS: 420, rev: 2 },
  { kind: "verify.drc", engine: "eda", title: "PCB design rule check", owner: "verification", sections: ["board"], project: (d) => d.board.ruleProfile, needs: ["eda.pcb", "eda.schematic"], timeoutS: 180, rev: 1 },
  { kind: "verify.netlist", engine: "eda", title: "Copper-to-IR connectivity", owner: "verification", sections: ["nets", "components"], project: (d) => ({ n: d.nets, c: d.components }), needs: ["eda.pcb"], timeoutS: 120, rev: 1 },
  { kind: "eda.fab", engine: "eda", title: "Export fabrication files", owner: "generation", sections: [], needs: ["eda.pcb"], timeoutS: 180, rev: 1 },
  { kind: "cad.enclosure", engine: "cad", title: "Model enclosure", owner: "generation", sections: ["board", "mechanical"], project: (d) => ({ b: boardGeometry(d), m: mechanicalShape(d), a: d.accessories }), needs: [], timeoutS: 300, rev: 2 },
  { kind: "verify.geometry", engine: "cad", title: "Fit, interference and mesh checks", owner: "verification", sections: ["board", "mechanical"], project: (d) => ({ b: boardGeometry(d), m: mechanicalShape(d) }), needs: ["cad.enclosure"], timeoutS: 300, rev: 2 },
  { kind: "fw.build", engine: "firmware", title: "Generate and compile firmware", owner: "generation", sections: ["firmware"], project: (d) => d.firmware, needs: [], timeoutS: 420, rev: 1 },
  { kind: "verify.firmware", engine: "firmware", title: "Run firmware in emulator", owner: "verification", sections: ["firmware", "nets"], project: (d) => ({ f: d.firmware, n: d.nets, p: partElectrical(d) }), needs: ["fw.build"], timeoutS: 240, rev: 1 },
  { kind: "sim.electrical", engine: "eda", title: "Circuit simulation", owner: "verification", sections: ["components", "nets"], project: (d) => ({ c: d.components, n: d.nets, p: partElectrical(d), i: d.architecture.interfaces, ...(d.firmware.matrix ? { m: d.firmware.matrix, s: [d.board.widthMm, d.board.heightMm] } : {}) }), needs: [], timeoutS: 120, rev: 1 },
  { kind: "verify.requirements", engine: "control", title: "Requirement acceptance", owner: "verification", sections: ["requirements", "components", "board", "mechanical", "manufacturing", "firmware"], needs: ["verify.geometry"], timeoutS: 30, rev: 2 },
  { kind: "verify.electrical", engine: "control", title: "Compatibility and power budget", owner: "verification", sections: ["components", "nets", "architecture", "parts", "firmware", "product", "board"], project: electricalInputs, needs: [], timeoutS: 30, rev: 3 },
  { kind: "verify.consistency", engine: "control", title: "Cross-artifact consistency", owner: "verification", sections: ["components", "nets", "firmware", "board"], needs: ["eda.schematic", "eda.pcb", "eda.fab", "cad.enclosure", "fw.build"], timeoutS: 60, rev: 1 },
  { kind: "package", engine: "control", title: "Assemble engineering package", owner: "generation", sections: [], project: (d) => d, needs: ["eda.schematic", "eda.pcb", "eda.fab", "cad.enclosure", "fw.build"], timeoutS: 60, rev: 2 },
];

export const nodeOf = (kind: NodeKind): GraphNode => {
  const node = GRAPH.find((n) => n.kind === kind);
  if (!node) throw new Error(`unknown graph node ${kind}`);
  return node;
};

/** `upstream` maps each needed node to the sorted sha256 list of the artifacts it produced. */
export function inputKey(node: GraphNode, design: Design, upstream: Record<string, string[]>, toolVersion: string): string {
  const sections = node.project ? node.project(design) : Object.fromEntries(node.sections.map((s) => [s, design[s]]));
  return hashOf({
    kind: node.kind,
    rev: node.rev,
    toolVersion,
    sections,
    upstream: Object.fromEntries(node.needs.map((k) => {
      const hashes = upstream[k];
      if (!hashes) throw new Error(`${node.kind} needs artifacts from ${k}`);
      return [k, [...hashes].sort()];
    })),
  });
}

/** Nodes whose direct IR projection differs, plus everything downstream of them. */
export function affectedNodes(before: Design, after: Design): { direct: NodeKind[]; downstream: NodeKind[]; unaffected: NodeKind[] } {
  const direct = new Set<NodeKind>();
  for (const n of GRAPH) {
    const pick = (d: Design) => (n.project ? n.project(d) : Object.fromEntries(n.sections.map((s) => [s, d[s]])));
    if (hashOf(pick(before)) !== hashOf(pick(after))) direct.add(n.kind);
  }
  const all = new Set(direct);
  for (let changed = true; changed; ) {
    changed = false;
    for (const n of GRAPH) if (!all.has(n.kind) && n.needs.some((k) => all.has(k))) { all.add(n.kind); changed = true; }
  }
  return {
    direct: [...direct],
    downstream: [...all].filter((k) => !direct.has(k)),
    unaffected: GRAPH.map((n) => n.kind).filter((k) => !all.has(k)),
  };
}

export function topological(): NodeKind[] {
  const done: NodeKind[] = [];
  const pending = [...GRAPH];
  while (pending.length) {
    const i = pending.findIndex((n) => n.needs.every((k) => done.includes(k)));
    if (i < 0) throw new Error("build graph has a cycle");
    done.push(pending.splice(i, 1)[0]!.kind);
  }
  return done;
}
