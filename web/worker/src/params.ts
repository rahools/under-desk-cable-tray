// Query parsing, validation and canonical cache key. Pure, so it's unit-testable.
// Bounds mirror web/container/app.py (the container validates again).

/** Bump whenever tray.py's geometry changes so stale cached files are never served. */
export const CAD_VERSION = "1";

export interface Params {
  width: number;
  length: number;
  desk: number;
  tray_height: number;
  overhang: number;
  bed_x: number;
  bed_y: number;
  thread: boolean;
  step: boolean;
}

type Bound = [min: number, max: number, def: number];
const NUMERIC: Record<string, Bound> = {
  width: [60, 300, 152.4],
  length: [80, 400, 225],
  desk: [10, 80, 25.4],
  tray_height: [40, 250, 124.2],
  overhang: [0, 60, 0],
  bed_x: [100, 500, 190],
  bed_y: [100, 500, 230],
};

export type ParseResult = { ok: true; params: Params } | { ok: false; errors: string[] };

const round2 = (n: number) => Math.round(n * 100) / 100;

function parseBool(v: string | null, def: boolean): boolean | null {
  if (v === null || v === "") return def;
  if (v === "1" || v === "true") return true;
  if (v === "0" || v === "false") return false;
  return null;
}

export function parseParams(q: URLSearchParams): ParseResult {
  const errors: string[] = [];
  const out: Record<string, number> = {};
  for (const [name, [min, max, def]] of Object.entries(NUMERIC)) {
    const raw = q.get(name);
    if (raw === null || raw === "") { out[name] = def; continue; }
    const n = Number(raw);
    if (!Number.isFinite(n)) errors.push(`${name} must be a number`);
    else if (n < min || n > max) errors.push(`${name} must be between ${min} and ${max}`);
    else out[name] = round2(n);
  }
  const thread = parseBool(q.get("thread"), true);
  const step = parseBool(q.get("step"), false);
  if (thread === null) errors.push("thread must be 0 or 1");
  if (step === null) errors.push("step must be 0 or 1");
  if (errors.length) return { ok: false, errors };
  return { ok: true, params: { ...(out as Omit<Params, "thread" | "step">), thread: thread!, step: step! } };
}

/** Fixed key order -> identical params always give the identical string. */
export function canonical(p: Params): string {
  return JSON.stringify([p.width, p.length, p.desk, p.tray_height, p.overhang, p.bed_x, p.bed_y, +p.thread, +p.step]);
}

export async function cacheKey(p: Params): Promise<string> {
  const data = new TextEncoder().encode(`${CAD_VERSION}|${canonical(p)}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const KEY_RE = /^[0-9a-f]{16}$/;
export const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(stl|step)$/;
