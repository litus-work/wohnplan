/**
 * 2D floor plan editor (SVG). The AI draft is rarely exact, so this is where a
 * person fixes it: drag corners and rooms, add corners, draw rooms, place doors
 * and windows on walls, set the scale from one measured wall, adjust the roof.
 */
import { area, bounds, doorTip, fmt, inPoly, innerPoint, segDist, signedArea, type Door, type P, type Plan, type Room, type RoomType } from "./plan";

const NS = "http://www.w3.org/2000/svg";
const TYPES: [RoomType, string][] = [["living", "Wohnen"], ["bedroom", "Schlafen"], ["kitchen", "Küche"], ["bath", "Bad"], ["hall", "Flur"], ["other", "Sonstiges"]];
const FILL: Record<string, string> = { living: "#e7dccb", bedroom: "#dfe3e8", kitchen: "#e9e1d0", bath: "#d6e6e6", hall: "#e6e4df", other: "#e6e4df" };
type Side = "top" | "bottom" | "left" | "right";
const SIDES: [Side, string][] = [["top", "oben"], ["bottom", "unten"], ["left", "links"], ["right", "rechts"]];
type Sel = { k: "room"; id: string } | { k: "door"; id: string } | { k: "win"; i: number } | { k: "fix"; i: number } | null;
type Tool = "select" | "room" | "door" | "window" | "scale";
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const snap = (v: number, g = 0.05) => Math.round(v / g) * g;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

export interface EditorOptions { onSave(plan: Plan): Promise<string | null>; onChange?(dirty: boolean): void; readOnly?: boolean }

export function mountEditor(root: HTMLElement, start: Plan, opt: EditorOptions) {
  let plan: Plan = structuredClone(start);
  let sel: Sel = null, tool: Tool = "select", dirty = false;
  let undo: string[] = [], redo: string[] = [];
  // which bounding-box side each eave belongs to, so eaves follow when rooms move
  const sidesOf = (p: Plan): Side[] => {
    if (!p.roof) return [];
    const b = bounds(p);
    return p.roof.eaves.map(([a, c]) => {
      const horiz = Math.abs(c[0] - a[0]) > Math.abs(c[1] - a[1]), m = horiz ? (a[1] + c[1]) / 2 : (a[0] + c[0]) / 2;
      return horiz ? (Math.abs(m - b.z0) < Math.abs(m - b.z1) ? "top" : "bottom") : Math.abs(m - b.x0) < Math.abs(m - b.x1) ? "left" : "right";
    });
  };
  let sides = sidesOf(plan);

  root.innerHTML = `<div class="ed">
   <div class="ed-tools" role="toolbar" aria-label="Werkzeuge">
    <button data-t="select" aria-pressed="true">Auswählen</button><button data-t="room" aria-pressed="false">Raum zeichnen</button>
    <button data-t="door" aria-pressed="false">Tür setzen</button><button data-t="window" aria-pressed="false">Fenster setzen</button>
    <button data-t="scale" aria-pressed="false">Maßstab</button><span class="sp"></span>
    <button class="e-un">Rückgängig</button><button class="e-re">Wiederholen</button><button class="e-save primary">Speichern</button>
   </div>
   <div class="ed-main"><svg class="ed-svg" tabindex="0" aria-label="Grundriss-Editor"></svg><p class="ed-hint" role="status"></p></div>
   <aside class="ed-side"><div class="ed-panel"></div><div class="ed-msg" role="status"></div></aside>
  </div>`;
  const $ = <E extends Element = HTMLElement>(s: string) => root.querySelector(s) as unknown as E;
  const svg = $<SVGSVGElement>(".ed-svg"), panel = $(".ed-panel"), msg = $(".ed-msg"), hintEl = $(".ed-hint");
  let view = { x: -1, z: -1, w: 12, h: 10 };
  const fitView = () => {
    const b = bounds(plan), r = svg.getBoundingClientRect(), a = r.width / Math.max(1, r.height) || 1.3;
    let w = b.w + 1.6, h = b.d + 2.6; if (w / h > a) h = w / a; else w = h * a;
    view = { x: b.cx - w / 2, z: b.cz - h / 2 + 0.45, w, h }; // room for the hint line at the bottom
  };
  const toPlan = (e: { clientX: number; clientY: number }): P => {
    const r = svg.getBoundingClientRect();
    return [view.x + ((e.clientX - r.left) / r.width) * view.w, view.z + ((e.clientY - r.top) / r.height) * view.h];
  };
  const px = () => view.w / Math.max(1, svg.getBoundingClientRect().width); // metres per screen pixel
  const mark = () => { undo.push(JSON.stringify({ plan, sides })); if (undo.length > 80) undo.shift(); redo = []; setDirty(true); };
  const setDirty = (d: boolean) => { dirty = d; opt.onChange?.(d); ($(".e-save") as HTMLButtonElement).textContent = d ? "Speichern" : "Gespeichert"; };
  const restore = (s: string) => { const o = JSON.parse(s); plan = o.plan; sides = o.sides; if (sel && !exists(sel)) sel = null; draw(); };
  const exists = (s: NonNullable<Sel>) => s.k === "room" ? plan.rooms.some((r) => r.id === s.id) : s.k === "door" ? plan.doors.some((d) => d.id === s.id) : s.k === "win" ? !!plan.windows[s.i] : !!plan.fixtures[s.i];
  const room = (id: string) => plan.rooms.find((r) => r.id === id)!;
  const hint = (t: string) => (hintEl.textContent = t);

  function hintFor() {
    hint({ select: "Ecken ziehen, Räume verschieben, auf + klicken für eine neue Ecke. Doppelklick auf eine Ecke löscht sie. Leere Fläche ziehen verschiebt die Ansicht.",
      room: "Auf freier Fläche ein Rechteck aufziehen.", door: "Auf eine Wand klicken, die Tür öffnet in den angeklickten Raum.",
      window: "Auf eine Außenwand klicken.", scale: "Auf eine Wand klicken, deren echte Länge du gemessen hast." }[tool]);
  }

  // ---- geometry helpers ----
  function nearestEdge(p: P, maxD: number) {
    let best: { r: Room; i: number; d: number } | null = null;
    for (const r of plan.rooms) r.poly.forEach((a, i) => { const b = r.poly[(i + 1) % r.poly.length], d = segDist(p[0], p[1], a, b); if (d < maxD && (!best || d < best.d)) best = { r, i, d }; });
    return best as { r: Room; i: number; d: number } | null;
  }
  function overlapProblems(): string[] {
    const out: string[] = [];
    for (const r of plan.rooms) if (!simple(r.poly)) out.push(`${r.name}: Umriss schneidet sich`);
    for (let i = 0; i < plan.rooms.length; i++) for (let j = i + 1; j < plan.rooms.length; j++) {
      const a = plan.rooms[i], b = plan.rooms[j];
      if (a.poly.some((p) => inPoly(p[0], p[1], b.poly) && edgeDist(p, b.poly) > 0.05) || b.poly.some((p) => inPoly(p[0], p[1], a.poly) && edgeDist(p, a.poly) > 0.05)) out.push(`${a.name} und ${b.name} überlappen`);
    }
    return out;
  }
  const edgeDist = (p: P, poly: P[]) => Math.min(...poly.map((a, i) => segDist(p[0], p[1], a, poly[(i + 1) % poly.length])));
  function simple(p: P[]) {
    const o = (a: P, b: P, c: P) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    for (let i = 0; i < p.length; i++) for (let j = i + 2; j < p.length; j++) {
      if (i === 0 && j === p.length - 1) continue;
      const a = p[i], b = p[(i + 1) % p.length], c = p[j], d = p[(j + 1) % p.length];
      if (o(c, d, a) * o(c, d, b) < -1e-12 && o(a, b, c) * o(a, b, d) < -1e-12) return false;
    }
    return true;
  }
  /** snap a dragged corner to the 5 cm grid and to x/z lines of other corners within 8 cm */
  function snapPoint(p: P, skip: P | null): P {
    let [x, z] = [snap(p[0]), snap(p[1])], bx = 0.08, bz = 0.08;
    for (const r of plan.rooms) for (const q of r.poly) {
      if (q === skip) continue;
      if (Math.abs(q[0] - p[0]) < bx) { bx = Math.abs(q[0] - p[0]); x = q[0]; }
      if (Math.abs(q[1] - p[1]) < bz) { bz = Math.abs(q[1] - p[1]); z = q[1]; }
    }
    return [r3(x), r3(z)];
  }
  function rebuildEaves() {
    if (!plan.roof) return;
    const b = bounds(plan), L: Record<Side, [P, P]> = {
      top: [[b.x0 - 0.3, b.z0], [b.x1 + 0.3, b.z0]], bottom: [[b.x0 - 0.3, b.z1], [b.x1 + 0.3, b.z1]],
      left: [[b.x0, b.z0 - 0.3], [b.x0, b.z1 + 0.3]], right: [[b.x1, b.z0 - 0.3], [b.x1, b.z1 + 0.3]],
    };
    plan.roof.eaves = sides.map((s) => L[s]);
  }
  const newId = (p: string, used: string[]) => { let i = 1; while (used.includes(p + i)) i++; return p + i; };

  // ---- drawing ----
  const el = (t: string, a: Record<string, string | number>, parent: Element = svg) => { const e = document.createElementNS(NS, t); for (const k in a) e.setAttribute(k, String(a[k])); parent.append(e); return e as SVGElement; };
  /** Text in screen-pixel font sizes, scaled down into plan metres (browsers clamp tiny font sizes). */
  const txt = (x: number, y: number, size: number, cls: string, content: string) => {
    const t = el("text", { transform: `translate(${x} ${y}) scale(${px()})`, "font-size": size, class: cls, "text-anchor": "middle" });
    t.textContent = content; return t;
  };
  function draw() {
    svg.setAttribute("viewBox", `${view.x} ${view.z} ${view.w} ${view.h}`);
    svg.replaceChildren();
    const k = px();
    // grid every metre
    const g = el("g", { class: "grid" });
    for (let x = Math.floor(view.x); x < view.x + view.w; x++) el("line", { x1: x, y1: view.z, x2: x, y2: view.z + view.h }, g);
    for (let z = Math.floor(view.z); z < view.z + view.h; z++) el("line", { x1: view.x, y1: z, x2: view.x + view.w, y2: z }, g);
    if (plan.roof) for (const [a, b] of plan.roof.eaves) el("line", { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: "eave", "stroke-width": 3 * k });
    for (const r of plan.rooms) {
      const on = sel?.k === "room" && sel.id === r.id;
      const p = el("polygon", { points: r.poly.map((q) => q.join(",")).join(" "), fill: FILL[r.type || "other"], class: "room" + (on ? " on" : "") + ((r.confidence ?? 1) < 0.5 ? " unsure" : ""), "stroke-width": (on ? 3 : 1.5) * k });
      p.dataset.room = r.id;
      const [cx, cz] = innerPoint(r.poly);
      txt(cx, cz, 13, "rl", r.name);
      txt(cx, cz + 16 * k, 12, "rl s", fmt(area(r.poly), 1) + " m²");
    }
    // edge lengths of the selected room, its corner and + handles
    if (sel?.k === "room") {
      const r = room(sel.id), ccw = signedArea(r.poly) > 0;
      r.poly.forEach((a, i) => {
        const b = r.poly[(i + 1) % r.poly.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]), mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
        const nx = ((ccw ? -1 : 1) * (b[1] - a[1])) / L, nz = ((ccw ? 1 : -1) * (b[0] - a[0])) / L;
        txt(mx + nx * 22 * k, mz + nz * 22 * k + 4 * k, 12, "len", fmt(L));
        const h = el("circle", { cx: mx, cy: mz, r: 7 * k, class: "add" }); h.dataset.add = String(i);
        txt(mx, mz + 4 * k, 12, "plus", "+");
      });
      r.poly.forEach((q, i) => { const c = el("rect", { x: q[0] - 6 * k, y: q[1] - 6 * k, width: 12 * k, height: 12 * k, class: "vx" }); c.dataset.vx = String(i); });
    }
    for (const d of plan.doors) {
      const t = doorTip(d, 1), c = doorTip(d, 0), on = sel?.k === "door" && sel.id === d.id;
      const large = 0, sweep = (((d.open - d.closed + 540) % 360) - 180) > 0 ? 1 : 0;
      const gd = el("g", { class: "door" + (on ? " on" : "") }); gd.dataset.door = d.id;
      el("path", { d: `M${c[0]} ${c[1]} A${d.width} ${d.width} 0 ${large} ${sweep} ${t[0]} ${t[1]}`, "stroke-width": 1.2 * k, class: "arc" }, gd);
      el("line", { x1: d.hinge[0], y1: d.hinge[1], x2: t[0], y2: t[1], "stroke-width": 3 * k }, gd);
      el("line", { x1: d.hinge[0], y1: d.hinge[1], x2: c[0], y2: c[1], "stroke-width": 9 * k, class: "gap" }, gd);
    }
    plan.windows.forEach((w, i) => { const on = sel?.k === "win" && sel.i === i; const l = el("line", { x1: w.a[0], y1: w.a[1], x2: w.b[0], y2: w.b[1], class: "win" + (on ? " on" : ""), "stroke-width": 7 * k }); l.dataset.win = String(i); });
    plan.fixtures.forEach((f, i) => {
      const on = sel?.k === "fix" && sel.i === i;
      const r = el("rect", { x: -f.w / 2, y: -f.d / 2, width: f.w, height: f.d, class: "fix" + (on ? " on" : ""), transform: `translate(${f.x} ${f.z}) rotate(${f.r || 0})`, "stroke-width": k });
      r.dataset.fix = String(i);
    });
    if (rubber) el("rect", { x: Math.min(rubber[0][0], rubber[1][0]), y: Math.min(rubber[0][1], rubber[1][1]), width: Math.abs(rubber[1][0] - rubber[0][0]), height: Math.abs(rubber[1][1] - rubber[0][1]), class: "rubber", "stroke-width": 2 * k });
    drawPanel();
    for (const b of root.querySelectorAll<HTMLElement>("[data-t]")) b.setAttribute("aria-pressed", String(b.dataset.t === tool));
    ($(".e-un") as HTMLButtonElement).disabled = !undo.length; ($(".e-re") as HTMLButtonElement).disabled = !redo.length;
    const probs = overlapProblems();
    msg.innerHTML = probs.length ? `<p class="bad">${probs.map(esc).join("<br>")}</p>` : "";
  }

  // ---- side panel ----
  function drawPanel() {
    const a = document.activeElement; if (a && panel.contains(a) && (a as HTMLInputElement).type !== "checkbox") return; // don't redraw while typing
    if (sel?.k === "room") {
      const r = room(sel.id);
      panel.innerHTML = `<h2>Raum</h2>
       <label>Name<input data-p="name" value="${esc(r.name)}" maxlength="60"></label>
       <label>Art<select data-p="type">${TYPES.map(([v, n]) => `<option value="${v}" ${r.type === v ? "selected" : ""}>${n}</option>`).join("")}</select></label>
       <label>Boden<select data-p="floor">${[["vinyl", "Vinyl/PVC"], ["tile", "Fliesen"], ["wood", "Holz/Laminat"]].map(([v, n]) => `<option value="${v}" ${(r.floor || "vinyl") === v ? "selected" : ""}>${n}</option>`).join("")}</select></label>
       <p class="s">${fmt(area(r.poly), 1)} m², ${r.poly.length} Ecken${r.confidence !== undefined && r.confidence < 1 ? `, KI-Sicherheit ${Math.round(r.confidence * 100)} %` : ""}</p>
       ${r.note ? `<p class="s">${esc(r.note)}</p>` : ""}
       <div class="row"><button data-x="dup">Duplizieren</button><button data-x="del" class="danger">Raum löschen</button></div>`;
    } else if (sel?.k === "door") {
      const d = plan.doors.find((x) => x.id === (sel as { id: string }).id)!;
      panel.innerHTML = `<h2>Tür</h2><label>Name<input data-p="name" value="${esc(d.name)}" maxlength="60"></label>
       <label>Breite in cm<input data-p="width" type="number" value="${Math.round(d.width * 100)}" min="50" max="160"></label>
       <label class="ck"><input type="checkbox" data-p="glass" ${d.glass ? "checked" : ""}>Glaseinsatz</label>
       <label class="ck"><input type="checkbox" data-p="exterior" ${d.exterior ? "checked" : ""}>Wohnungstür</label>
       <div class="row"><button data-x="hinge">Anschlag wechseln</button><button data-x="swing">Andere Richtung</button><button data-x="del" class="danger">Löschen</button></div>`;
    } else if (sel?.k === "win") {
      const w = plan.windows[sel.i], L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
      panel.innerHTML = `<h2>Fenster</h2><label>Breite in cm<input data-p="wwidth" type="number" value="${Math.round(L * 100)}"></label>
       <label>Brüstung in cm<input data-p="sill" type="number" value="${Math.round(w.sill * 100)}"></label>
       <label>Oberkante in cm<input data-p="top" type="number" value="${Math.round(w.top * 100)}"></label>
       <div class="row"><button data-x="del" class="danger">Löschen</button></div>`;
    } else if (sel?.k === "fix") {
      const f = plan.fixtures[sel.i];
      panel.innerHTML = `<h2>Einbauteil: ${esc({ radiator: "Heizkörper", bathtub: "Badewanne", shower: "Dusche", wc: "WC", basin: "Waschbecken", boiler: "Boiler" }[f.t] || f.t)}</h2>
       <label>Breite in cm<input data-p="fw" type="number" value="${Math.round(f.w * 100)}"></label><label>Tiefe in cm<input data-p="fd" type="number" value="${Math.round(f.d * 100)}"></label>
       <div class="row"><button data-x="rot">90° drehen</button><button data-x="del" class="danger">Löschen</button></div>`;
    } else {
      const R = plan.roof;
      panel.innerHTML = `<h2>Wohnung</h2><label>Name<input data-p="pname" value="${esc(plan.name)}" maxlength="80"></label>
       <label>Raumhöhe in cm<input data-p="height" type="number" value="${Math.round(plan.height * 100)}" min="180" max="500"></label>
       <label class="ck"><input type="checkbox" data-p="roof" ${R ? "checked" : ""}>Dachschrägen</label>
       ${R ? `<label>Drempel in cm<input data-p="knee" type="number" value="${Math.round(R.knee * 100)}"></label>
       <label>Dachneigung in Grad<input data-p="pitch" type="number" value="${Math.round(R.pitch)}"></label>
       <fieldset><legend>Schräge an der Seite</legend>${SIDES.map(([s, n]) => `<label class="ck"><input type="checkbox" data-side="${s}" ${sides.includes(s) ? "checked" : ""}>${n}</label>`).join("")}</fieldset>
       <p class="s">${plan.skylights.length} Dachfenster</p>` : ""}
       <p class="s">${plan.rooms.length} Räume, ${fmt(plan.rooms.reduce((s, r) => s + area(r.poly), 0), 1)} m², ${plan.doors.length} Türen, ${plan.windows.length} Fenster</p>
       ${plan.notes?.length ? `<h2>Bitte prüfen</h2><ul>${plan.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}`;
    }
    for (const i of panel.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-p]")) i.onchange = () => setProp(i.dataset.p!, i);
    for (const i of panel.querySelectorAll<HTMLInputElement>("[data-side]")) i.onchange = () => { mark(); const s = i.dataset.side as Side; const keep = sides.map((x, k) => [x, k] as const).filter(([x]) => x !== s); if (i.checked) sides.push(s); else { const idx = sides.indexOf(s); plan.skylights = plan.skylights.filter((k) => k.eave !== idx).map((k) => ({ ...k, eave: k.eave > idx ? k.eave - 1 : k.eave })); sides = keep.map(([x]) => x); } rebuildEaves(); draw(); };
    for (const b of panel.querySelectorAll<HTMLElement>("[data-x]")) b.onclick = () => action(b.dataset.x!);
  }
  function setProp(p: string, i: HTMLInputElement | HTMLSelectElement) {
    const v = i.value, n = +v / 100, chk = (i as HTMLInputElement).checked;
    mark();
    if (sel?.k === "room") { const r = room(sel.id); if (p === "name") r.name = v.trim().slice(0, 60) || r.name; else if (p === "type") r.type = v as RoomType; else if (p === "floor") r.floor = v as Room["floor"]; }
    else if (sel?.k === "door") {
      const d = plan.doors.find((x) => x.id === (sel as { id: string }).id)!;
      if (p === "name") d.name = v.slice(0, 60); else if (p === "width" && n >= 0.5 && n <= 1.6) d.width = n; else if (p === "glass") d.glass = chk; else if (p === "exterior") { d.exterior = chk; d.wall = chk ? 0.3 : 0.12; }
    } else if (sel?.k === "win") {
      const w = plan.windows[sel.i];
      if (p === "wwidth" && n > 0.2) { const L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]), m: P = [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2], u: P = [(w.b[0] - w.a[0]) / L, (w.b[1] - w.a[1]) / L]; w.a = [r3(m[0] - (u[0] * n) / 2), r3(m[1] - (u[1] * n) / 2)]; w.b = [r3(m[0] + (u[0] * n) / 2), r3(m[1] + (u[1] * n) / 2)]; }
      else if (p === "sill" && n >= 0 && n < w.top) w.sill = n; else if (p === "top" && n > w.sill) w.top = n;
    } else if (sel?.k === "fix") { const f = plan.fixtures[sel.i]; if (p === "fw" && n > 0) f.w = n; if (p === "fd" && n > 0) f.d = n; }
    else {
      if (p === "pname") plan.name = v.slice(0, 80) || plan.name;
      else if (p === "height" && n >= 1.8 && n <= 5) plan.height = n;
      else if (p === "roof") { if (chk) { plan.roof = { knee: 1, pitch: 45, eaves: [] }; sides = ["top"]; rebuildEaves(); } else { plan.roof = null; plan.skylights = []; sides = []; } }
      else if (p === "knee" && plan.roof && n >= 0.2 && n < plan.height) plan.roof.knee = n;
      else if (p === "pitch" && plan.roof && +v >= 10 && +v <= 70) plan.roof.pitch = +v;
    }
    (i as HTMLElement).blur(); draw();
  }
  function action(x: string) {
    if (!sel) return; mark();
    if (sel.k === "room") {
      const r = room(sel.id);
      if (x === "del") { plan.rooms = plan.rooms.filter((q) => q !== r); sel = null; }
      if (x === "dup") { const b = bounds(plan), id = newId("r", plan.rooms.map((q) => q.id)), w = Math.max(...r.poly.map((p) => p[0])) - Math.min(...r.poly.map((p) => p[0])); plan.rooms.push({ ...structuredClone(r), id, name: r.name + " (Kopie)", poly: r.poly.map(([a, c]) => [r3(a + w + 0.12 + (b.x1 - Math.max(...r.poly.map((p) => p[0])))), c] as P) }); sel = { k: "room", id }; }
    } else if (sel.k === "door") {
      const d = plan.doors.find((q) => q.id === (sel as { id: string }).id)!;
      if (x === "del") { plan.doors = plan.doors.filter((q) => q !== d); sel = null; }
      if (x === "swing") d.open = d.closed - (((d.open - d.closed + 540) % 360) - 180);
      if (x === "hinge") { const t = doorTip(d, 0), turn = (((d.open - d.closed + 540) % 360) - 180); d.hinge = [r3(t[0]), r3(t[1])]; d.closed = (d.closed + 180) % 360; d.open = d.closed - turn; }
    } else if (sel.k === "win") { if (x === "del") { plan.windows.splice(sel.i, 1); sel = null; } }
    else if (sel.k === "fix") { const f = plan.fixtures[sel.i]; if (x === "del") { plan.fixtures.splice(sel.i, 1); sel = null; } if (x === "rot") f.r = ((f.r || 0) + 90) % 360; }
    draw();
  }

  // ---- pointer interaction ----
  let drag: null | { k: "pan" | "room" | "vx" | "door" | "fix" | "rubber"; start: P; orig?: any; id?: string; i?: number; moved: boolean } = null;
  let rubber: [P, P] | null = null;
  svg.addEventListener("pointerdown", (e) => {
    if (e.button > 0 || opt.readOnly) { if (!opt.readOnly) return; }
    svg.setPointerCapture(e.pointerId);
    const p = toPlan(e), t = e.target as SVGElement, k = px();
    if (opt.readOnly) { drag = { k: "pan", start: [e.clientX, e.clientY], orig: { ...view }, moved: false }; return; }
    if (tool === "room") { rubber = [p, p]; drag = { k: "rubber", start: p, moved: false }; return; }
    if (tool === "door" || tool === "window" || tool === "scale") {
      const ne = nearestEdge(p, 14 * k + 0.15); if (!ne) { hint("Bitte näher an eine Wand klicken."); return; }
      const { r, i } = ne, a = r.poly[i], b = r.poly[(i + 1) % r.poly.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]), u: P = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
      const s = (p[0] - a[0]) * u[0] + (p[1] - a[1]) * u[1];
      if (tool === "scale") { askScale(L); return; }
      mark();
      if (tool === "door") {
        const w = Math.min(0.86, L - 0.06), s0 = Math.max(0.03, Math.min(L - w - 0.03, s - w / 2)), hinge: P = [r3(a[0] + u[0] * s0), r3(a[1] + u[1] * s0)];
        const closed = (Math.atan2(u[1], u[0]) * 180) / Math.PI, inside = inPoly(hinge[0] - u[1] * 0.3 + u[0] * 0.2, hinge[1] + u[0] * 0.3 + u[1] * 0.2, r.poly);
        const d: Door = { id: newId("d", plan.doors.map((q) => q.id)), name: r.name, hinge, closed, open: closed + (inside ? 88 : -88), width: w, wall: 0.12, glass: false, exterior: false };
        plan.doors.push(d); sel = { k: "door", id: d.id };
      } else {
        const w = Math.min(1.2, L - 0.1), s0 = Math.max(0.05, Math.min(L - w - 0.05, s - w / 2));
        plan.windows.push({ a: [r3(a[0] + u[0] * s0), r3(a[1] + u[1] * s0)], b: [r3(a[0] + u[0] * (s0 + w)), r3(a[1] + u[1] * (s0 + w))], sill: 0.9, top: 2.1 });
        sel = { k: "win", i: plan.windows.length - 1 };
      }
      tool = "select"; hintFor(); draw(); return;
    }
    if (t.dataset.vx !== undefined && sel?.k === "room") { drag = { k: "vx", start: p, id: sel.id, i: +t.dataset.vx, orig: null, moved: false }; return; }
    if (t.dataset.add !== undefined && sel?.k === "room") {
      mark(); const r = room(sel.id), i = +t.dataset.add, a = r.poly[i], b = r.poly[(i + 1) % r.poly.length];
      r.poly.splice(i + 1, 0, [r3((a[0] + b[0]) / 2), r3((a[1] + b[1]) / 2)]);
      drag = { k: "vx", start: p, id: r.id, i: i + 1, moved: false, orig: "noMark" }; draw(); return;
    }
    const door = t.closest("[data-door]") as SVGElement | null;
    if (door) { sel = { k: "door", id: door.dataset.door! }; drag = { k: "door", start: p, id: sel.id, moved: false, orig: structuredClone(plan.doors.find((d) => d.id === door.dataset.door)) }; draw(); return; }
    if (t.dataset.win !== undefined) { sel = { k: "win", i: +t.dataset.win }; draw(); return; }
    if (t.dataset.fix !== undefined) { sel = { k: "fix", i: +t.dataset.fix }; drag = { k: "fix", start: p, i: +t.dataset.fix, moved: false, orig: { ...plan.fixtures[+t.dataset.fix] } }; draw(); return; }
    if (t.dataset.room) { sel = { k: "room", id: t.dataset.room }; drag = { k: "room", start: p, id: t.dataset.room, moved: false, orig: structuredClone(room(t.dataset.room).poly) }; draw(); return; }
    drag = { k: "pan", start: [e.clientX, e.clientY], orig: { ...view }, moved: false };
  });
  svg.addEventListener("pointermove", (e) => {
    if (!drag) return; const p = toPlan(e);
    if (drag.k === "pan") { const r = svg.getBoundingClientRect(), dx = ((e.clientX - drag.start[0]) / r.width) * view.w, dz = ((e.clientY - drag.start[1]) / r.height) * view.h; if (Math.hypot(e.clientX - drag.start[0], e.clientY - drag.start[1]) > 3) drag.moved = true; view.x = drag.orig.x - dx; view.z = drag.orig.z - dz; svg.setAttribute("viewBox", `${view.x} ${view.z} ${view.w} ${view.h}`); return; }
    const dx = p[0] - drag.start[0], dz = p[1] - drag.start[1];
    if (!drag.moved && Math.hypot(dx, dz) < 3 * px()) return;
    if (!drag.moved && drag.k !== "rubber" && drag.orig !== "noMark") mark();
    drag.moved = true;
    if (drag.k === "rubber") { rubber = [drag.start, p]; draw(); return; }
    if (drag.k === "room") { const r = room(drag.id!), sx = snap(dx), sz = snap(dz); r.poly = (drag.orig as P[]).map(([x, z]) => [r3(x + sx), r3(z + sz)]); }
    if (drag.k === "vx") { const r = room(drag.id!); r.poly[drag.i!] = snapPoint(p, r.poly[drag.i!]); }
    if (drag.k === "fix") { const f = plan.fixtures[drag.i!]; f.x = r3(drag.orig.x + snap(dx, 0.01)); f.z = r3(drag.orig.z + snap(dz, 0.01)); }
    if (drag.k === "door") {
      // slide the door along the wall it sits on
      const d = plan.doors.find((q) => q.id === drag!.id)!, o = drag.orig as Door, u: P = [Math.cos((o.closed * Math.PI) / 180), Math.sin((o.closed * Math.PI) / 180)], s = dx * u[0] + dz * u[1];
      d.hinge = [r3(o.hinge[0] + u[0] * snap(s, 0.01)), r3(o.hinge[1] + u[1] * snap(s, 0.01))];
    }
    draw();
  });
  svg.addEventListener("pointerup", () => {
    if (!drag) return; const d = drag; drag = null;
    if (d.k === "pan" && !d.moved && !opt.readOnly) { sel = null; draw(); }
    if (d.k === "rubber" && rubber) {
      const [a, b] = rubber; rubber = null;
      const x0 = snap(Math.min(a[0], b[0])), x1 = snap(Math.max(a[0], b[0])), z0 = snap(Math.min(a[1], b[1])), z1 = snap(Math.max(a[1], b[1]));
      if ((x1 - x0) * (z1 - z0) >= 0.5) {
        mark(); const id = newId("r", plan.rooms.map((q) => q.id));
        plan.rooms.push({ id, name: "Raum " + (plan.rooms.length + 1), type: "other", poly: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], floor: "vinyl", confidence: 1 });
        sel = { k: "room", id }; tool = "select"; hintFor();
      } else hint("Zu klein: Räume brauchen mindestens 0,5 m².");
      draw();
    }
  });
  svg.addEventListener("dblclick", (e) => {
    const t = e.target as SVGElement;
    if (t.dataset.vx !== undefined && sel?.k === "room") { const r = room(sel.id); if (r.poly.length > 3) { mark(); r.poly.splice(+t.dataset.vx, 1); draw(); } }
  });
  svg.addEventListener("wheel", (e) => {
    e.preventDefault(); const p = toPlan(e), f = Math.exp(e.deltaY * 0.0015), w = Math.min(60, Math.max(2, view.w * f)), s = w / view.w;
    view = { x: p[0] - (p[0] - view.x) * s, z: p[1] - (p[1] - view.z) * s, w, h: view.h * s }; draw();
  }, { passive: false });
  svg.addEventListener("keydown", (e) => {
    if ((e.key === "Delete" || e.key === "Backspace") && sel) { e.preventDefault(); action("del"); }
    if (e.key === "Escape") { sel = null; tool = "select"; hintFor(); draw(); }
  });
  function askScale(L: number) {
    panel.innerHTML = `<h2>Maßstab</h2><p class="s">Diese Wand ist im Plan ${fmt(L)} m lang. Wie lang ist sie wirklich?</p>
      <label>Gemessen in cm<input class="sc-in" type="number" inputmode="decimal" min="20" value="${Math.round(L * 100)}"></label>
      <div class="row"><button class="sc-ok primary">Plan umrechnen</button><button class="sc-no">Abbrechen</button></div>`;
    const inp = panel.querySelector<HTMLInputElement>(".sc-in")!; inp.focus(); inp.select();
    panel.querySelector<HTMLElement>(".sc-no")!.onclick = () => { tool = "select"; (document.activeElement as HTMLElement)?.blur(); hintFor(); draw(); };
    panel.querySelector<HTMLElement>(".sc-ok")!.onclick = () => {
      const real = +inp.value / 100; if (!(real > 0.2)) return;
      const f = real / L; mark();
      const sp = (p: P): P => [r3(p[0] * f), r3(p[1] * f)];
      for (const r of plan.rooms) r.poly = r.poly.map(sp);
      for (const d of plan.doors) d.hinge = sp(d.hinge);
      for (const w of plan.windows) { w.a = sp(w.a); w.b = sp(w.b); }
      for (const x of plan.fixtures) { [x.x, x.z] = sp([x.x, x.z]); }
      for (const s of plan.skylights) { s.s0 = r3(s.s0 * f); s.s1 = r3(s.s1 * f); }
      if (plan.tile) plan.tile = r3(plan.tile * f);
      rebuildEaves(); tool = "select"; (document.activeElement as HTMLElement)?.blur(); fitView();
      hint(`Plan mit Faktor ${fmt(f, 3)} umgerechnet.`); draw();
    };
  }
  for (const b of root.querySelectorAll<HTMLElement>("[data-t]")) b.onclick = () => { tool = b.dataset.t as Tool; if (tool !== "select") sel = null; hintFor(); draw(); };
  $(".e-un").onclick = () => { if (undo.length) { redo.push(JSON.stringify({ plan, sides })); restore(undo.pop()!); setDirty(true); } };
  $(".e-re").onclick = () => { if (redo.length) { undo.push(JSON.stringify({ plan, sides })); restore(redo.pop()!); setDirty(true); } };
  $(".e-save").onclick = async () => {
    const probs = overlapProblems(); if (probs.length) { msg.innerHTML = `<p class="bad">Bitte zuerst beheben: ${probs.map(esc).join(", ")}</p>`; return; }
    rebuildEaves(); ($(".e-save") as HTMLButtonElement).disabled = true; ($(".e-save") as HTMLButtonElement).textContent = "Speichert …";
    const err = await opt.onSave(structuredClone(plan));
    ($(".e-save") as HTMLButtonElement).disabled = false;
    if (err) { msg.innerHTML = `<p class="bad">${esc(err)}</p>`; ($(".e-save") as HTMLButtonElement).textContent = "Speichern"; } else setDirty(false);
  };
  if (opt.readOnly) { for (const b of root.querySelectorAll<HTMLButtonElement>(".ed-tools button")) b.disabled = true; }
  const ro = new ResizeObserver(() => { fitView(); draw(); }); ro.observe(svg);
  fitView(); hintFor(); setDirty(false); draw();
  return { get plan() { rebuildEaves(); return structuredClone(plan); }, get dirty() { return dirty; }, destroy() { ro.disconnect(); root.innerHTML = ""; } };
}
