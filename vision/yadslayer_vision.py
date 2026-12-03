#!/usr/bin/env python3
"""
YAdSlayer Vision Engine v1.3 - EMPYREAN LABS

Finds the real "Skip Ad >|" button on screen by template matching
(vision/templates/*.png - square and pill styles) and clicks it with a
real OS click. It will ONLY ever click a spot where it can see the button.

Two jobs, one process:
  1. Click server on 127.0.0.1:8731. The Chrome extension says "skip button
     is up, roughly here"; the server confirms it visually and clicks the
     confirmed centre. No visual match = no click.
  2. Watcher loop: scans the lower-right of the screen for the button on its
     own (catches anything the extension misses).

Flags:
  --server-only   click server only, no watcher loop (lighter on CPU)
  --dry           log + screenshot what it WOULD click, never move the mouse
  --ocr           use the old Tesseract text scan in the watcher instead
"""
import os
import sys
import json
import time
import threading
import subprocess
import ctypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# Physical-pixel coordinates on HiDPI screens (extension sends physical px)
try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    try:
        ctypes.windll.user32.SetProcessDPIAware()
    except Exception:
        pass


def _ensure(mod, pkg):
    try:
        __import__(mod)
    except ImportError:
        print(f'  [*] Installing {pkg}...')
        subprocess.call([sys.executable, '-m', 'pip', 'install', pkg, '--quiet'])


_ensure('cv2', 'opencv-python')
_ensure('numpy', 'numpy')

import numpy as np            # noqa: E402
import cv2                    # noqa: E402
import pyautogui              # noqa: E402
from PIL import ImageDraw     # noqa: E402

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import base64                        # noqa: E402
from skipfinder import SkipFinder, template_from_button, is_known   # noqa: E402

pyautogui.FAILSAFE = True
pyautogui.PAUSE = 0.02

CLICK_PORT = 8731
DRY = '--dry' in sys.argv
SERVER_ONLY = '--server-only' in sys.argv
USE_OCR = '--ocr' in sys.argv
CLICK_COOLDOWN = 1.5          # s between clicks from any source
VERIFY_PAD = (700, 320)       # search box around extension-reported point
MAX_AUTO_TEMPLATES = 12       # keeps scanning fast

LOG_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'logs')
os.makedirs(LOG_DIR, exist_ok=True)
LOG_FILE = os.path.join(LOG_DIR, 'yadslayer.jsonl')

finder = SkipFinder()
click_lock = threading.Lock()
log_lock = threading.Lock()
last_click = 0.0
clicks = 0


def duplicate_of(path, thresh=0.90):
    """Direct check of a freshly built template against the saved ones (same
    normalised format, so a plain correlation is reliable). Returns the name
    of the existing template it duplicates, or None."""
    import glob
    def norm(f):
        g = cv2.imread(f, cv2.IMREAD_GRAYSCALE)
        return None if g is None else cv2.resize(g, (128, 54), interpolation=cv2.INTER_AREA).astype(np.float32)
    a = norm(path)
    if a is None:
        return None
    for f in glob.glob(os.path.join(os.path.dirname(path), '*.png')):
        if os.path.abspath(f) == os.path.abspath(path):
            continue
        b = norm(f)
        if b is not None and cv2.matchTemplate(a, b, cv2.TM_CCOEFF_NORMED)[0, 0] >= thresh:
            return os.path.splitext(os.path.basename(f))[0]
    return None


def jlog(rec):
    rec.setdefault('ts', time.strftime('%Y-%m-%d %H:%M:%S'))
    with log_lock, open(LOG_FILE, 'a', encoding='utf-8') as f:
        f.write(json.dumps(rec) + '\n')


def stamp():
    return time.strftime('%H:%M:%S')


def grab(region=None):
    """Grayscale numpy screenshot. region = (left, top, width, height)."""
    img = pyautogui.screenshot(region=region)
    return cv2.cvtColor(np.array(img), cv2.COLOR_RGB2GRAY)


def snap(x, y, tag):
    """Save a 360x200 crop centred on (x,y) with a red crosshair."""
    try:
        sw, sh = pyautogui.size()
        l, t = max(0, x - 180), max(0, y - 100)
        img = pyautogui.screenshot(region=(l, t, min(360, sw - l), min(200, sh - t)))
        d = ImageDraw.Draw(img)
        cx, cy = x - l, y - t
        d.line((cx - 14, cy, cx + 14, cy), fill='red', width=2)
        d.line((cx, cy - 14, cx, cy + 14), fill='red', width=2)
        name = f'{tag}_{time.strftime("%H%M%S")}_{x}_{y}.png'
        img.save(os.path.join(LOG_DIR, name))
        return name
    except Exception as e:
        return f'snap_err:{e}'


def do_click(x, y, src, extra):
    """Single real click at a visually confirmed button. Cursor restored.
    (Never double-click: the 2nd click lands on the video and pauses it.)"""
    global last_click, clicks
    with click_lock:
        if time.time() - last_click < CLICK_COOLDOWN:
            return False
        last_click = time.time()
        shot = snap(x, y, src)
        jlog({'src': src, 'ev': 'CLICK', 'x': x, 'y': y, 'dry': DRY, 'shot': shot, **extra})
        if not DRY:
            ox, oy = pyautogui.position()
            pyautogui.click(x, y)
            pyautogui.moveTo(ox, oy)
        clicks += 1
    print(f'  [{stamp()}] {"WOULD CLICK" if DRY else "SLAIN"} #{clicks} ({src}) @ ({x},{y}) {extra.get("match", "")}')
    return True


# ── Click server ───────────────────────────────────────────────────────────
class ClickHandler(BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Access-Control-Allow-Private-Network', 'true')

    def _reply(self, code, body=b''):
        self.send_response(code)
        self._cors()
        self.end_headers()
        if body:
            self.wfile.write(body)

    def do_OPTIONS(self):
        self._reply(204)

    def _body(self):
        n = int(self.headers.get('Content-Length', 0))
        return json.loads(self.rfile.read(n) or b'{}')

    def do_POST(self):
        if self.path == '/log':
            try:
                d = self._body()
                jlog({'src': 'ext', 'ev': d.get('ev'), **(d.get('data') or {})})
                print(f'  [{stamp()}] {d.get("ev")} {d.get("data")}')
            except Exception:
                pass
            return self._reply(204)
        if self.path == '/template':
            try:
                d = self._body()
                buf = np.frombuffer(base64.b64decode(d['png']), np.uint8)
                g = cv2.imdecode(buf, cv2.IMREAD_GRAYSCALE)
                if g is None or g.shape[0] < 12 or g.shape[1] < 20:
                    raise ValueError('bad image')
                known = is_known(finder, g)
                if known:
                    jlog({'src': 'ext', 'ev': 'DESIGN_KNOWN', 'match': f"{known['template']} {known['score']}"})
                else:
                    n_auto = sum(1 for t in finder.tpls if t[0].startswith('auto_'))
                    if n_auto >= MAX_AUTO_TEMPLATES:
                        print(f'  [{stamp()}] new button design seen but auto-template cap ({MAX_AUTO_TEMPLATES}) reached')
                    else:
                        path = template_from_button(g, float(d.get('radius') or 0))
                        dup = duplicate_of(path)
                        if dup:
                            os.remove(path)
                            jlog({'src': 'ext', 'ev': 'DESIGN_KNOWN', 'match': f'{dup} (direct)'})
                            return self._reply(204)
                        finder.reload()
                        jlog({'src': 'ext', 'ev': 'NEW_TEMPLATE', 'file': os.path.basename(path),
                              'text': d.get('text'), 'size': list(g.shape)})
                        print(f'  [{stamp()}] NEW Skip button design learned -> {os.path.basename(path)} '
                              f'("{d.get("text")}"). Templates: {len(finder.tpls)}')
            except Exception as e:
                print(f'  [!] template error: {e}')
            return self._reply(204)
        if self.path != '/click':
            return self._reply(404)
        try:
            d = self._body()
            x, y = int(d['x']), int(d['y'])
            sw, sh = pyautogui.size()
            # Verify visually in a box around the reported point. The extension's
            # coordinate maths can be off; the template match is the authority.
            px, py = VERIFY_PAD
            l, t = max(0, x - px), max(0, y - py)
            w, h = min(sw - l, 2 * px), min(sh - t, 2 * py)
            m = finder.find(grab((l, t, w, h)), l, t) if w > 0 and h > 0 else None
            if not m:
                jlog({'src': 'ext', 'ev': 'NO_MATCH', 'x': x, 'y': y,
                      'shot': snap(min(max(x, 0), sw - 1), min(max(y, 0), sh - 1), 'nomatch'),
                      'diag': d.get('diag', {})})
                print(f'  [{stamp()}] ext asked ({x},{y}) - no Skip button visible there, NOT clicking')
                return self._reply(200, b'{"ok":false,"reason":"no_match"}')
            ok = do_click(m['x'], m['y'], 'ext',
                          {'asked': [x, y], 'off': [m['x'] - x, m['y'] - y],
                           'match': f"{m['template']} {m['score']}", 'diag': d.get('diag', {})})
            self._reply(200, json.dumps({'ok': ok}).encode())
        except Exception as e:
            print(f'  [!] bad click request: {e}')
            self._reply(400)

    def log_message(self, *a):
        pass


def start_click_server():
    srv = ThreadingHTTPServer(('127.0.0.1', CLICK_PORT), ClickHandler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    print(f'  [+] Click server on 127.0.0.1:{CLICK_PORT}' + ('   [DRY RUN - no clicks]' if DRY else ''))
    return srv


# ── Watcher ────────────────────────────────────────────────────────────────
def scan_template():
    sw, sh = pyautogui.size()
    l, t = int(sw * 0.40), int(sh * 0.45)        # skip btn lives lower-right of player
    return finder.find(grab((l, t, sw - l, sh - t)), l, t)


def scan_ocr():
    import pytesseract
    pytesseract.pytesseract.tesseract_cmd = r'C:\Program Files\Tesseract-OCR\tesseract.exe'
    sc = pyautogui.screenshot()
    w, h = sc.size
    region = sc.crop((int(w * 0.45), int(h * 0.55), w, h)).convert('L')
    data = pytesseract.image_to_data(region, output_type=pytesseract.Output.DICT, config='--psm 11')
    for i, text in enumerate(data['text']):
        t = text.strip().lower()
        if t.startswith('skip') and int(data['conf'][i]) > 40:
            return {'x': data['left'][i] + data['width'][i] // 2 + int(w * 0.45),
                    'y': data['top'][i] + data['height'][i] // 2 + int(h * 0.55),
                    'template': 'ocr:' + t, 'score': data['conf'][i]}
    return None


def main():
    print(f"""
  YAdSlayer Vision v1.3 - EMPYREAN LABS
  ─────────────────────────────────────
  Template match on the real Skip Ad button. No match = no click.
  Log: {os.path.abspath(LOG_FILE)}
  Ctrl+C to stop.
""")
    print(f'  [+] Templates: {", ".join(t[0] for t in finder.tpls)}')
    print(f'  [+] Screen: {pyautogui.size()}')
    try:
        start_click_server()
    except OSError as e:
        print(f'  [!] Click server failed (port {CLICK_PORT} in use? old window still open?): {e}')

    scan = scan_ocr if USE_OCR else scan_template
    if not SERVER_ONLY:
        print(f'  [+] Watcher: {"OCR" if USE_OCR else "template"} scan of lower-right screen\n')
    else:
        print('  [+] Server-only mode - watcher off\n')

    idle = 0
    try:
        while True:
            if SERVER_ONLY:
                time.sleep(1)
                continue
            try:
                m = scan()
            except Exception as e:
                print(f'  [!] scan error: {e}')
                time.sleep(1)
                continue
            if m:
                idle = 0
                do_click(m['x'], m['y'], 'watch', {'match': f"{m['template']} {m['score']}"})
                time.sleep(0.8)
            else:
                idle += 1
                time.sleep(0.25 if idle < 40 else 0.6)
    except KeyboardInterrupt:
        print(f'\n  Offline. Total: {clicks}\n')


if __name__ == '__main__':
    main()
