/**
 * Interactive apartment viewer: walk inside, 3D dollhouse, top-down plan,
 * measuring, doors that open and furniture with fit checks.
 * Everything is derived from a Plan; the page only provides an empty element.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { CAT, COLORS, FIXTURE_NAMES, GROUPS, SLEEPS } from "./catalog";
import { model, type Item } from "./models";
import { area, bounds, ceilingAt, DEG, doorAngle, doorTip, fmt, inPoly, innerPoint, type P, type Plan } from "./plan";
import { buildScene } from "./scene";

export interface Store {
  /** short status text such as "Gespeichert" */
  label: string;
  readOnly?: boolean;
  load(): Promise<Item[]>;
  save(item: Item): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface ViewerOptions { store: Store; key: string; title?: string; subtitle?: string; notice?: string }

const T = THREE;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const TEMPLATE = (o: ViewerOptions, plan: Plan) => `
<div class="vw" data-mode="in">
 <div class="v3">
  <div class="tb">
   <div class="seg" role="group" aria-label="Ansicht"><button data-m="in" aria-pressed="true">Begehen</button><button data-m="3d" aria-pressed="false">3D</button><button data-m="plan" aria-pressed="false">Grundriss</button></div>
   <button class="ms" aria-pressed="false">Messen</button>
  </div>
  <div class="hint" role="status">Modell wird aufgebaut …</div>
  <div class="bar" hidden><p><b class="bn"></b><br><span class="bs" role="status"></span></p><div>
   <button data-a="rl" aria-label="15° nach links drehen">↺</button><button data-a="rr" aria-label="15° nach rechts drehen">↻</button><button data-a="r9">90°</button>
   <button data-a="mi" hidden>Spiegeln</button><button data-a="wl">An die Wand</button><button data-a="cp">Kopie</button><button data-a="rm">Löschen</button><button data-a="ok">Fertig</button></div></div>
  <svg class="map" role="img" aria-label="Minikarte: antippen, um dorthin zu gehen"></svg>
  <div class="pad"><span></span><button data-k="ArrowUp" aria-label="Vorwärts">↑</button><span></span><button data-k="ArrowLeft" aria-label="Nach links drehen">↶</button><button data-k="ArrowDown" aria-label="Zurück">↓</button><button data-k="ArrowRight" aria-label="Nach rechts drehen">↷</button></div>
 </div>
 <aside>
  <h1>${esc(o.title || plan.name)}</h1>
  ${o.subtitle ? `<p class="s">${esc(o.subtitle)}</p>` : ""}
  <div class="tot"><div><b class="t1"></b><small>Grundfläche</small></div><div><b class="t2"></b><small>Wohnfläche nach WoFlV, geschätzt</small></div><div><b class="t3"></b><small>Schlafplätze</small></div></div>
  ${o.notice ? `<p class="note">${esc(o.notice)}</p>` : ""}
  <section class="edit" hidden><h2 class="en"></h2><div class="dm">
   <label>Breite<input data-f="w" type="number" inputmode="numeric"></label><label>Tiefe<input data-f="d" type="number" inputmode="numeric"></label>
   <label>Höhe<input data-f="h" type="number" inputmode="numeric"></label><label>Winkel °<input data-f="r" type="number" inputmode="numeric"></label></div>
   <small>Maße in Zentimetern</small><div class="cols"></div></section>
  <h2>Möbel</h2><div class="grp"></div><div class="cat"></div>
  <p class="s cnt"></p><div class="lst"></div>
  <div class="tools"><button class="un">Rückgängig</button><button class="re">Wiederholen</button><button class="wipe">Alles entfernen</button></div>
  <p class="s sv" role="status"></p>
  <h2>Türen</h2><p class="s">Tür im Modell antippen oder hier.</p><div class="drs"></div>
  <div class="tools"><button class="dall">Alle öffnen</button><button class="dnone">Alle schließen</button></div>
  <h2>Räume</h2><div class="rooms"></div>
  <h2>Anzeige</h2>
  <label class="ck"><input type="checkbox" class="od" checked>Maße</label>
  <label class="ck"><input type="checkbox" class="or">Dach und Dachfenster</label>
  <label class="ck"><input type="checkbox" class="oo" checked>Türen sichtbar</label>
  <label class="ck"><input type="checkbox" class="ow">Außenwände in 3D und Grundriss</label>
  <label class="rg">Wände schneiden auf <b class="cv"></b><input type="range" class="cut" min="0.3" max="${plan.height + 0.03}" step="0.05" value="${plan.height + 0.03}"></label>
  <h2>Höhen</h2><dl class="hts"></dl>
 </aside>
</div>`;

export async function mountViewer(root: HTMLElement, plan: Plan, opt: ViewerOptions) {
  root.innerHTML = TEMPLATE(opt, plan);
  const q = <E extends Element = HTMLElement>(s: string) => root.querySelector(s) as unknown as E;
  const qa = (s: string) => [...root.querySelectorAll(s)] as HTMLElement[];
  const v = q<HTMLElement>(".v3"), hintEl = q(".hint");
  const B = bounds(plan), S = Math.max(B.w, B.d), cx = B.cx, cz = B.cz;
  const rooms = plan.rooms.map((r) => ({ id: r.id, n: r.name, p: r.poly, a: area(r.poly), c: innerPoint(r.poly), type: r.type }));
  const ceil = (x: number, z: number) => ceilingAt(plan, x, z);

  // ---- totals ----
  const wofl = (r: (typeof rooms)[0]) => {
    // sample the floor: ≥2 m counts fully, 1–2 m half, below 1 m not at all (WoFlV §4)
    let s = 0, n = 0;
    const xs = r.p.map((p) => p[0]), zs = r.p.map((p) => p[1]);
    for (let x = Math.min(...xs) + 0.05; x < Math.max(...xs); x += 0.1) for (let z = Math.min(...zs) + 0.05; z < Math.max(...zs); z += 0.1) {
      if (!inPoly(x, z, r.p)) continue; n++; const h = ceil(x, z); s += h >= 2 ? 1 : h >= 1 ? 0.5 : 0;
    }
    return n ? (r.a * s) / n : r.a;
  };
  q(".t1").textContent = fmt(rooms.reduce((s, r) => s + r.a, 0), 0) + " m²";
  q(".t2").textContent = fmt(rooms.reduce((s, r) => s + wofl(r), 0), 0) + " m²";
  const hts: [string, string][] = [["Raumhöhe", fmt(plan.height) + " m"]];
  if (plan.roof) hts.push(["Drempel (Wand unter der Schräge)", fmt(plan.roof.knee) + " m"], ["Dachneigung", Math.round(plan.roof.pitch) + "°"]);
  for (const w of plan.windows.slice(0, 1)) hts.push(["Fensterbrüstung", fmt(w.sill) + " m"]);
  if (plan.tile) hts.push(["Bodenfliese (Maßstab)", Math.round(plan.tile * 100) + " cm"]);
  q(".hts").innerHTML = hts.map(([a, b]) => `<dt>${esc(a)}</dt><dd>${esc(b)}</dd>`).join("");

  // ---- renderer and scene ----
  const ren = new T.WebGLRenderer({ antialias: true });
  ren.setPixelRatio(Math.min(devicePixelRatio, 2)); ren.localClippingEnabled = true; ren.shadowMap.enabled = true; ren.shadowMap.type = T.PCFSoftShadowMap;
  v.prepend(ren.domElement);
  const cv = ren.domElement; cv.tabIndex = 0; cv.setAttribute("aria-label", "3D-Modell der Wohnung");
  const sc = new T.Scene(), cam = new T.PerspectiveCamera(38, 1, 0.05, 200), oc = new T.OrthographicCamera(-6, 6, 6, -6, 0.1, 80), wc = new T.PerspectiveCamera(68, 1, 0.03, 80);
  const PI = Math.PI;
  const hemi = new T.HemisphereLight(0xffffff, 0xb9b2a6, 0.72 * PI), fill = new T.DirectionalLight(0xffffff, 0.16 * PI);
  fill.position.set(cx - 8, 5, cz - 3); sc.add(hemi, fill);
  const sun = new T.DirectionalLight(0xfff4e2, 0.62 * PI);
  sun.position.set(cx + S * 1.4, S * 1.7, cz + S * 1.7); sun.target.position.set(cx, 0, cz); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -S, right: S, top: S, bottom: -S, near: 1, far: S * 5 }); sun.shadow.bias = -0.0008; sc.add(sun, sun.target);
  const built = buildScene(plan); sc.add(built.group);
  const { clip: plane, mats, cap, pick, outer, roof } = built;

  // ---- doors ----
  const doorLeafM = mats.door, frameM = mats.doorframe;
  const calm = matchMedia("(prefers-reduced-motion:reduce)").matches, DKEY = "wohnplan-doors-" + opt.key, leafs: THREE.Mesh[] = [];
  type DS = (typeof plan.doors)[0] & { f: number; to: number; want: boolean; stuck: string; g: THREE.Group; fr: THREE.Group; ln?: SVGLineElement };
  const DR: DS[] = plan.doors.map((d) => ({ ...d, f: d.exterior ? 0 : 1, to: d.exterior ? 0 : 1, want: !d.exterior, stuck: "", g: new T.Group(), fr: new T.Group() }));
  try { const o = JSON.parse(localStorage.getItem(DKEY) || "{}"); for (const d of DR) if (typeof o[d.id] === "boolean") { d.f = d.to = o[d.id] ? 1 : 0; d.want = o[d.id]; } } catch {}
  const ub = new T.BoxGeometry(1, 1, 1);
  for (const d of DR) {
    sc.add(d.g, d.fr); d.g.position.set(d.hinge[0], 0, d.hinge[1]);
    const w = d.width - 0.01;
    const add = (G: THREE.Group, x: number, y: number, z: number, a: number, b: number, c: number, m: THREE.Material, leaf = false) => {
      const o = new T.Mesh(ub, m); o.position.set(x, y, z); o.scale.set(a, b, c); o.castShadow = m !== mats.frost; o.receiveShadow = true; G.add(o);
      if (leaf) { o.userData.door = d; leafs.push(o); }
      if (m !== mats.frost) { const k = new T.Mesh(ub, cap); k.position.copy(o.position); k.scale.copy(o.scale); k.rotation.copy(o.rotation); G.add(k); o.userData.cap = k; }
      return o;
    };
    if (d.glass) { const s = 0.13, H = 1.96; add(d.g, s / 2, H / 2 + 0.01, 0, s, H, 0.04, doorLeafM, true); add(d.g, w - s / 2, H / 2 + 0.01, 0, s, H, 0.04, doorLeafM, true); add(d.g, w / 2, 0.2, 0, w - 2 * s, 0.38, 0.04, doorLeafM, true); add(d.g, w / 2, 1.9, 0, w - 2 * s, 0.14, 0.04, doorLeafM, true); add(d.g, w / 2, 1.11, 0, w - 2 * s, 1.44, 0.012, mats.frost, true); }
    else add(d.g, w / 2, 0.99, 0, w, 1.96, 0.04, doorLeafM, true);
    for (const i of [-1, 1]) { add(d.g, w - 0.065, 1.04, i * 0.026, 0.03, 0.15, 0.012, mats.metal, true); add(d.g, w - 0.11, 1.07, i * 0.055, 0.12, 0.018, 0.018, mats.metal, true); }
    const c: P = [Math.cos(d.closed * DEG), Math.sin(d.closed * DEG)], sg = Math.sign((((d.open - d.closed + 540) % 360) + 360) % 360 - 180) || 1, o: P = [-c[1] * sg, c[0] * sg];
    const put = (x: number, y: number, a: number, b: number) => {
      const t = d.wall + 0.03, m = add(d.fr, d.hinge[0] + c[0] * x - o[0] * (d.wall / 2 - 0.02), y, d.hinge[1] + c[1] * x - o[1] * (d.wall / 2 - 0.02), a, b, t, frameM);
      m.rotation.y = -d.closed * DEG; (m.userData.cap as THREE.Mesh).rotation.y = m.rotation.y;
    };
    put(-0.035, 1.02, 0.06, 2.04); put(d.width + 0.025, 1.02, 0.06, 2.04); put(d.width / 2 - 0.005, 2.025, d.width + 0.12, 0.06);
  }
  const pose = (d: DS) => { d.g.rotation.y = -doorAngle(d, d.f); if (d.ln) { const [x, z] = doorTip(d, d.f); d.ln.setAttribute("x2", String(x)); d.ln.setAttribute("y2", String(z)); } };
  DR.forEach(pose);

  // ---- labels and dimensions ----
  type Lab = { e: HTMLDivElement; p: THREE.Vector3; c: string; r?: string; off?: boolean; main?: boolean };
  const labs: Lab[] = [], dims = new T.Group(); sc.add(dims);
  const lab = (t: string, c: string, x: number, y: number, z: number, o: Partial<Lab> = {}) => {
    const e = document.createElement("div"); e.className = "lb " + c; e.textContent = t; v.append(e);
    const L: Lab = { e, p: new T.Vector3(x, y, z), c, ...o }; labs.push(L); return L;
  };
  const lm = new T.LineBasicMaterial({ color: 0x111111, depthTest: false });
  for (const r of rooms) {
    const cand: { l: THREE.LineSegments; L: Lab; len: number; ang: number }[] = [];
    const ccw = r.p.reduce((s, a, i) => { const b = r.p[(i + 1) % r.p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) > 0;
    r.p.forEach((a, i) => {
      const b = r.p[(i + 1) % r.p.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.7) return;
      const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len, nx = ccw ? -uz : uz, nz = ccw ? ux : -ux, o = 0.28, t = 0.08;
      const A: P = [a[0] + nx * o, a[1] + nz * o], Bp: P = [b[0] + nx * o, b[1] + nz * o];
      const f = [A[0], 0.03, A[1], Bp[0], 0.03, Bp[1]];
      for (const [x, z] of [A, Bp]) f.push(x - nx * t, 0.03, z - nz * t, x + nx * t, 0.03, z + nz * t);
      const g = new T.BufferGeometry(); g.setAttribute("position", new T.Float32BufferAttribute(f, 3));
      const l = new T.LineSegments(g, lm); l.renderOrder = 5; l.userData.r = r.id; dims.add(l);
      const L = lab(fmt(len) + " m", "d", (A[0] + Bp[0]) / 2, 0.03, (A[1] + Bp[1]) / 2, { r: r.id });
      cand.push({ l, L, len, ang: Math.atan2(uz, ux) });
    });
    // Without a selection only the main length and width of each room are labelled.
    cand.sort((a, b) => b.len - a.len);
    const main = cand.slice(0, 1);
    const other = cand.find((c) => Math.abs(Math.sin(c.ang - main[0]?.ang)) > 0.5);
    if (other) main.push(other);
    for (const c of main) { c.l.userData.main = true; c.L.main = true; }
    lab(r.n + "\n" + fmt(r.a, 1) + " m²", "r", r.c[0], 0.03, r.c[1], { r: r.id });
  }

  // ---- cameras and controls ----
  const mob = () => v.clientWidth < 600;
  const o3 = new OrbitControls(cam, cv); o3.enableDamping = true; o3.maxPolarAngle = 1.5; o3.minDistance = 2; o3.maxDistance = S * 4;
  const op = new OrbitControls(oc, cv); op.enableRotate = false; op.screenSpacePanning = true; op.enableDamping = true; op.mouseButtons.LEFT = T.MOUSE.PAN; op.touches.ONE = T.TOUCH.PAN;
  let path: P[] = [], mode: "in" | "3d" | "plan" = "in", sel: string | null = null, meas: THREE.Vector3[] | null = null, yaw = 0, pit = 0, dirty = true;
  const redraw = () => (dirty = true);
  o3.addEventListener("change", redraw); op.addEventListener("change", redraw);
  function home() {
    const a = v.clientWidth / v.clientHeight, k = (a < 1 ? Math.min(2.1, (1 / a) * 1.02) : Math.max(0.82, 1.25 / a)) * (S / 9.5);
    o3.target.set(cx, 0, cz + 0.3); cam.position.set(cx + 2.2 * k, 12.6 * k, cz + 12.2 * k); o3.update();
    op.target.set(cx, 0, cz); oc.position.set(cx, 30, cz); oc.up.set(0, 0, -1); oc.zoom = 1; op.update(); fit();
  }
  function fit() {
    const w = v.clientWidth, h = v.clientHeight, a = w / h;
    ren.setSize(w, h, false); cam.aspect = wc.aspect = a; wc.fov = a < 1 ? 82 : 66;
    const s = Math.max((B.d / 2) * 1.2, ((B.w / 2) * 1.18) / a);
    Object.assign(oc, { left: -s * a, right: s * a, top: s, bottom: -s });
    for (const c of [cam, oc, wc]) c.updateProjectionMatrix(); redraw();
  }

  // ---- walking ----
  const walk: P[][] = DR.filter((d) => !d.exterior).map((d) => {
    const [tx, tz] = doorTip(d, 0), ux = (tx - d.hinge[0]) / d.width, uz = (tz - d.hinge[1]) / d.width, k = d.wall / 2 + 0.12;
    return [[d.hinge[0] - uz * k, d.hinge[1] + ux * k], [tx - uz * k, tz + ux * k], [tx + uz * k, tz - ux * k], [d.hinge[0] + uz * k, d.hinge[1] - ux * k]];
  });
  const free = (x: number, z: number) => rooms.some((r) => inPoly(x, z, r.p)) || walk.some((p) => inPoly(x, z, p));
  const ok = (x: number, z: number) => free(x, z) && ceil(x, z) > 1.62 && [[0.15, 0], [-0.15, 0], [0, 0.15], [0, -0.15]].every((d) => free(x + d[0], z + d[1]));
  const roomAt = (x: number, z: number) => rooms.find((r) => inPoly(x, z, r.p));
  const say = (t: string) => (hintEl.textContent = t);
  const GS = 0.1, GX = B.x0 - 0.5, GZ = B.z0 - 0.5, GW = Math.ceil((B.w + 1) / GS), GH = Math.ceil((B.d + 1) / GS), G = new Uint8Array(GW * GH);
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) G[j * GW + i] = ok(GX + i * GS, GZ + j * GS) ? 1 : 0;
  const gp = (c: number): P => [GX + (c % GW) * GS, GZ + Math.floor(c / GW) * GS];
  const near = (x: number, z: number, R: number) => { let b = -1, bd = R; for (let c = 0; c < G.length; c++) if (G[c]) { const [px, pz] = gp(c), d = Math.hypot(px - x, pz - z); if (d < bd) { bd = d; b = c; } } return b; };
  const clear = (a: P, b: P) => { const d = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.ceil(d / 0.04); for (let i = 1; i <= n; i++) if (!ok(a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n)) return false; return true; };
  function go(x: number, z: number) {
    const p = wc.position, s = near(p.x, p.z, 1), e = near(x, z, 1.6);
    if (s < 0 || e < 0) return false;
    const pr = new Int32Array(GW * GH).fill(-1), qq = [e]; pr[e] = e;
    for (let h = 0; h < qq.length && pr[s] < 0; h++) { const c = qq[h]; for (const d of [1, -1, GW, -GW, GW + 1, GW - 1, 1 - GW, -GW - 1]) { const n = c + d; if (n < 0 || n >= G.length || !G[n] || pr[n] >= 0 || Math.abs((n % GW) - (c % GW)) > 1) continue; pr[n] = c; qq.push(n); } }
    if (pr[s] < 0) return false;
    const raw: P[] = [[p.x, p.z]]; for (let c = s; ; c = pr[c]) { raw.push(gp(c)); if (c === e) break; }
    path = []; let i = 0; while (i < raw.length - 1) { let j = raw.length - 1; while (j > i + 1 && !clear(raw[i], raw[j])) j--; path.push(raw[j]); i = j; }
    redraw(); return true;
  }
  const mp = q<SVGSVGElement>(".map");
  mp.setAttribute("viewBox", `${B.x0 - 0.35} ${B.z0 - 0.35} ${B.w + 0.7} ${B.d + 0.7}`);
  mp.innerHTML = rooms.map((r) => `<path data-r="${esc(r.id)}" d="M${r.p.map((a) => a.join(" ")).join("L")}Z"/>`).join("") + walk.map((p) => `<path style="stroke:none" d="M${p.map((a) => a.join(" ")).join("L")}Z"/>`).join("") + `<path class="me" d="M0-.9L.36.42L0 .2L-.36.42Z" transform="scale(${(S / 9.5).toFixed(3)})"/>`;
  const me = mp.querySelector(".me")!;
  mp.addEventListener("click", (e) => { const b = mp.getBoundingClientRect(); go(B.x0 - 0.35 + ((e.clientX - b.left) / b.width) * (B.w + 0.7), B.z0 - 0.35 + ((e.clientY - b.top) / b.height) * (B.d + 0.7)); });
  const ring = new T.Mesh(new T.RingGeometry(0.13, 0.18, 32), new T.MeshBasicMaterial({ color: 0xffe600, side: T.DoubleSide })); ring.rotation.x = -PI / 2; ring.visible = false; sc.add(ring);
  /** Stand just inside the room's door and look into it, like walking in; fall back to the middle. */
  function enter(id: string) {
    path = []; const r = rooms.find((x) => x.id === id) || rooms[0];
    let x = r.c[0], z = r.c[1], tx = x, tz = z;
    const cands = DR.filter((d) => !d.exterior).map((d) => {
      const t = doorTip(d, 0), mx = (d.hinge[0] + t[0]) / 2, mz = (d.hinge[1] + t[1]) / 2, ux = (t[0] - d.hinge[0]) / d.width, uz = (t[1] - d.hinge[1]) / d.width;
      for (const s of [1, -1]) { const k = d.wall / 2 + 0.55, px = mx - uz * k * s, pz = mz + ux * k * s; if (inPoly(px, pz, r.p) && ok(px, pz)) return [px, pz] as P; }
      return null;
    }).filter(Boolean) as P[];
    if (cands.length) {
      // the door farthest from the room centre gives the widest view
      [x, z] = cands.reduce((a, b) => (Math.hypot(b[0] - r.c[0], b[1] - r.c[1]) > Math.hypot(a[0] - r.c[0], a[1] - r.c[1]) ? b : a));
      const far = r.p.reduce((a, b) => (Math.hypot(b[0] - x, b[1] - z) > Math.hypot(a[0] - x, a[1] - z) ? b : a));
      tx = (r.c[0] * 2 + far[0]) / 3; tz = (r.c[1] * 2 + far[1]) / 3;
    } else {
      const c0 = near(x, z, 2); if (c0 >= 0 && !ok(x, z)) [x, z] = gp(c0);
      const far = r.p.reduce((a, b) => (Math.hypot(b[0] - x, b[1] - z) > Math.hypot(a[0] - x, a[1] - z) ? b : a)); [tx, tz] = far;
    }
    wc.position.set(x, 1.6, z); yaw = Math.atan2(-(tx - x), -(tz - z)); pit = -0.12; hint();
  }
  function hint() {
    if (meas) return say(meas.length % 2 ? "Jetzt den zweiten Punkt." : "Ersten Punkt an Wand, Boden oder Ecke antippen.");
    if (mode === "in") { const r = roomAt(wc.position.x, wc.position.z); return say((r ? r.n + ". " : "") + "Boden oder Minikarte antippen, um hinzugehen. Ziehen, um sich umzusehen."); }
    say(mode === "plan" ? "Ziehen verschiebt, Mausrad oder zwei Finger zoomen." : "Ziehen dreht das Modell. Doppelt auf einen Raum tippen, um hineinzugehen.");
  }
  const ck = (s: string) => (q<HTMLInputElement>(s)).checked;
  function apply() {
    const cut = +q<HTMLInputElement>(".cut").value;
    plane.constant = mode === "in" || ck(".or") ? 99 : mode === "plan" ? Math.min(0.95, cut) : cut;
    const pl = mode === "plan";
    sun.castShadow = !pl; sun.intensity = (pl ? 0.35 : 0.62) * PI; hemi.intensity = (mode === "in" ? 0.95 : 0.72) * PI; fill.intensity = (mode === "in" ? 0.3 : 0.16) * PI;
    mats.slope.color.set(mode === "in" ? 0xece9e2 : 0xaaa69d); ren.shadowMap.needsUpdate = true;
    for (const m of outer) m.visible = mode === "in" || ck(".ow") || (mode === "3d" && ck(".or"));
    for (const m of roof) m.visible = mode === "in" || (mode === "3d" && ck(".or"));
    showDoors();
    dims.visible = ck(".od") && mode !== "in" && !(mode === "3d" && ck(".or"));
    for (const l of dims.children) l.visible = sel ? l.userData.r === sel : (mode === "plan" || !mob()) && !!l.userData.main;
    q(".cv").textContent = fmt(Math.min(plan.height, cut)) + " m";
    q(".vw").dataset.mode = mode;
    for (const b of qa("[data-m]")) b.setAttribute("aria-pressed", String(b.dataset.m === mode));
    for (const b of qa(".rooms button")) b.setAttribute("aria-pressed", String(b.dataset.r === sel));
    o3.enabled = mode === "3d"; op.enabled = mode === "plan"; redraw();
  }
  function focus(id: string) {
    sel = sel === id && mode !== "in" ? null : id;
    if (mode === "in") enter(id);
    else if (!sel) home();
    else {
      const [x, z] = rooms.find((r) => r.id === id)!.c;
      if (mode === "plan") { op.target.set(x, 0, z); oc.position.set(x, 30, z); oc.zoom = 1.9; oc.updateProjectionMatrix(); op.update(); }
      else { const k = v.clientWidth / v.clientHeight < 1 ? 1.5 : 1; o3.target.set(x, 0.3, z); cam.position.set(x + 1.2 * k, 7.4 * k, z + 5.4 * k); o3.update(); }
    }
    apply();
  }
  function setMode(m: typeof mode) { const was = mode; mode = m; if (m === "in") enter(sel || startRoom()); else if (was === "in" || !sel) { sel = null; home(); } else { const s = sel; sel = null; focus(s); } hint(); apply(); ui(); }
  const startRoom = () => (rooms.find((r) => r.type === "living") || rooms.slice().sort((a, b) => b.a - a.a)[0]).id;
  for (const b of qa("[data-m]")) b.onclick = () => setMode(b.dataset.m as typeof mode);
  q(".rooms").innerHTML = rooms.map((r) => {
    const xs = r.p.map((p) => p[0]), zs = r.p.map((p) => p[1]);
    return `<button data-r="${esc(r.id)}" aria-pressed="false"><b>${esc(r.n)}</b><b>${fmt(r.a, 1)} m²</b><span>${fmt(Math.max(...xs) - Math.min(...xs))} × ${fmt(Math.max(...zs) - Math.min(...zs))} m${r.p.length > 4 ? ", nicht rechteckig" : ""}</span></button>`;
  }).join("");
  for (const b of qa(".rooms button")) b.onclick = () => { focus(b.dataset.r!); if (innerWidth <= 860) v.scrollIntoView({ block: "start" }); };
  for (const s of [".od", ".or", ".oo", ".ow", ".cut"]) q<HTMLInputElement>(s).oninput = apply;

  // ---- measuring ----
  const mg = new T.Group(); sc.add(mg); let ml: Lab | null = null;
  const corners: THREE.Vector3[] = [];
  for (const r of rooms) for (const [x, z] of r.p) corners.push(new T.Vector3(x, 0, z), new T.Vector3(x, ceil(x, z), z));
  const ball = new T.SphereGeometry(0.045, 16, 12), bm = new T.MeshBasicMaterial({ color: 0xffe600, depthTest: false }), ym = new T.LineBasicMaterial({ color: 0xffe600, depthTest: false });
  const clr = () => { mg.clear(); if (ml) { ml.e.remove(); labs.splice(labs.indexOf(ml), 1); ml = null; } };
  const msBtn = q(".ms");
  msBtn.onclick = () => { meas = meas ? null : []; clr(); msBtn.setAttribute("aria-pressed", String(!!meas)); hint(); redraw(); };
  const cur = () => (mode === "in" ? wc : mode === "plan" ? oc : cam);
  const ray = new T.Raycaster();
  const ndc = (e: PointerEvent | MouseEvent) => { const b = cv.getBoundingClientRect(); ray.setFromCamera(new T.Vector2(((e.clientX - b.left) / b.width) * 2 - 1, 1 - ((e.clientY - b.top) / b.height) * 2), cur()); };
  let down: { x: number; y: number; id: number; yaw: number; pit: number } | null = null;
  cv.addEventListener("pointerdown", (e) => { down = { x: e.clientX, y: e.clientY, id: e.pointerId, yaw, pit }; if (mode === "in") cv.setPointerCapture(e.pointerId); });
  cv.addEventListener("pointermove", (e) => { if (mode === "in" && down && down.id === e.pointerId) { yaw = down.yaw + (e.clientX - down.x) * 0.005; pit = Math.max(-1.3, Math.min(1.3, down.pit + (e.clientY - down.y) * 0.005)); redraw(); } });
  addEventListener("pointercancel", () => (down = null));
  cv.addEventListener("pointerup", (e) => {
    const d = down; down = null;
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6) return;
    if (!meas) { const dq = doorAt(e); if (dq) { toggle(dq); return; } }
    if (!meas && mode !== "in") return;
    ndc(e);
    const h = ray.intersectObjects(pick.filter((m) => m.visible)).find((h) => h.point.y <= plane.constant + 0.001);
    if (!h) return;
    let p = h.point.clone();
    if (!meas) { if (!cs) go(p.x, p.z); return; }
    const n = corners.find((c) => c.distanceTo(p) < 0.14); if (n) p = n.clone();
    if (meas.length >= 2) { meas = []; clr(); }
    meas.push(p); const s = new T.Mesh(ball, bm); s.position.copy(p); s.renderOrder = 9; mg.add(s);
    if (meas.length === 2) {
      const l = new T.Line(new T.BufferGeometry().setFromPoints(meas), ym); l.renderOrder = 8; mg.add(l);
      const c = meas[0].clone().add(meas[1]).multiplyScalar(0.5), D = meas[0].distanceTo(meas[1]);
      ml = lab(fmt(D) + " m", "m", c.x, c.y, c.z); say("Abstand " + fmt(D) + " m. Antippen für eine neue Messung.");
    } else hint();
    redraw();
  });
  cv.addEventListener("dblclick", (e) => {
    if (mode === "in" || meas || cs || doorAt(e)) return;
    ndc(e); const h = ray.intersectObjects(pick.filter((m) => m.visible)).find((h) => h.point.y < 0.1);
    const r = h && roomAt(h.point.x, h.point.z); if (r) { sel = r.id; setMode("in"); }
  });
  const keys: Record<string, number> = {};
  addEventListener("keydown", (e) => { if (mode !== "in" || /INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName)) return; if (/^(Arrow|Key[WASD])/.test(e.code) && root.contains(document.activeElement) || document.activeElement === document.body) { if (/^(Arrow|Key[WASD])/.test(e.code)) { keys[e.code] = 1; e.preventDefault(); redraw(); } } });
  addEventListener("keyup", (e) => { keys[e.code] = 0; });
  addEventListener("blur", () => { for (const k in keys) keys[k] = 0; });
  for (const b of qa(".pad button")) {
    const k = b.dataset.k!;
    b.onpointerdown = () => { keys[k] = 1; redraw(); };
    for (const t of ["pointerup", "pointerleave", "pointercancel"]) b.addEventListener(t, () => (keys[k] = 0));
    b.onclick = (e) => { if (!e.detail) { keys[k] = 1; redraw(); setTimeout(() => (keys[k] = 0), 200); } };
  }

  // ---- doors: interaction ----
  const sector = (d: DS): P[] => { const p: P[] = [d.hinge]; for (let i = 0; i <= 6; i++) { const a = doorAngle(d, i / 6); p.push([d.hinge[0] + d.width * Math.cos(a), d.hinge[1] + d.width * Math.sin(a)]); } return p; };
  const SW = DR.filter((d) => !d.exterior).map(sector);
  function showDoors() { const s = ck(".oo"); for (const d of DR) d.g.visible = d.fr.visible = s && (!d.exterior || mode === "in" || ck(".ow") || (mode === "3d" && ck(".or"))); }
  function reach(d: DS): { f: number; o?: Item } {
    for (let f = 0.02; f <= 1.001; f += 0.02) {
      const a = doorAngle(d, f), c: P = [Math.cos(a), Math.sin(a)], n: P = [-c[1] * 0.02, c[0] * 0.02];
      const Pp: P[] = ([[0.04, 1], [d.width, 1], [d.width, -1], [0.04, -1]] as P[]).map(([t, s]) => [d.hinge[0] + c[0] * t + n[0] * s, d.hinge[1] + c[1] * t + n[1] * s]);
      for (const o of items.values()) if (!flat(o) && defY(o.t) < 1.97 && hitP([Pp], parts(o, 0.004))) return { f: Math.max(0, f - 0.02), o };
    }
    return { f: 1 };
  }
  function setDoor(d: DS, open: boolean, quiet = false) {
    d.want = open; const r = open ? reach(d) : { f: 0 }; d.to = r.f; d.stuck = open && r.f < 0.97 && r.o ? CAT[r.o.t][0] : "";
    try { localStorage.setItem(DKEY, JSON.stringify(Object.fromEntries(DR.map((x) => [x.id, x.want])))); } catch {}
    if (!quiet && !cs) say(d.name + ": " + (open ? (d.stuck ? "Tür stößt an: " + d.stuck + "." : "Tür offen.") : "Tür geschlossen."));
    listDoors(); redraw();
  }
  const toggle = (d: DS) => setDoor(d, !d.want);
  function listDoors() {
    for (const b of qa(".drs button")) {
      const d = DR.find((x) => x.id === b.dataset.d)!; b.setAttribute("aria-pressed", String(d.want));
      const s = b.lastChild as HTMLElement; s.textContent = d.want ? (d.stuck ? "Stößt an: " + d.stuck : "Offen") : "Geschlossen"; s.className = d.want && d.stuck ? "bad" : "s";
    }
  }
  function recheck() { for (const d of DR) if (d.want) { const r = reach(d), s = r.f < 0.97 && r.o ? CAT[r.o.t][0] : ""; if (Math.abs(r.f - d.to) > 0.005 || s !== d.stuck) { d.to = r.f; d.stuck = s; } } listDoors(); }
  function drawDoors() {
    q(".drs").replaceChildren(...DR.map((d) => { const b = document.createElement("button"); b.type = "button"; b.dataset.d = d.id; const a = document.createElement("span"), c = document.createElement("span"); a.textContent = d.name; b.append(a, c); b.onclick = () => toggle(d); return b; }));
    q(".dall").onclick = () => { for (const d of DR) if (!d.exterior) setDoor(d, true, true); say("Alle Zimmertüren offen."); };
    q(".dnone").onclick = () => { for (const d of DR) setDoor(d, false, true); say("Alle Türen geschlossen."); };
    for (const d of DR) { const l = document.createElementNS("http://www.w3.org/2000/svg", "line"); l.setAttribute("x1", String(d.hinge[0])); l.setAttribute("y1", String(d.hinge[1])); d.ln = l; mp.insertBefore(l, me); pose(d); }
    recheck();
  }
  const segD = (x: number, z: number, a: P, b: P) => { const dx = b[0] - a[0], dz = b[1] - a[1], t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz))); return Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t); };
  function doorAt(e: MouseEvent): DS | null {
    const vis = DR.filter((d) => d.g.visible); if (!vis.length) return null;
    ndc(e);
    if (mode === "plan") {
      const p = new T.Vector3(); if (!ray.ray.intersectPlane(new T.Plane(new T.Vector3(0, 1, 0), 0), p)) return null;
      const b = cv.getBoundingClientRect(), r = 14 / (b.height / ((oc.top - oc.bottom) / oc.zoom));
      let m: { d: number; q: DS } | null = null;
      for (const d of vis) { const dd = Math.min(segD(p.x, p.z, d.hinge, doorTip(d, d.f)), segD(p.x, p.z, d.hinge, doorTip(d, 0))); if (dd < Math.max(0.1, r) && (!m || dd < m.d)) m = { d: dd, q: d }; }
      return m && m.q;
    }
    const h = ray.intersectObjects(leafs.filter((m) => m.parent!.visible)).find((h) => h.point.y <= plane.constant + 0.001);
    if (!h) return null;
    const w = ray.intersectObjects([...pick.filter((m) => m.visible), ...fg.children], true).find((x) => x.point.y <= plane.constant + 0.001);
    return w && w.distance < h.distance - 0.01 ? null : (h.object.userData.door as DS);
  }
  const cross = (a: P, b: P, c: P, d: P) => { const o = (p: P, q: P, r: P) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])); return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b); };
  const blockAt = (x: number, z: number, x2: number, z2: number) => DR.find((d) => !d.exterior && d.f < 0.55 && cross([x, z], [x2, z2], d.hinge, doorTip(d, 0)));
  const shutBy = (p: THREE.Vector3, dx: number, dz: number) => DR.some((d) => { if (d.f > 0.5) return false; const t = doorTip(d, d.f), a = segD(p.x, p.z, d.hinge, t), b = segD(p.x + dx, p.z + dz, d.hinge, t); return b < 0.22 && b < a; });

  // ---- furniture ----
  const items = new Map<string, Item>(), meshes = new Map<string, THREE.Group>(), fg = new T.Group(); sc.add(fg);
  let cs: string | null = null, drag: any = null, grp = 0;
  const defY = (t: string) => (CAT[t] || [])[7] || 0;
  function sync(o: Item) {
    let g = meshes.get(o.id); const k = [o.t, o.w, o.d, o.h, o.c, o.m ? 1 : 0].join();
    if (!g || g.userData.k !== k) { if (g) fg.remove(g); g = model(o); g.userData = { id: o.id, k }; fg.add(g); meshes.set(o.id, g); }
    g.position.set(o.x, defY(o.t), o.z); g.rotation.y = -o.r * DEG; redraw();
  }
  function drop(id: string) { items.delete(id); const g = meshes.get(id); if (g) fg.remove(g); meshes.delete(id); if (cs === id) cs = null; redraw(); }
  const ax = (o: Item) => { const a = o.r * DEG; return { u: [Math.cos(a), Math.sin(a)] as P, n: [-Math.sin(a), Math.cos(a)] as P }; };
  const quadOf = (o: { x: number; z: number; r: number; w: number; d: number }, e = 0): P[] => { const { u, n } = ax(o as Item), a = o.w / 2 - e, b = o.d / 2 - e; return ([[-a, -b], [a, -b], [a, b], [-a, b]] as P[]).map(([p, q2]) => [o.x + u[0] * p + n[0] * q2, o.z + u[1] * p + n[1] * q2]); };
  const parts = (o: Item, e = 0): P[][] => {
    if (o.t !== "corner") return [quadOf(o, e)];
    const { u, n } = ax(o), k = Math.min(0.92, o.d * 0.62), s = o.m ? -1 : 1;
    const f = (a: number, b: number, w: number, d: number) => quadOf({ ...o, w, d, x: o.x + u[0] * a + n[0] * b, z: o.z + u[1] * a + n[1] * b }, e);
    return [f(0, -o.d / 2 + k / 2, o.w, k), f(s * (o.w / 2 - k / 2), k / 2, k, o.d - k)];
  };
  function hit(A: P[], Bq: P[]) {
    for (const Pp of [A, Bq]) for (let i = 0; i < Pp.length; i++) {
      const [a, b] = Pp[i], [c, d] = Pp[(i + 1) % Pp.length], nx = b - d, nz = c - a;
      let p0 = 1e9, p1 = -1e9, q0 = 1e9, q1 = -1e9;
      for (const p of A) { const s = p[0] * nx + p[1] * nz; p0 = Math.min(p0, s); p1 = Math.max(p1, s); }
      for (const p of Bq) { const s = p[0] * nx + p[1] * nz; q0 = Math.min(q0, s); q1 = Math.max(q1, s); }
      if (p1 <= q0 + 1e-6 || q1 <= p0 + 1e-6) return false;
    }
    return true;
  }
  const hitP = (A: P[][], Bq: P[][]) => A.some((a) => Bq.some((b) => hit(a, b)));
  const FIX = plan.fixtures.map((f) => [FIXTURE_NAMES[f.t] || "ein Einbauteil", quadOf({ x: f.x, z: f.z, r: f.r, w: f.w, d: f.d }), f.y || 0, (f.y || 0) + f.h] as [string, P[], number, number]);
  const flat = (o: Item) => o.t === "rug";
  const near2 = (o: { x: number; z: number }) => rooms.find((r) => inPoly(o.x, o.z, r.p));
  function problem(o: Item): string {
    const qd = quadOf(o, 0.004), qs = parts(o, 0.004), y0 = defY(o.t), y1 = y0 + o.h, R = near2(o);
    if (!R) return "Außerhalb der Räume";
    const e: P[] = [];
    for (let i = 0; i < 4; i++) for (let k = 0; k < 8; k++) e.push([qd[i][0] + ((qd[(i + 1) % 4][0] - qd[i][0]) * k) / 8, qd[i][1] + ((qd[(i + 1) % 4][1] - qd[i][1]) * k) / 8]);
    if (e.some((p) => !inPoly(p[0], p[1], R.p)) || R.p.some((p) => inPoly(p[0], p[1], qd))) return "Ragt in die Wand";
    const m = Math.min(...e.map((p) => ceil(p[0], p[1])));
    if (y1 > m + 0.005) return `Passt nicht unter die Schräge: hier ${Math.round(m * 100)} cm`;
    if (flat(o)) return "";
    for (const [n, p, a, b] of FIX) if (y1 > a && y0 < b && hitP(qs, [p])) return "Stößt an " + n;
    for (const p of items.values()) if (p.id !== o.id && !flat(p)) { const b0 = defY(p.t); if (y1 > b0 + 0.001 && y0 < b0 + p.h - 0.001 && hitP(qs, parts(p, 0.004))) return "Überschneidet sich mit: " + CAT[p.t][0]; }
    if (y0 < 1.9) { if (hitP(qs, walk)) return "Versperrt den Durchgang"; if (hitP(qs, SW)) return "Blockiert eine Tür"; }
    return "";
  }
  type Edge = { a: P; L: number; t: P; n: P };
  const edgesOf = (R: (typeof rooms)[0]): Edge[] => {
    const c = R.p.reduce((s, p, i) => { const n = R.p[(i + 1) % R.p.length]; return s + p[0] * n[1] - n[0] * p[1]; }, 0) > 0 ? 1 : -1;
    return R.p.map((a, i) => { const b = R.p[(i + 1) % R.p.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]), t: P = [(b[0] - a[0]) / L, (b[1] - a[1]) / L]; return { a, L, t, n: [-t[1] * c, t[0] * c] as P }; });
  };
  const E = new Map(rooms.map((r) => [r.id, edgesOf(r)]));
  function snap(o: Item) {
    const R = near2(o); if (!R) return; const { u, n } = ax(o);
    for (const p of items.values()) {
      if (p.id === o.id || flat(p) || flat(o) || Math.abs((((p.r - o.r) % 90) + 90) % 90) > 0.1) continue;
      const Pa = ax(p), dx = o.x - p.x, dz = o.z - p.z;
      const qq = [u, n].map((vv, i) => { const c = dx * vv[0] + dz * vv[1], hs = (i ? o.d : o.w) / 2 + (Math.abs(vv[0] * Pa.u[0] + vv[1] * Pa.u[1]) > 0.7 ? p.w : p.d) / 2; return { c, hs, v: vv }; });
      for (const [i, j] of [[0, 1], [1, 0]]) { const A = qq[i], Bq = qq[j]; if (Math.abs(Math.abs(A.c) - A.hs) < 0.07 && Math.abs(Bq.c) < Bq.hs - 0.02) { const s = Math.sign(A.c) * A.hs - A.c; o.x += A.v[0] * s; o.z += A.v[1] * s; break; } }
    }
    for (const e of E.get(R.id)!) {
      const dx = o.x - e.a[0], dz = o.z - e.a[1], al = dx * e.t[0] + dz * e.t[1]; if (al < -0.05 || al > e.L + 0.05) continue;
      const dc = dx * e.n[0] + dz * e.n[1], s = (Math.abs(u[0] * e.n[0] + u[1] * e.n[1]) * o.w) / 2 + (Math.abs(n[0] * e.n[0] + n[1] * e.n[1]) * o.d) / 2;
      if (Math.abs(dc - s) < 0.1) { o.x += e.n[0] * (s - dc); o.z += e.n[1] * (s - dc); }
    }
  }
  const deg = (e: Edge) => Math.round((Math.atan2(-e.n[0], e.n[1]) * 1800) / PI) / 10;
  function toWall(o: Item) {
    const R = near2(o); if (!R) return; let best: { s: number; q: Item } | null = null;
    for (const e of E.get(R.id)!) {
      if (e.L < o.w * 0.5) continue;
      const dx = o.x - e.a[0], dz = o.z - e.a[1], al = Math.max(o.w / 2, Math.min(e.L - o.w / 2, dx * e.t[0] + dz * e.t[1])), dc = dx * e.n[0] + dz * e.n[1];
      if (dc < -0.1) continue;
      const qq = { ...o, r: deg(e), x: e.a[0] + e.t[0] * al + (e.n[0] * o.d) / 2, z: e.a[1] + e.t[1] * al + (e.n[1] * o.d) / 2 };
      const s = dc + Math.hypot(qq.x - o.x, qq.z - o.z) * 0.3 + (/Wand|Schräge/.test(problem(qq)) ? 3 : 0);
      if (!best || s < best.s) best = { s, q: qq };
    }
    if (best) Object.assign(o, best.q);
  }
  function place(o: Item, R: (typeof rooms)[0]) {
    const [cx1, cz1] = mode === "in" ? [wc.position.x - Math.sin(yaw) * 1.6, wc.position.z - Math.cos(yaw) * 1.6] : R.c;
    let best: { s: number; q: Item } | null = null;
    const tryP = (x: number, z: number, r: number, pen: number) => { const qq = { ...o, x, z, r }; if (problem(qq)) return; const s = Math.hypot(x - cx1, z - cz1) + pen; if (!best || s < best.s) best = { s, q: qq }; };
    if (CAT[o.t][5]) for (const e of E.get(R.id)!) for (let a = o.w / 2; a <= e.L - o.w / 2 + 0.001; a += 0.1) tryP(e.a[0] + e.t[0] * a + e.n[0] * (o.d / 2 + 0.001), e.a[1] + e.t[1] * a + e.n[1] * (o.d / 2 + 0.001), deg(e), 0);
    if (!best) { const X = R.p.map((p) => p[0]), Z = R.p.map((p) => p[1]); for (let x = Math.min(...X); x < Math.max(...X); x += 0.15) for (let z = Math.min(...Z); z < Math.max(...Z); z += 0.15) for (const r of [0, 90]) tryP(x, z, r, r / 900); }
    if (best) Object.assign(o, (best as { q: Item }).q); else [o.x, o.z] = R.c;
  }
  // history
  let undo: string[] = [], redo: string[] = [];
  const shot = () => JSON.stringify([...items.values()]);
  const mark = () => { undo.push(shot()); if (undo.length > 60) undo.shift(); redo = []; };
  function restore(s: string) {
    const n = new Map<string, Item>((JSON.parse(s) as Item[]).map((o) => [o.id, o]));
    for (const id of [...items.keys()]) if (!n.has(id)) { drop(id); save(id); }
    for (const [id, o] of n) if (JSON.stringify(items.get(id)) !== JSON.stringify(o)) { items.set(id, o); sync(o); save(id); }
    ui();
  }
  const back = () => { if (undo.length) { redo.push(shot()); restore(undo.pop()!); } }, fwd = () => { if (redo.length) { undo.push(shot()); restore(redo.pop()!); } };
  // saving through the store, one request per item at a time
  const store = opt.store, wait = new Set<string>(), busy = new Set<string>(); let tmr = 0;
  const stat = (t: string) => (q(".sv").textContent = t);
  function save(id: string) { wait.add(id); clearTimeout(tmr); tmr = window.setTimeout(flush, 350); }
  function flush() {
    for (const id of [...wait]) {
      if (busy.has(id)) continue; wait.delete(id); busy.add(id); stat("Speichert …");
      const o = items.get(id); const p = o ? store.save(o) : store.remove(id);
      p.then(() => { busy.delete(id); if (wait.size) flush(); else if (!busy.size) stat(store.label); },
        () => { busy.delete(id); wait.add(id); stat("Speichern fehlgeschlagen, neuer Versuch in 5 s"); clearTimeout(tmr); tmr = window.setTimeout(flush, 5000); });
    }
  }
  // selection box, distances to walls
  const bg1 = new T.BoxGeometry(1, 1, 1);
  const box3 = new T.LineSegments(new T.EdgesGeometry(bg1), new T.LineBasicMaterial({ color: 0xffe600, depthTest: false })); box3.renderOrder = 7; box3.visible = false; sc.add(box3);
  const foot = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({ color: 0xe0301e, transparent: true, opacity: 0.45, depthTest: false, side: T.DoubleSide })); foot.rotation.order = "YXZ"; foot.renderOrder = 6; foot.visible = false; sc.add(foot);
  const gl = new T.LineSegments(new T.BufferGeometry(), new T.LineBasicMaterial({ color: 0x111111, depthTest: false })); gl.renderOrder = 7; gl.frustumCulled = false; sc.add(gl);
  const gaps = [0, 1, 2, 3].map(() => lab("", "g", 0, 0, 0, { off: true }));
  function mark3() {
    const o = cs ? items.get(cs) : undefined; box3.visible = !!o; foot.visible = gl.visible = false; for (const g of gaps) g.off = true; if (!o) return "";
    const p = problem(o), y = defY(o.t);
    box3.position.set(o.x, y + o.h / 2, o.z); box3.scale.set(o.w + 0.01, o.h + 0.01, o.d + 0.01); box3.rotation.y = -o.r * DEG; (box3.material as THREE.LineBasicMaterial).color.set(p ? 0xe0301e : 0xffe600);
    foot.visible = !!p; foot.position.set(o.x, 0.025, o.z); foot.scale.set(o.w, o.d, 1); foot.rotation.set(-PI / 2, -o.r * DEG, 0);
    const R = near2(o);
    if (R && mode !== "in") {
      gl.visible = true; const { u, n } = ax(o), f: number[] = [];
      ([[u, o.w / 2], [[-u[0], -u[1]], o.w / 2], [n, o.d / 2], [[-n[0], -n[1]], o.d / 2]] as [P, number][]).forEach(([v1, s], i) => {
        const x = o.x + v1[0] * s, z = o.z + v1[1] * s; let t = 1e9;
        for (const e of E.get(R.id)!) { const k = v1[0] * e.n[0] + v1[1] * e.n[1]; if (k > -1e-6) continue; const qq = -((x - e.a[0]) * e.n[0] + (z - e.a[1]) * e.n[1]) / k, al = (x + v1[0] * qq - e.a[0]) * e.t[0] + (z + v1[1] * qq - e.a[1]) * e.t[1]; if (qq > -0.01 && al >= -0.01 && al <= e.L + 0.01) t = Math.min(t, qq); }
        if (t < 0.03 || t > 12) return;
        f.push(x, 0.04, z, x + v1[0] * t, 0.04, z + v1[1] * t); const g = gaps[i]; g.off = false; g.e.textContent = Math.round(t * 100) + " cm"; g.p.set(x + (v1[0] * t) / 2, 0.04, z + (v1[1] * t) / 2);
      });
      gl.geometry.dispose(); gl.geometry = new T.BufferGeometry(); gl.geometry.setAttribute("position", new T.Float32BufferAttribute(f, 3));
    }
    return p;
  }
  const el = (t: string, a: Record<string, any> = {}, ...k: (Node | string)[]) => { const e = document.createElement(t) as any; for (const i in a) i in e ? (e[i] = a[i]) : e.setAttribute(i, a[i]); e.append(...k); return e as HTMLElement; };
  const MIR = /^(corner|fridge)$/;
  function ui() {
    const o = cs ? items.get(cs) : undefined, p = mark3();
    q(".vw").classList.toggle("has", !!o); q(".bar").hidden = q(".edit").hidden = !o;
    if (o) {
      q(".bn").textContent = CAT[o.t][0]; (q('[data-a="mi"]') as HTMLElement).hidden = !MIR.test(o.t);
      const bs = q(".bs"); bs.textContent = p || "Passt"; bs.className = "bs" + (p ? " bad" : "");
      for (const i of qa("[data-f]") as HTMLInputElement[]) if (document.activeElement !== i) { const k = i.dataset.f as "w" | "d" | "h" | "r"; i.value = String(k === "r" ? Math.round((((o.r % 360) + 360) % 360)) : Math.round(o[k] * 100)); }
      q(".en").textContent = CAT[o.t][0];
      for (const b of qa(".cols button")) b.setAttribute("aria-pressed", String(b.dataset.c === o.c));
    }
    if (!drag) recheck();
    (q(".un") as HTMLButtonElement).disabled = !undo.length || !!store.readOnly; (q(".re") as HTMLButtonElement).disabled = !redo.length; (q(".wipe") as HTMLButtonElement).disabled = !items.size;
    const beds = [...items.values()].reduce((s, i) => s + (SLEEPS[i.t] || 0), 0);
    q(".t3").textContent = String(beds);
    q(".cnt").textContent = items.size ? "Gestellt: " + items.size : "Noch leer. Möbel antippen, es kommt in den gewählten Raum.";
    q(".lst").replaceChildren(...[...items.values()].map((i) => { const R = near2(i), pr = problem(i); const b = el("button", { type: "button" }, el("span", { textContent: CAT[i.t][0] }), el("span", { className: pr ? "bad" : "s", textContent: pr || (R ? R.n : "") })); b.setAttribute("aria-pressed", String(i.id === cs)); b.onclick = () => { cs = i.id; look(i); ui(); }; return b; }));
    redraw();
  }
  function look(o: Item) {
    if (mode !== "in") return; const R = near2(o), H = roomAt(wc.position.x, wc.position.z); if (R && H && R.id !== H.id) enter(R.id);
    path = []; const dx = o.x - wc.position.x, dz = o.z - wc.position.z; yaw = Math.atan2(-dx, -dz); pit = Math.max(-0.7, -Math.atan2(1.6 - defY(o.t) - o.h / 2, Math.max(0.6, Math.hypot(dx, dz))));
  }
  const newId = () => "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  function add(t: string) {
    const C = CAT[t], here = mode === "in" ? roomAt(wc.position.x, wc.position.z) : rooms.find((r) => r.id === sel);
    const R = here || rooms.find((r) => r.id === startRoom())!;
    mark(); const o: Item = { id: newId(), t, x: 0, z: 0, r: 0, w: C[1], d: C[2], h: C[3], c: C[6] };
    place(o, R); items.set(o.id, o); cs = o.id; sync(o); save(o.id); look(o); ui();
    if (innerWidth <= 860) v.scrollIntoView({ block: "start" });
  }
  function edit(f: (o: Item) => void) { const o = cs ? items.get(cs) : undefined; if (!o) return; mark(); f(o); sync(o); save(o.id); ui(); }
  const act: Record<string, () => void> = {
    rl: () => edit((o) => (o.r -= 15)), rr: () => edit((o) => (o.r += 15)), r9: () => edit((o) => { o.r = Math.round(o.r / 45) * 45 + 90; snap(o); }),
    mi: () => edit((o) => { if (o.m) delete o.m; else o.m = true; }), wl: () => edit(toWall),
    cp: () => { const o = cs ? items.get(cs) : undefined; if (!o) return; mark(); const n = { ...o, id: newId() }, { u } = ax(o); for (const s of [1, -1]) { n.x = o.x + u[0] * (o.w + 0.002) * s; n.z = o.z + u[1] * (o.w + 0.002) * s; if (!problem(n)) break; } if (problem(n)) { const R = near2(o); if (R) place(n, R); } items.set(n.id, n); cs = n.id; sync(n); save(n.id); ui(); },
    rm: () => { if (!cs) return; mark(); const id = cs; drop(id); save(id); ui(); hint(); }, ok: () => { cs = null; ui(); hint(); },
  };
  for (const b of qa("[data-a]")) b.onclick = act[b.dataset.a!];
  q(".un").onclick = back; q(".re").onclick = fwd; q(".wipe").onclick = () => { mark(); for (const id of [...items.keys()]) { drop(id); save(id); } ui(); };
  for (const i of qa("[data-f]") as HTMLInputElement[]) i.onchange = () => {
    const k = i.dataset.f as "w" | "d" | "h" | "r", n = +i.value;
    if (k === "r") edit((o) => (o.r = Number.isFinite(n) ? n : o.r));
    else if (n) edit((o) => (o[k] = Math.min(k === "h" ? Math.round(plan.height * 100) : 600, Math.max(k === "h" ? 1 : 5, n)) / 100));
    i.blur(); ui();
  };
  q(".cols").replaceChildren(...COLORS.map(([c, n]) => { const b = el("button", { type: "button", title: n }); b.setAttribute("aria-label", n); b.dataset.c = c; b.style.background = c; b.onclick = () => edit((o) => (o.c = c)); return b; }));
  function cat() {
    for (const b of qa(".grp button")) b.setAttribute("aria-pressed", String(+b.dataset.g! === grp));
    q(".cat").replaceChildren(...Object.entries(CAT).filter(([, c]) => c[4] === grp).map(([t, c]) => { const b = el("button", { type: "button" }, el("span", { textContent: c[0] }), el("span", { className: "s", textContent: [c[1], c[2], c[3]].map((n) => Math.round(n * 100)).slice(0, t === "rug" ? 2 : 3).join(" × ") + " cm" })); b.onclick = () => add(t); return b; }));
  }
  q(".grp").replaceChildren(...GROUPS.map((g, i) => { const b = el("button", { type: "button", textContent: g }); b.dataset.g = String(i); b.onclick = () => { grp = i; cat(); }; return b; }));
  cat();
  // dragging furniture: capture before the camera controls see the event
  const fl = new T.Plane(new T.Vector3(0, 1, 0), 0), pt = new T.Vector3();
  function under(e: PointerEvent) {
    ndc(e); const h = ray.intersectObjects(fg.children, true)[0]; if (!h) return null;
    const w = ray.intersectObjects(pick.filter((m) => m.visible)).find((x) => x.point.y <= plane.constant + 0.001 && mode !== "plan");
    if (w && w.distance < h.distance - 0.02) return null;
    let g = h.object; while (g.parent !== fg) g = g.parent!; return { id: g.userData.id as string, p: h.point };
  }
  v.addEventListener("pointerdown", (e) => {
    if (e.target !== cv || meas || e.button > 0 || drag) return; const h = under(e); if (!h) return;
    e.stopPropagation(); o3.enabled = op.enabled = false; cs = h.id; const o = items.get(cs)!; fl.constant = -h.p.y;
    drag = { id: cs, pid: e.pointerId, dx: o.x - h.p.x, dz: o.z - h.p.z, sx: e.clientX, sy: e.clientY, on: false, s: shot() }; ui();
  }, true);
  addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.pid) { if (!drag && e.target === cv && e.pointerType === "mouse" && !e.buttons && !meas) cv.style.cursor = under(e) ? "grab" : doorAt(e) ? "pointer" : ""; return; }
    if (!drag.on && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 5) return;
    const o = items.get(drag.id); if (!o) return;
    if (!drag.on) { drag.on = true; undo.push(drag.s); redo = []; }
    ndc(e); if (!ray.ray.intersectPlane(fl, pt) || pt.distanceTo(ray.ray.origin) > (mode === "in" ? 9 : 80)) return;
    const X = o.x, Z = o.z; o.x = pt.x + drag.dx; o.z = pt.z + drag.dz;
    if (!near2(o)) { o.x = X; o.z = Z; } else if (!e.altKey) snap(o);
    cv.style.cursor = "grabbing"; sync(o); const p = mark3(); const bs = q(".bs"); bs.textContent = p || "Passt"; bs.className = "bs" + (p ? " bad" : "");
  });
  const endD = (e: PointerEvent) => { if (!drag || e.pointerId !== drag.pid) return; const d = drag; drag = null; cv.style.cursor = ""; o3.enabled = mode === "3d"; op.enabled = mode === "plan"; if (d.on) save(d.id); ui(); };
  addEventListener("pointerup", endD); addEventListener("pointercancel", endD);
  let ds: [number, number] | null = null;
  cv.addEventListener("pointerdown", (e) => (ds = [e.clientX, e.clientY]));
  cv.addEventListener("pointerup", (e) => { if (ds && cs && !drag && Math.hypot(e.clientX - ds[0], e.clientY - ds[1]) < 6) { cs = null; ui(); hint(); } ds = null; });
  addEventListener("keydown", (e) => {
    const tg = e.target as HTMLInputElement; if (/INPUT|TEXTAREA|SELECT/.test(tg.tagName) && !/checkbox|range/.test(tg.type)) return;
    const c = e.ctrlKey || e.metaKey;
    if (c && e.code === "KeyZ") { e.preventDefault(); e.shiftKey ? fwd() : back(); return; }
    if (c && e.code === "KeyY") { e.preventDefault(); fwd(); return; }
    if (!cs || c) return;
    const o = items.get(cs);
    if (e.code === "KeyM" && o && MIR.test(o.t)) act.mi(); else if (e.code === "KeyR") act[e.shiftKey ? "rl" : "r9"]();
    else if (e.code === "Delete" || e.code === "Backspace") { e.preventDefault(); act.rm(); } else if (e.code === "Escape") act.ok();
    else if (mode === "plan" && /^Arrow/.test(e.code)) { e.preventDefault(); const k = e.shiftKey ? 0.01 : 0.05; edit((o2) => { const X = o2.x, Z = o2.z; o2.x += e.code === "ArrowRight" ? k : e.code === "ArrowLeft" ? -k : 0; o2.z += e.code === "ArrowDown" ? k : e.code === "ArrowUp" ? -k : 0; if (!near2(o2)) { o2.x = X; o2.z = Z; } }); }
  });

  // ---- frame loop ----
  const tmp = new T.Vector3(); let last = 0, ro = "";
  function labels(c: THREE.Camera) {
    const w = v.clientWidth, h = v.clientHeight, box: number[][] = [];
    const order = [...labs].sort((a, b) => "mgrd".indexOf(a.c) - "mgrd".indexOf(b.c));
    for (const L of order) {
      let s = L.c === "m" || (L.c === "g" ? !L.off : ck(".od") && mode !== "in" && !(mode === "3d" && ck(".or")));
      if (s && sel && L.r && L.r !== sel && L.c === "d") s = false;
      if (s && !sel && L.c === "d" && !L.main) s = false;
      if (s && L.c === "d" && !sel && mode === "3d" && mob()) s = false;
      if (s) {
        tmp.copy(L.p).project(c); s = tmp.z < 1; const x = ((tmp.x + 1) / 2) * w, y = ((1 - tmp.y) / 2) * h;
        L.e.style.display = ""; const W = L.e.offsetWidth / 2, H = L.e.offsetHeight / 2;
        if (s && L.c !== "m" && L.c !== "g" && box.some((b) => Math.abs(b[0] - x) < b[2] + W + 2 && Math.abs(b[1] - y) < b[3] + H + 2)) s = false;
        if (s) { box.push([x, y, W, H]); L.e.style.transform = `translate(${x - W}px,${y - H}px)`; }
      }
      if (!s) L.e.style.display = "none";
    }
  }
  let alive = true;
  function tick(t: number) {
    if (!alive) return; requestAnimationFrame(tick);
    const dt = Math.min(0.05, (t - last) / 1000); last = t;
    if (mode === "3d") o3.update(); else if (mode === "plan") op.update();
    else {
      const f = (keys.ArrowUp || keys.KeyW ? 1 : 0) - (keys.ArrowDown || keys.KeyS ? 1 : 0), s = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0), r = (keys.ArrowLeft ? 1 : 0) - (keys.ArrowRight ? 1 : 0);
      if (f || s) path = [];
      if (path.length && !document.hidden) {
        const p = wc.position, [x, z] = path[0], dx = x - p.x, dz = z - p.z, D = Math.hypot(dx, dz), st = 2.1 * dt;
        const bd = blockAt(p.x, p.z, p.x + (dx / D) * Math.min(D, 0.75), p.z + (dz / D) * Math.min(D, 0.75));
        if (bd && bd.to < 0.4) setDoor(bd, true);
        if (D > 0.25 && !down) { let a = Math.atan2(-dx, -dz) - yaw; a = Math.atan2(Math.sin(a), Math.cos(a)); yaw += a * Math.min(1, dt * 4); }
        if (bd && bd.f < 0.55 && !bd.stuck) { /* wait for the door */ } else if (D <= st) { p.x = x; p.z = z; path.shift(); } else { p.x += (dx / D) * st; p.z += (dz / D) * st; }
        dirty = true;
      }
      const R0 = roomAt(wc.position.x, wc.position.z);
      if (R0 && R0.id !== ro) { ro = R0.id; sel = ro; for (const b of qa(".rooms button")) b.setAttribute("aria-pressed", String(b.dataset.r === ro)); for (const e of mp.querySelectorAll("[data-r]")) e.classList.toggle("on", (e as HTMLElement).dataset.r === ro); if (!meas) hint(); }
      if (f || s || r) {
        yaw += r * 1.7 * dt; const k = 2 * dt, dx = (-Math.sin(yaw) * f + Math.cos(yaw) * s) * k, dz = (-Math.cos(yaw) * f - Math.sin(yaw) * s) * k, p = wc.position;
        if (shutBy(p, dx, dz)) { if (!meas) say("Tür ist zu. Antippen, um sie zu öffnen."); }
        else if (ok(p.x + dx, p.z + dz)) { p.x += dx; p.z += dz; } else if (ok(p.x + dx, p.z)) p.x += dx; else if (ok(p.x, p.z + dz)) p.z += dz;
        dirty = true;
      }
      wc.rotation.set(pit, yaw, 0, "YXZ");
      const g = path[path.length - 1]; ring.visible = !!g; if (g) ring.position.set(g[0], 0.02, g[1]);
      me.setAttribute("transform", `translate(${wc.position.x} ${wc.position.z}) rotate(${-yaw * 57.2958}) scale(${(S / 9.5).toFixed(3)})`);
    }
    if (mode !== "in") ring.visible = false;
    for (const d of DR) if (d.f !== d.to) { d.f = Math.abs(d.to - d.f) < 0.01 ? d.to : d.f + Math.sign(d.to - d.f) * Math.min(Math.abs(d.to - d.f), calm ? 1 : dt * 1.7); pose(d); dirty = true; }
    if (!dirty) return; dirty = false;
    ren.setClearColor(getComputedStyle(v).backgroundColor); ren.render(sc, cur()); labels(cur());
  }
  const ro1 = new ResizeObserver(() => fit()); ro1.observe(v);
  new MutationObserver(redraw).observe(document.documentElement, { attributes: true });

  // ---- start ----
  stat("Lädt Möbel …");
  try {
    for (const o of await store.load()) { if (!CAT[o.t]) continue; items.set(o.id, o); sync(o); }
    stat(store.label);
  } catch { stat("Möbel konnten nicht geladen werden"); }
  drawDoors(); fit(); home(); setMode("in"); requestAnimationFrame(tick);
  if (opt.store.readOnly) for (const b of [q(".un"), q(".re")]) (b as HTMLButtonElement).disabled = true;
  return { destroy() { alive = false; ro1.disconnect(); ren.dispose(); root.innerHTML = ""; }, go, setMode, items };
}
