// Query parsing, validation and canonical cache key. Pure, so it's unit-testable.
// Bounds mirror web/container/app.py (the container validates again).

/** Bump whenever tray.py's geometry changes so stale cached files are never served. */
export const CAD_VERSION = "3";   // 2: rails, 3: back rail runs the full plate length and leans on the clamps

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
  back_rail: boolean;
  front_rail: boolean;
  front_rail_height: number;
  /** null = automatic: up to the screw arm / between the clamps / the full tray length */
  back_rail_height: number | null;
  back_rail_length: number | null;
  front_rail_length: number | null;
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
  front_rail_height: [20, 250, 60],
};
const OPTIONAL: Record<string, [min: number, max: number]> = {
  back_rail_height: [20, 300],
  back_rail_length: [60, 400],
  front_rail_length: [60, 400],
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
  const opt: Record<string, number | null> = {};
  for (const [name, [min, max]] of Object.entries(OPTIONAL)) {
    const raw = q.get(name);
    if (raw === null || raw === "") { opt[name] = null; continue; }
    const n = Number(raw);
    if (!Number.isFinite(n)) errors.push(`${name} must be a number`);
    else if (n < min || n > max) errors.push(`${name} must be between ${min} and ${max}`);
    else opt[name] = round2(n);
  }
  const flags: Record<string, boolean | null> = {};
  for (const [name, def] of [["thread", true], ["step", false], ["back_rail", true], ["front_rail", true]] as const) {
    flags[name] = parseBool(q.get(name), def);
    if (flags[name] === null) errors.push(`${name} must be 0 or 1`);
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, params: { ...out, ...opt, ...flags } as unknown as Params };
}

/** Fixed key order -> identical params always give the identical string. */
export function canonical(p: Params): string {
  return JSON.stringify([
    p.width, p.length, p.desk, p.tray_height, p.overhang, p.bed_x, p.bed_y, +p.thread, +p.step,
    +p.back_rail, +p.front_rail, p.back_rail_height, p.front_rail_height, p.back_rail_length, p.front_rail_length,
  ]);
}

export async function cacheKey(p: Params): Promise<string> {
  const data = new TextEncoder().encode(`${CAD_VERSION}|${canonical(p)}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const KEY_RE = /^[0-9a-f]{16}$/;
export const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(stl|step)$/;
