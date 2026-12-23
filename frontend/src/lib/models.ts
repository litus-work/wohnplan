/** Simple low-poly furniture models built from boxes and cylinders, origin at the floor centre. */
import * as THREE from "three";
import { COLORS } from "./catalog";

const T = THREE;
const matCache: Record<string, THREE.Material> = {};
const fm3 = (c: string) => matCache[c] || (matCache[c] = new T.MeshStandardMaterial({ color: c, roughness: 0.8 }));
const shade = (c: string, k: number) => "#" + new T.Color(c).multiplyScalar(k).getHexString();
const bg1 = new T.BoxGeometry(1, 1, 1), cg1 = new T.CylinderGeometry(0.5, 0.5, 1, 28), sg1 = new T.SphereGeometry(0.5, 20, 14);
const hg1 = new T.CylinderGeometry(0.5, 0.5, 1, 28, 1, false, -Math.PI / 2, Math.PI);

function mirrorTex() {
  const c = document.createElement("canvas"); c.width = c.height = 256; const g = c.getContext("2d")!;
  const a = g.createLinearGradient(0, 0, 256, 256);
  ([[0, "#eef2f3"], [0.35, "#c3cccf"], [0.5, "#e4eaeb"], [0.62, "#b4bfc3"], [1, "#d3dadc"]] as [number, string][]).forEach(([p, col]) => a.addColorStop(p, col));
  g.fillStyle = a; g.fillRect(0, 0, 256, 256);
  const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; return t;
}
let mirM: THREE.Material, blkM: THREE.Material;

export interface Item { id: string; t: string; x: number; z: number; r: number; w: number; d: number; h: number; c: string; m?: boolean }

export function model(o: Item): THREE.Group {
  mirM ||= new T.MeshStandardMaterial({ map: mirrorTex(), roughness: 0.12, metalness: 0.15 });
  blkM ||= new T.MeshStandardMaterial({ color: 0x050506, roughness: 0.08, metalness: 0.3 });
  const g = new T.Group(), { w, d, h, c, t } = o, K = "#33363a", L = "#8a6a45";
  const put = (G: THREE.BufferGeometry, x: number, y: number, z: number, a: number, b: number, e: number, col: string | THREE.Material) => {
    const m = new T.Mesh(G, typeof col === "string" ? fm3(col) : col);
    m.position.set(x, y + b / 2, z); m.scale.set(Math.max(a, 0.003), Math.max(b, 0.003), Math.max(e, 0.003));
    m.castShadow = m.receiveShadow = true; g.add(m); return m;
  };
  const b = (x: number, y: number, z: number, a: number, hh: number, e: number, col: string | THREE.Material = c) => put(bg1, x, y, z, a, hh, e, col);
  const cy = (x: number, y: number, z: number, a: number, hh: number, e: number, col: string | THREE.Material = c) => put(cg1, x, y, z, a, hh, e, col);
  const legs = (hh: number, tt = 0.05, col = L) => { for (const i of [-1, 1]) for (const j of [-1, 1]) b(i * (w / 2 - tt), 0, j * (d / 2 - tt), tt, hh, tt, col); };
  const fronts = (nx: number, ny: number, y0: number, y1: number, col = c) => {
    const a = w / nx, e = (y1 - y0) / ny;
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
      const x = -w / 2 + a * (i + 0.5);
      b(x, y0 + e * j + 0.006, d / 2 - 0.009, a - 0.012, e - 0.012, 0.018, shade(col, 1));
      ny > 1 ? b(x, y0 + e * (j + 0.72), d / 2 - 0.002, Math.min(0.16, a * 0.4), 0.012, 0.004, K) : b(x + (i % 2 ? -1 : 1) * (a / 2 - 0.05), y0 + e * 0.5 - 0.07, d / 2 - 0.002, 0.012, 0.14, 0.004, K);
    }
  };
  const mattress = (y: number, dd: number) => { b(0, y, 0.03, w - 0.06, 0.2, dd - 0.1, "#fbfaf6"); b(0, y + 0.06, d * 0.14, w - 0.02, 0.17, dd * 0.68, c); };
  if (/^bed/.test(t)) {
    b(0, 0, -d / 2 + 0.03, w, h, 0.06, shade(c, 0.85)); b(0, 0.1, 0.03, w, 0.2, d - 0.06, shade(c, 0.85)); mattress(0.3, d);
    const n = w > 1.2 ? 2 : 1; for (let i = 0; i < n; i++) b(n > 1 ? (i ? 1 : -1) * w * 0.23 : 0, 0.5, -d / 2 + 0.3, (w / n) * 0.8, 0.1, 0.38, "#ffffff");
  } else if (t === "bunk") {
    for (const i of [-1, 1]) for (const j of [-1, 1]) b(i * (w / 2 - 0.03), 0, j * (d / 2 - 0.03), 0.06, h, 0.06, L);
    for (const y of [0.2, 1.05]) { b(0, y, 0, w - 0.02, 0.06, d - 0.02, L); b(0, y + 0.06, 0.02, w - 0.08, 0.16, d - 0.1, "#fbfaf6"); b(0, y + 0.12, d * 0.14, w - 0.06, 0.12, d * 0.66, c); }
    for (let k = 0; k < 4; k++) b(w / 2 - 0.03, 0.3 + k * 0.22, d / 2 - 0.35, 0.03, 0.03, 0.3, L);
  } else if (t === "sofa" || t === "arm") {
    b(0, 0.06, 0, w, h * 0.42, d); b(0, h * 0.45, -d / 2 + 0.11, w, h * 0.55, 0.22);
    for (const i of [-1, 1]) b(i * (w / 2 - 0.09), 0.06, 0, 0.18, h * 0.66, d, shade(c, 0.92));
    const n = t === "arm" ? 1 : Math.max(2, Math.round((w - 0.36) / 0.9)), a = (w - 0.38) / n;
    for (let i = 0; i < n; i++) b(-w / 2 + 0.19 + a * (i + 0.5), h * 0.46, 0.1, a - 0.02, 0.12, d - 0.24, shade(c, 1.08));
  } else if (t === "corner") {
    const e = Math.min(0.92, d * 0.62);
    b(0, 0.06, -d / 2 + e / 2, w, h * 0.42, e); b(w / 2 - e / 2, 0.06, e / 2, e, h * 0.42, d - e);
    b(0, h * 0.45, -d / 2 + 0.11, w, h * 0.55, 0.22); b(w / 2 - 0.11, h * 0.45, 0, 0.22, h * 0.5, d);
    b(-w / 2 + 0.09, 0.06, -d / 2 + e / 2, 0.18, h * 0.66, e, shade(c, 0.92));
    b(-0.02 - e * 0.1, h * 0.46, -d / 2 + e / 2 + 0.1, w - 0.62, 0.1, e - 0.24, shade(c, 1.08)); b(w / 2 - e / 2 - 0.1, h * 0.46, e / 2, e - 0.24, 0.1, d - e, shade(c, 1.08));
  } else if (t === "four") {
    const F = "#f4f2ee", M1 = "#a7abad", a = w / 4, f = h / 2, z = d / 2 - 0.009;
    b(0, 0, -0.012, w, h - 0.03 * f, d - 0.024); b(0, h - 0.04 * f, 0, w, 0.04 * f, d); b(0, 0, d / 2 - 0.02, w, 0.05 * f, 0.02);
    for (let i = 0; i < 4; i++) {
      const x = -w / 2 + a * (i + 0.5), y2 = 0.6 * f, H = 1.35 * f;
      b(x, 0.055 * f, z, a - 0.006, 0.34 * f, 0.018, F); b(x, 0.4 * f, z, a - 0.006, 0.19 * f, 0.018, shade(c, 1.12)); b(x, y2, z, a - 0.006, H, 0.018, F);
      if (i === 1 || i === 2) b(x, y2 + 0.03, d / 2 - 0.001, a - 0.1, H - 0.05, 0.004, mirM);
      b(x, 0.33 * f, d / 2 + 0.006, 0.12, 0.012, 0.014, M1); b(x, 0.5 * f, d / 2 + 0.006, 0.12, 0.012, 0.014, M1); b(x + (i < 2 ? 1 : -1) * (a / 2 - 0.03), y2 + 0.2 * f, d / 2 + 0.006, 0.012, 0.13, 0.014, M1);
    }
  } else if (t === "slide") {
    const A = "#b4b7ba", q = d - 0.09;
    b(0, 0, -0.045, w, h, q); b(0, h - 0.05, d / 2 - 0.05, w, 0.05, 0.1, A); b(0, 0, d / 2 - 0.05, w, 0.03, 0.1, A);
    for (const i of [-1, 1]) b(i * (w / 2 - 0.011), 0, d / 2 - 0.05, 0.022, h, 0.1);
    const a = (w - 0.044) / 3 + 0.02;
    for (let i = 0; i < 3; i++) {
      const x = ((i - 1) * (w - 0.044 - a)) / 2, z = d / 2 - (i === 1 ? 0.062 : 0.022), y0 = 0.03, H = h - 0.08;
      b(x, y0, z, a, H, 0.02, i === 1 ? blkM : mirM);
      for (const k of [-1, 1]) b(x + k * (a / 2 - 0.014), y0, z + 0.004, 0.028, H, 0.03, A);
      for (const k of [0, 1]) b(x, y0 + k * (H - 0.014), z + 0.004, a, 0.014, 0.026, A);
      for (let k = 1; k < 4; k++) b(x, y0 + (H * k) / 4, z + 0.0105, a - 0.05, 0.006, 0.002, "#55595d");
    }
  } else if (/ward|dresser|night|shoes/.test(t)) {
    b(0, 0.04, -0.01, w, h - 0.04, d - 0.02, shade(c, 0.93));
    const n = Math.max(1, Math.round(w / 0.5));
    /ward/.test(t) ? fronts(n, 1, 0.06, h - 0.01) : fronts(w > 0.9 ? 2 : 1, t === "night" ? 2 : 3, 0.06, h - 0.02);
  } else if (t === "tv") {
    b(0, 0.06, -0.01, w, 0.4, d - 0.02, shade(c, 0.93)); fronts(3, 1, 0.08, 0.45); b(0, 0.46, 0, 0.3, 0.05, 0.16, K); b(0, 0.52, -0.02, w * 0.86, h - 0.52, 0.04, "#15171a");
  } else if (t === "shelf") {
    for (const i of [-1, 1]) b(i * (w / 2 - 0.012), 0, 0, 0.024, h, d);
    b(0, 0, -d / 2 + 0.005, w, h, 0.01, shade(c, 0.8));
    const n = Math.max(2, Math.round(h / 0.36));
    for (let i = 0; i <= n; i++) b(0, ((h - 0.022) * i) / n, 0, w - 0.02, 0.022, d);
    for (let i = 0; i < n; i++) for (let k = 0; k < 5; k++) b(-w / 2 + 0.08 + k * 0.045 + (i % 2) * w * 0.35, ((h - 0.022) * i) / n + 0.022, 0.02, 0.036, (h / n) * 0.62, d * 0.6, COLORS[(i * 3 + k) % 7][0]);
  } else if (t === "rug") b(0, 0.001, 0, w, 0.01, d);
  else if (t === "desk" || t === "small" || t === "table" || t === "coffee") { b(0, h - 0.035, 0, w, 0.035, d); legs(h - 0.035, 0.05, shade(c, 0.75)); }
  else if (t === "half") {
    const m = put(hg1, 0, h - 0.035, -d / 2, w, 0.035, d * 2, c); m.position.y = h - 0.0175;
    for (const i of [-1, 1]) b(i * (w / 2 - 0.1), 0, -d / 2 + 0.05, 0.05, h - 0.035, 0.05, shade(c, 0.75));
    b(0, 0, d / 2 - 0.12, 0.05, h - 0.035, 0.05, shade(c, 0.75));
  } else if (t === "round") { cy(0, h - 0.03, 0, w, 0.03, d); cy(0, 0.03, 0, 0.08, h - 0.05, 0.08, shade(c, 0.7)); cy(0, 0, 0, w * 0.5, 0.03, d * 0.5, shade(c, 0.7)); }
  else if (t === "chair") { b(0, 0.43, 0.02, w, 0.04, d - 0.04); b(0, 0.47, -d / 2 + 0.02, w, h - 0.47, 0.03); legs(0.43, 0.035); }
  else if (t === "office") {
    b(0, 0.44, 0.03, w * 0.8, 0.09, d * 0.78); b(0, 0.56, -d / 2 + 0.07, w * 0.72, h - 0.56, 0.07); cy(0, 0.1, 0, 0.06, 0.34, 0.06, "#77797c");
    b(0, 0.05, 0, w, 0.05, 0.06, "#77797c"); b(0, 0.05, 0, 0.06, 0.05, d, "#77797c"); for (const i of [-1, 1]) b(i * w * 0.44, 0.6, 0.03, 0.05, 0.04, d * 0.45, K);
  } else if (t === "fridge") {
    b(0, 0, -0.01, w, h, d - 0.02, shade(c, 0.95)); b(0, 0.02, d / 2 - 0.01, w - 0.01, h * 0.34, 0.02); b(0, h * 0.36, d / 2 - 0.01, w - 0.01, h * 0.63, 0.02); b(-w / 2 + 0.05, h * 0.42, d / 2 + 0.004, 0.02, h * 0.3, 0.012, "#8d9194");
  } else if (t === "wash") {
    b(0, 0, -0.005, w, h, d - 0.01); const m = cy(0, 0, 0, w * 0.6, 0.02, w * 0.6, "#50555a"); m.rotation.x = Math.PI / 2; m.position.set(0, h * 0.47, d / 2 - 0.004); b(0, h - 0.11, d / 2 - 0.004, w * 0.92, 0.07, 0.01, "#d5d8da");
  } else if (/kbase|ksink|stove/.test(t)) {
    b(0, 0.1, -0.01, w, h - 0.14, d - 0.04, shade(c, 0.95)); b(0, 0, -0.03, w, 0.1, d - 0.1, K); b(0, h - 0.04, 0, w, 0.04, d, t === "stove" ? K : L);
    if (t === "stove") { b(0, 0.2, d / 2 - 0.02, w - 0.03, 0.45, 0.015, "#2a2c2f"); b(0, 0.67, d / 2 - 0.01, w * 0.7, 0.015, 0.02, "#b9bcbe"); for (const i of [-1, 1]) for (const j of [-1, 1]) cy(i * w * 0.23, h - 0.002, j * d * 0.22, 0.18, 0.004, 0.18, "#666a6e"); }
    else fronts(w > 0.65 ? 2 : 1, 1, 0.12, h - 0.05);
    if (t === "ksink") { b(0, h - 0.005, 0.02, w * 0.62, 0.008, d * 0.62, "#a9aeb1"); cy(0, h, -d * 0.36, 0.03, 0.24, 0.03, "#8d9194"); b(0, h + 0.22, -d * 0.2, 0.025, 0.025, d * 0.32, "#8d9194"); }
  } else if (t === "kwall") { b(0, 0, -0.01, w, h, d - 0.02, shade(c, 0.93)); fronts(w > 0.65 ? 2 : 1, 1, 0, h); }
  else if (t === "plant") {
    cy(0, 0, 0, w * 0.6, h * 0.28, d * 0.6, "#d9d2c6"); cy(0, h * 0.28, 0, 0.03, h * 0.3, 0.03, L);
    for (const [x, y, z, s] of [[0, 0.62, 0, 1], [0.16, 0.5, 0.1, 0.7], [-0.15, 0.55, -0.1, 0.72]]) put(sg1, x * w, y * h - 0.1 * h, z * d, w * s, h * 0.42 * s, d * s, s === 1 ? c : shade(c, 0.85));
  } else if (t === "lamp") { cy(0, 0, 0, w * 0.7, 0.025, d * 0.7, K); cy(0, 0.02, 0, 0.025, h - 0.25, 0.025, K); cy(0, h - 0.28, 0, w, 0.28, d); }
  else b(0, 0, 0, w, h, d);
  if (o.m) for (const m of g.children) m.position.x *= -1;
  return g;
}
