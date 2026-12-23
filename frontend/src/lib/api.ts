/** API client and furniture stores. The edit key of each project lives only in this browser. */
import type { Item } from "./models";
import type { Plan } from "./plan";
import type { Store } from "./viewer";

export interface Job { id: string; status: "queued" | "running" | "done" | "failed"; stage: string; error: string; images: number; tokens: { in: number; out: number }; warnings: string[]; reasoning: string; model: string }
export interface Media { id: number; kind: "photo" | "video"; url: string; name: string; bytes: number; width: number; height: number; duration: number }
export interface Project { id: string; name: string; read_only: boolean; plan: Plan | null; plan_source: string; plan_revision: number; media: Media[]; job: Job | null; furniture: Item[]; hints: Record<string, unknown> }

const KEYS = "wohnplan-projects";
type Saved = { id: string; name: string; key: string; created: string };
export const saved = (): Saved[] => { try { return JSON.parse(localStorage.getItem(KEYS) || "[]"); } catch { return []; } };
export const keyFor = (id: string) => saved().find((p) => p.id === id)?.key || null;
export function remember(p: Saved) { try { localStorage.setItem(KEYS, JSON.stringify([p, ...saved().filter((x) => x.id !== p.id)].slice(0, 30))); } catch {} }
export function forget(id: string) { try { localStorage.setItem(KEYS, JSON.stringify(saved().filter((x) => x.id !== id))); } catch {} }

/** Empty = same origin (Docker/Caddy). Set PUBLIC_API_URL when the frontend is hosted elsewhere, e.g. Cloudflare Pages. */
export const API_BASE = ((import.meta.env.PUBLIC_API_URL as string | undefined) || "").replace(/\/$/, "");

export class ApiError extends Error { constructor(msg: string, public status: number, public details: string[] = []) { super(msg); } }

async function call<T>(path: string, init: RequestInit & { key?: string | null } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (init.body && !(init.body instanceof FormData)) headers["Content-Type"] = "application/json";
  if (init.key) headers["X-Edit-Key"] = init.key;
  const r = await fetch(API_BASE + "/api/" + path, { ...init, headers });
  if (r.status === 204) return undefined as T;
  // Static hosts answer unknown paths with HTML (404 page or SPA fallback): that means no backend.
  if (!(r.headers.get("content-type") || "").includes("json")) throw new ApiError("Kein Server erreichbar", 0);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(data.error || `Fehler ${r.status}`, r.status, data.details || []);
  return data as T;
}

export const api = {
  /** False when no backend answers, e.g. the static demo build. */
  online: () => fetch(API_BASE + "/api/health", { headers: { Accept: "application/json" } }).then((r) => r.ok && (r.headers.get("content-type") || "").includes("json")).catch(() => false),
  create: (name: string) => call<Project & { edit_key: string }>("projects", { method: "POST", body: JSON.stringify({ name }) }),
  get: (id: string) => call<Project>(`projects/${id}`),
  demo: () => call<Project>("demo"),
  savePlan: (id: string, key: string, plan: Plan, base: number) => call<Project>(`projects/${id}`, { method: "PATCH", key, body: JSON.stringify({ plan, base_revision: base }) }),
  rename: (id: string, key: string, name: string) => call<Project>(`projects/${id}`, { method: "PATCH", key, body: JSON.stringify({ name }) }),
  remove: (id: string, key: string) => call<void>(`projects/${id}`, { method: "DELETE", key }),
  deleteMedia: (id: string, key: string, mid: number) => call<void>(`projects/${id}/media/${mid}`, { method: "DELETE", key }),
  analyze: (id: string, key: string, hints: Record<string, unknown>) => call<Job>(`projects/${id}/analyze`, { method: "POST", key, body: JSON.stringify({ hints }) }),
  job: (id: string) => call<Job>(`jobs/${id}`),
  /** Upload with progress (fetch has no upload progress, XHR has). */
  upload(id: string, key: string, files: File[], onProgress: (f: number) => void): Promise<{ media: Media[]; errors: { file: string; error: string }[] }> {
    return new Promise((resolve, reject) => {
      const fd = new FormData(); for (const f of files) fd.append("files", f);
      const x = new XMLHttpRequest(); x.open("POST", `${API_BASE}/api/projects/${id}/media`); x.setRequestHeader("X-Edit-Key", key); x.setRequestHeader("Accept", "application/json");
      x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      x.onload = () => { let d: any = {}; try { d = JSON.parse(x.responseText); } catch {} if (x.status < 300 || (x.status === 400 && d.errors)) resolve({ media: d.media || [], errors: d.errors || [] }); else reject(new ApiError(d.error || `Fehler ${x.status}`, x.status)); };
      x.onerror = () => reject(new ApiError("Netzwerkfehler beim Hochladen", 0));
      x.send(fd);
    });
  },
};

/** Furniture saved on the server, one PUT per item. */
export const apiStore = (id: string, key: string, initial: Item[]): Store => ({
  label: "Gespeichert",
  load: async () => initial,
  save: (o) => call(`projects/${id}/furniture/${encodeURIComponent(o.id)}`, { method: "PUT", key, body: JSON.stringify(o) }),
  remove: (oid) => call(`projects/${id}/furniture/${encodeURIComponent(oid)}`, { method: "DELETE", key }),
});

/** Demo and shared links: start from the given layout, keep changes in this browser only. */
export function localStore(name: string, initial: Item[]): Store & { reset(): void } {
  const K = "wohnplan-local-" + name;
  let cache: Item[] | null = null;
  const read = (): Item[] => { try { const s = localStorage.getItem(K); return s ? JSON.parse(s) : initial; } catch { return initial; } };
  const write = (l: Item[]) => { try { localStorage.setItem(K, JSON.stringify(l)); } catch {} };
  return {
    label: "Nur in diesem Browser gespeichert",
    load: async () => (cache = read()),
    save: async (o) => { cache = (cache || read()).filter((x) => x.id !== o.id).concat([o]); write(cache); },
    remove: async (id) => { cache = (cache || read()).filter((x) => x.id !== id); write(cache); },
    reset: () => { try { localStorage.removeItem(K); } catch {} },
  };
}

export async function loadDemo(): Promise<{ plan: Plan; furniture: Item[]; source: "api" | "static" }> {
  try { const p = await api.demo(); if (p.plan) return { plan: p.plan, furniture: p.furniture, source: "api" }; } catch {}
  const [plan, furniture] = await Promise.all([fetch("/demo/plan.json").then((r) => r.json()), fetch("/demo/furniture.json").then((r) => r.json())]);
  return { plan, furniture, source: "static" };
}
