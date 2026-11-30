# Parametric Under-Desk Tray

A desk clamp and slide-in tray plate for holding power strips, multi-plugs and
cable clutter under your desk. Every part is generated from one Python script
(`tray.py`), so you can set the tray width, tray length, desk thickness and
printer bed size, and get STL files that fit.

When the tray gets wider, the clamp's support arm grows with it, so the tray
plate is supported along its full width.

The included defaults are a **6 in (152.4 mm) wide, 225 mm long tray** for a
desk **up to 1 in (25.4 mm) thick**, sized to fit a **190 x 230 mm** print area.

## What you print

| Part | Qty | File |
|---|---|---|
| Clamp | 2 | `clamp_*.stl` |
| Tray plate | 1 | `base_*.stl` |
| Back rail | 1 (optional) | `rail_back_*.stl` |
| Front rail | 1 (optional) | `rail_front_*.stl` |
| Screw (knob) | 2 | `Screw.stl` from the [original model](https://www.printables.com/model/511696-computer-cable-tray-modular/files) (the thread is unchanged) |

Everything generated prints flat, as exported, with no supports needed. The
tray plate slides sideways into the two clamps, and its dovetail lugs lock it
onto the clamp arms.

The two rails are flat truss panels like the original's `Rail.stl`. Each one
stands on a long edge of the tray plate, and its dovetail keys drop through the
plate into the edge sockets (3 keys on the default tray, at the slot columns).
The **back rail** is as tall as the gap under the screw arm, so it closes off the
whole back of the tray. It runs the full plate length: a clamp sits across the
joint between two plates (a lug is half a clamp thick), so each plate's back rail
reaches into its half of the clamp and leans on the clamp's spine face, which stops
it tipping backward. Its top corners are notched to clear the clamp's rounded
corner. Because every rail stops 0.25 mm short of the plate end, the rails of
plates stacked side by side never touch. The **front rail** keeps the original's
60 mm height and also runs the full plate length. Leave either one out with
`--no-back-rail` / `--no-front-rail`.

## Generating STLs

Ready-made STL and STEP files for the default size are in [`out/`](out/).
To get a different size, generate your own:

### 1. Install Python

You need **Python 3.10 – 3.13**. The CAD library does not support newer Python versions yet.

### 2. Set up the project (one time)

With [uv](https://docs.astral.sh/uv/) (recommended):

```bash
uv venv -p 3.12 .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
uv pip install -r requirements.txt
```

Or with plain pip:

```bash
python3.12 -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
```

### 3. Generate

```bash
python tray.py
```

This writes the clamp and tray plate STLs into `out/`, checks that they fit
your printer bed, and turns each part so it lies flat on the bed. Each run
prints the part sizes and whether they fit:

```
tray 152.4 x 225.0 mm, desk opening 30.4 mm, bed 190x230 -> out/
  clamp_w152.4_desk25.4.stl: 182.0 x 220.0 x 25.4 mm, 270.5 cm3, fits bed
  base_w152.4_l225.stl: 152.4 x 225.0 x 15.7 mm, 172.3 cm3, fits bed
```

### Examples

```bash
python tray.py --width-in 5                 # 5 in wide tray
python tray.py --width 140 --length 200     # sizes in mm
python tray.py --desk 19                    # for a 19 mm (3/4 in) desk
python tray.py --bed 250x250                # check against your printer's bed
python tray.py --step                       # also export STEP files for other CAD tools
python tray.py --original                   # the original model's dimensions
python tray.py --back-rail-height 80        # a lower back rail (default: up to the screw arm)
python tray.py --front-rail-height 40 --front-rail-length 150
python tray.py --no-front-rail              # back rail only
```

### All options

| Option | Default | What it does |
|---|---|---|
| `--width` / `--width-in` | 152.4 mm (6 in) | How far the tray reaches out from the desk edge. The clamp arm grows with it. |
| `--length` | 225 mm | Tray length along the desk edge (clamp centre to clamp centre; a clamp sits across the joint between two plates). |
| `--desk` | 25.4 mm | Your desk thickness. Sets the clamp opening to desk + 5 mm. |
| `--tray-height` | 124.2 mm | Clear space above the tray, under the clamp's desk jaw. |
| `--overhang` | 0 | How far the tray sticks out past the arm tip (the original used 24.2 mm). |
| `--bed` | 190x230 | Usable print area in mm, used for the fit check. |
| `--no-thread` | off | Plain 16 mm hole instead of a printed thread. |
| `--back-rail-height` | up to the screw arm | Height of the back rail above the plate. The default is the tray height minus the plate and a 1 mm gap. |
| `--front-rail-height` | 60 mm | Height of the front rail above the plate (the original's). |
| `--back-rail-length` | the tray length | Back rail length, centred on the tray. Shorter than the tray and it no longer reaches the clamps to lean on (the script warns). |
| `--front-rail-length` | the tray length | Front rail length, centred on the tray. A shorter rail uses only the keys that fit. Both rails default to 0.25 mm less than the tray length at each end. |
| `--no-back-rail` / `--no-front-rail` | off | Leave a rail out. |
| `--step` | off | Also write STEP files. |
| `--assembly` | off | Also write an assembled preview STL (not for printing). |
| `--out` | `out/` | Output folder. |

Finer settings (fit clearances, slot pattern, arm taper, thread size, and the rails'
truss: thickness, chord and strut widths, hole size, key clearance) are in the
`Params` class at the top of `tray.py`.

## Web generator

[`web/`](web/) is a small website that runs the same generator on Cloudflare: pick the sizes,
preview the parts in 3D, and download the STL (or STEP) files.

```
browser -> Worker -> static page + /api/*
                      |- R2 cache (a size generated before is served instantly and costs nothing)
                      |- daily cap + per-IP limit (Durable Object / rate-limit binding)
                      '- Container: web/container (FastAPI + build123d, imports tray.py)
```

- `web/container/`: the Python service (`POST /generate`) and its Dockerfile.
- `web/worker/`: the Worker (`src/index.ts`), the daily-cap Durable Object (`src/limit.ts`), the R2 helpers (`src/store.ts`) and `wrangler.jsonc`.
- `web/public/`: the page (plain HTML/CSS/JS, self-hosted fonts, Three.js from a CDN, no build step). The page is in millimetres; `/imperial` serves the same page in inches.

**Run it locally** (needs Docker running):

```bash
cd web/worker
npm install
npx wrangler dev          # builds the container image, simulates R2 + Durable Objects
```

**Cost controls.** Cloudflare has no hard spend cap, so the Worker enforces its own:

- `DAILY_GENERATION_LIMIT` in `web/worker/wrangler.jsonc` (default 50) is the most real builds per UTC day, across all visitors. At the limit the API answers `429`; sizes already in R2 keep working.
- A soft per-IP limit of 5 builds per minute.
- The container runs a single instance and sleeps 2 minutes after its last build.
- Also set a billing notification in the Cloudflare dashboard.

**Deploy** (needs the Workers Paid plan and R2 enabled on the account). The container image is built in CI,
never on your machine:

```bash
# 1. Merge to main. The Action publishes ghcr.io/<owner>/under-desk-tray-gen:sha-<12> and :latest.
# 2. Copy that image into Cloudflare's registry (a pull and a push, no build):
docker pull --platform linux/amd64 ghcr.io/<owner>/under-desk-tray-gen:latest
docker tag  ghcr.io/<owner>/under-desk-tray-gen:latest underdesk-tray-traygen:sha-<12>
npx wrangler containers push underdesk-tray-traygen:sha-<12>     # run from web/worker
#    (or turn on the optional CI job described above and skip this step)
# 3. One-time: the cache bucket and its expiry rule
npx wrangler r2 bucket create underdesk-tray-cache
npx wrangler r2 bucket lifecycle add underdesk-tray-cache expire-30d --expire-days 30
# 4. Deploy with that image
cd web/worker && npm ci && npm run deploy -- sha-<12>
```

`npm run deploy` (`web/worker/scripts/deploy.mjs`) writes a gitignored `wrangler.deploy.jsonc` that points the
container at the registry image, so `wrangler.jsonc` can keep using the Dockerfile for `wrangler dev`. The site is
served at `under-desk-tray.anisolelabs.com` (custom domain in `wrangler.jsonc`).

If you change the geometry in `tray.py`, bump `CAD_VERSION` in `web/worker/src/params.ts` so old cached files are not served.

## Sizing notes

- **Maximum width:** the clamp prints flat, and its long side is the tray width
  + 30 mm. On a 190 mm wide print area, that caps the tray at about 155 mm.
  The script warns you if a part won't fit.
- **Clamp height:** the clamp is about tray height + desk opening + 65 mm tall
  (220 mm with the defaults). To make it shorter, use a smaller `--desk` or
  `--tray-height`.
- **Desk range:** the screw reaches about 15 mm into the desk opening. A clamp
  made with `--desk D` holds desks from about D − 10 mm up to D mm thick.
- **Fit tuning:** the clearances match the original model. If your printer
  makes the dovetails too tight or too loose, change `lug_side_clearance` or
  `lug_slant_clearance` in `Params`. Print one clamp first to test.
- **Rails:** the plate keeps the original's dovetail sockets on both long
  edges, and the rails' keys are generated at the slot columns, so they fit a
  tray of any length. A rail is 4.4 mm thick, and its printed height is its body
  height + 6 mm of keys, so a tall back rail needs a tall bed (123 mm with the
  defaults). The script warns when a back rail is taller than the gap under the
  screw arm, or when a very narrow tray puts the front rail in the arm's way.
  Rails need the edge sockets (`edge_dovetails`) to be on.

## License

[![CC BY-NC-SA 4.0](https://licensebuttons.net/l/by-nc-sa/4.0/88x31.png)](https://creativecommons.org/licenses/by-nc-sa/4.0/)

This project (the code and the models it generates) is licensed under
**[Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International](https://creativecommons.org/licenses/by-nc-sa/4.0/)**,
the same license as the original model it is adapted from. See [`LICENSE`](LICENSE).

- **Attribution:** credit the original model and this project.
- **NonCommercial:** no commercial use.
- **ShareAlike:** remixes must use the same license.

**Changes from the original:** the clamp and tray plate were remodelled as
parametric CAD. Tray width, tray length, desk opening and clear height are
adjustable, the clamp arm extends to support the full tray width, and the
slot pattern adapts to the tray length.

## Special thanks

This is a parametric remake of
**[Computer Cable Tray - Modular](https://www.printables.com/model/511696-computer-cable-tray-modular/files)**
on Printables. The clamp, tray plate, dovetail lugs and screw thread are all
measured from that design. All credit for the original design goes to its author.
Thank you!
