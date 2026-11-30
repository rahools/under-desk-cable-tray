import { Container, getContainer } from "@cloudflare/containers";
import { cacheKey, FILE_RE, KEY_RE, parseParams, type Params } from "./params.ts";
import { describeFile, getReport, reportPath, type StoredReport } from "./store.ts";
import { DailyLimit, type LimitStatus } from "./limit.ts";

export { DailyLimit };

/** Python container running tray.py behind FastAPI (web/container). */
export class TrayGen extends Container {
  defaultPort = 8080;
  sleepAfter = "2m";   // stop billing soon after the last build
}

const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

const dailyLimit = (env: Env) => Math.max(0, Number(env.DAILY_GENERATION_LIMIT) || 0);
const limiter = (env: Env) => env.LIMIT.get(env.LIMIT.idFromName("global"));

function limitReached(s: LimitStatus) {
  return json({
    error: "Daily generation limit reached. Try again after the reset (00:00 UTC). Previously generated sizes still work.",
    ...s,
  }, 429, { "retry-after": String(Math.max(1, Math.ceil((Date.parse(s.resetsAt) - Date.now()) / 1000))) });
}

async function generate(request: Request, env: Env): Promise<Response> {
  const parsed = parseParams(new URL(request.url).searchParams);
  if (!parsed.ok) return json({ error: "Invalid parameters", details: parsed.errors }, 422);
  const params = parsed.params;
  const key = await cacheKey(params);

  // 1. R2 cache: a hit costs nothing and doesn't touch the daily budget.
  const cached = await getReport(env.TRAY_CACHE, key);
  if (cached) return json(cached, 200, { "x-cache": "HIT" });

  // 2. Soft per-IP limit, then the hard global daily cap (cache misses only).
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (!(await env.IP_LIMITER.limit({ key: ip })).success) {
    return json({ error: "Too many requests. Wait a minute and try again." }, 429, { "retry-after": "60" });
  }
  const slot = await limiter(env).reserve(dailyLimit(env));
  if (!slot.ok) return limitReached(slot);

  // 3. Build in the container, copy the files into R2, then write the report last
  //    (so a report in R2 always means a complete set of files).
  const container = getContainer(env.GEN, "gen");
  const res = await container.fetch(new Request("http://container/generate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  }));
  if (!res.ok) {
    const detail = await res.json<{ detail?: unknown }>().catch(() => ({} as { detail?: unknown }));
    const message = typeof detail.detail === "string" ? detail.detail : "Generation failed";
    return json({ error: message }, res.status === 422 ? 422 : 502);
  }
  const built = await res.json<{
    job: string;
    report: { parts: StoredReport["parts"]; warnings: string[] };
    files: { name: string; size: number }[];
  }>();

  try {
    for (const f of built.files) {
      if (!FILE_RE.test(f.name)) continue;
      const fr = await container.fetch(new Request(`http://container/files/${built.job}/${f.name}`));
      if (!fr.ok) throw new Error(`could not fetch ${f.name} from the container`);
      await env.TRAY_CACHE.put(`${key}/${f.name}`, await fr.arrayBuffer(), {
        httpMetadata: { contentType: f.name.endsWith(".step") ? "model/step" : "model/stl" },
      });
    }
  } finally {
    await container.fetch(new Request(`http://container/jobs/${built.job}`, { method: "DELETE" })).catch(() => {});
  }

  const report: StoredReport = {
    key, params,
    parts: built.report.parts,
    warnings: built.report.warnings,
    files: built.files.filter((f) => FILE_RE.test(f.name)).map((f) => describeFile(key, f.name, f.size)),
    createdAt: new Date().toISOString(),
  };
  await env.TRAY_CACHE.put(reportPath(key), JSON.stringify(report), {
    httpMetadata: { contentType: "application/json" },
  });
  return json(report, 200, { "x-cache": "MISS" });
}

async function serveFile(url: URL, env: Env): Promise<Response> {
  const m = url.pathname.match(/^\/api\/files\/([^/]+)\/([^/]+)$/);
  if (!m || !KEY_RE.test(m[1]) || !FILE_RE.test(m[2])) return json({ error: "Not found" }, 404);
  // Only files named in the report are served (and downloads never start the container).
  const report = await getReport(env.TRAY_CACHE, m[1]);
  if (!report?.files.some((f) => f.name === m[2])) return json({ error: "Not found" }, 404);
  const obj = await env.TRAY_CACHE.get(`${m[1]}/${m[2]}`);
  if (!obj) return json({ error: "Not found" }, 404);
  return new Response(obj.body, {
    headers: {
      "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream",
      "content-disposition": `attachment; filename="${m[2]}"`,
      "cache-control": "public, max-age=31536000, immutable",
      etag: obj.httpEtag,
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "Method not allowed" }, 405);
    // "/imperial" is the same page in inches; app.js picks the units from the path.
    if (url.pathname === "/imperial" || url.pathname === "/imperial/") {
      return env.ASSETS.fetch(new Request(new URL("/", url), request));
    }
    try {
      if (url.pathname === "/api/generate") return await generate(request, env);
      if (url.pathname === "/api/status") return json(await limiter(env).status(dailyLimit(env)));
      if (url.pathname.startsWith("/api/files/")) return await serveFile(url, env);
    } catch (e) {
      console.error("request failed", e);
      return json({ error: "Internal error" }, 500);
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
