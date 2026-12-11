"""Build the flight-configuration CE-4 model. Requires Python 3 and NumPy.
python3 scripts/build-change4.py   # NumPy
blender -b -P scripts/build-change4.py -- --preview /tmp/change4-previews

Authoring coordinates are metres, Z up. The glTF writer converts them
to the simulation's Y-up frame. Only the equipment and gear need separate poses.
"""
import argparse
import json
import math
import struct
import sys
import zlib
from pathlib import Path

import numpy as np


class V(np.ndarray):
    """A metre-space vector used in the equipment drawings below."""
    def __new__(cls, values):
        return np.asarray(values, dtype=float).view(cls)

    x = property(lambda self: self[0])
    y = property(lambda self: self[1])
    z = property(lambda self: self[2], lambda self, value: self.__setitem__(2, value))
    length = property(lambda self: float(np.linalg.norm(self)))

    def normalized(self):
        return self / self.length

    def cross(self, other):
        return V(np.cross(self, other))

    def orthogonal(self):
        basis = np.eye(3)[np.argmin(np.abs(self))]
        return self.cross(basis)

    def rotation_difference(self, target):
        # All exact opposite-axis cases are handled by the caller.
        xyz = self.cross(target)
        q = np.array([*xyz, 1 + self.dot(target)])
        return q / np.linalg.norm(q)


def yup(v):
    return [float(v[0]), float(v[2]), -float(v[1])]


Z = V((0, 0, 1))
TAU = 2 * math.pi
ASSET = Path(__file__).resolve().parents[1] / "public/models/change4-lander.glb"
SILVER = (0.69, 0.72, 0.74)
WHITE = (0.87, 0.85, 0.75)
DARK = (0.055, 0.061, 0.066)
GOLD = (0.86, 0.64, 0.28)
COPPER = (0.66, 0.36, 0.14)
GLASS = (0.045, 0.085, 0.11)


def png(rgb):
    """Encode RGB8 losslessly without an external image or graphics dependency."""
    pixels = np.rint(rgb.clip(0, 1) * 255).astype('u1')

    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data))
    scanlines = b''.join(b'\0' + row.tobytes() for row in pixels)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', pixels.shape[1],
            pixels.shape[0], 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(scanlines, 9)) + chunk(b'IEND', b''))


def blanket_normal():
    """Periodic buckled creases at three scales. All edges tile without a UV seam."""
    size = 256
    yy, xx = np.mgrid[:size, :size] / size
    rng = np.random.default_rng(40103)
    u = xx + 0.019 * np.sin(TAU * (2 * yy + xx))
    v = yy + 0.014 * np.sin(TAU * (xx - yy))
    height = np.zeros_like(xx)
    for cells, amplitude in ((5, 1), (12, 0.34), (25, 0.09)):
        seeds = rng.uniform(0.12, 0.88, (cells, cells, 2))
        a, b = u * cells, (v + u) * cells
        ix, iy = np.floor(a).astype(int), np.floor(b).astype(int)
        distances = []
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                jitter = seeds[(iy + dy) % cells, (ix + dx) % cells]
                distances.append((ix + dx + jitter[:, :, 0] - a) ** 2 +
                                 (iy + dy + jitter[:, :, 1] - b) ** 2)
        nearest = np.partition(distances, 1, axis=0)
        gap = np.sqrt(nearest[1]) - np.sqrt(nearest[0])
        height += amplitude * (0.47 * np.exp(-gap * 17) + 0.27 * gap - 0.42 * np.sqrt(nearest[0]))
    dx = np.roll(height, -1, 1) - np.roll(height, 1, 1)
    dy = np.roll(height, -1, 0) - np.roll(height, 1, 0)
    normals = np.stack((-5.2 * dx, -5.2 * dy, np.ones_like(dx)), axis=2)
    normals /= np.linalg.norm(normals, axis=2)[:, :, None]
    return png(normals * 0.5 + 0.5)


def photovoltaic_texture():
    y, x = np.mgrid[:512, :512]
    u, v = (x + 0.5) / 512, (y + 0.5) / 512
    col, row = (u * 12).astype(int), (v * 8).astype(int)
    cx, cy = (u * 12) % 1, (v * 8) % 1
    tint = np.random.default_rng(410).uniform(-0.013, 0.026, (8, 12))[row, col]
    color = np.array([0.075, 0.105, 0.162]) + tint[:, :, None]
    cut = np.minimum(cx, 1 - cx) + np.minimum(cy, 1 - cy) < 0.064
    color[cut] = [0.34, 0.31, 0.23]
    color[(cx < 0.024) | (cy < 0.024)] = [0.30, 0.33, 0.37]
    color[(cx > 0.46) & (cx < 0.48)] = [0.37, 0.37, 0.34]
    fingers = (y % 7 == 0) & ~cut
    color[fingers] += 0.042
    return png(color)


class Glb:
    """One self-contained glTF 2.0 binary, including both generated textures."""

    def __init__(self):
        self.binary = bytearray()
        self.doc = {
            'asset': {'version': '2.0', 'generator': 'TouchdownLab CE-4 model builder'},
            'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [], 'meshes': [], 'accessors': [],
            'buffers': [], 'bufferViews': [], 'images': [], 'textures': [{'source': 0}, {'source': 1}],
            'materials': [],
        }
        for name, metallic, roughness in [('Hardware and coatings', .43, .42),
                                          ('Embossed aluminized Kapton', .61, .34), ('Photovoltaic cover glass', .22, .32)]:
            self.doc['materials'].append({'name': name, 'pbrMetallicRoughness': {
                'metallicFactor': metallic, 'roughnessFactor': roughness}})
        self.doc['materials'][1]['normalTexture'] = {'index': 0, 'scale': .86}
        self.doc['materials'][2]['pbrMetallicRoughness']['baseColorTexture'] = {'index': 1}
        for name, texture in [('Blanket creases', blanket_normal()), ('Photovoltaic cells', photovoltaic_texture())]:
            self.doc['images'].append({'name': name, 'mimeType': 'image/png',
                                      'bufferView': self.view(texture)})

    def view(self, data):
        self.binary.extend(bytes(-len(self.binary) % 4))
        views = self.doc['bufferViews']
        views.append({'buffer': 0, 'byteLength': len(data), 'byteOffset': len(self.binary)})
        self.binary.extend(data)
        return len(views)-1

    def accessor(self, data, kind, component, dtype, normalized=False, bounds=False):
        array = np.asarray(data, dtype=dtype)
        item = {'bufferView': self.view(array.tobytes()), 'count': len(array), 'type': kind,
                'componentType': component}
        if normalized:
            item['normalized'] = True
        if bounds:
            item.update(min=array.min(axis=0).tolist(), max=array.max(axis=0).tolist())
        self.doc['accessors'].append(item)
        return len(self.doc['accessors'])-1

    def save(self):
        self.binary.extend(bytes(-len(self.binary) % 4))
        self.doc['buffers'] = [{'byteLength': len(self.binary)}]
        header = json.dumps(self.doc, separators=(',', ':')).encode()
        header += b' '*(-len(header) % 4)
        ASSET.parent.mkdir(exist_ok=True, parents=True)
        ASSET.write_bytes(struct.pack('<4sIII4s', b'glTF', 2, 28+len(header)+len(self.binary), len(header), b'JSON')
                          + header+struct.pack('<I4s', len(self.binary), b'BIN\0')+self.binary)


class Mesh:
    """Accumulate disconnected hardware in a single mesh per motion node."""

    def __init__(self):
        self.vertices, self.faces, self.finishes = [], [], []

    def part(self, verts, faces, color, mat=0, uv=None, smooth=False):
        offset = len(self.vertices)
        self.vertices.extend(verts)
        for i, face in enumerate(faces):
            self.faces.append(tuple(offset + j for j in face))
            self.finishes.append((color, mat, None if uv is None else uv[i], smooth))

    def box(self, center, size, color=WHITE, basis=None):
        x, y, z = (s / 2 for s in size)
        coords = [(-x, -y, -z), (x, -y, -z), (x, y, -z), (-x, y, -z),
                  (-x, -y, z), (x, -y, z), (x, y, z), (-x, y, z)]
        orient = basis if basis is not None else np.eye(3)
        self.part([V(center) + orient @ V(p) for p in coords],
                  [(3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)], color)

    def turned(self, origin, axis, profile, color, segments=16, mat=0, smooth=True):
        axis = V(axis).normalized()
        e = axis.orthogonal().normalized()
        f = axis.cross(e)
        verts, rings = [], []
        for h, r in profile:
            center = V(origin) + h * axis
            start = len(verts)
            if r < 0.00001:
                verts.append(center)
                rings.append([start] * segments)
            else:
                verts.extend(center + r * (math.cos(TAU*j/segments)*e + math.sin(TAU*j/segments)*f)
                             for j in range(segments))
                rings.append(list(range(start, start+segments)))
        faces, uv = [], []
        for k in range(len(rings)-1):
            for j in range(segments):
                j1 = (j + 1) % segments
                corners = [(rings[k][j], j, k), (rings[k][j1], j+1, k),
                           (rings[k+1][j1], j+1, k+1), (rings[k+1][j], j, k+1)]
                unique = list({p[0]: p for p in corners}.values())
                faces.append(tuple(p[0] for p in unique))
                uv.append([(a/segments, profile[b][0]*1.75) for _, a, b in unique])
        self.part(verts, faces, color, mat, uv, smooth)

    def rod(self, a, b, r, color=SILVER, end_r=None, sides=8):
        direction = V(b) - V(a)
        end_r = r if end_r is None else end_r
        self.turned(a, direction, [(0, 0), (0, r), (direction.length, end_r), (direction.length, 0)],
                    color, sides)

    def panel(self, a, b, c, d, color, mat=0, u=1, v=1):
        self.part([V(p) for p in (a, b, c, d)], [(0, 1, 2, 3)], color, mat,
                  [[(0, 0), (u, 0), (u, v), (0, v)]])

    def build(self, name, parent, at=(0, 0, 0), rotation=None):
        obj = marker(name, parent, at, rotation)
        primitives = []
        points = np.asarray(self.vertices)
        # Area-weighted shading normals for turned parts. Box and blanket faces stay faceted.
        sums = np.zeros_like(points)
        normals = []
        for indices, (_, _, _, smooth) in zip(self.faces, self.finishes):
            poly = points[list(indices)]
            n = np.cross(poly[1]-poly[0], poly[2]-poly[0])
            if len(indices) == 10:
                n = np.sum(np.cross(poly, np.roll(poly, -1, axis=0)), axis=0)
            normals.append(n/max(1e-10, np.linalg.norm(n)))
            if smooth:
                sums[list(indices)] += n
        smooth_normals = sums/np.maximum(np.linalg.norm(sums, axis=1)[:, None], 1e-10)
        for material in sorted({f[1] for f in self.finishes}):
            verts, norms, cols, uvs, triangles = [], [], [], [], []
            lookup = {}
            for indices, (color, mat, uv, smooth), flat in zip(self.faces, self.finishes, normals):
                if mat != material:
                    continue
                rgb = np.array(color)
                rgb = np.where(rgb <= .04045, rgb/12.92, ((rgb+.055)/1.055)**2.4)
                corners = []
                for j, i in enumerate(indices):
                    n = smooth_normals[i] if smooth else flat
                    tex = tuple(uv[j]) if uv is not None and mat in (1, 2) else (0, 0)
                    key = (i, tuple(n), tex, color)
                    if key not in lookup:
                        lookup[key] = len(verts)
                        verts.append(yup(points[i]))
                        norms.append(yup(n))
                        uvs.append(tex)
                        cols.append(np.rint(rgb*255))
                    corners.append(lookup[key])
                # Stars use center triangles to preserve their concave outlines.
                if len(corners) == 10:
                    center = len(verts)
                    verts.append(np.mean([verts[k] for k in corners], axis=0))
                    norms.append(norms[corners[0]])
                    cols.append(cols[corners[0]])
                    uvs.append((.5, .5))
                    triangles.extend((center, k, corners[(j+1) % 10]) for j, k in enumerate(corners))
                else:
                    triangles.extend((corners[0], corners[j], corners[j+1]) for j in range(1, len(corners)-1))
            attrs = {'POSITION': asset.accessor(verts, 'VEC3', 5126, '<f4', bounds=True),
                     'NORMAL': asset.accessor(norms, 'VEC3', 5126, '<f4')}
            if material != 2:
                rgba = np.c_[cols, np.full(len(cols), 255)]
                attrs['COLOR_0'] = asset.accessor(rgba, 'VEC4', 5121, 'u1', normalized=True)
            if material in (1, 2):
                attrs['TEXCOORD_0'] = asset.accessor(uvs, 'VEC2', 5126, '<f4')
            idx = asset.accessor(np.ravel(triangles), 'SCALAR', 5123, '<u2')
            primitives.append({'attributes': attrs, 'indices': idx, 'material': material})
        obj['mesh'] = len(asset.doc['meshes'])
        asset.doc['meshes'].append({'name': name, 'primitives': primitives})
        return obj


def marker(name, parent=None, loc=(0, 0, 0), rot=None):
    obj = {'name': name, 'translation': yup(loc)}
    if rot is not None:
        obj['rotation'] = [*yup(rot[:3]), float(rot[3])]
    if parent is not None:
        parent.setdefault('children', []).append(len(asset.doc['nodes']))
    asset.doc['nodes'].append(obj)
    return obj


def body():
    # Upper and lower insulation blankets on the clipped octagonal bus.
    # Recess the two side faces locally to clear the inboard twin bells.
    flank = [(1.10, -.82), (1.10, -.18), (1.012, -.075),
             (1.012, .075), (1.10, .18), (1.10, .82)]
    ring = [V(p) for p in [(.82, -1.10), *flank, (.82, 1.10), (-.82, 1.10),
                           *((-x, -y) for x, y in flank), (-.82, -1.10)]]
    rng = np.random.default_rng(20190103)
    for level, (scale, low, high) in enumerate(((0.88, -0.45, -0.065), (1.0, -0.073, 1.055))):
        for i, p in enumerate(ring):
            a, b = scale*p, scale*ring[(i+1) % len(ring)]
            edge = b-a
            normal = V((edge.y, -edge.x)).normalized()
            nx, ny = max(2, round(edge.length*7)), 3 if level == 0 else 7
            vertices, faces, uv = [], [], []
            for j in range(ny+1):
                for k in range(nx+1):
                    s, t = k/nx, j/ny
                    boundary = k in (0, nx) or j in (0, ny)
                    if not boundary:
                        s += rng.uniform(-0.24, 0.24)/nx
                        t += rng.uniform(-0.24, 0.24)/ny
                    xy = a+edge*s + normal*(0 if boundary else rng.uniform(-0.012, 0.022))
                    height = low+(high-low)*t
                    if xy.y > 1.08 and -.36 < xy.x < .98 and .26 < height < 1.04:
                        xy[1] = min(xy.y, 1.093)
                    vertices.append((xy.x, xy.y, height))
            for j in range(ny):
                for k in range(nx):
                    q = j*(nx+1)+k
                    for tri in [(q, q+1, q+nx+2), (q, q+nx+2, q+nx+1)]:
                        faces.append(tri)
                        uv.append([((V(vertices[n][:2])-a).dot(edge.normalized())*1.32,
                                    vertices[n][2]*1.32+i*0.27) for n in tri])
            shell.part(vertices, faces, GOLD if level else (0.74, 0.47, 0.14), 1, uv)
            for h in (low+0.012, high-0.013):
                shell.rod((*a, h), (*b, h), 0.013, COPPER)
            shell.rod((*a, low), (*a, high), 0.016, GOLD)
        for h, order in ((low, -1), (high, 1)):
            if level == 0 and order == -1:
                # Leave an actual hole for the engine throat in the aft deck.
                inside = [q.normalized()*.265 for q in ring]
                for j, p in enumerate(ring):
                    k = (j+1) % len(ring)
                    shell.panel((*inside[j], h), (*inside[k], h), (*ring[k]*scale, h), (*p*scale, h),
                                (.38, .37, .32))
                continue
            points = [(p.x*scale, p.y*scale, h) for p in ring][::order]
            for j, a in enumerate(points):
                b = points[(j+1) % len(points)]
                shell.part([(0, 0, h), a, b], [(0, 1, 2)], (0.76, 0.55, 0.23), 1,
                           [[(0, 0), (a[0]*1.2, a[1]*1.2), (b[0]*1.2, b[1]*1.2)]])
    # Pillow-shaped outer blanket pockets with gathered hems and recessed eyelets.
    # Randomised stitch spacing follows the fixture, with fixed edges at each rail.
    for side in (-1, 1):
        for cx in (-.52, .02, .55):
            for cz, height in ((-.26, .24), (.14, .30), (.61, .48)):
                if cz > 0 and (side == 1 or abs(cx) < .1):
                    continue
                extent = .24 if cz > 0 else .21
                plane = (1.105 if cz > 0 else .970)*side
                grid = []
                for j in range(5):
                    for k in range(5):
                        u, v = k/4, j/4
                        puck = math.sin(math.pi*u)*math.sin(math.pi*v)
                        bulge = .014+.045*puck+rng.uniform(-.012, .012)*puck
                        grid.append((cx+(u-.5)*extent*2, plane+side*bulge, cz+(v-.5)*height))
                tris = []
                tex = []
                for j in range(4):
                    for k in range(4):
                        a = j*5+k
                        for face in [(a, a+1, a+6), (a, a+6, a+5)]:
                            face = face if side == -1 else face[::-1]
                            tris.append(face)
                            tex.append([(.3+grid[n][0]*1.6, grid[n][2]*1.4) for n in face])
                shell.part(grid, tris, (.81, .61, .26), 1, tex)
    # Insulated propulsion tanks under the side decks, with bands and end bosses.
    for side in (-1, 1):
        origin = (side*1.015, -.90, .30)
        shell.turned(origin, (0, 1, 0), [(0, 0), (0.04, 0.15), (0.12, 0.25), (0.23, 0.27),
                     (.60, 0.27), (.72, 0.24), (.80, 0.13), (.82, 0)], GOLD, 24, 1)
        for t in (.24, .57):
            shell.turned(origin, (0, 1, 0), [(t, 0.275), (t+0.041, 0.275)], SILVER, 24)
        shell.rod((side*1.25, -.65, .31), (side*1.25, -.32, .31), 0.013, DARK)
    # Front-facing fixed black array and its independently printed flag plate.
    # The black flight panel is flush against the blanket so the forward bells
    # exhaust past its face. Its printed flag remains above the thruster yoke.
    shell.box((.31, 1.096, .66), (1.30, .030, .72), SILVER)
    shell.panel((.93, 1.113, .33), (-.31, 1.113, .33), (-.31, 1.113, .99), (.93, 1.113, .99), WHITE, 2)
    shell.box((.705, 1.123, .835), (.415, .018, .272), (.78, .065, .045))
    # Coordinates on the official 30 x 20 construction grid; +x is viewer's left.
    for sx, sy, radius in ((5, 5, 3), (10, 2, 1), (12, 4, 1), (12, 7, 1), (10, 9, 1)):
        turn = math.pi/2 if radius == 3 else math.atan2(sy-5, 5-sx)
        corners = []
        for n in range(10):
            angle = turn+TAU*n/10
            r = radius*(1 if n % 2 == 0 else .382)
            corners.append((.9125-(sx+r*math.cos(angle))*.415/30, 1.134,
                            .971-(sy-r*math.sin(angle))*.272/20))
        shell.part(corners, [tuple(range(10))], (1, .84, .24))
    # Upright aluminium instrument panel identifiable beside the fixed front array.
    # Two lateral sensor heads and a smaller window sit on different deck levels.
    sx = -.635
    shell.box((sx, 1.13, .53), (.43, .072, .72), (.75, .76, .70))
    shell.box((sx, 1.187, .55), (.30, .065, .35), WHITE)
    shell.box((sx, 1.187, .18), (.40, .057, .106), SILVER)
    for dx in (-.159, .159):
        for z in (.23, .81):
            shell.rod((sx+dx, 1.159, z), (sx+dx, 1.184, z), .014, DARK)
    for dx, z, r in ((-.12, .52, .067), (.12, .48, .057), (0, .77, .043)):
        start = V((sx+dx, 1.193, z))
        aim = V((dx*3.9, 1, .09)).normalized()
        shell.turned(start, aim, [(0, r*.73), (.073, r), (.093, r*1.06), (.099, r*1.06),
                                  (.099, r*.77), (.075, r*.69)], WHITE, 16)
        shell.turned(start, aim, [(.076, r*.70), (.076, 0)], GLASS, 16)
    for shift in (0, .047):
        path = [(-.83, 1.134, .83), (-.91, 1.036, .93), (-1.06, .87, .82), (-1.13, .72, .66)]
        for a, b in zip(path, path[1:]):
            shell.rod(V(a)+Z*shift, V(b)+Z*shift, .012, (.71, .67, .51))
    # A folded two-section rover ladder on each side of the back hatch.
    for s in (-1, 1):
        x = s*.52
        shell.box((x, -1.128, .35), (.31, .045, 1.20), DARK)
        for layer, y in enumerate((-1.184, -1.239)):
            for offset in (-.14, .14):
                shell.rod((x+offset, y, -.25), (x+offset, y, .95), .021, SILVER)
            for j in range(14):
                h = -.223+j*.086
                shell.box((x, y, h), (.27, .029, .018), (.55, .57, .58) if layer else WHITE)
        shell.rod((x-.19, -1.197, -.244), (x+.19, -1.197, -.244), .036, GOLD)
        shell.box((x, -1.25, .76), (.34, .040, .055), COPPER)
    shell.box((0, -1.103, .49), (.60, .012, .75), DARK)
    shell.panel((-.275, -1.110, .14), (.275, -1.110, .14), (.275, -1.110, .83), (-.275, -1.110, .83), GOLD, 1)
    # Avionics housings, latch covers and the rectangular equipment plates.
    for x, y, w, d, h in ((.66, -.24, .43, .63, .15), (-.46, -.47, .54, .47, .22),
                          (-.66, .30, .36, .48, .12), (.21, .55, .42, .30, .12)):
        shell.box((x, y, 1.045+h/2), (w, d, h), DARK)
        shell.panel((x-w/2, y-d/2, 1.05+h), (x+w/2, y-d/2, 1.05+h),
                    (x+w/2, y+d/2, 1.05+h), (x-w/2, y+d/2, 1.05+h), GOLD, 1)
        for j in (-1, 1):
            shell.rod((x+j*w*.4, y-d/2, 1.065+h), (x+j*w*.4, y+d/2, 1.065+h), .010, WHITE)
    for x in (-.66, .90):
        shell.box((x, 1.119, .15), (.29, .049, .17), GOLD)
        for j in (-1, 1):
            shell.rod((x+j*.096, 1.142, .15), (x+j*.096, 1.166, .15), .022, DARK)
    # Exposed deck modules, silver thermal mantles and small optical hoods.
    for x, y in ((.65, -.24), (-.46, -.47)):
        shell.turned((x, y, 1.22), Z, [(0, .111), (.048, .12),
                     (.085, .095), (.10, .084), (.10, 0)], SILVER, 16)
        for xoff in (-.12, .12):
            shell.box((x+xoff, y-.13, 1.17), (.025, .036, .20), COPPER)
    shell.turned((.58, .63, 1.06), Z, [(0, .073), (.04, .072), (.19, .04), (.26, .018), (.27, 0)], COPPER, 12)
    # Wiring looms, heat straps and fastener heads break up the blanket bays.
    for s in (-1, 1):
        for j in range(3):
            line = [(s*(.17+j*.048), -.75, 1.073), (s*(.21+j*.050), -.38, 1.11),
                    (s*(.39+j*.045), -.15, 1.09), (s*(.47+j*.047), .22, 1.09)]
            for a, b in zip(line, line[1:]):
                shell.rod(a, b, .012, (.38, .35, .28))
        for y in (-.69, -.35, .05, .41, .76):
            shell.rod((s*1.095, y, .95), (s*1.12, y, .95), .021, WHITE)


def wings():
    for s in (-1, 1):
        root = V((s*1.14, 0, .91))
        extension = V((s*1.58, 0, -.63))
        along = V((0, s, 0))
        normal = extension.normalized().cross(along)

        def p(t, w, h=0):
            return root+extension*t+along*w+normal*h
        w = .78
        corners = [p(0, -w), p(1, -w), p(1, w), p(0, w)]
        shell.panel(*corners, WHITE, 2)
        back = [q-normal*.035 for q in corners]
        shell.panel(*reversed(back), (.32, .28, .21))
        for j, q in enumerate(corners):
            q2 = corners[(j+1) % 4]
            shell.rod(q, q2, .017, SILVER)
            shell.panel(q, q-normal*.035, q2-normal*.035, q2, GOLD)
        for t in (0.333, 0.667):
            shell.rod(p(t, -w, .006), p(t, w, .006), .0065, (.61, .61, .55))
        for side in (-1, 1):
            shell.rod((s*.94, side*.58, .95), p(.08, side*.51, -.045), .036, SILVER)
            shell.rod((s*1.035, side*.43, .36), p(.51, side*.57, -.05), .021, (.54, .52, .45))
            shell.rod(p(.01, side*.71, -.058), p(.94, -side*.71, -.058), .013, (.49, .45, .36))


def instruments():
    # Steerable parabolic reflector, rear support ribs and forward feed tripod.
    base = V((-.16, .38, 1.08))
    shell.turned(base, Z, [(0, .14), (.05, .14), (.06, .085), (.22, .074), (.24, .10)], SILVER)
    axis = V((.17, .66, .73)).normalized()
    origin = base+Z*.22
    e = axis.orthogonal().normalized()
    f = axis.cross(e)
    profile = [(-.026, 0), (-.012, .11), (.018, .22), (.061, .32), (.084, .355),
               (.098, .356), (.089, .318), (.043, .222), (.014, .128), (0, 0)]
    shell.turned(origin, axis, profile, (.91, .90, .84), 36)
    for i in range(12):
        radius = e*math.cos(i*TAU/12)+f*math.sin(i*TAU/12)
        shell.rod(origin-axis*.032+radius*.07, origin+axis*.07+radius*.342, .008, SILVER, sides=6)
        if i % 4 == 0:
            shell.rod(origin+axis*.093+radius*.34, origin+axis*.236, .007, SILVER, sides=6)
    shell.turned(origin, axis, [(.208, .018), (.251, .021), (.261, 0)], DARK)
    # Articulated panoramic terrain camera with paired barrel and cable down the mast.
    p = V((-.66, -.11, 1.10))
    shell.turned(p, Z, [(0, .12), (.054, .12), (.066, .074), (.09, .074)], DARK)
    shell.turned(p, Z, [(.08, .063), (.23, .055), (.24, .041), (.56, .037), (.58, .062)], SILVER)
    shell.rod(p+V((.069, 0, .10)), p+V((.041, .012, .55)), .009, DARK)
    shell.box(p+Z*.60, (.19, .12, .095), SILVER)
    shell.box(p+Z*.70, (.29, .187, .14), WHITE)
    for x, r in ((-.073, .055), (.065, .037)):
        front = p+V((x, .083, .70))
        shell.turned(front, (0, 1, 0), [(0, r), (.05, r), (.065, r*1.1), (.069, r*1.1)], DARK)
        shell.turned(front, (0, 1, 0), [(.068, r*.79), (.068, 0)], GLASS)
    # The LFRS tripole flown deployed: one vertical monopole, two near-horizontal.
    for base, direction in [((.30, .16, 1.075), (0, 0, 1)),
                            ((.88, -.48, .98), (.90, -.39, .18)),
                            ((-.83, -.52, 1.04), (-.75, -.63, .19))]:
        origin = V(base)
        axis = V(direction).normalized()
        shell.turned(origin, axis, [(0, .098), (.05, .086), (.20, .047), (.29, .041)], GOLD)
        shell.turned(origin, axis, [(.22, .036), (.305, .036), (.32, .018)], WHITE)
        shell.turned(origin+axis*.30, axis, [(0, .012), (3.65, .008), (5, .005), (5, 0)], SILVER, 8)
    # The landing-camera optical aperture is flush with its flight mount.
    lcam = V((.85, .78, -.562))
    shell.box(lcam+Z*.085, (.21, .215, .15), DARK)
    shell.turned(lcam, -Z, [(-.039, .073), (-.020, .077), (0, .072), (0, .045), (-.008, .041)], SILVER)
    shell.turned(lcam, -Z, [(-.007, .043), (-.007, 0)], GLASS)
    marker("CE4_LCAM", com, lcam)


def propulsion():
    mouth = V((0, 0, -.57))
    marker("CE4_MAIN_NOZZLE", com, mouth)
    shell.turned(mouth, Z, [(0, .237), (.010, .24), (.060, .214), (.125, .175), (.20, .111),
                            (.245, .086), (.29, .10), (.32, .125)], (.34, .29, .26), 32)
    shell.turned(mouth, Z, [(.235, .070), (.172, .105), (.105, .161),
                 (.025, .213), (0, .229), (0, .237)], DARK, 32)
    shell.turned(mouth, Z, [(.247, 0), (.247, .089)], (.016, .012, .009), 32)
    for h, r in ((.012, .24), (.06, .215), (.126, .175), (.204, .112), (.292, .110)):
        shell.turned(mouth, Z, [(h, r), (h+.009, r-.0015)], COPPER, 32)
    for i in range(8):
        a = TAU*i/8
        c, s = math.cos(a), math.sin(a)
        shell.rod((c*.20, s*.20, -.498), (c*.13, s*.13, -.28), .009, SILVER)
    # Rotate the local -Z (exported -Y) exactly as Three.setFromUnitVectors.
    # Opposite collinear axes use Blender +Y, i.e. glTF -Z, as the rotation axis.
    for name, axis, arm, h in [('X', V((1, 0, 0)), V((0, -1.16, 0)), .48),
                               ('Y', V((0, 1, 0)), V((1.16, 0, 0)), .48),
                               ('Z', Z, V((1.30, -.78, 0)), .67)]:
        for side, station in [(-1, 'A'), (1, 'B')]:
            hub = side*arm+Z*(h-.036)
            if name in ('X', 'Y'):
                # A white yoke feeds both bells upstream of their exits. Its open
                # centre also clears the existing opposite-polarity centre nozzle.
                hub = side*arm + Z*(h+.086)
                for offset in (-.081, .081):
                    shell.box(hub+V((offset, 0, 0)), (.058, .13, .025), WHITE)
                shell.box(hub+V((0, .065, 0)), (.22, .021, .025), WHITE)
                hub = hub+V((-.082*side, 0, 0))
            else:
                shell.box(hub, (.125, .128, .12), WHITE)
            shell.rod(hub-V((arm.x, arm.y, 0)).normalized()*.28*side, hub, .026 if name in ("X", "Y") else .036, SILVER)
            for polarity, label in [(-1, 'NEG'), (1, 'POS')]:
                exhaust = arm.cross(axis).normalized()*side*polarity
                rotation = (0, 1, 0, 0) if exhaust.z > .99999 else (-Z).rotation_difference(exhaust)
                for rating, r in [(150, .050), (10, .023)]:
                    tip = side*arm+exhaust*.1
                    tip.z = h-(.09 if rating == 10 else 0)
                    marker(f"CE4_RCS_{name}_{station}_{label}_{rating}", com, tip, rotation)
                    twin = rating == 150 and exhaust.z < -.99999
                    radius = .043 if twin else r
                    finish = WHITE if twin else (.59, .58, .53)
                    segments = 16 if twin else 12
                    for offset in ((-.063, .063) if twin else (0,)):
                        mouth = tip+V((offset, 0, 0))
                        first = len(shell.vertices)
                        shell.turned(mouth, -exhaust, [(0, radius), (.17*radius, radius),
                                     (.62*radius, .78*radius), (1.4*radius, .52*radius),
                                     (1.5*radius, .61*radius), (1.75*radius, .61*radius)], finish, segments)
                        shell.turned(mouth, -exhaust, [(1.1*radius, 0), (.72*radius, .52*radius),
                                     (0, .82*radius), (0, radius)], DARK, segments)
                        # Opposite 150 N mounts share this exact exit plane. An oval
                        # centre bell fits between the two round downward apertures.
                        if rating == 150 and exhaust.z > .99999:
                            for point in shell.vertices[first:]:
                                point[0] = mouth.x + (point[0]-mouth.x)*.38


def landing_gear():
    for i in range(4):
        theta = math.radians(45+90*i)
        radial = V((math.cos(theta), math.sin(theta), 0))
        lateral = Z.cross(radial)
        pad_center = radial*2.05-Z*1.15
        pad = Mesh()
        pad.turned((0, 0, 0), Z, [(0, 0), (0, .173), (.014, .227), (.044, .277), (.052, .278),
                   (.058, .257), (.031, .213), (.023, .149), (.028, .09), (.055, .068), (.055, 0)],
                   SILVER, 28)
        pad.turned((0, 0, 0), Z, [(.045, .082), (.067, .080), (.105, .051), (.116, .048), (.122, 0)], GOLD)
        for j in range(8):
            angle = TAU*j/8
            out = V((math.cos(angle), math.sin(angle), 0))
            pad.rod(out*.085+Z*.034, out*.224+Z*.041, .006, (.52, .50, .46), sides=5)
        pad.build(f"CE4_FOOTPAD_{i}", com, pad_center)
        end = pad_center+Z*.105
        starts = [('STRUT', radial*1.35+Z*.65),
                  ('BRACE', radial*.99+lateral*.46-Z*.302),
                  ('BRACE_B', radial*.99-lateral*.46-Z*.302)]
        for name, start in starts:
            delta = end-start
            length = delta.length
            direction = delta.normalized()
            rod = Mesh()
            if name == 'STRUT':
                outline = [(0, .065), (.09, .083), (.16, .087), (.50, .078), (.54, .071), (.56, .056),
                           (.85, .051), (.89, .056), (.91, .042), (1, .039)]
                color = GOLD
            else:
                outline = [(0, .038), (.10, .046), (.49, .046), (.52, .036), (.55, .026),
                           (.87, .026), (.91, .031), (1, .024)]
                color = SILVER
            rod.turned((0, 0, 0), Z, [(t*length, r) for t, r in outline], color, 12)
            for t, r in (outline[2], outline[4], outline[-3]):
                rod.turned((0, 0, 0), Z, [(length*t-.012, r+.003), (length*t+.012, r+.003)],
                           DARK if name != 'STRUT' else COPPER, 12)
            if name == 'STRUT':
                rod.turned((0, 0, 0), Z, [(length*.57, .055), (length*.84, .052)], SILVER, 12)
                for offset in (-.047, .047):
                    rod.rod((offset, 0, .12*length), (offset, 0, .50*length), .009, WHITE)
            obj = rod.build(f"CE4_{name}_{i}", com, start, Z.rotation_difference(direction))
            obj['extras'] = {'restLengthM': length}
            # Clevis bolt through the fixed end, independent of leg compression.
            shell.rod(start-lateral*.088, start+lateral*.088, .045, DARK)
            shell.rod(start-lateral*.092, start-lateral*.078, .052, WHITE)
            shell.rod(start+lateral*.078, start+lateral*.092, .052, WHITE)


def render_previews(directory):
    import bpy
    from mathutils import Vector
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(ASSET))
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 12
    scene.cycles.use_denoising = True
    scene.world = bpy.data.worlds.new("Studio")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes['Background'].inputs[0].default_value = (.56, .59, .65, 1)
    scene.world.node_tree.nodes['Background'].inputs[1].default_value = .46
    for pos, power, size in [((3, 4, 6), 600, 4), ((-4, -2, 4), 480, 3), ((0, -1, -3), 80, 3)]:
        light = bpy.data.lights.new("Softbox", 'AREA')
        light.energy = power
        light.shape = 'DISK'
        light.size = size
        obj = bpy.data.objects.new("Softbox", light)
        scene.collection.objects.link(obj)
        obj.location = pos
        obj.rotation_euler = (-Vector(pos)).to_track_quat('-Z', 'Y').to_euler()
    cam = bpy.data.cameras.new('Inspection camera')
    obj = bpy.data.objects.new('Inspection camera', cam)
    scene.collection.objects.link(obj)
    scene.camera = obj
    cam.type = 'ORTHO'
    scene.render.resolution_x, scene.render.resolution_y = 960, 720
    scene.render.resolution_percentage = 100
    directory.mkdir(parents=True, exist_ok=True)
    for name, pos, target, span in [('front', (-3.2, 9, 2.0), (0, 0, .37), 6.5),
                                    ('rear', (4, -8, 3.7), (0, 0, .28), 6.6),
                                    ('underside', (-3, 6, -4), (0, 0, -.04), 5.5),
                                    ('antennas', (-1.8, 9, 3.7), (0, 0, 1.8), 12.5)]:
        obj.location = pos
        obj.rotation_euler = (Vector(target)-Vector(pos)).to_track_quat('-Z', 'Y').to_euler()
        cam.ortho_scale = span
        scene.render.filepath = str(directory/(name+'.png'))
        bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--preview', type=Path)
    args = parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    asset = Glb()
    com = marker('CE4_COM')
    shell = Mesh()
    body()
    wings()
    instruments()
    propulsion()
    landing_gear()
    shell.build('CE4_BUS_AND_EQUIPMENT', com)
    asset.save()
    if ASSET.stat().st_size > 2_000_000:
        raise ValueError(f'CE-4 exceeds 2 MB: {ASSET.stat().st_size}')
    print(f'{ASSET}: {ASSET.stat().st_size:,} bytes')
    if args.preview:
        render_previews(args.preview)
