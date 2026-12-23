import { describe, expect, it } from "vitest";
import { ceilingAt, ceilingTris, doorTip, innerPoint, signedArea, solidPieces, splitByLine, wallRuns, type P, type Plan } from "../src/lib/plan";

const sq = (x: number, z: number, w: number, d: number): P[] => [[x, z], [x + w, z], [x + w, z + d], [x, z + d]];
const plan = (extra: Partial<Plan> = {}): Plan => ({
  version: 1, name: "t", height: 2.5, rooms: [
    { id: "a", name: "A", poly: sq(0, 0, 4, 3) },
    { id: "b", name: "B", poly: sq(4.12, 0, 3, 3) },
  ], doors: [], windows: [], skylights: [], fixtures: [], ...extra,
});
const fan = (p: P[]) => p.slice(1, -1).map((_, i) => [p[0], p[i + 1], p[i + 2]] as [P, P, P]);
const triArea = (t: [P, P, P]) => Math.abs(signedArea(t));

describe("walls", () => {
  it("builds half of a shared wall and the full outer wall", () => {
    const runs = wallRuns(plan());
    const shared = runs.filter((r) => !r.exterior);
    expect(shared).toHaveLength(2);
    expect(shared[0].t).toBeCloseTo(0.06, 2);
    const outer = runs.filter((r) => r.room === "a" && r.exterior);
    expect(outer.reduce((s, r) => s + r.len, 0)).toBeCloseTo(4 + 3 + 4, 5);
    for (const r of outer) expect(r.t).toBe(0.3);
  });

  it("cuts a door opening on both sides of a shared wall", () => {
    const p = plan({ doors: [{ id: "d", name: "D", hinge: [4.06, 1], closed: 90, open: 0, width: 0.86, wall: 0.12 }] });
    const shared = wallRuns(p).filter((r) => !r.exterior);
    for (const r of shared) {
      expect(r.openings).toHaveLength(1);
      expect(r.openings[0].s1 - r.openings[0].s0).toBeCloseTo(0.86, 2);
      const pieces = solidPieces(r);
      expect(pieces.some((q) => q[2] === 2.02)).toBe(true); // lintel above the door
    }
  });

  it("windows leave a parapet and a lintel", () => {
    const p = plan({ windows: [{ a: [0, 1], b: [0, 2], sill: 0.9, top: 2.1 }] });
    const run = wallRuns(p).find((r) => r.openings.length)!;
    const pieces = solidPieces(run);
    expect(pieces.filter((q) => q[0] >= 0.99 && q[1] <= 2.01).map((q) => [q[2], q[3]])).toEqual([[-0.15, 0.9], [2.1, null]]);
  });
});

describe("roof", () => {
  const roofed = plan({ roof: { knee: 1, pitch: 45, eaves: [[[-1, 0], [10, 0]]] } });
  it("ceiling rises from the knee wall and is capped by the flat ceiling", () => {
    expect(ceilingAt(roofed, 2, 0)).toBeCloseTo(1);
    expect(ceilingAt(roofed, 2, 0.5)).toBeCloseTo(1.5);
    expect(ceilingAt(roofed, 2, 2.9)).toBe(2.5);
  });
  it("splits the ceiling exactly at the crease and keeps the area", () => {
    const tris = ceilingTris(roofed, roofed.rooms[0], fan);
    expect(tris.reduce((s, t) => s + triArea(t), 0)).toBeCloseTo(12, 6);
    // every triangle lies entirely on one side of the crease z = 1.5
    for (const t of tris) {
      const zs = t.map((q) => q[1]);
      expect(Math.min(...zs) >= 1.5 - 1e-9 || Math.max(...zs) <= 1.5 + 1e-9).toBe(true);
    }
  });
  it("leaves a hole for a skylight", () => {
    const p = { ...roofed, skylights: [{ eave: 0, s0: 2, s1: 3, h0: 1.2, h1: 2 }] };
    const total = ceilingTris(p, p.rooms[0], fan).reduce((s, t) => s + triArea(t), 0);
    expect(12 - total).toBeCloseTo(1 * 0.8, 3);
  });
});

it("splitByLine keeps area for every case", () => {
  const t: [P, P, P] = [[0, 0], [2, 0], [0, 2]];
  for (const [a, b] of [[[1, -1], [1, 3]], [[0, 0], [1, 1]], [[-1, 0.5], [3, 0.5]]] as [P, P][]) {
    const out = splitByLine([t], a, b);
    expect(out.reduce((s, x) => s + triArea(x), 0)).toBeCloseTo(2, 9);
  }
});

it("door tip follows the opening fraction", () => {
  const d = { id: "d", name: "", hinge: [0, 0] as P, closed: 0, open: 90, width: 1, wall: 0.1 };
  expect(doorTip(d, 0)[0]).toBeCloseTo(1);
  expect(doorTip(d, 1)[1]).toBeCloseTo(1);
  expect(doorTip({ ...d, closed: 170, open: -100 }, 1)[1]).toBeCloseTo(Math.sin(-100 * Math.PI / 180), 6); // goes the short way round
});

it("innerPoint is inside an L-shaped room", () => {
  const L: P[] = [[0, 0], [4, 0], [4, 1], [1, 1], [1, 4], [0, 4]];
  const [x, z] = innerPoint(L);
  expect(x < 1 || z < 1).toBe(true);
});
