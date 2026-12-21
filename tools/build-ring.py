#!/usr/bin/env python3
"""Build the Nordschleife data for web/ring/ from open map data.

Inputs (in the cache folder given as the first argument):
  raceways.json  OpenStreetMap highway=raceway ways around the Nuerburgring (Overpass, `out geom`)
  woods.json     OpenStreetMap landuse=forest / natural=wood ways and relations (Overpass, `out geom`)
  tiles/         AWS Terrain Tiles (terrarium PNG, zoom 13) covering the circuit, plus tiles/range.txt

Outputs:
  web/ring/track.json   centreline every 4 m (x, y, z in metres; north = -z), corner names, terrain grid info
  web/ring/terrain.bin  Int16 terrain heights (decimetres) then Uint8 forest mask, row by row

Map data (c) OpenStreetMap contributors, ODbL. Elevation: Mapzen / AWS Terrain Tiles (SRTM, EU-DEM and others).
Usage: python3 tools/build-ring.py <cache-dir>
"""
import json, math, os, struct, sys, zlib

CACHE = sys.argv[1]
OUT = os.path.join(os.path.dirname(__file__), '..', 'web', 'ring')
START_WAY = 'Hatzenbach'
STEP = 4.0            # output spacing along the centreline (m)
GRID = 20.0           # terrain / forest grid spacing (m)
MARGIN = 700.0        # terrain beyond the circuit's bounding box (m)

# ---------- circuit: chain the one-way corner sections into one lap ----------
d = json.load(open(os.path.join(CACHE, 'raceways.json')))
W = {e['id']: e for e in d['elements']}
key = lambda p: (round(p['lat'], 7), round(p['lon'], 7))
starts = {}
for e in d['elements']:
    starts.setdefault(key(e['geometry'][0]), []).append(e['id'])
    if e.get('tags', {}).get('oneway') != 'yes':
        starts.setdefault(key(e['geometry'][-1]), []).append(-e['id'])
geom = lambda i: W[abs(i)]['geometry'] if i > 0 else W[abs(i)]['geometry'][::-1]
name = lambda i: W[abs(i)].get('tags', {}).get('name', '')
start = next(e['id'] for e in d['elements'] if e.get('tags', {}).get('name') == START_WAY)
seq, used = [start], {start}
while True:
    nxt = [i for i in starts.get(key(geom(seq[-1])[-1]), []) if abs(i) not in used]
    pick = [i for i in nxt if not any(s in name(i) for s in ('Boxengasse', 'Sprint', 'Rallycross', 'GP'))]
    if not (pick or nxt):
        sys.exit('the circuit does not close')
    seq.append((pick or nxt)[0]); used.add(abs(seq[-1]))
    if key(geom(seq[-1])[-1]) == key(geom(start)[0]):
        break

lat0 = sum(p['lat'] for i in seq for p in geom(i)) / sum(len(geom(i)) for i in seq)
lon0 = sum(p['lon'] for i in seq for p in geom(i)) / sum(len(geom(i)) for i in seq)
KX, KZ = 111320 * math.cos(math.radians(lat0)), 110574
to_xz = lambda lat, lon: ((lon - lon0) * KX, -(lat - lat0) * KZ)
to_ll = lambda x, z: (lat0 - z / KZ, lon0 + x / KX)

pts, marks = [], []   # marks: (index in pts where a named section starts, name)
for i in seq:
    g = geom(i)
    if name(i) and (not marks or marks[-1][1] != name(i)):
        marks.append((len(pts), name(i)))
    for p in (g if not pts else g[1:]):
        pts.append(to_xz(p['lat'], p['lon']))
if pts[0] == pts[-1]:
    pts.pop()

def resample(poly, step):
    """Closed polyline -> points every `step` metres, plus the arc length of each input vertex."""
    n = len(poly); seg = [math.dist(poly[k], poly[(k + 1) % n]) for k in range(n)]
    total = sum(seg); m = int(total // step); out = []; k = 0; acc = 0.0
    vert_s = [sum(seg[:k]) for k in range(n)]
    for j in range(m):
        s = j * total / m
        while acc + seg[k] < s:
            acc += seg[k]; k += 1
        t = (s - acc) / seg[k] if seg[k] else 0
        a, b = poly[k], poly[(k + 1) % n]
        out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return out, total, vert_s

def smooth(vals, sigma):
    """Gaussian smoothing of a closed (wrapping) list of tuples/floats."""
    r = int(sigma * 3); w = [math.exp(-0.5 * (k / sigma) ** 2) for k in range(-r, r + 1)]; ws = sum(w); n = len(vals)
    if isinstance(vals[0], tuple):
        return [tuple(sum(w[k + r] * vals[(j + k) % n][c] for k in range(-r, r + 1)) / ws for c in range(len(vals[0]))) for j in range(n)]
    return [sum(w[k + r] * vals[(j + k) % n] for k in range(-r, r + 1)) / ws for j in range(n)]

fine, total, vert_s = resample(pts, 1.0)
fine = smooth(fine, 4.0)                    # round off the corners of the mapped polyline (about 4 m)
line, total2, _ = resample(fine, STEP)
sections = [[round(vert_s[k] * total2 / total, 1), nm] for k, nm in marks]

# ---------- elevation: AWS terrain tiles (terrarium encoding) ----------
def read_png_rgb(path):
    data = open(path, 'rb').read(); pos = 8; idat = b''; w = h = 0
    while pos < len(data):
        ln, typ = struct.unpack('>I4s', data[pos:pos + 8]); body = data[pos + 8:pos + 8 + ln]; pos += 12 + ln
        if typ == b'IHDR':
            w, h, depth, ctype = struct.unpack('>IIBB', body[:10])
            assert depth == 8 and ctype == 2, 'expected 8-bit RGB'
        elif typ == b'IDAT':
            idat += body
    raw = zlib.decompress(idat); bpp = 3; stride = w * bpp; rows = []; prev = bytearray(stride); p = 0
    for _ in range(h):
        f = raw[p]; line_ = bytearray(raw[p + 1:p + 1 + stride]); p += 1 + stride
        for x in range(stride):
            a = line_[x - bpp] if x >= bpp else 0; b = prev[x]; c = prev[x - bpp] if x >= bpp else 0
            if f == 1: line_[x] = (line_[x] + a) & 255
            elif f == 2: line_[x] = (line_[x] + b) & 255
            elif f == 3: line_[x] = (line_[x] + (a + b) // 2) & 255
            elif f == 4:
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                line_[x] = (line_[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        rows.append(line_); prev = line_
    return w, h, rows

z, tx0, tx1, ty0, ty1 = map(int, open(os.path.join(CACHE, 'tiles', 'range.txt')).read().split())
TW = 256; MW, MH = (tx1 - tx0 + 1) * TW, (ty1 - ty0 + 1) * TW
dem = [[0.0] * MW for _ in range(MH)]
for tx in range(tx0, tx1 + 1):
    for ty in range(ty0, ty1 + 1):
        w, h, rows = read_png_rgb(os.path.join(CACHE, 'tiles', f'{z}_{tx}_{ty}.png'))
        for yy in range(h):
            r = rows[yy]; out = dem[(ty - ty0) * TW + yy]
            for xx in range(w):
                out[(tx - tx0) * TW + xx] = r[xx * 3] * 256 + r[xx * 3 + 1] + r[xx * 3 + 2] / 256 - 32768

def dem_at(lat, lon):
    n = 2 ** z
    fx = ((lon + 180) / 360 * n - tx0) * TW - 0.5
    fy = ((1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n - ty0) * TW - 0.5
    x = max(0, min(MW - 2, int(fx))); y = max(0, min(MH - 2, int(fy))); u = fx - x; v = fy - y
    return (dem[y][x] * (1 - u) * (1 - v) + dem[y][x + 1] * u * (1 - v) + dem[y + 1][x] * (1 - u) * v + dem[y + 1][x + 1] * u * v)

road_h = smooth([dem_at(*to_ll(x, zz)) for x, zz in line], 10.0)   # about 40 m along the road: no tree-canopy bumps
base = math.floor(min(road_h)) - 40                                   # heights are stored relative to this

# ---------- terrain grid: real terrain, with the road bed cut in ----------
xs = [p[0] for p in line]; zs = [p[1] for p in line]
gx0, gz0 = min(xs) - MARGIN, min(zs) - MARGIN
nx, nz = int((max(xs) + MARGIN - gx0) / GRID) + 1, int((max(zs) + MARGIN - gz0) / GRID) + 1
BUCKET = 50.0; buckets = {}
for k, (x, zz) in enumerate(line):
    buckets.setdefault((int(x // BUCKET), int(zz // BUCKET)), []).append(k)
def nearest(x, zz, reach=3):
    bx, bz = int(x // BUCKET), int(zz // BUCKET); best = (1e18, -1)
    for i in range(bx - reach, bx + reach + 1):
        for j in range(bz - reach, bz + reach + 1):
            for k in buckets.get((i, j), ()):
                dd = (line[k][0] - x) ** 2 + (line[k][1] - zz) ** 2
                if dd < best[0]: best = (dd, k)
    return math.sqrt(best[0]), best[1]
sst = lambda a, b, t: (lambda u: u * u * (3 - 2 * u))(min(1, max(0, (t - a) / (b - a))))
heights = []
for j in range(nz):
    for i in range(nx):
        x, zz = gx0 + i * GRID, gz0 + j * GRID
        h = dem_at(*to_ll(x, zz)); dist, k = nearest(x, zz)
        if k >= 0:
            h = road_h[k] - 0.35 + (h - road_h[k] + 0.35) * sst(16, 70, dist)   # flat road bed, easing back into the hills
        heights.append(h - base)

# ---------- forest mask from OpenStreetMap woodland ----------
wd = json.load(open(os.path.join(CACHE, 'woods.json')))
rings = []
def join_ways(ways):
    ways = [list(w) for w in ways if len(w) > 1]; out = []
    while ways:
        cur = ways.pop(0)
        changed = True
        while cur[0] != cur[-1] and changed:
            changed = False
            for w in ways:
                if w[0] == cur[-1]: cur += w[1:]; ways.remove(w); changed = True; break
                if w[-1] == cur[-1]: cur += w[::-1][1:]; ways.remove(w); changed = True; break
        if cur[0] == cur[-1]: out.append(cur)
    return out
for e in wd['elements']:
    if e['type'] == 'way' and e.get('geometry'):
        rings.append([key(p) for p in e['geometry']])
    elif e['type'] == 'relation':
        rings += join_ways([[key(p) for p in m['geometry']] for m in e.get('members', []) if m.get('geometry')])
forest = bytearray(nx * nz)
for ring in rings:
    poly = [to_xz(lat, lon) for lat, lon in ring]
    pz = [p[1] for p in poly]; j0 = max(0, int((min(pz) - gz0) / GRID)); j1 = min(nz - 1, int((max(pz) - gz0) / GRID) + 1)
    for j in range(j0, j1 + 1):
        zz = gz0 + j * GRID; cross = []
        for k in range(len(poly) - 1):
            (ax, az), (bx, bz) = poly[k], poly[k + 1]
            if (az <= zz < bz) or (bz <= zz < az):
                cross.append(ax + (zz - az) / (bz - az) * (bx - ax))
        cross.sort()
        for a, b in zip(cross[0::2], cross[1::2]):
            for i in range(max(0, int((a - gx0) / GRID) + 1), min(nx - 1, int((b - gx0) / GRID)) + 1):
                forest[j * nx + i] ^= 1        # even-odd: holes (clearings) cancel out
os.makedirs(OUT, exist_ok=True)
with open(os.path.join(OUT, 'terrain.bin'), 'wb') as f:
    f.write(struct.pack(f'<{nx * nz}h', *[max(-32768, min(32767, round(h * 10))) for h in heights]))
    f.write(bytes(forest))
json.dump({
    'name': 'Nordschleife', 'length': round(total2, 1), 'step': STEP,
    'pts': [[round(x, 2), round(h - base, 2), round(zz, 2)] for (x, zz), h in zip(line, road_h)],
    'sections': sections,
    'terrain': {'x0': round(gx0, 2), 'z0': round(gz0, 2), 'step': GRID, 'nx': nx, 'nz': nz, 'base': base},
    'attribution': 'Map data (c) OpenStreetMap contributors (ODbL). Elevation: Mapzen / AWS Terrain Tiles (SRTM, EU-DEM and others).',
}, open(os.path.join(OUT, 'track.json'), 'w'), separators=(',', ':'))
print(f'lap {total2:.0f} m, {len(line)} points, heights {min(road_h):.0f}-{max(road_h):.0f} m, terrain {nx}x{nz}, '
      f'forest {100 * sum(forest) / len(forest):.0f}% of grid, {len(sections)} named sections')
