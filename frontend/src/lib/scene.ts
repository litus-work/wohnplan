/**
 * Turns a Plan into three.js meshes: floors, walls with openings, the sloped
 * ceiling with skylight holes, window frames and built-in fixtures.
 * Doors and furniture are separate modules because they move.
 */
import * as THREE from "three";
import { ceilingAt, ceilingTris, signedArea, skylightRect, solidPieces, wallRuns, type P, type Plan, type WallRun } from "./plan";

export interface Built {
  group: THREE.Group;
  /** meshes that may be hidden together with the outer walls */
  outer: THREE.Object3D[];
  roof: THREE.Object3D[];
  pick: THREE.Mesh[];
  clip: THREE.Plane;
  mats: Record<string, THREE.MeshStandardMaterial>;
  cap: THREE.MeshBasicMaterial;
  runs: WallRun[];
}

const T = THREE;
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

function tex(size: number, draw: (g: CanvasRenderingContext2D, w: number) => void) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  draw(c.getContext("2d")!, size);
  const t = new T.CanvasTexture(c);
  t.wrapS = t.wrapT = T.RepeatWrapping;
  t.colorSpace = T.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Vinyl tiles with a faint streaky pattern, alternating direction like the real floor. */
const vinylTex = () => tex(1024, (g, w) => {
  const h = w / 2;
  for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
    g.save(); g.beginPath(); g.rect(i * h, j * h, h, h); g.clip();
    g.fillStyle = (i + j) % 2 ? "#a89e94" : "#a39990"; g.fillRect(i * h, j * h, h, h);
    for (let k = 0; k < 900; k++) {
      const l = 14 + rnd() * 46, x = i * h + rnd() * h, y = j * h + rnd() * h;
      g.fillStyle = ["rgba(80,70,62,.13)", "rgba(225,215,205,.16)", "rgba(140,128,118,.2)"][k % 3];
      (i + j) % 2 ? g.fillRect(x, y, 2 + rnd() * 3, l) : g.fillRect(x, y, l, 2 + rnd() * 3);
    }
    g.restore(); g.strokeStyle = "#5f564f"; g.lineWidth = 3; g.strokeRect(i * h, j * h, h, h);
  }
});
const tileTex = (a: string, b: string) => tex(128, (g, w) => { g.fillStyle = a; g.fillRect(0, 0, w, w); g.strokeStyle = b; g.lineWidth = 5; g.strokeRect(0, 0, w, w); });
const woodTex = () => tex(512, (g, w) => {
  for (let i = 0; i < 4; i++) {
    g.fillStyle = ["#b08a5e", "#a98257", "#b5915f", "#a67f55"][i]; g.fillRect(0, (i * w) / 4, w, w / 4);
    for (let k = 0; k < 140; k++) { g.fillStyle = "rgba(70,45,20,.08)"; g.fillRect(rnd() * w, (i * w) / 4 + rnd() * (w / 4), 30 + rnd() * 90, 1.5); }
    g.fillStyle = "rgba(60,40,20,.35)"; g.fillRect(0, (i * w) / 4, w, 2);
  }
});

/** Plain triangle soup → BufferGeometry, with planar UVs scaled by `uvScale` metres per texture repeat. */
function geo(pos: number[], uvScale = 0): THREE.BufferGeometry {
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  if (uvScale) {
    const n = g.attributes.normal.array as Float32Array, uv = new Float32Array((pos.length / 3) * 2);
    for (let i = 0; i < pos.length / 3; i++) {
      const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2], ax = Math.abs(n[i * 3]), ay = Math.abs(n[i * 3 + 1]);
      const [u, v] = ay > 0.5 ? [x, z] : ax > 0.6 ? [z, y] : [x, y];
      uv[i * 2] = u / uvScale; uv[i * 2 + 1] = v / uvScale;
    }
    g.setAttribute("uv", new T.BufferAttribute(uv, 2));
  }
  return g;
}

const quad = (o: number[], a: number[], b: number[], c: number[], d: number[]) => o.push(...a, ...b, ...c, ...a, ...c, ...d);

/** Prism over a floor quad (p0,p1 along the wall, offset by n·t), top following the ceiling. */
function wallPrism(out: number[], plan: Plan, p0: P, p1: P, n: P, t: number, y0: number, y1: number | null, capEnds: [boolean, boolean]) {
  const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  const k = plan.roof ? Math.max(1, Math.ceil(len / 0.25)) : 1;
  const top = (x: number, z: number) => (y1 === null ? ceilingAt(plan, x, z) : Math.min(y1, ceilingAt(plan, x, z)));
  for (let i = 0; i < k; i++) {
    const a: P = [p0[0] + ((p1[0] - p0[0]) * i) / k, p0[1] + ((p1[1] - p0[1]) * i) / k];
    const b: P = [p0[0] + ((p1[0] - p0[0]) * (i + 1)) / k, p0[1] + ((p1[1] - p0[1]) * (i + 1)) / k];
    const ao: P = [a[0] + n[0] * t, a[1] + n[1] * t], bo: P = [b[0] + n[0] * t, b[1] + n[1] * t];
    const ta = top(...a), tb = top(...b), tao = top(...ao), tbo = top(...bo);
    if (Math.max(ta, tb) <= y0 + 0.002) continue;
    const A0 = [a[0], y0, a[1]], B0 = [b[0], y0, b[1]], A1 = [a[0], ta, a[1]], B1 = [b[0], tb, b[1]];
    const C0 = [ao[0], y0, ao[1]], D0 = [bo[0], y0, bo[1]], C1 = [ao[0], tao, ao[1]], D1 = [bo[0], tbo, bo[1]];
    quad(out, A0, B0, B1, A1); // room side
    quad(out, D0, C0, C1, D1); // outside
    quad(out, A1, B1, D1, C1); // top
    quad(out, C0, D0, B0, A0); // bottom
    if (i === 0 && capEnds[0]) quad(out, C0, A0, A1, C1);
    if (i === k - 1 && capEnds[1]) quad(out, B0, D0, D1, B1);
  }
}

export function buildScene(plan: Plan): Built {
  const group = new T.Group();
  const clip = new T.Plane(new T.Vector3(0, -1, 0), 9);
  const mk = (color: number, o: THREE.MeshStandardMaterialParameters = {}) =>
    new T.MeshStandardMaterial({ color, roughness: 0.9, metalness: 0, clippingPlanes: [clip], ...o });
  const tileSize = plan.tile || 0.5;
  const mats: Record<string, THREE.MeshStandardMaterial> = {
    wall: mk(0xf1eee7), slope: mk(0xece9e2, { side: T.DoubleSide, clippingPlanes: [] }), base: mk(0x77736c),
    vinyl: mk(0xffffff, { map: vinylTex(), roughness: 0.55 }), tile: mk(0xffffff, { map: tileTex("#eef0f0", "#8d9090"), roughness: 0.35 }),
    wood: mk(0xffffff, { map: woodTex(), roughness: 0.6 }), white: mk(0xffffff, { roughness: 0.4 }), frame: mk(0xfdfdfb, { roughness: 0.5 }),
    glass: mk(0x9cc4dc, { transparent: true, opacity: 0.32, roughness: 0.1, depthWrite: false, side: T.DoubleSide }),
    frost: mk(0xb4d0c0, { transparent: true, opacity: 0.6, side: T.DoubleSide }), metal: mk(0x9c9c9e, { metalness: 0.6, roughness: 0.35 }),
    door: mk(0xe4dfd3), doorframe: mk(0xd9d5cb),
  };
  const cap = new T.MeshBasicMaterial({ color: 0x3a3a37, side: T.BackSide, clippingPlanes: [clip] });
  const outer: THREE.Object3D[] = [], roof: THREE.Object3D[] = [], pick: THREE.Mesh[] = [];
  const add = (g: THREE.BufferGeometry, m: THREE.Material, o: { outer?: boolean; roof?: boolean; pick?: boolean; cap?: boolean; shadow?: boolean } = {}) => {
    const mesh = new T.Mesh(g, m);
    mesh.castShadow = o.shadow !== false; mesh.receiveShadow = true;
    group.add(mesh);
    if (o.outer) outer.push(mesh);
    if (o.roof) roof.push(mesh);
    if (o.pick !== false) pick.push(mesh);
    if (o.cap) { const c = new T.Mesh(g, cap); group.add(c); if (o.outer) outer.push(c); }
    return mesh;
  };
  const tri = (p: P[]) => {
    const idx = T.ShapeUtils.triangulateShape(p.map(([x, z]) => new T.Vector2(x, z)), []);
    return idx.map(([a, b, c]) => [p[a], p[b], p[c]] as [P, P, P]);
  };

  // Floors: a 15 cm slab per room, top surface textured.
  const floors: Record<string, number[]> = { vinyl: [], tile: [], wood: [] }, slab: number[] = [];
  for (const r of plan.rooms) {
    const f = floors[r.floor || "vinyl"];
    for (const [a, b, c] of tri(r.poly)) {
      const ccw = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0;
      const [p, q, s] = ccw ? [a, c, b] : [a, b, c]; // face up (+y)
      f.push(p[0], 0, p[1], q[0], 0, q[1], s[0], 0, s[1]);
    }
    for (let i = 0; i < r.poly.length; i++) {
      const a = r.poly[i], b = r.poly[(i + 1) % r.poly.length];
      quad(slab, [a[0], -0.15, a[1]], [b[0], -0.15, b[1]], [b[0], 0, b[1]], [a[0], 0, a[1]]);
    }
  }
  for (const k in floors) if (floors[k].length) add(geo(floors[k], k === "vinyl" ? tileSize * 2 : k === "tile" ? 0.2 : 1), mats[k], { shadow: false });
  add(geo(slab), mats.base, { pick: false, shadow: false });

  // Walls
  const runs = wallRuns(plan);
  const inner: number[] = [], outerW: number[] = [];
  for (const run of runs) {
    const u: P = [(run.b[0] - run.a[0]) / run.len, (run.b[1] - run.a[1]) / run.len];
    for (const [s0, s1, y0, y1] of solidPieces(run)) {
      const p0: P = [run.a[0] + u[0] * s0, run.a[1] + u[1] * s0], p1: P = [run.a[0] + u[0] * s1, run.a[1] + u[1] * s1];
      wallPrism(run.exterior ? outerW : inner, plan, p0, p1, run.n, run.t, y0, y1, [true, true]);
    }
  }
  // Fill the notch at convex corners where two outward walls meet.
  for (const r of plan.rooms) {
    const ccw = signedArea(r.poly) > 0;
    const mine = runs.filter((x) => x.room === r.id);
    for (const v of r.poly) {
      const ends = mine.filter((x) => Math.hypot(x.b[0] - v[0], x.b[1] - v[1]) < 1e-6), starts = mine.filter((x) => Math.hypot(x.a[0] - v[0], x.a[1] - v[1]) < 1e-6);
      if (!ends.length || !starts.length) continue;
      const e1 = ends[0], e2 = starts[0];
      const u1: P = [(e1.b[0] - e1.a[0]) / e1.len, (e1.b[1] - e1.a[1]) / e1.len], u2: P = [(e2.b[0] - e2.a[0]) / e2.len, (e2.b[1] - e2.a[1]) / e2.len];
      const cross = u1[0] * u2[1] - u1[1] * u2[0];
      if ((ccw ? cross : -cross) > 1e-6) continue; // concave from the outside: walls overlap already
      const a: P = [v[0] + e1.n[0] * e1.t, v[1] + e1.n[1] * e1.t], c: P = [v[0] + e2.n[0] * e2.t, v[1] + e2.n[1] * e2.t];
      const b: P = [a[0] + e2.n[0] * e2.t, a[1] + e2.n[1] * e2.t];
      const out = e1.exterior || e2.exterior ? outerW : inner;
      const pts: P[] = [v, a, b, c];
      const top = (p: P) => ceilingAt(plan, p[0], p[1]);
      const Y = (p: P, y: number) => [p[0], y, p[1]];
      const [p0, p1, p2, p3] = pts;
      quad(out, Y(p0, top(p0)), Y(p1, top(p1)), Y(p2, top(p2)), Y(p3, top(p3)));
      quad(out, Y(p3, top(p3)), Y(p2, top(p2)), Y(p2, -0.15), Y(p3, -0.15));
      quad(out, Y(p1, top(p1)), Y(p1, -0.15), Y(p2, -0.15), Y(p2, top(p2)));
      quad(out, Y(p0, top(p0)), Y(p3, top(p3)), Y(p3, -0.15), Y(p0, -0.15));
      quad(out, Y(p0, top(p0)), Y(p0, -0.15), Y(p1, -0.15), Y(p1, top(p1)));
    }
  }
  const fixSides = (pos: number[]) => { // make every triangle face away from its room-side so caps render on the inside
    return geo(pos);
  };
  add(fixSides(inner), mats.wall, { cap: true });
  add(fixSides(outerW), mats.wall, { cap: true, outer: true });

  // Ceiling with creases and skylight holes, drawn double sided so it shows from inside and outside.
  const ceil: number[] = [];
  for (const r of plan.rooms) for (const [a, b, c] of ceilingTris(plan, r, tri)) ceil.push(a[0], ceilingAt(plan, ...a), a[1], b[0], ceilingAt(plan, ...b), b[1], c[0], ceilingAt(plan, ...c), c[1]);
  if (ceil.length) add(geo(ceil), mats.slope, { roof: true, pick: true });

  // Skylights: frame and glass on the slope
  const sky: number[] = [], skyG: number[] = [];
  for (const s of plan.skylights) {
    const R = skylightRect(plan, s);
    if (!R) continue;
    const Y = (p: P, d = 0) => [p[0], ceilingAt(plan, p[0], p[1]) + d, p[1]];
    quad(skyG, Y(R[0], 0.04), Y(R[1], 0.04), Y(R[2], 0.04), Y(R[3], 0.04));
    for (let i = 0; i < 4; i++) {
      const a = R[i], b = R[(i + 1) % 4], m: P = [(R[0][0] + R[2][0]) / 2, (R[0][1] + R[2][1]) / 2];
      const ia: P = [a[0] + (m[0] - a[0]) * 0.12, a[1] + (m[1] - a[1]) * 0.12], ib: P = [b[0] + (m[0] - b[0]) * 0.12, b[1] + (m[1] - b[1]) * 0.12];
      quad(sky, Y(a, -0.01), Y(b, -0.01), Y(ib, -0.01), Y(ia, -0.01));
      quad(sky, Y(a, -0.01), Y(a, 0.12), Y(b, 0.12), Y(b, -0.01));
    }
  }
  if (sky.length) { add(geo(sky), mats.frame, { roof: true }); const g = add(geo(skyG), mats.glass, { roof: true, pick: false, shadow: false }); g.renderOrder = 2; }

  // Wall windows: frame strips and a glass pane in the middle of the wall
  const fr: number[] = [], gl: number[] = [];
  for (const w of plan.windows) {
    const run = runs.find((x) => x.exterior && x.openings.some((o) => o.kind === "window" && Math.abs(o.y0 - w.sill) < 1e-6));
    const t = run ? run.t : 0.3, n = run ? run.n : ([0, 0] as P);
    const L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]), u: P = [(w.b[0] - w.a[0]) / L, (w.b[1] - w.a[1]) / L];
    const at = (s: number, off: number, y: number) => [w.a[0] + u[0] * s + n[0] * off, y, w.a[1] + u[1] * s + n[1] * off];
    const o0 = t * 0.35, o1 = t * 0.6, k = 0.06;
    const box = (s0: number, s1: number, y0: number, y1: number) => {
      quad(fr, at(s0, o0, y0), at(s1, o0, y0), at(s1, o0, y1), at(s0, o0, y1));
      quad(fr, at(s1, o1, y0), at(s0, o1, y0), at(s0, o1, y1), at(s1, o1, y1));
      quad(fr, at(s0, o0, y1), at(s1, o0, y1), at(s1, o1, y1), at(s0, o1, y1));
      quad(fr, at(s1, o0, y0), at(s0, o0, y0), at(s0, o1, y0), at(s1, o1, y0));
      quad(fr, at(s0, o1, y0), at(s0, o0, y0), at(s0, o0, y1), at(s0, o1, y1));
      quad(fr, at(s1, o0, y0), at(s1, o1, y0), at(s1, o1, y1), at(s1, o0, y1));
    };
    box(0, k, w.sill, w.top); box(L - k, L, w.sill, w.top); box(0, L, w.sill, w.sill + k); box(0, L, w.top - k, w.top);
    if (L > 0.9) box(L / 2 - 0.035, L / 2 + 0.035, w.sill, w.top);
    if (w.top - w.sill > 1.5) box(0, L, w.sill + 0.32, w.sill + 0.39);
    quad(gl, at(0, (o0 + o1) / 2, w.sill), at(L, (o0 + o1) / 2, w.sill), at(L, (o0 + o1) / 2, w.top), at(0, (o0 + o1) / 2, w.top));
    // window board on the inside
    quad(fr, at(-0.03, -0.04, w.sill), at(L + 0.03, -0.04, w.sill), at(L + 0.03, o0, w.sill), at(-0.03, o0, w.sill));
  }
  if (fr.length) { add(geo(fr), mats.frame, { outer: true }); const g = add(geo(gl), mats.glass, { outer: true, pick: false, shadow: false }); g.renderOrder = 2; }

  // Fixtures
  for (const f of plan.fixtures) {
    const g = fixture(f.t, f.w, f.d, f.h, mats);
    g.position.set(f.x, f.y || 0, f.z);
    g.rotation.y = -(f.r || 0) * (Math.PI / 180);
    g.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = o.receiveShadow = true; pick.push(o as THREE.Mesh); } });
    group.add(g);
    if (f.t === "radiator") {
      const nearOuter = runs.some((r) => r.exterior && Math.abs((f.x - r.a[0]) * r.n[0] + (f.z - r.a[1]) * r.n[1]) < 0.3 &&
        (f.x - r.a[0]) * (r.b[0] - r.a[0]) + (f.z - r.a[1]) * (r.b[1] - r.a[1]) > -0.1 && (f.x - r.b[0]) * (r.a[0] - r.b[0]) + (f.z - r.b[1]) * (r.a[1] - r.b[1]) > -0.1);
      if (nearOuter) outer.push(g);
    }
  }
  return { group, outer, roof, pick, clip, mats, cap, runs };
}

function fixture(t: string, w: number, d: number, h: number, m: Record<string, THREE.MeshStandardMaterial>): THREE.Group {
  const g = new T.Group();
  const box = (x: number, y: number, z: number, a: number, b: number, c: number, mat = m.white) => {
    const o = new T.Mesh(new T.BoxGeometry(a, b, c), mat); o.position.set(x, y + b / 2, z); g.add(o); return o;
  };
  if (t === "radiator") {
    const n = Math.max(4, Math.round(w / 0.05));
    for (let i = 0; i < n; i++) box(-w / 2 + (w * (i + 0.5)) / n, 0, 0, (w / n) * 0.7, h, d);
    box(0, h - 0.03, 0, w, 0.03, d + 0.01);
  } else if (t === "bathtub") {
    box(0, 0, 0, w, h, d); const inner = box(0, h - 0.4, 0, w - 0.14, 0.42, d - 0.16, m.tile); inner.scale.y = 1;
  } else if (t === "wc") {
    const bowl = new T.Mesh(new T.CylinderGeometry(w / 2, w * 0.4, 0.4, 24), m.white); bowl.position.set(0, 0.2, d * 0.08); g.add(bowl);
    box(0, 0.4, d * 0.08, w * 0.95, 0.03, d * 0.7); box(0, 0.42, -d / 2 + 0.08, w, 0.38, 0.16);
  } else if (t === "basin") {
    box(0, 0, 0, w, h, d); box(0, h, -d / 2 + 0.05, 0.03, 0.12, 0.03, m.metal);
  } else if (t === "shower") box(0, 0, 0, w, Math.max(0.03, h), d, m.tile);
  else box(0, 0, 0, w, h, d);
  return g;
}
