"""Draws the Stellar AI Detector extension icons matching static/logo-mark.svg.
Run: python tools/make_icons.py  (needs Pillow)."""
import math
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "icons"
BG = (10, 14, 23, 255)
BORDER = (36, 52, 77, 255)
STAR_TOP = (125, 211, 252, 255)
STAR_BOT = (56, 189, 248, 255)


def _lerp(c1, c2, t: float):
    return tuple(round(c1[i] + (c2[i] - c1[i]) * t) for i in range(4))


def _arc_color(t: float):
    c_ok = (16, 185, 129, 255)
    c_warn = (245, 158, 11, 255)
    c_bad = (244, 63, 94, 255)
    if t <= 0.5:
        return _lerp(c_ok, c_warn, t * 2.0)
    return _lerp(c_warn, c_bad, (t - 0.5) * 2.0)


def draw(size: int) -> Image.Image:
    s = 8
    n = size * s
    img = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    pad = round(n * 0.03)
    radius = round(n * 0.22)
    border_w = max(round(n * 0.035), s)
    d.rounded_rectangle((pad, pad, n - pad, n - pad), radius, fill=BG, outline=BORDER, width=border_w)

    # 220-degree gradient signal arc (200 deg -> -20 deg in screen coordinates)
    cx, cy = n * 0.5, n * 0.53
    r = n * 0.31
    stroke = max(round(n * 0.065), s)
    steps = 90
    for i in range(steps):
        t0 = i / steps
        t1 = (i + 1) / steps
        a0 = math.radians(200 - 220 * t0)
        a1 = math.radians(200 - 220 * t1)
        x0, y0 = cx + r * math.cos(a0), cy - r * math.sin(a0)
        x1, y1 = cx + r * math.cos(a1), cy - r * math.sin(a1)
        col = _arc_color((t0 + t1) * 0.5)
        d.line((x0, y0, x1, y1), fill=col, width=stroke)
        if i == 0:
            d.ellipse((x0 - stroke / 2, y0 - stroke / 2, x0 + stroke / 2, y0 + stroke / 2), fill=col)
        if i == steps - 1:
            d.ellipse((x1 - stroke / 2, y1 - stroke / 2, x1 + stroke / 2, y1 + stroke / 2), fill=col)

    # Precision 4-point Stellar star
    sc = n * 0.5
    outer = n * 0.205
    inner = n * 0.046
    pts = [
        (sc, sc - outer),
        (sc + inner, sc - inner),
        (sc + outer, sc),
        (sc + inner, sc + inner),
        (sc, sc + outer),
        (sc - inner, sc + inner),
        (sc - outer, sc),
        (sc - inner, sc - inner),
    ]
    d.polygon(pts, fill=STAR_BOT)
    d.polygon([pts[0], pts[1], (sc, sc), pts[7]], fill=STAR_TOP)

    return img.resize((size, size), Image.LANCZOS)


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    for size in (16, 32, 48, 128):
        draw(size).save(OUT / f"icon-{size}.png")
        print("wrote", OUT / f"icon-{size}.png")
