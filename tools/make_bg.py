"""Render the launcher wallpaper: dark navy with soft glowing wave ribbons (1920x1080 JPEG)."""
import math, sys
import numpy as np, cv2, cairocffi as cairo

W, H = 1920, 1080
OUT = sys.argv[1]

def ribbon(ctx, top, bot):
    """Closed band between two cubic curves (lists of 4 points each, left to right)."""
    ctx.move_to(*top[0]); ctx.curve_to(*top[1], *top[2], *top[3])
    ctx.line_to(*bot[3]); ctx.curve_to(*bot[2], *bot[1], *bot[0]); ctx.close_path()

def edge(ctx, pts):
    ctx.move_to(*pts[0]); ctx.curve_to(*pts[1], *pts[2], *pts[3])

def layer(draw, scale=1.0):
    w, h = int(W * scale), int(H * scale)
    s = cairo.ImageSurface(cairo.FORMAT_ARGB32, w, h)
    c = cairo.Context(s); c.scale(scale, scale); c.set_antialias(cairo.ANTIALIAS_BEST)
    draw(c)
    a = np.frombuffer(s.get_data(), np.uint8).reshape(h, w, 4).copy()
    if scale != 1.0:
        a = cv2.resize(a, (W, H), interpolation=cv2.INTER_CUBIC)
    return a  # premultiplied BGRA

# ribbons: (upper curve, lower curve, fill rgb, fill alpha, edge rgb, edge alpha)
R = [
    # big sweep through the middle, rising to the right (main light)
    ([(-100, 640), (500, 330), (1000, 820), (2020, 330)], [(-100, 900), (500, 700), (1100, 1100), (2020, 700)],
     (0.08, 0.30, 0.85), 0.55, (0.30, 0.70, 1.0), 1.0),
    # upper sweep from the top centre down to the right
    ([(-100, 120), (600, -40), (900, 560), (2020, 230)], [(-100, 300), (650, 200), (950, 700), (2020, 420)],
     (0.10, 0.20, 0.65), 0.38, (0.45, 0.60, 1.0), 0.7),
    # top-right curl
    ([(1050, -80), (1250, 300), (1650, 120), (2020, -20)], [(900, -80), (1250, 460), (1700, 300), (2020, 200)],
     (0.25, 0.20, 0.80), 0.35, (0.55, 0.50, 1.0), 0.65),
    # lower sweep
    ([(-100, 960), (700, 760), (1300, 1180), (2020, 820)], [(-100, 1200), (700, 1100), (1300, 1250), (2020, 1180)],
     (0.05, 0.25, 0.70), 0.45, (0.20, 0.75, 1.0), 0.75),
]

# base: vertical navy gradient
y = np.linspace(0, 1, H)[:, None]
base = np.zeros((H, W, 3), np.float32)
base[..., 0] = 26 - 14 * y      # B
base[..., 1] = 10 - 6 * y       # G
base[..., 2] = 6 - 4 * y        # R
img = base.astype(np.uint8)

def over(dst, src):
    a = src[..., 3:4].astype(np.float32) / 255.0
    return np.clip(dst.astype(np.float32) * (1 - a) + src[..., :3].astype(np.float32), 0, 255).astype(np.uint8)

def add(dst, src, k=1.0):
    return cv2.add(dst, cv2.convertScaleAbs(src[..., :3], alpha=k))

for top, bot, frgb, fa, ergb, ea in R:
    def fill(c, top=top, bot=bot, frgb=frgb, fa=fa):
        y0 = min(p[1] for p in top); y1 = max(p[1] for p in bot)
        g = cairo.LinearGradient(0, y0, 0, y1)
        g.add_color_stop_rgba(0, *frgb, fa); g.add_color_stop_rgba(0.45, *frgb, fa * 0.35); g.add_color_stop_rgba(1, *frgb, 0.0)
        ribbon(c, top, bot); c.set_source(g); c.fill()
    soft = layer(fill, 0.25)
    soft = cv2.GaussianBlur(soft, (0, 0), 14)
    img = over(img, soft)

    def line(c, top=top, ergb=ergb, ea=ea, wdt=3.0):
        g = cairo.LinearGradient(0, 0, W, 0)
        g.add_color_stop_rgba(0, *ergb, ea * 0.2); g.add_color_stop_rgba(0.5, *ergb, ea); g.add_color_stop_rgba(1, *ergb, ea * 0.4)
        edge(c, top); c.set_source(g); c.set_line_width(wdt); c.stroke()
    glow = layer(lambda c: line(c, wdt=30), 0.25)
    glow = cv2.GaussianBlur(glow, (0, 0), 16)
    img = add(img, glow, 0.9)
    glow2 = cv2.GaussianBlur(layer(lambda c: line(c, wdt=8), 0.5), (0, 0), 5)
    img = add(img, glow2, 0.8)
    img = add(img, layer(lambda c: line(c, wdt=2.2)), 0.7)

# vignette
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
d = np.sqrt(((xx - W / 2) / (W * 0.62)) ** 2 + ((yy - H / 2) / (H * 0.62)) ** 2)
v = np.clip(1.15 - 0.55 * d, 0.45, 1.0)[..., None]
img = (img.astype(np.float32) * v).astype(np.uint8)
# light dither against banding on the TV panel
img = cv2.add(img, (np.random.default_rng(1).integers(0, 3, (H, W, 1)).repeat(3, 2)).astype(np.uint8))
cv2.imwrite(OUT, img, [cv2.IMWRITE_JPEG_QUALITY, 88])
print(OUT, img.mean(axis=(0, 1)))
