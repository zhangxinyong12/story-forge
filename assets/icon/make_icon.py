# -*- coding: utf-8 -*-
"""VidForge icon: draw at 2048px supersample, export PNG sizes + ICO."""
import math
import os
from PIL import Image, ImageDraw

S = 2048            # supersample canvas (final 512 logical, 4x)
OUT = r"D:\个人学习\story-forge\assets\icon"
TMP = os.path.join(os.environ["LOCALAPPDATA"], "Temp", "vficon")
os.makedirs(TMP, exist_ok=True)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def radial_gradient(size, inner, mid, outer, cx=0.32, cy=0.28, r=0.92):
    img = Image.new("RGB", (size, size))
    px = img.load()
    cxp, cyp, rp = cx * size, cy * size, r * size
    step = 4
    rows = []
    for y in range(0, size, step):
        row = []
        for x in range(0, size, step):
            d = math.hypot(x - cxp, y - cyp) / rp
            d = min(1.0, d)
            c = lerp(inner, mid, d / 0.55) if d < 0.55 else lerp(mid, outer, (d - 0.55) / 0.45)
            row.append(c)
        rows.append(row)
    # upscale step blocks
    for y in range(size):
        ry = rows[min(y // step, len(rows) - 1)]
        for x in range(size):
            px[x, y] = ry[min(x // step, len(ry) - 1)]
    return img


img = radial_gradient(S, (255, 179, 107), (239, 143, 69), (194, 94, 31)).convert("RGBA")
mask = Image.new("L", (S, S), 0)
md = ImageDraw.Draw(mask)
md.rounded_rectangle([64, 64, S - 64, S - 64], radius=448, fill=255)
base = Image.new("RGBA", (S, S), (0, 0, 0, 0))
base.paste(img, (0, 0), mask)
d = ImageDraw.Draw(base)

# inner subtle stroke
d.rounded_rectangle([128, 128, S - 128, S - 128], radius=380, outline=(255, 228, 194, 90), width=14)

# film perforation strips
hole_w, hole_h, gap = 128, 92, 64
y_top, y_bot = 268, S - 268 - hole_h
x = 320
while x + hole_w <= S - 320 + gap:
    for yy in (y_top, y_bot):
        d.rounded_rectangle([x, yy, x + hole_w, yy + hole_h], radius=26, fill=(122, 60, 13, 72))
    x += hole_w + gap

# center ring with gap (thick), rounded ends
cx, cy, r, w = S // 2, S // 2, 552, 104
d.arc([cx - r, cy - r, cx + r, cy + r], start=-115, end=125, fill=(255, 247, 236, 255), width=w)
for ang in (-115, 125):
    ax = cx + r * math.cos(math.radians(ang))
    ay = cy + r * math.sin(math.radians(ang))
    d.ellipse([ax - w / 2, ay - w / 2, ax + w / 2, ay + w / 2], fill=(255, 247, 236, 255))

# play triangle (soft cream, slight vertical gradient)
tri = [(856, 704), (1424, 1024), (856, 1344)]
tri_img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
td = ImageDraw.Draw(tri_img)
td.polygon(tri, fill=(255, 250, 242, 255))
# gradient shade inside triangle via vertical alpha
shade = Image.new("L", (S, S), 0)
sd = ImageDraw.Draw(shade)
sd.polygon(tri, fill=255)
grad = Image.new("RGBA", (S, S), (0, 0, 0, 0))
gp = grad.load()
for y in range(704, 1345):
    t = (y - 704) / 640
    c = lerp((255, 253, 247), (255, 233, 207), t)
    for x in range(856, 1425):
        gp[x, y] = c + (255,)
base.paste(grad, (0, 0), shade)

# AI spark top-right
def star(cx0, cy0, R, r, n=4, rot=0.0):
    pts = []
    for i in range(n * 2):
        rad = R if i % 2 == 0 else r
        a = math.radians(rot + i * 180 / n)
        pts.append((cx0 + rad * math.cos(a), cy0 + rad * math.sin(a)))
    return pts

d = ImageDraw.Draw(base)
d.polygon(star(1560, 400, 110, 34, 4, -20), fill=(255, 243, 223, 255))
d.ellipse([1660, 560, 1692, 592], fill=(255, 243, 223, 235))
d.ellipse([1420, 288, 1444, 312], fill=(255, 243, 223, 200))

final512 = base.resize((512, 512), Image.LANCZOS)
final512.save(os.path.join(OUT, "icon_512.png"))
for s in (256, 128, 64, 48, 32, 16):
    base.resize((s, s), Image.LANCZOS).save(os.path.join(OUT, f"icon_{s}.png"))
base.resize((256, 256), Image.LANCZOS).save(
    os.path.join(OUT, "vidforge.ico"),
    sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print("ICON OK:", sorted(f for f in os.listdir(OUT) if f.startswith("icon_") or f.endswith(".ico")))
