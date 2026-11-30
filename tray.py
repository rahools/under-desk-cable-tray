"""
Parametric under-desk tray: desk clamp + slide-in base plate (build123d).

A parametric remake of "Computer Cable Tray - Modular"
(https://www.printables.com/model/511696-computer-cable-tray-modular), rebuilt
from the measured geometry of its clamp and base STLs. Change `tray_width` and
both parts scale together: the base plate gets wider and the clamp's support
arm grows to carry it.

License: CC BY-NC-SA 4.0 (same as the original). See LICENSE.

Coordinate frames (both parts are modelled in their print orientation):

  Clamp: profile in XY, extruded along +Z by `clamp_thickness`.
         X = distance out from the spine's inner face (support arm points +X)
         Y = up when installed. Y=0 is the top of the tray-support arm.
  Base:  plate in XY, lugs pointing +Z (flip it over when installing).
         X = along the desk edge (0..tray_length), lugs at both X ends.
         Y = 0 at the front edge, Y = tray_width at the edge that butts
             against the clamp spine.

Usage:
  python tray.py                     # defaults: 6in tray, 225 mm long, 1in desk, 190x230 bed
  python tray.py --width-in 5        # 5 inch wide tray + matching clamp
  python tray.py --desk 19           # clamp for a 19 mm thick desk
  python tray.py --bed 250x250       # check fit against a different printer bed
  python tray.py --original          # reproduce the original parts exactly
"""
from __future__ import annotations

import argparse
import math
from dataclasses import dataclass, field, replace
from pathlib import Path

from build123d import (
    Align, Axis, Box, Cylinder, Face, Line, Location, Plane, Polyline, Pos,
    Rot, SlotCenterToCenter, Spline, Vector, Wire, chamfer, export_step,
    export_stl, extrude, fillet,
)

INCH = 25.4


@dataclass
class Lug:
    """A dovetail lug on the base and its matching notch in the clamp arm.

    `slant_d` is the distance from the spine face to the lug's slanted
    (undercut) side where it meets the plate. The undercut leans toward the
    spine, so once slid in sideways the base can't lift off the arm.
    """
    slant_d: float
    height: float


@dataclass
class Params:
    # ---------------- main sizing knobs ----------------
    tray_width: float = 6 * INCH     # base plate depth, out from the clamp spine (original: 104)
    tray_length: float = 225.0       # base plate length between the two clamps, along the desk edge (original: 233.98)
    arm_overhang: float = 0.0        # how far the base sticks out past the clamp arm tip (original: 24.21)
    tray_height: float = 124.2       # clear height between support arm and desk jaw (space for power strips)
    desk_gap: float = 30.4           # desk opening = desk thickness + 5 mm (original: 55.8 for a 2" desk)
    clamp_thickness: float = 25.4    # clamp extrusion thickness

    # ---------------- printer (fit check only) ----------------
    bed_x: float = 190.0             # usable bed area, mm
    bed_y: float = 230.0
    bed_margin: float = 2.5          # keep this far from every bed edge (skirt/brim)

    # ---------------- fit / tolerances ----------------
    lug_side_clearance: float = 0.71   # gap on the lug's vertical side
    lug_slant_clearance: float = 0.0   # gap on the dovetail face (0 = original, snug)
    lug_depth_clearance: float = 0.0   # extra notch depth beyond lug height
    ridge_height: float = 1.3          # wedge ridge under the base that pre-loads the dovetail (0 = off)

    # ---------------- clamp details (measured from original) ----------------
    spine_thickness: float = 29.6
    arm_root_depth: float = 25.0       # support arm depth at the spine
    arm_tip_depth: float = 5.58        # support arm depth at the tip
    arm_full_depth_frac: float = 0.4978  # fraction of arm length kept at full depth before tapering
    jaw_length: float = 68.26          # middle (lower desk) jaw length
    jaw_thickness: float = 15.0
    jaw_tip_round: float = 6.0
    top_arm_length: float = 76.6
    top_arm_thickness: float = 25.4
    spine_slots: bool = True
    spine_slot_width: float = 6.0
    spine_slot_u: float = -14.8
    groove_radius: float = 2.0         # grooves on arm top that catch the base's ridges
    groove_depth: float = 1.2
    groove_inset: float = 6.0          # from each face of the clamp (one groove per side, so either hand works)
    groove_start_d: float = 4.4

    # desk screw (threaded hole through the lower jaw)
    screw_thread: bool = True          # False = plain 16 mm hole
    screw_d: float = 49.79             # distance from spine face to screw axis
    screw_major_d: float = 16.0
    screw_minor_d: float = 12.0
    screw_pitch: float = 3.1

    # ---------------- base details (measured from original) ----------------
    plate_thickness: float = 6.0
    plate_edge_round_front: float = 3.0
    plate_edge_round_back: float = 4.0
    slot_length: float = 55.0          # nominal; stretched/shrunk so the columns fill the plate length
    slot_width: float = 5.0
    slot_col_gap: float = 15.0
    slot_row_pitch: float = 18.0
    slot_end_margin: float = 19.49
    slot_front_margin: float = 12.5
    slot_back_margin: float = 14.5
    slot_round: float = 2.0
    edge_dovetails: bool = True        # dovetail sockets on long edges (for joining plates with keys)

    lug_base_width: float = 7.39
    lug_angle: float = 16.5            # dovetail undercut angle, degrees from vertical
    lug_length: float = 12.2           # lug length along the desk edge
    lug_chamfer: float = 2.0
    lugs: list[Lug] = field(default_factory=lambda: [Lug(15.30, 9.69), Lug(51.69, 6.67)])

    ridge_x: float = 6.41              # ridge centre from each plate end
    ridge_radius: float = 1.7
    ridge_start_d: float = 4.3         # ridge runs from here (from spine) to arm tip - 0.7

    @property
    def arm_length(self) -> float:
        return self.tray_width - self.arm_overhang

    @property
    def lug_tan(self) -> float:
        return math.tan(math.radians(self.lug_angle))


# ---------------------------------------------------------------- helpers

def _nearest_vertices(face: Face, pts):
    out = []
    for p in pts:
        p = Vector(p[0], p[1], 0)
        out.append(min(face.vertices(), key=lambda v: (Vector(v) - p).length))
    return out


def _fillet2d(face: Face, spec):
    """spec: list of ((x, y), radius). Fillets the nearest vertex of each."""
    for pt, r in spec:
        face = face.fillet_2d(r, _nearest_vertices(face, [pt]))
    return face


# ---------------------------------------------------------------- clamp

def clamp_profile(p: Params) -> Face:
    L = p.arm_length
    H = p.tray_height
    jaw_top = H + p.jaw_thickness
    Tu = jaw_top + p.desk_gap                 # underside of top arm
    Tt = Tu + p.top_arm_thickness
    s = -p.spine_thickness
    xb = L * p.arm_full_depth_frac

    # top arm S-curve, measured (x, y above underside)
    curve = [(76.54, 2.74), (75.71, 4.58), (73.11, 6.03), (69.52, 6.28),
             (65.94, 6.76), (59.95, 8.32), (53.83, 11.07), (43.82, 16.90),
             (38.78, 19.56), (32.82, 21.96), (25.99, 23.77), (16.91, 25.01),
             (6.40, 25.4)]
    k = p.top_arm_length / 76.6
    curve = [(x * k, Tu + y * p.top_arm_thickness / 25.4) for x, y in curve]

    edges = Polyline(
        (s, Tt), (s, -p.arm_root_depth), (xb, -p.arm_root_depth),
        (L, -p.arm_tip_depth), (L, 0), (0, 0), (0, H), (p.jaw_length, H),
        (p.jaw_length, jaw_top), (0, jaw_top), (0, Tu),
        (p.top_arm_length, Tu), curve[0],
    ).edges()
    edges += [Spline(*curve, tangents=[(0, 1), (-1, 0)], tangent_scalars=[0.3, 0.3])]
    edges += [Line(curve[-1], (s, Tt))]
    face = Face(Wire(edges))
    face = _fillet2d(face, [
        ((s, -p.arm_root_depth), 4.0), ((s, Tt), 4.0),
        ((xb, -p.arm_root_depth), 2.0), ((L, -p.arm_tip_depth), 3.0),
        ((0, 0), 4.0), ((0, H), 6.0),
    ])

    # dovetail notches for the base lugs
    t = p.lug_tan
    for lug in p.lugs:
        depth = lug.height + p.lug_depth_clearance
        u_top = lug.slant_d - p.lug_slant_clearance
        u_bot = u_top - t * depth
        u_v = lug.slant_d + p.lug_base_width + p.lug_side_clearance
        n = Face(Wire(Polyline((u_top + t, 1), (u_bot, -depth), (u_v, -depth),
                               (u_v, 1), close=True).edges()))
        n = _fillet2d(n, [((u_bot, -depth), 1.0), ((u_v, -depth), 3.5)])
        face = face - n

    if p.spine_slots:
        w = p.spine_slot_width
        for y0, y1 in ((-10.0, H - 36.5), (H - 16.5, Tu + 10.4)):
            if y1 - y0 > w:
                face = face - Pos(p.spine_slot_u, (y0 + y1) / 2) * Rot(Z=90) * \
                    SlotCenterToCenter(y1 - y0 - w, w)
    return face


def make_clamp(p: Params):
    face = clamp_profile(p)
    T = p.clamp_thickness
    clamp = extrude(face, T)

    # round the jaw tip (in plan)
    tip = clamp.edges().filter_by(Axis.Y).filter_by_position(
        Axis.X, p.jaw_length - 0.01, p.jaw_length + 0.01)
    clamp = fillet(tip, p.jaw_tip_round)

    # ridge grooves along the top of the support arm
    if p.ridge_height > 0 and p.groove_depth > 0:
        r = p.groove_radius
        yc = r - p.groove_depth
        run = p.arm_length - p.groove_start_d + 1.0
        for z in (p.groove_inset, T - p.groove_inset):
            clamp = clamp - Location((p.groove_start_d, yc, z), (0, 90, 0)) * \
                Cylinder(r, run, align=_ALIGN_MIN_Z)

    # desk screw hole through the jaw
    H = p.tray_height
    hole_loc = Location((p.screw_d, H, T / 2), (-90, 0, 0))   # local Z -> global +Y
    R = p.screw_major_d / 2
    clamp = clamp - hole_loc * Cylinder(R, p.jaw_thickness, align=_ALIGN_MIN_Z)
    if p.screw_thread:
        from bd_warehouse.thread import Thread
        # V thread; leave a gap between turns so the solids don't touch (keeps booleans robust)
        thr = Thread(apex_radius=p.screw_minor_d / 2, apex_width=0.3,
                     root_radius=R, root_width=p.screw_pitch * 0.85, pitch=p.screw_pitch,
                     length=p.jaw_thickness, end_finishes=("square", "square"))
        before = clamp.volume
        # The thread is several touching solids; a plain union fails on them, a fuzzy one works.
        thr_solids = (hole_loc * thr).solids()
        clamp = clamp.fuse(*thr_solids, tol=1e-3)
        gained = clamp.volume - before
        if not (0.5 * thr.volume < gained <= thr.volume) or len(clamp.solids()) != 1:
            raise RuntimeError("thread union failed; try --no-thread")
    return clamp


# ---------------------------------------------------------------- base

def _lug_solid(p: Params, lug: Lug):
    W, z0, t = p.tray_width, p.plate_thickness, p.lug_tan
    yv = W - (lug.slant_d + p.lug_base_width)     # vertical side
    ys0 = W - lug.slant_d                          # slant side at the plate
    ytop = ys0 + t * lug.height
    zb, zt = z0 - 2.0, z0 + lug.height             # start 2 mm inside plate
    prof = Face(Wire(Polyline((yv, zb), (ys0 - t * 2.0, zb), (ytop, zt), (yv, zt),
                              close=True).edges()))
    prof = Plane.YZ * prof            # local (x, y) -> global (Y, Z)
    solid = extrude(prof, p.lug_length)
    # Chamfer first, fillet after: the other order leaves a mesh seam where they meet.
    if p.lug_chamfer > 0:
        ends = [e for e in solid.edges()
                if abs(e.center().X) < 0.01 or abs(e.center().X - p.lug_length) < 0.01]
        # only the upright corner edges (vertical side + slanted side), like the original
        ends = [e for e in ends if abs((e @ 1 - e @ 0).Z) > 0.5 * e.length]
        solid = chamfer(ends, p.lug_chamfer)
    for y_side, r in ((yv, 3.5), (ytop, 2.0)):
        tops = solid.edges().filter_by(Axis.X).filter_by_position(Axis.Z, zt - 0.01, zt + 0.01)
        solid = fillet([e for e in tops if abs(e.center().Y - y_side) < 0.5], r)
    return solid


def make_base(p: Params):
    L, W, Tp = p.tray_length, p.tray_width, p.plate_thickness
    plate = Box(L, W, Tp, align=_ALIGN_MIN)

    top_long = plate.edges().filter_by(Axis.X).filter_by_position(Axis.Z, Tp - 0.01, Tp + 0.01)
    plate = fillet(top_long.filter_by_position(Axis.Y, -0.01, 0.01), p.plate_edge_round_front)
    top_long = plate.edges().filter_by(Axis.X).filter_by_position(Axis.Z, Tp - 0.01, Tp + 0.01)
    plate = fillet(top_long.filter_by_position(Axis.Y, W - 0.01, W + 0.01), p.plate_edge_round_back)

    # slot grid
    # columns: nearest whole count to the nominal slot length, then fit slots exactly
    # between the end margins (234 mm plate -> 3 x 55 mm, same as the original)
    usable_x = L - 2 * p.slot_end_margin
    ncol = max(1, round((usable_x + p.slot_col_gap) / (p.slot_length + p.slot_col_gap)))
    slot_len = (usable_x - (ncol - 1) * p.slot_col_gap) / ncol
    pitch_x = slot_len + p.slot_col_gap
    col_x = [p.slot_end_margin + slot_len / 2 + i * pitch_x for i in range(ncol)]

    avail = W - p.slot_front_margin - p.slot_back_margin
    nrow = max(0, int((avail - p.slot_width) // p.slot_row_pitch) + 1)
    span_y = (nrow - 1) * p.slot_row_pitch + p.slot_width
    y0 = p.slot_front_margin + (avail - span_y) / 2 + p.slot_width / 2
    row_y = [y0 + j * p.slot_row_pitch for j in range(nrow)]

    if nrow and ncol:
        cutter = None
        for cx in col_x:
            for cy in row_y:
                s = Pos(cx, cy, -1) * extrude(
                    SlotCenterToCenter(slot_len - p.slot_width, p.slot_width), Tp + 2)
                cutter = s if cutter is None else cutter + s
        plate = plate - cutter
        if p.slot_round > 0:
            top = plate.faces().sort_by(Axis.Z)[-1]
            inner = [e for w in top.inner_wires() for e in w.edges()]
            plate = fillet(inner, p.slot_round)

    if p.edge_dovetails:
        for cx in col_x:
            for edge_y, sgn in ((0.0, 1), (W, -1)):
                tri = Polyline((cx - 4.5, edge_y - sgn), (cx - 4.5, edge_y),
                               (cx - 7.5, edge_y + 5 * sgn), (cx + 7.5, edge_y + 5 * sgn),
                               (cx + 4.5, edge_y), (cx + 4.5, edge_y - sgn), close=True)
                # explicit dir: the front outline winds the other way, so its normal points down
                plate = plate - Pos(0, 0, -1) * extrude(Face(Wire(tri.edges())), Tp + 2,
                                                        dir=(0, 0, 1))

    # lugs at both ends
    for lug in p.lugs:
        s = _lug_solid(p, lug)
        plate = plate + s + Pos(L - p.lug_length, 0, 0) * s

    # wedge ridge along the arm contact line
    if p.ridge_height > 0:
        y_lo = max(0.0, W - (p.arm_length - 0.7))
        y_hi = W - p.ridge_start_d
        if y_hi > y_lo:
            r = p.ridge_radius
            zc = Tp + p.ridge_height - r
            for x in (p.ridge_x, L - p.ridge_x):
                plate = plate + Location((x, y_lo, zc), (-90, 0, 0)) * \
                    Cylinder(r, y_hi - y_lo, align=_ALIGN_MIN_Z)
    return plate


# ---------------------------------------------------------------- assembly

def base_in_clamp_frame(base, p: Params, z_offset: float = 0.0):
    """Flip the base into its installed position on a clamp (preview only).

    base (x, y, z) -> clamp (W - y, Tp - z, x + z_offset)
    """
    W, Tp = p.tray_width, p.plate_thickness
    frame = Plane(origin=(W, Tp, z_offset), x_dir=(0, 0, 1), z_dir=(0, -1, 0))
    return frame.location * base


# build123d Align shorthands
_ALIGN_MIN = (Align.MIN, Align.MIN, Align.MIN)
_ALIGN_MIN_Z = (Align.CENTER, Align.CENTER, Align.MIN)


ORIGINAL = Params(tray_width=104.0, tray_length=233.98, desk_gap=55.8, arm_overhang=24.21)

DESK_CLEARANCE = 5.0    # desk opening = desk thickness + this (the original: 50.8 mm desk, 55.8 mm opening)
SCREW_REACH = 15.0      # how far the original screw sticks out above the jaw (30 mm thread - 15 mm jaw)


def bed_fit(part, p: Params):
    """Return (fits, rotate90) for a part printed flat (Z up) on the bed."""
    bb = part.bounding_box().size
    eps = 0.05  # bounding boxes come back a hair oversized
    ax, ay = p.bed_x - 2 * p.bed_margin + eps, p.bed_y - 2 * p.bed_margin + eps
    if bb.X <= ax and bb.Y <= ay:
        return True, False
    if bb.Y <= ax and bb.X <= ay:
        return True, True
    return False, False


def params_from_options(*, width=None, width_in=None, length=None, desk=None, desk_gap=None,
                        tray_height=None, overhang=None, bed=None, no_thread=False,
                        original=False) -> Params:
    """Build Params from CLI-style options (mm). Shared by the CLI and the web service."""
    p = ORIGINAL if original else Params()
    if width_in: p = replace(p, tray_width=width_in * INCH)
    if width: p = replace(p, tray_width=width)
    if length: p = replace(p, tray_length=length)
    if desk: p = replace(p, desk_gap=desk + DESK_CLEARANCE)
    if desk_gap: p = replace(p, desk_gap=desk_gap)
    if overhang is not None: p = replace(p, arm_overhang=overhang)
    if tray_height: p = replace(p, tray_height=tray_height)
    if no_thread: p = replace(p, screw_thread=False)
    if bed:
        bx, by = (float(v) for v in bed.lower().split("x"))
        p = replace(p, bed_x=bx, bed_y=by)
    return p


def part_tags(p: Params, original: bool = False) -> dict:
    """File-name tags for each part."""
    if original:
        return {"clamp": "original", "base": "original"}
    return {"clamp": f"w{p.tray_width:g}_desk{p.desk_gap - DESK_CLEARANCE:g}",
            "base": f"w{p.tray_width:g}_l{p.tray_length:g}"}


def generate(p: Params, out: Path, tags: dict, step: bool = False, assembly: bool = False,
             assembly_tolerance: float = 0.05) -> dict:
    """Build both parts, write STL (and optionally STEP / assembly) into `out`.

    Returns a JSON-friendly report:
      {"parts": [{"part", "file", "files", "size": [x, y, z], "volume_cm3", "fits_bed"}],
       "warnings": [...], "assembly": "<file>" | None}
    """
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    clamp = make_clamp(p)
    base = make_base(p)
    report: dict = {"parts": [], "warnings": [], "assembly": None}
    all_fit = True
    for name, part in (("clamp", clamp), ("base", base)):
        fits, rot = bed_fit(part, p)
        all_fit &= fits
        if rot:  # lay the long side along the bed's longer axis so it drops straight onto the bed
            part = Rot(Z=90) * part
        f = out / f"{name}_{tags[name]}.stl"
        export_stl(part, str(f), tolerance=0.01, angular_tolerance=0.1)
        files = [f.name]
        if step:
            export_step(part, str(f.with_suffix(".step")))
            files.append(f.with_suffix(".step").name)
        bb = part.bounding_box().size
        report["parts"].append({
            "part": name, "file": f.name, "files": files,
            "size": [bb.X, bb.Y, bb.Z], "volume_cm3": part.volume / 1000, "fits_bed": fits,
        })
    if not all_fit:
        report["warnings"].append(
            f"a part is larger than the bed minus {p.bed_margin:g} mm margin. "
            "Reduce --width / --length / --desk / --tray-height, or pass --bed.")

    if assembly:
        z2 = p.tray_length - p.clamp_thickness
        asm = clamp + Pos(0, 0, z2) * clamp + base_in_clamp_frame(base, p)
        f = out / f"assembly_{tags['base']}.stl"
        export_stl(asm, str(f), tolerance=assembly_tolerance, angular_tolerance=0.2)
        report["assembly"] = f.name
    return report


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--width", type=float, help="tray width in mm (default 152.4 = 6 in)")
    ap.add_argument("--width-in", type=float, help="tray width in inches")
    ap.add_argument("--length", type=float, help="tray length along the desk edge in mm (default 225)")
    ap.add_argument("--desk", type=float, help="desk thickness in mm (default 25.4); sets the desk opening")
    ap.add_argument("--desk-gap", type=float, help="set the desk opening directly in mm (advanced)")
    ap.add_argument("--tray-height", type=float, help="clear height above the tray in mm (default 124.2)")
    ap.add_argument("--overhang", type=float, help="base overhang past arm tip in mm (default 0)")
    ap.add_argument("--bed", help="usable printer bed as WxD in mm, e.g. 220x220 (default 190x230)")
    ap.add_argument("--no-thread", action="store_true", help="plain hole instead of screw thread")
    ap.add_argument("--original", action="store_true", help="reproduce the original parts exactly")
    ap.add_argument("--out", default="out", help="output directory (default out/)")
    ap.add_argument("--step", action="store_true", help="also export STEP files")
    ap.add_argument("--assembly", action="store_true", help="also export an assembled preview STL")
    a = ap.parse_args()

    p = params_from_options(width=a.width, width_in=a.width_in, length=a.length, desk=a.desk,
                            desk_gap=a.desk_gap, tray_height=a.tray_height, overhang=a.overhang,
                            bed=a.bed, no_thread=a.no_thread, original=a.original)
    if a.desk and a.desk_gap and a.desk_gap - a.desk > SCREW_REACH:
        print(f"WARNING: the screw only reaches {SCREW_REACH:g} mm into the desk opening; "
              f"a {a.desk:g} mm desk in a {a.desk_gap:g} mm opening won't clamp.")

    out = Path(a.out)
    print(f"tray {p.tray_width:.1f} x {p.tray_length:.1f} mm, desk opening {p.desk_gap:.1f} mm, "
          f"bed {p.bed_x:g}x{p.bed_y:g} -> {out}/")
    report = generate(p, out, part_tags(p, a.original), step=a.step, assembly=a.assembly)
    for part in report["parts"]:
        x, y, z = part["size"]
        print(f"  {part['file']}: {x:.1f} x {y:.1f} x {z:.1f} mm, {part['volume_cm3']:.1f} cm3, "
              f"{'fits bed' if part['fits_bed'] else 'DOES NOT FIT BED'}")
    for w in report["warnings"]:
        print(f"WARNING: {w}")


if __name__ == "__main__":
    main()
