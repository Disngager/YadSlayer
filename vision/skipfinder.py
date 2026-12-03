"""
YAdSlayer skip-button finder - template matching against the real
"Skip Ad >|" button images (square + pill styles) in vision/templates/.
Grayscale, masked (only pixels inside the button shape count, so whatever
video is behind it doesn't matter), multi-scale.
"""
import os, glob, time
import numpy as np
import cv2

TEMPLATE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'templates')
THRESH = 0.75                  # final match score needed to click
COARSE = 0.45                  # half-res candidate score
BTN_H_RANGE = (22, 140)        # on-screen button height in physical px
N_SCALES = 12


class SkipFinder:
    def __init__(self):
        self.reload()

    def reload(self):
        self.tpls = []         # (name, gray, mask)
        for p in sorted(glob.glob(os.path.join(TEMPLATE_DIR, '*.png'))):
            im = cv2.imread(p, cv2.IMREAD_UNCHANGED)
            if im is None or im.ndim != 3 or im.shape[2] != 4:
                continue
            g = cv2.cvtColor(im[:, :, :3], cv2.COLOR_BGR2GRAY)
            m = (im[:, :, 3] > 0).astype(np.uint8) * 255
            self.tpls.append((os.path.basename(p)[:-4], g, m))
        if not self.tpls:
            raise RuntimeError(f'no templates in {TEMPLATE_DIR}')
        base_h = self.tpls[0][1].shape[0]
        lo, hi = BTN_H_RANGE
        self.scales = list(np.geomspace(lo / base_h, hi / base_h, N_SCALES))
        self.last_scale = None

    def _scaled(self, g, m, s):
        w, h = max(8, int(g.shape[1] * s)), max(6, int(g.shape[0] * s))
        return (cv2.resize(g, (w, h), interpolation=cv2.INTER_AREA),
                cv2.resize(m, (w, h), interpolation=cv2.INTER_NEAREST))

    def _match(self, scene, scales):
        best = None
        for s in scales:
            for name, g, m in self.tpls:
                tg, tm = self._scaled(g, m, s)
                if tg.shape[0] > scene.shape[0] or tg.shape[1] > scene.shape[1]:
                    continue
                r = cv2.matchTemplate(scene, tg, cv2.TM_CCOEFF_NORMED, mask=tm)
                r = np.nan_to_num(r, nan=0, posinf=0, neginf=0)
                _, mx, _, loc = cv2.minMaxLoc(r)
                if best is None or mx > best[0]:
                    best = (mx, loc[0], loc[1], tg.shape[1], tg.shape[0], name, s)
        return best

    def find(self, gray, ox=0, oy=0):
        """gray: uint8 grayscale screen region. Returns dict or None.
        Coarse pass at half res, then refine at full res around the hit."""
        if self.last_scale is not None:          # fast path: last known size
            near = list(self.last_scale * np.geomspace(0.94, 1.06, 5))
            b = self._match(gray, near)
            if b and b[0] >= THRESH:
                return self._out(b, ox, oy)
        half = cv2.resize(gray, None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA)
        b = self._match(half, [s * 0.5 for s in self.scales])
        if not b or b[0] < COARSE:
            return None
        sc, x, y, w, h = b[0], b[1] * 2, b[2] * 2, b[3] * 2, b[4] * 2
        s_full = b[6] * 2
        pad = h
        x0, y0 = max(0, x - pad), max(0, y - pad)
        roi = gray[y0:y + h + pad, x0:x + w + pad]
        near = list(s_full * np.geomspace(0.84, 1.19, 13))   # fine 3% steps
        r = self._match(roi, near)
        if not r or r[0] < THRESH:
            return None
        r = (r[0], r[1] + x0, r[2] + y0) + r[3:]
        return self._out(r, ox, oy)

    def _out(self, b, ox, oy):
        sc, x, y, w, h, name, s = b
        self.last_scale = s
        return {'score': round(float(sc), 3), 'template': name,
                'x': ox + x + w // 2, 'y': oy + y + h // 2,
                'box': [ox + x, oy + y, w, h]}


# ── Template creation ─────────────────────────────────────────────────────
TPL_H = 60


def _save(gray, mask, name):
    s = TPL_H / gray.shape[0]
    g = cv2.resize(gray, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
    m = cv2.resize(mask, (g.shape[1], g.shape[0]), interpolation=cv2.INTER_NEAREST)
    out = g.copy()
    out[m == 0] = 255
    os.makedirs(TEMPLATE_DIR, exist_ok=True)
    path = os.path.join(TEMPLATE_DIR, name + '.png')
    cv2.imwrite(path, cv2.merge([out, out, out, m]))
    return path


def template_from_button(gray, radius_css=0.0, css_h=None, name=None):
    """gray = exact crop of the button (from the extension). Mask = rounded rect."""
    h, w = gray.shape
    r = int(radius_css * (h / css_h if css_h else 1))
    r = max(0, min(r, h // 2, w // 2))
    mask = np.zeros((h, w), np.uint8)
    cv2.rectangle(mask, (r, 0), (w - 1 - r, h - 1), 255, -1)
    cv2.rectangle(mask, (0, r), (w - 1, h - 1 - r), 255, -1)
    for cx, cy in ((r, r), (w - 1 - r, r), (r, h - 1 - r), (w - 1 - r, h - 1 - r)):
        cv2.circle(mask, (cx, cy), r, 255, -1)
    mask = cv2.erode(mask, np.ones((3, 3), np.uint8))
    return _save(gray, mask, name or f'auto_{int(time.time())}')


def template_from_screenshot(path, name=None):
    """Any screenshot/zoomed image of a dark Skip button: finds the button shape."""
    g = cv2.imread(path, cv2.IMREAD_GRAYSCALE)
    if g is None:
        raise ValueError(f'cannot read {path}')
    dark = (g < 90).astype(np.uint8) * 255
    cnts, _ = cv2.findContours(dark, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts:
        raise ValueError('no dark button shape found')
    c = max(cnts, key=cv2.contourArea)
    filled = np.zeros_like(g)
    cv2.drawContours(filled, [c], -1, 255, -1)
    k = max(3, int(min(g.shape) * 0.02) | 1)
    filled = cv2.erode(filled, np.ones((k, k), np.uint8))
    x, y, w, h = cv2.boundingRect(c)
    return _save(g[y:y + h, x:x + w], filled[y:y + h, x:x + w],
                 name or 'user_' + os.path.splitext(os.path.basename(path))[0])


def is_known(finder, gray):
    """Does an existing template already match this button crop?"""
    pad = max(10, gray.shape[0])
    scene = cv2.copyMakeBorder(gray, pad, pad, pad, pad, cv2.BORDER_REPLICATE)
    finder.last_scale = None
    m = finder.find(scene)
    finder.last_scale = None
    return m
