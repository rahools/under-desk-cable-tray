import type { Params } from "./params.ts";

export interface FileInfo {
  name: string;
  kind: "clamp" | "base" | "rail_back" | "rail_front" | "assembly";
  format: "stl" | "step";
  size: number;
  url: string;
}

/** What /api/generate returns and what is cached at <key>/report.json. */
export interface StoredReport {
  key: string;
  params: Params;
  parts: { part: string; file: string; size: number[]; volume_cm3: number; fits_bed: boolean }[];
  warnings: string[];
  files: FileInfo[];
  createdAt: string;
}

export const reportPath = (key: string) => `${key}/report.json`;

export async function getReport(bucket: R2Bucket, key: string): Promise<StoredReport | null> {
  const obj = await bucket.get(reportPath(key));
  return obj ? ((await obj.json()) as StoredReport) : null;
}

export function describeFile(key: string, name: string, size: number): FileInfo {
  const kind: FileInfo["kind"] = name.startsWith("assembly_") ? "assembly"
    : name.startsWith("clamp_") ? "clamp"
    : name.startsWith("rail_back_") ? "rail_back"
    : name.startsWith("rail_front_") ? "rail_front"
    : "base";
  return {
    name, kind, size,
    format: name.endsWith(".step") ? "step" : "stl",
    url: `/api/files/${key}/${name}`,
  };
}
