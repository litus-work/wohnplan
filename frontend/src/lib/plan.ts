/**
 * Floor plan types and pure geometry. No three.js in here, so it is easy to test.
 * Units are metres; x to the right, z downwards on the plan, y up.
 */
export type P = [number, number];
export type RoomType = "living" | "bedroom" | "kitchen" | "bath" | "hall" | "other";

export interface Room { id: string; name: string; type?: RoomType; poly: P[]; floor?: "vinyl" | "tile" | "wood"; note?: string; confidence?: number }
export interface Door { id: string; name: string; hinge: P; closed: number; open: number; width: number; wall: number; glass?: boolean; exterior?: boolean }
export interface Window { a: P; b: P; sill: number; top: number }
export interface Skylight { eave: number; s0: number; s1: number; h0: number; h1: number }
export interface Roof { knee: number; pitch: number; eaves: [P, P][] }
export interface Fixture { t: string; x: number; z: number; r: number; w: number; d: number; h: number; y?: number }
export interface Plan {
  version: 1; name: string; height: number; tile?: number | null;
  rooms: Room[]; doors: Door[]; windows: Window[]; skylights: Skylight[];
  roof?: Roof | null; fixtures: Fixture[]; notes?: string[];
}

export const DEG = Math.PI / 180;
export const fmt = (n: number, d = 2) => n.toFixed(d).replace(".", ",");

export function signedArea(p: P[]): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a[0] * b[1] - b[0] * a[1]; }
  return s / 2;
}
export const area = (p: P[]) => Math.abs(signedArea(p));

export function inPoly(x: number, z: number, p: P[]): boolean {
  let s = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [a, b] = p[i], [c, d] = p[j];
    if (b > z !== d > z && x < ((c - a) * (z - b)) / (d - b) + a) s = !s;
  }
  return s;
}

export function segDist(x: number, z: number, a: P, b: P): number {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t);
}

export function edgeDist(x: number, z: number, p: P[]): number {
  let m = Infinity;
  for (let i = 0; i < p.length; i++) m = Math.min(m, segDist(x, z, p[i], p[(i + 1) % p.length]));
  return m;
}

export function bounds(plan: Plan) {
  const xs = plan.rooms.flatMap((r) => r.poly.map((p) => p[0]));
  const zs = plan.rooms.flatMap((r) => r.poly.map((p) => p[1]));
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  return { x0, x1, z0, z1, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, w: x1 - x0, d: z1 - z0 };
}

/** Distance from a point to the infinite line through an eave. */
function lineDist(x: number, z: number, [a, b]: [P, P]): number {
  const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz) || 1;
  return Math.abs((x - a[0]) * dz - (z - a[1]) * dx) / L;
}

/** Ceiling height at a point: flat ceiling, lowered by roof slopes near each eave. */
export function ceilingAt(plan: Plan, x: number, z: number): number {
  let h = plan.height;
  const r = plan.roof;
  if (r) { const t = Math.tan(r.pitch * DEG); for (const e of r.eaves) h = Math.min(h, r.knee + lineDist(x, z, e) * t); }
  return h;
}

/** A point well inside a polygon (for labels and walking start): best of a grid by distance to the edges. */
export function innerPoint(p: P[]): P {
  const xs = p.map((q) => q[0]), zs = p.map((q) => q[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  let best: P = [(x0 + x1) / 2, (z0 + z1) / 2], bd = -1;
  const n = 24;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
    const x = x0 + ((x1 - x0) * i) / n, z = z0 + ((z1 - z0) * j) / n;
    if (!inPoly(x, z, p)) continue;
    const d = edgeDist(x, z, p) - 0.02 * Math.hypot(x - (x0 + x1) / 2, z - (z0 + z1) / 2);
    if (d > bd) { bd = d; best = [x, z]; }
  }
  return best;
}

export const roomAt = (plan: Plan, x: number, z: number) => plan.rooms.find((r) => inPoly(x, z, r.poly));

// ---------- walls ----------

export interface Opening { s0: number; s1: number; y0: number; y1: number; kind: "door" | "window" }
export interface WallRun {
  room: string; a: P; b: P; /** outward unit normal */ n: P; t: number; exterior: boolean; len: number; openings: Opening[];
}

const EXTERIOR_T = 0.3, MAX_GAP = 0.45;

/** Edges of a room oriented so that `n` points away from the room. */
function roomEdges(r: Room) {
  const ccw = signedArea(r.poly) > 0;
  return r.poly.map((a, i) => {
    const b = r.poly[(i + 1) % r.poly.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
    // For a ccw polygon (in x/z with z down this is visually clockwise) the outside is to the right.
    const n: P = ccw ? [uz, -ux] : [-uz, ux];
    return { a, b, len, u: [ux, uz] as P, n };
  });
}

/** Gap to the nearest other room straight out from a point, or null if none within MAX_GAP. */
function gapAt(plan: Plan, self: string, x: number, z: number, n: P): number | null {
  for (let t = 0.02; t <= MAX_GAP; t += 0.01) {
    const px = x + n[0] * t, pz = z + n[1] * t;
    for (const r of plan.rooms) if (r.id !== self && inPoly(px, pz, r.poly)) return t;
  }
  return null;
}

/**
 * Walls are built per room edge, outwards. Each room builds half of a shared
 * wall (so neighbours meet in the middle without overlapping faces) and the
 * full thickness of an outer wall. Edges are cut into 10 cm steps to find
 * where a neighbour starts and ends along them.
 */
export function wallRuns(plan: Plan): WallRun[] {
  const runs: WallRun[] = [];
  const step = 0.1;
  for (const r of plan.rooms) {
    for (const e of roomEdges(r)) {
      const k = Math.max(1, Math.round(e.len / step));
      let cur: { s0: number; t: number; ext: boolean } | null = null;
      const flush = (s1: number) => {
        if (!cur || s1 - cur.s0 < 0.005) return;
        const a: P = [e.a[0] + e.u[0] * cur.s0, e.a[1] + e.u[1] * cur.s0], b: P = [e.a[0] + e.u[0] * s1, e.a[1] + e.u[1] * s1];
        runs.push({ room: r.id, a, b, n: e.n, t: cur.t, exterior: cur.ext, len: s1 - cur.s0, openings: [] });
      };
      for (let i = 0; i < k; i++) {
        const s = ((i + 0.5) * e.len) / k;
        const g = gapAt(plan, r.id, e.a[0] + e.u[0] * s, e.a[1] + e.u[1] * s, e.n);
        const t = g === null ? EXTERIOR_T : Math.round((g / 2) * 100) / 100, ext = g === null;
        if (!cur || cur.ext !== ext || Math.abs(cur.t - t) > 0.015) { flush((i * e.len) / k); cur = { s0: (i * e.len) / k, t, ext }; }
      }
      flush(e.len);
    }
  }
  attachOpenings(plan, runs);
  return runs;
}

function along(run: WallRun, p: P) {
  const ux = (run.b[0] - run.a[0]) / run.len, uz = (run.b[1] - run.a[1]) / run.len;
  const dx = p[0] - run.a[0], dz = p[1] - run.a[1];
  return { s: dx * ux + dz * uz, off: dx * run.n[0] + dz * run.n[1] };
}

export function doorTip(d: Door, f: number): P {
  const a = doorAngle(d, f) ;
  return [d.hinge[0] + Math.cos(a) * d.width, d.hinge[1] + Math.sin(a) * d.width];
}
/** Leaf angle in radians for an opening fraction f (0 closed … 1 open), shortest way round. */
export function doorAngle(d: Door, f: number): number {
  const diff = ((((d.open - d.closed + 540) % 360) + 360) % 360) - 180;
  return (d.closed + diff * f) * DEG;
}

function attachOpenings(plan: Plan, runs: WallRun[]) {
  const put = (p: P, q: P, y0: number, y1: number, kind: Opening["kind"], reach: number) => {
    for (const run of runs) {
      const A = along(run, p), B = along(run, q);
      if (A.off < -0.06 || B.off < -0.06 || A.off > run.t + reach || B.off > run.t + reach) continue;
      const s0 = Math.max(0, Math.min(A.s, B.s)), s1 = Math.min(run.len, Math.max(A.s, B.s));
      if (s1 - s0 > 0.05) run.openings.push({ s0, s1, y0, y1, kind });
    }
  };
  for (const d of plan.doors) {
    // The closed leaf lies in the wall; cut through the wall on both rooms' sides.
    const tip = doorTip(d, 0);
    put(d.hinge, tip, -1, 2.02, "door", d.wall + 0.08);
  }
  for (const w of plan.windows) put(w.a, w.b, w.sill, w.top, "window", 0.1);
}

/** Pieces of a wall run that remain after the openings, as [s0, s1, y0, y1|null] (null = up to the ceiling). */
export function solidPieces(run: WallRun): [number, number, number, number | null][] {
  const cuts = [...run.openings].sort((a, b) => a.s0 - b.s0);
  const out: [number, number, number, number | null][] = [];
  let s = 0;
  for (const o of cuts) {
    if (o.s0 > s) out.push([s, o.s0, -0.15, null]);
    if (o.y0 > 0) out.push([Math.max(o.s0, s), o.s1, -0.15, o.y0]);
    out.push([Math.max(o.s0, s), o.s1, o.y1, null]);
    s = Math.max(s, o.s1);
  }
  if (s < run.len) out.push([s, run.len, -0.15, null]);
  return out.filter((p) => p[1] - p[0] > 0.003);
}

// ---------- ceiling surface ----------

type Tri = [P, P, P];

/** Cut every triangle that a line crosses, so the ceiling can bend exactly along roof creases. */
export function splitByLine(tris: Tri[], a: P, b: P): Tri[] {
  const nx = b[1] - a[1], nz = a[0] - b[0];
  const side = (p: P) => (p[0] - a[0]) * nx + (p[1] - a[1]) * nz;
  const lerp = (p: P, q: P, sp: number, sq: number): P => { const t = sp / (sp - sq); return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; };
  const out: Tri[] = [];
  for (const t of tris) {
    const s = t.map(side);
    const pos = s.filter((v) => v > 1e-9).length, neg = s.filter((v) => v < -1e-9).length;
    if (!pos || !neg) { out.push(t); continue; }
    // find the lone vertex (on its own side)
    let k = 0;
    for (let i = 0; i < 3; i++) { const o = s.filter((_, j) => j !== i); if (Math.sign(s[i]) !== 0 && o.every((v) => Math.sign(v) !== Math.sign(s[i]))) k = i; }
    const A = t[k], B = t[(k + 1) % 3], C = t[(k + 2) % 3], sa = s[k], sb = s[(k + 1) % 3], sc = s[(k + 2) % 3];
    if (Math.abs(sb) < 1e-9 || Math.abs(sc) < 1e-9) {
      const [V, W, sv, sw] = Math.abs(sb) < 1e-9 ? [B, C, sb, sc] : [C, B, sc, sb];
      const X = lerp(A, W, sa, sw);
      out.push(Math.abs(sb) < 1e-9 ? [A, B, X] : [A, X, C], Math.abs(sb) < 1e-9 ? [B, C, X] : [X, B, C]);
      void V; void sv;
      continue;
    }
    const P1 = lerp(A, B, sa, sb), P2 = lerp(A, C, sa, sc);
    out.push([A, P1, P2], [P1, B, C], [P1, C, P2]);
  }
  return out;
}

export function skylightRect(plan: Plan, s: Skylight): P[] | null {
  const r = plan.roof;
  if (!r || !r.eaves[s.eave]) return null;
  const [a, b] = r.eaves[s.eave], L = Math.hypot(b[0] - a[0], b[1] - a[1]), u: P = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  // inward normal: towards the middle of the plan
  const c = bounds(plan); let n: P = [-u[1], u[0]];
  if ((c.cx - a[0]) * n[0] + (c.cz - a[1]) * n[1] < 0) n = [u[1], -u[0]];
  const t = Math.tan(r.pitch * DEG), d0 = (s.h0 - r.knee) / t, d1 = (s.h1 - r.knee) / t;
  const at = (sv: number, dv: number): P => [a[0] + u[0] * sv + n[0] * dv, a[1] + u[1] * sv + n[1] * dv];
  return [at(s.s0, d0), at(s.s1, d0), at(s.s1, d1), at(s.s0, d1)];
}

/** Ceiling triangles of one room with the roof creases and skylight holes worked in. */
export function ceilingTris(plan: Plan, room: Room, triangulate: (p: P[]) => Tri[]): Tri[] {
  let tris = triangulate(room.poly);
  const r = plan.roof;
  const holes = plan.skylights.map((s) => skylightRect(plan, s)).filter(Boolean) as P[][];
  if (r) {
    const t = Math.tan(r.pitch * DEG), dc = (plan.height - r.knee) / t;
    for (const [a, b] of r.eaves) {
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]), n: P = [-(b[1] - a[1]) / L, (b[0] - a[0]) / L];
      for (const sgn of [1, -1]) tris = splitByLine(tris, [a[0] + n[0] * dc * sgn, a[1] + n[1] * dc * sgn], [b[0] + n[0] * dc * sgn, b[1] + n[1] * dc * sgn]);
    }
  }
  for (const h of holes) for (let i = 0; i < 4; i++) tris = splitByLine(tris, h[i], h[(i + 1) % 4]);
  // Subdivide long triangles so two sloping eaves that meet (hip roofs) still look right.
  return tris.filter((tri) => {
    const cx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3, cz = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
    return !holes.some((h) => inPoly(cx, cz, h));
  });
}
