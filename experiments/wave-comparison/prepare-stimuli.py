import heapq
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import binary_dilation, binary_propagation, label

ASSETS = Path(__file__).resolve().parents[2] / 'public' / 'wave-comparison'
SCALE = 6
SIZE = (640 * SCALE, 240 * SCALE)
SOURCE_SIZE = (1280, 480)
BODY = '#137c94'
FOAM = '#b3f2eb'
THRESHOLD = 0.5
NEIGHBORS = [(dy, dx) for dy in (-1, 0, 1) for dx in (-1, 0, 1) if dy or dx]
STRUCTURE = np.ones((3, 3), dtype=bool)


def curve(start, *segments):
    points = [start]
    for a, b, end in segments:
        origin = points[-1]
        for step in range(1, 41):
            t = step / 40
            points.append(tuple((1 - t)**3 * origin[axis] + 3 * (1 - t)**2 * t * a[axis]
                                + 3 * (1 - t) * t * t * b[axis] + t**3 * end[axis]
                                for axis in (0, 1)))
    return points


def scaled(points):
    return [(round(x * SCALE), round(y * SCALE)) for x, y in points]


def stroke(draw, points, width, color):
    draw.line(scaled(points), fill=color, width=round(width * SCALE), joint='curve')
    for x, y in (points[0], points[-1]):
        dot(draw, x, y, width / 2, width / 2, color)


def dot(draw, x, y, rx, ry, color):
    draw.ellipse(scaled([(x - rx, y - ry), (x + rx, y + ry)]), fill=color)


outline = curve((20, 213), ((82, 209), (128, 196), (152, 168)),
                ((174, 142), (185, 107), (167, 95)),
                ((156, 85), (135, 94), (124, 110)),
                ((109, 104), (105, 92), (113, 75)),
                ((130, 43), (159, 31), (184, 29)),
                ((248, 22), (263, 55), (306, 104)),
                ((341, 145), (367, 154), (398, 153)),
                ((427, 152), (444, 146), (475, 159)),
                ((521, 176), (543, 200), (620, 210))) + [(620, 230), (20, 230)]

simple = Image.new('RGBA', SIZE)
ImageDraw.Draw(simple).polygon(scaled(outline), fill=BODY)
detailed = simple.copy()
draw = ImageDraw.Draw(detailed)

# Three connected ribbons extend the crest and the surface. Several taper
# into thin necks before expanding again into a visible patch of foam.
stroke(draw, curve((193, 37), ((156, 16), (119, 19), (95, 36)),
                         ((89, 40), (83, 46), (72, 49))), 8, FOAM)
dot(draw, 68, 50, 18, 11, FOAM)
stroke(draw, curve((243, 47), ((260, 38), (266, 23), (283, 22)),
                         ((297, 22), (302, 32), (318, 34))), 7, FOAM)
dot(draw, 320, 32, 17, 11, FOAM)
stroke(draw, curve((387, 158), ((409, 148), (414, 132), (439, 128)),
                         ((455, 125), (466, 115), (473, 113))), 8, FOAM)
dot(draw, 472, 111, 19, 12, FOAM)

# Remaining highlights sit inside the common body.
for points, width, color in [
    (curve((117, 87), ((142, 55), (178, 45), (210, 53)),
                       ((247, 64), (270, 94), (295, 120))), 7, FOAM),
    (curve((108, 204), ((160, 189), (208, 148), (210, 103))), 5, '#62c7d0'),
    (curve((161, 214), ((222, 198), (263, 169), (293, 167)),
                       ((337, 164), (358, 187), (397, 183))), 5, '#62c7d0'),
    (curve((302, 213), ((367, 205), (431, 210), (496, 198))), 4, FOAM),
    (curve((486, 217), ((522, 222), (557, 221), (583, 218))), 4, '#62c7d0'),
]:
    stroke(draw, points, width, color)

# Independent foam remains separated at source resolution.
for x, y, rx, ry in [(72, 132, 12, 9), (92, 107, 6, 5), (329, 73, 8, 6),
                      (369, 106, 12, 10), (398, 112, 5, 4), (518, 113, 15, 11),
                      (558, 151, 10, 7), (580, 167, 6, 5)]:
    dot(draw, x, y, rx, ry, FOAM)

def cell_coverage(alpha, cols):
    # Both grids have the source aspect ratio and an integer number of pixels per cell.
    step = SOURCE_SIZE[0] // cols
    rows = SOURCE_SIZE[1] // step
    return alpha.reshape(rows, step, cols, step).mean(axis=(1, 3))


def connect_ribbons(alpha, cols):
    source, _ = label(alpha >= THRESHOLD, structure=STRUCTURE)
    body = source[440, 80]
    body_coverage = cell_coverage(np.where(source == body, alpha, 0), cols)
    baseline = cell_coverage(alpha, cols) >= THRESHOLD
    body_cells = baseline & (body_coverage > 0)
    foam = baseline & ~body_cells
    labels, _ = label(body_cells, structure=STRUCTURE)
    main = labels == (np.argmax(np.bincount(labels.ravel())[1:]) + 1)

    # Each inserted cell needs support from the connected source body. Keep a
    # one-cell separation from foam so it retains its own activation front.
    allowed = body_cells | ((body_coverage > 0) & ~binary_dilation(foam, structure=STRUCTURE))
    restored = body_cells.copy()
    rows = baseline.shape[0]
    while True:
        connected = binary_propagation(main, mask=restored, structure=STRUCTURE)
        missing = body_cells & ~connected
        if not missing.any():
            break

        # Choose the path adding the fewest cells, favoring higher coverage
        # when paths add the same number of cells.
        distances = np.full(baseline.shape, np.inf)
        queue = [(0, int(y), int(x)) for y, x in np.argwhere(connected)]
        distances[connected] = 0
        heapq.heapify(queue)
        previous = {}
        destination = None
        while queue:
            distance, y, x = heapq.heappop(queue)
            if distance != distances[y, x]:
                continue
            if missing[y, x]:
                destination = (y, x)
                break
            for dy, dx in NEIGHBORS:
                row, col = y + dy, x + dx
                if not (0 <= row < rows and 0 <= col < cols and allowed[row, col]):
                    continue
                cost = 0 if restored[row, col] else 1 + (1 - body_coverage[row, col]) / (baseline.size + 1)
                if distance + cost < distances[row, col]:
                    distances[row, col] = distance + cost
                    previous[row, col] = (y, x)
                    heapq.heappush(queue, (distance + cost, row, col))
        if destination is None:
            raise ValueError('No source-supported path connects all the sampled wave fragments.')
        while not connected[destination]:
            restored[destination] = True
            destination = previous[destination]

    return [[int(x), int(y)] for y, x in np.argwhere(restored & ~baseline)]


def main():
    ASSETS.mkdir(parents=True, exist_ok=True)
    simple.resize(SOURCE_SIZE, Image.Resampling.LANCZOS).save(ASSETS / 'simple.png')
    image = detailed.resize(SOURCE_SIZE, Image.Resampling.LANCZOS)
    image.save(ASSETS / 'detailed.png')
    cells = connect_ribbons(np.asarray(image.getchannel('A')) / 255, 32)
    (ASSETS / 'connected-ribbon-cells.json').write_text(json.dumps(cells) + '\n')


if __name__ == '__main__':
    main()
