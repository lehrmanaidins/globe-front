"""Build the globe maps: cube-sphere atlases of the real Earth.

Each map is a 4N x 3N cross-shaped cube net (see
packages/engine-lib/src/game/CubeTopology.ts), drawn as the image.png that
`npm run gen-maps` reads:

  * water          blue == 106
  * land           grey, blue = 140 + 2 * magnitude (magnitude 0..30)
  * void cells     black (impassable, never reached)

A face is projected onto the sphere equiangularly (src/client/globe/
CubeGlobe.ts uses the same mapping to draw it): tile i of a face of size N has
its centre at u = (2i + 1 - N) / N and points along c + tan(u pi/4) r +
tan(v pi/4) d, for the face's centre axis c, atlas-right axis r and atlas-down
axis d. +Z is the north pole and +X is longitude 0.

Sources, all public domain:
  * land and lakes: Natural Earth 1:10m land and lakes
  * elevation:      NOAA ETOPO1 (ice surface), 2 arc-minute
  * countries:      Natural Earth 1:50m admin 0 countries (names, label
                    points)

Usage:
  python build_globe.py --ne <dir with ne_10m_land/lakes shapefiles>
      --etopo <dir with ETOPO1 band_*.nc files> --countries <shapefile base>
      --out map-generator/assets/maps

Requires numpy, scipy, pillow and pyshp.
"""

import argparse
import glob
import json
import math
import os

import numpy as np
import shapefile
from PIL import Image, ImageDraw
from scipy import ndimage
from scipy.io import netcdf_file

# The six faces: atlas cell (cx, cy), centre axis c, atlas +x axis r,
# atlas +y axis d. Must match CUBE_FACES in CubeTopology.ts.
X = np.array([1, 0, 0])
Y = np.array([0, 1, 0])
Z = np.array([0, 0, 1])
FACES = [
    (1, 0, Z, Y, X),
    (0, 1, -Y, X, -Z),
    (1, 1, X, Y, -Z),
    (2, 1, Y, -X, -Z),
    (3, 1, -X, -Y, -Z),
    (1, 2, -Z, Y, -X),
]

# The maps to build: id, folder, face size, supersampling, nation count.
MAPS = [
    dict(
        id="WorldSmall",
        folder="worldsmall",
        name="World (Small)",
        key="map.worldsmall",
        face=512,
        ss=4,
        nations=48,
        featured=None,
    ),
    dict(
        id="World",
        folder="world",
        name="World",
        key="map.world",
        face=1024,
        ss=2,
        nations=96,
        featured=1,
    ),
    dict(
        id="WorldLarge",
        folder="worldlarge",
        name="World (Large)",
        key="map.worldlarge",
        face=1536,
        ss=2,
        nations=150,
        featured=None,
    ),
]

WATER_BLUE = 106
# Elevation (metres) at which land reaches the top magnitude, 30. The square
# root spreads the low ground: ~450 m is the plains/highland line
# (magnitude 10), ~1800 m the highland/mountain line (20).
TOP_ELEVATION = 4000.0
# Land bodies smaller than this many tiles at the small scale get no nation.
MIN_SPAWN_BODY = 40

LAND_RES = 0.025  # degrees per land-mask pixel


def rasterize_land(ne_dir):
    """Natural Earth land minus lakes at 0.025 degrees, row 0 at 90N."""
    w, h = int(360 / LAND_RES), int(180 / LAND_RES)
    img = Image.new("1", (w, h), 0)
    d = ImageDraw.Draw(img)

    def draw(path, fill):
        sf = shapefile.Reader(path)
        for shp in sf.shapes():
            parts = list(shp.parts) + [len(shp.points)]
            for i in range(len(parts) - 1):
                pts = shp.points[parts[i] : parts[i + 1]]
                if len(pts) < 3:
                    continue
                xy = [((lon + 180) / LAND_RES, (90 - lat) / LAND_RES) for lon, lat in pts]
                d.polygon(xy, fill=fill)

    draw(os.path.join(ne_dir, "ne_10m_land"), 1)
    draw(os.path.join(ne_dir, "ne_10m_lakes"), 0)
    return np.array(img, dtype=bool)


def load_etopo(etopo_dir):
    """ETOPO1 bands stitched into one grid, row 0 at 90N; returns (grid, step)."""
    bands = []
    for f in glob.glob(os.path.join(etopo_dir, "band_*.nc")):
        n = netcdf_file(f, mmap=False)
        lat = n.variables["latitude"].data.copy()
        alt = n.variables["altitude"].data.astype(np.int16)
        n.close()
        bands.append((lat[0], lat, alt))
    bands.sort(key=lambda b: b[0])
    lat = np.concatenate([b[1] for b in bands])
    alt = np.concatenate([b[2] for b in bands])
    step = lat[1] - lat[0]
    assert np.allclose(np.diff(lat), step, atol=1e-6), "ETOPO bands must tile"
    assert abs(lat[0] + 90) < 1e-6 and abs(lat[-1] - 90) < 1e-6
    return alt[::-1], step  # north first


def face_dirs(face, n, ss, j0, j1):
    """Unit directions of the sub-samples of face rows j0..j1, shape
    ((j1 - j0) * ss, n * ss, 3)."""
    _, _, c, r, d = face
    m = n * ss
    u = (2 * np.arange(m) + 1 - m) / m  # sub-sample centres in [-1, 1]
    t = np.tan(u * math.pi / 4)
    a = t[None, :, None]  # along r, by column
    b = t[j0 * ss : j1 * ss, None, None]  # along d, by row
    v = c[None, None, :] + a * r[None, None, :] + b * d[None, None, :]
    return v / np.linalg.norm(v, axis=2, keepdims=True)


def latlon(v):
    lat = np.degrees(np.arcsin(np.clip(v[..., 2], -1, 1)))
    lon = np.degrees(np.arctan2(v[..., 1], v[..., 0]))
    return lat, lon


def dir_of_latlon(lat, lon):
    p, l = math.radians(lat), math.radians(lon)
    return np.array([math.cos(p) * math.cos(l), math.cos(p) * math.sin(l), math.sin(p)])


def tile_of_latlon(lat, lon, n):
    """Atlas tile (x, y) of a latitude/longitude on a cube of face size n."""
    v = dir_of_latlon(lat, lon)
    best = max(range(6), key=lambda i: float(v @ FACES[i][2]))
    cx, cy, c, r, d = FACES[best]
    k = float(v @ c)
    a, b = float(v @ r) / k, float(v @ d) / k
    u = math.atan(a) * 4 / math.pi
    w = math.atan(b) * 4 / math.pi
    i = min(n - 1, max(0, int((u + 1) / 2 * n)))
    j = min(n - 1, max(0, int((w + 1) / 2 * n)))
    return cx * n + i, cy * n + j


def build_atlas(spec, land, etopo, etopo_step):
    n, ss = spec["face"], spec["ss"]
    lh, lw = land.shape
    eh, ew = etopo.shape
    magnitude = np.full((3 * n, 4 * n), -2, dtype=np.int16)  # -2 void, -1 water
    for face in FACES:
        cx, cy = face[0], face[1]
        out = np.empty((n, n), dtype=np.int16)
        # A band of rows at a time keeps memory flat at the large scale.
        rows = max(1, (1 << 22) // (n * ss * ss))
        for j0 in range(0, n, rows):
            j1 = min(n, j0 + rows)
            v = face_dirs(face, n, ss, j0, j1)
            lat, lon = latlon(v)
            li = np.clip(((90 - lat) / LAND_RES).astype(np.int64), 0, lh - 1)
            lj = np.clip(((lon + 180) / LAND_RES).astype(np.int64), 0, lw - 1)
            is_land = land[li, lj]
            ei = np.clip(np.rint((90 - lat) / etopo_step).astype(np.int64), 0, eh - 1)
            ej = np.clip(np.rint((lon + 180) / etopo_step).astype(np.int64), 0, ew - 1)
            elev = np.maximum(etopo[ei, ej].astype(np.float64), 0) * is_land
            k = j1 - j0
            land_frac = is_land.reshape(k, ss, n, ss).mean(axis=(1, 3))
            land_cnt = is_land.reshape(k, ss, n, ss).sum(axis=(1, 3))
            elev_mean = elev.reshape(k, ss, n, ss).sum(axis=(1, 3)) / np.maximum(land_cnt, 1)
            mag = np.rint(30 * np.sqrt(np.clip(elev_mean / TOP_ELEVATION, 0, 1))).astype(np.int16)
            out[j0:j1] = np.where(land_frac >= 0.5, mag, -1)
        magnitude[cy * n : (cy + 1) * n, cx * n : (cx + 1) * n] = out
    return magnitude


def atlas_image(magnitude):
    h, w = magnitude.shape
    rgb = np.zeros((h, w, 3), dtype=np.uint8)
    water = magnitude == -1
    land = magnitude >= 0
    rgb[water] = (30, 60, WATER_BLUE)
    grey = (140 + 2 * magnitude[land]).astype(np.uint8)
    rgb[land] = np.stack([grey, grey, grey], axis=1)
    return Image.fromarray(rgb, "RGB")


def load_countries(path):
    sf = shapefile.Reader(path)
    names = [f[0] for f in sf.fields[1:]]
    out = []
    for rec in sf.records():
        r = dict(zip(names, rec))
        if r["TYPE"] in ("Dependency", "Lease", "Indeterminate"):
            continue
        out.append(r)
    out.sort(key=lambda r: (r["MIN_LABEL"], -r["POP_EST"]))
    return out


def snap_to_land(x, y, spawnable, n, radius):
    """Nearest spawnable tile to (x, y) on the same face within radius."""
    fx, fy = (x // n) * n, (y // n) * n
    face = spawnable[fy : fy + n, fx : fx + n]
    lx, ly = x - fx, y - fy
    y0, y1 = max(0, ly - radius), min(n, ly + radius + 1)
    x0, x1 = max(0, lx - radius), min(n, lx + radius + 1)
    win = face[y0:y1, x0:x1]
    ys, xs = np.nonzero(win)
    if len(xs) == 0:
        return None
    d = (xs + x0 - lx) ** 2 + (ys + y0 - ly) ** 2
    i = int(np.argmin(d))
    return int(fx + xs[i] + x0), int(fy + ys[i] + y0)


def pick_nations(spec, magnitude, countries, flags):
    n = spec["face"]
    land = magnitude >= 0
    # Land bodies too small to hold a nation, per face (good enough here: a
    # body cut by a face edge is still large on at least one side).
    scale = (n / 512) ** 2
    spawnable = np.zeros_like(land)
    for face in FACES:
        cx, cy = face[0], face[1]
        sub = land[cy * n : (cy + 1) * n, cx * n : (cx + 1) * n]
        lab, cnt = ndimage.label(sub)
        sizes = np.bincount(lab.ravel())
        ok = sizes >= MIN_SPAWN_BODY * scale
        ok[0] = False
        spawnable[cy * n : (cy + 1) * n, cx * n : (cx + 1) * n] = ok[lab]
    nations = []
    taken = []
    min_sep = n / 40
    for r in countries:
        if len(nations) >= spec["nations"]:
            break
        x, y = tile_of_latlon(r["LABEL_Y"], r["LABEL_X"], n)
        p = snap_to_land(x, y, spawnable, n, int(n / 32))
        if p is None:
            continue
        if any((p[0] - a) ** 2 + (p[1] - b) ** 2 < min_sep**2 for a, b in taken):
            continue
        code = (r["ISO_A2_EH"] or r["ISO_A2"] or "").lower()
        flag = code if code in flags else ""
        nations.append({"coordinates": [p[0], p[1]], "name": r["NAME"], "flag": flag})
        taken.append(p)
    nations.sort(key=lambda e: e["name"])
    return nations


def write_info(spec, out_dir, nations):
    info = {
        "$schema": "../../../info.schema.json",
        "id": spec["id"],
        "name": spec["name"],
        "translation_key": spec["key"],
        "categories": ["featured", "world"] if spec["featured"] else ["world"],
        "author": "Globe Front",
        "description": (
            "The whole Earth on a cube-sphere globe, built from Natural Earth "
            "coastlines and NOAA ETOPO1 elevation."
        ),
        "cube_face": spec["face"],
        "nations": nations,
    }
    if spec["featured"]:
        info["featured_rank"] = spec["featured"]
    with open(os.path.join(out_dir, "info.json"), "w") as f:
        json.dump(info, f, indent=2, ensure_ascii=False)
        f.write("\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ne", required=True)
    ap.add_argument("--etopo", required=True)
    ap.add_argument("--countries", required=True)
    ap.add_argument("--flags", default="resources/flags")
    ap.add_argument("--out", default="map-generator/assets/maps")
    ap.add_argument("--only", default="")
    args = ap.parse_args()

    land = rasterize_land(args.ne)
    etopo, step = load_etopo(args.etopo)
    countries = load_countries(args.countries)
    flags = {f[:-4] for f in os.listdir(args.flags) if f.endswith(".svg")}

    for spec in MAPS:
        if args.only and spec["folder"] != args.only:
            continue
        out_dir = os.path.join(args.out, spec["folder"])
        os.makedirs(out_dir, exist_ok=True)
        magnitude = build_atlas(spec, land, etopo, step)
        atlas_image(magnitude).save(os.path.join(out_dir, "image.png"), optimize=True)
        nations = pick_nations(spec, magnitude, countries, flags)
        write_info(spec, out_dir, nations)
        real = (magnitude >= -1).sum()
        print(
            f"{spec['folder']}: {magnitude.shape[1]}x{magnitude.shape[0]}, "
            f"land {(magnitude >= 0).sum() / real:.1%}, {len(nations)} nations"
        )


if __name__ == "__main__":
    main()
