// Under-desk tray generator: form -> /api/generate -> 3D preview + downloads.

const DEFAULTS = {
  width: 152.4, length: 225, desk: 25.4, tray_height: 124.2, overhang: 0,
  bed_x: 190, bed_y: 230, thread: true, step: false,
  back_rail: true, front_rail: true, front_rail_height: 60,
  back_rail_height: null, back_rail_length: null, front_rail_length: null,   // null = automatic
};
const NUMERIC = ["width", "length", "desk", "tray_height", "overhang", "bed_x", "bed_y", "front_rail_height"];
const OPTIONAL = ["back_rail_height", "back_rail_length", "front_rail_length"];   // blank = automatic
const LENGTHS = [...NUMERIC, ...OPTIONAL];
const FLAGS = ["thread", "step", "back_rail", "front_rail"];
const INCH = 25.4;

const $ = (id) => document.getElementById(id);

/** Analytics must never break the page: ignore blockers and any SDK error. */
function track(event, props) {
  try { window.posthog?.capture(event, { units: IMPERIAL ? "imperial" : "mm", ...props }); } catch { /* ignore */ }
}
const form = $("form");

/** "/" is millimetres; "/imperial" is the same page in inches. The API always speaks millimetres. */
const IMPERIAL = /^\/imperial\/?$/.test(location.pathname);
const MM_BOUNDS = {
  width: [60, 300], length: [80, 400], desk: [10, 80], tray_height: [40, 250], overhang: [0, 60],
  bed_x: [100, 500], bed_y: [100, 500], front_rail_height: [20, 250],
  back_rail_height: [20, 300], back_rail_length: [60, 400], front_rail_length: [60, 400],
};

// ---------------------------------------------------------------- form <-> params

const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

// In inches the fields show rounded values, so keep the exact millimetres we filled in and only
// convert a field back once the user edits it. Otherwise 225 mm (8.858 in) would drift to 224.99.
let filledMm = { ...DEFAULTS };
const edited = new Set();
for (const k of LENGTHS) $(k).addEventListener("input", () => edited.add(k));

function writeForm(p) {
  filledMm = { ...p };
  edited.clear();
  for (const k of LENGTHS) $(k).value = p[k] == null ? "" : IMPERIAL ? round(p[k] / INCH, 3) : p[k];
  for (const k of FLAGS) $(k).checked = p[k];
  syncRails();
}

/** A rail that is switched off has its size fields greyed out. */
function syncRails() {
  for (const side of ["back", "front"]) {
    const on = $(`${side}_rail`).checked;
    for (const f of ["height", "length"]) $(`${side}_rail_${f}`).disabled = !on;
  }
}
$("back_rail").addEventListener("change", syncRails);
$("front_rail").addEventListener("change", syncRails);

/** Form -> params in mm (NaN for blanks, which the browser's `required` check catches). */
function readForm() {
  const p = {};
  for (const k of LENGTHS) {
    if (OPTIONAL.includes(k) && $(k).value.trim() === "") { p[k] = null; continue; }
    if (IMPERIAL && !edited.has(k)) { p[k] = filledMm[k]; continue; }
    const v = parseFloat($(k).value);
    p[k] = IMPERIAL ? v * INCH : v;
  }
  for (const k of FLAGS) p[k] = $(k).checked;
  return p;
}

function toQuery(p) {
  const q = new URLSearchParams();
  for (const k of LENGTHS) if (p[k] != null) q.set(k, String(round(p[k])));
  for (const k of FLAGS) q.set(k, p[k] ? "1" : "0");
  return q;
}

/** Returns params from the page URL, or null when it has none of ours. */
function paramsFromUrl() {
  const q = new URLSearchParams(location.search);
  if (![...LENGTHS, ...FLAGS].some((k) => q.has(k))) return null;
  const p = { ...DEFAULTS };
  for (const k of LENGTHS) {
    const v = parseFloat(q.get(k));
    if (Number.isFinite(v)) p[k] = v;
  }
  for (const k of FLAGS) if (q.has(k)) p[k] = q.get(k) !== "0";
  return p;
}

/** Everything that differs between the two pages: unit labels, bounds, copy and the switch link. */
function applyUnits() {
  const search = location.search;
  const link = $("units-link");
  if (IMPERIAL) {
    document.title = "Under-Desk Tray Generator (inches)";
    document.querySelectorAll("[data-unit]").forEach((el) => { el.textContent = "in"; });
    for (const [k, [min, max]] of Object.entries(MM_BOUNDS)) {
      $(k).min = Math.ceil((min / INCH) * 1000) / 1000;   // round inward so the limit never undercuts the server's
      $(k).max = Math.floor((max / INCH) * 1000) / 1000;
    }
    $("h-desk").textContent = "Holds desks up to this thick, and down to about 0.4 in thinner.";
    link.textContent = "Switch to millimetres";
    link.href = `/${search}`;
  } else {
    link.href = `/imperial${search}`;
  }
  link.addEventListener("click", () => track("units_switched", { to: IMPERIAL ? "mm" : "imperial" }));
}
applyUnits();

$("reset").addEventListener("click", () => {
  writeForm(DEFAULTS);
  showError("");
  history.replaceState(null, "", location.pathname);
});

// ---------------------------------------------------------------- API

function showError(msg) {
  $("error").hidden = !msg;
  $("error").textContent = msg;
}

async function refreshQuota() {
  try {
    const s = await (await fetch("/api/status")).json();
    $("quota").textContent = s.remaining > 0
      ? `${s.remaining} of ${s.limit} new builds left today. Sizes already built are free.`
      : "Today's build limit is reached. Sizes already built still open; new ones unlock at 00:00 UTC.";
  } catch { /* the quota line is informational only */ }
}

function setBusy(on, text = "") {
  $("viewer").setAttribute("aria-busy", String(on));
  $("busy").hidden = !on;
  if (on) { $("placeholder").hidden = true; $("busy-text").textContent = text; }
}

function buildMessage(seconds) {
  if (seconds < 6) return "Building the clamp and tray plate…";
  if (seconds < 25) return "Starting the build server. The first build after a quiet spell takes around 15 seconds.";
  return "Still working. Threaded clamps and large sizes take a little longer.";
}

async function generate(p) {
  const go = $("go");
  go.disabled = true;
  showError("");
  const started = performance.now();
  track("generate_requested", p);
  setBusy(true, buildMessage(0));
  const tick = setInterval(() => {
    $("busy-text").textContent = buildMessage((performance.now() - started) / 1000);
  }, 1000);
  go.textContent = "Generating…";
  try {
    const res = await fetch(`/api/generate?${toQuery(p)}`);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      track(res.status === 429 ? "generate_limited" : "generate_failed", { status: res.status, ...p });
      const detail = Array.isArray(body.details) ? ` ${body.details.join("; ")}.` : "";
      throw new Error((body.error || `Request failed (${res.status})`) + detail);
    }
    history.replaceState(null, "", `?${toQuery(p)}`);
    track("generate_succeeded", {
      ...p, cache: res.headers.get("x-cache"), duration_ms: Math.round(performance.now() - started),
      fits_bed: body.parts.every((x) => x.fits_bed), warnings: body.warnings.length,
    });
    renderResults(body);
    await showModel(body, "assembly");
  } catch (e) {
    if (e instanceof TypeError) track("generate_failed", { status: 0, ...p });   // network error
    showError(e.message);
  } finally {
    clearInterval(tick);
    setBusy(false);
    if (!$("viewer").classList.contains("has-model")) $("placeholder").hidden = false;
    go.disabled = false;
    go.textContent = "Generate";
    refreshQuota();
  }
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const p = readForm();
  if (NUMERIC.some((k) => !Number.isFinite(p[k]))) return showError("Please fill in every size.");
  generate(p);
});

// ---------------------------------------------------------------- results

const LABEL = { clamp: "Clamp", base: "Tray plate", rail_back: "Back rail", rail_front: "Front rail", assembly: "Assembled preview" };
const COUNT = { clamp: "×2", base: "×1", rail_back: "×1", rail_front: "×1" };
const fmtSize = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

function cell(tag, text) {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

const fmtLength = (mm) => (IMPERIAL ? (mm / INCH).toFixed(2) : mm.toFixed(1));
const fmtVolume = (cm3) => (IMPERIAL ? `${(cm3 / 16.387).toFixed(1)} in³` : `${cm3.toFixed(0)} cm³`);

/** The generator's own warnings are written for its command line; say it for the web form. */
function friendlyWarning(w) {
  if (w.startsWith("a part is larger than the bed")) {
    const margin = IMPERIAL ? "0.1 in" : "2.5 mm";
    return `A part is bigger than your print bed (keeping a ${margin} margin). Reduce the width, length, desk thickness or clear height, or enter a larger bed under Printer & options.`;
  }
  return w;
}

function renderResults(r) {
  const table = $("parts");
  table.replaceChildren();
  const head = table.insertRow();
  for (const h of ["Part", "Qty", `Size (${IMPERIAL ? "in" : "mm"})`, "Volume", "Bed"]) head.append(cell("th", h));
  for (const part of r.parts) {
    const row = table.insertRow();
    row.append(cell("td", LABEL[part.part] ?? part.part), cell("td", COUNT[part.part] ?? ""),
      cell("td", part.size.map(fmtLength).join(" × ")), cell("td", fmtVolume(part.volume_cm3)));
    const fit = cell("td", "");
    const badge = cell("span", part.fits_bed ? "fits" : "too big");
    badge.className = `badge ${part.fits_bed ? "ok" : "bad"}`;
    fit.append(badge);
    row.append(fit);
  }
  $("warnings").replaceChildren(...r.warnings.map((w) => cell("li", friendlyWarning(w))));
  $("downloads").replaceChildren(...r.files.filter((f) => f.kind !== "assembly").map((f) => {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = f.url;
    a.download = f.name;
    a.addEventListener("click", () => track("file_downloaded", { kind: f.kind, format: f.format }));
    a.textContent = `${LABEL[f.kind]} ${f.format.toUpperCase()} `;
    a.append(cell("span", `· ${fmtSize(f.size)}`));
    li.append(a);
    return li;
  }));
  const results = $("results");
  results.hidden = false;
  results.classList.remove("reveal");
  void results.offsetWidth;   // restart the reveal animation on every new result
  results.classList.add("reveal");
  // a rail tab only exists when that rail was built
  document.querySelectorAll("#tabs button").forEach((b) => { b.hidden = !r.files.some((f) => f.kind === b.dataset.kind); });
  $("tabs").hidden = false;
}

// ---------------------------------------------------------------- 3D viewer (three.js, loaded on first use)

let viewer = null;
let current = null;   // last report, so tab clicks know which files to show

async function initViewer() {
  if (viewer) return viewer;
  const THREE = await import("three");
  const { STLLoader } = await import("three/addons/loaders/STLLoader.js");
  const { OrbitControls } = await import("three/addons/controls/OrbitControls.js");
  const host = $("viewer");
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  host.append(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 1, 5000);
  scene.add(camera, new THREE.HemisphereLight(0xffffff, 0x555555, 1.6));
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(2, 3, 4);
  camera.add(key);   // light travels with the camera
  const controls = new OrbitControls(camera, renderer.domElement);
  const render = () => renderer.render(scene, camera);
  controls.addEventListener("change", render);
  const resize = () => {
    const { clientWidth: w, clientHeight: h } = host;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    render();
  };
  new ResizeObserver(resize).observe(host);
  viewer = { THREE, loader: new STLLoader(), scene, camera, controls, render, resize, mesh: null, cache: new Map() };
  resize();
  return viewer;
}

const COLORS = { assembly: 0xe0845f, clamp: 0xe0845f, base: 0x6f93c8, rail_back: 0xcf9f3e, rail_front: 0xcf9f3e };

async function showModel(report, kind) {
  current = report;
  const file = report.files.find((f) => f.kind === kind && f.format === "stl");
  if (!file) return;
  document.querySelectorAll("#tabs button").forEach((b) => {
    const on = b.dataset.kind === kind;
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;
  });
  if ($("busy").hidden) setBusy(true, "Loading preview…");
  try {
    const v = await initViewer();
    if (!v.cache.has(file.url)) v.cache.set(file.url, await v.loader.loadAsync(file.url));
    const geo = v.cache.get(file.url).clone();
    geo.center();
    if (v.mesh) { v.scene.remove(v.mesh); v.mesh.geometry.dispose(); v.mesh.material.dispose(); }
    const mat = new v.THREE.MeshStandardMaterial({ color: COLORS[kind], roughness: 0.55, metalness: 0.05, flatShading: true });
    v.mesh = new v.THREE.Mesh(geo, mat);
    if (kind === "base") v.mesh.rotation.x = -Math.PI / 2;   // plate is modelled Z-up for printing
    v.scene.add(v.mesh);
    geo.computeBoundingSphere();
    const r = geo.boundingSphere.radius;
    const dist = (r / Math.sin((v.camera.fov * Math.PI) / 360)) * 1.05;
    v.camera.position.set(0.8, 0.55, 1).normalize().multiplyScalar(dist);
    v.camera.near = dist / 50;
    v.camera.far = dist * 10;
    v.camera.updateProjectionMatrix();
    v.controls.target.set(0, 0, 0);
    v.controls.update();
    v.render();
    $("viewer").classList.add("has-model");
  } catch (e) {
    showError("The 3D preview couldn't load. The downloads below still work.");
    console.error(e);
  } finally {
    setBusy(false);
  }
}

$("tabs").addEventListener("keydown", (e) => {
  const tabs = [...document.querySelectorAll("#tabs button")].filter((b) => !b.hidden);
  const i = tabs.indexOf(document.activeElement);
  const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
  if (i < 0 || next === undefined) return;
  e.preventDefault();
  const t = tabs[(next + tabs.length) % tabs.length];
  t.focus();
  t.click();
});

$("tabs").addEventListener("click", (e) => {
  const kind = e.target.closest("button")?.dataset.kind;
  if (kind && current) { track("preview_tab_selected", { kind }); showModel(current, kind); }
});

// ---------------------------------------------------------------- start

const fromUrl = paramsFromUrl();
writeForm(fromUrl ?? DEFAULTS);
refreshQuota();
if (fromUrl) generate(fromUrl);   // shared link: show the model straight away
