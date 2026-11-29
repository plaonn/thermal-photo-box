"""Serve the photo editor and relay packed rasters with the Python standard library."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import json
from pathlib import Path
import re
import socket
import struct
import threading
import tempfile
import time
import shutil
from urllib.parse import parse_qs, urlparse
import urllib.request

WIDTH = 576
ROW_BYTES = WIDTH // 8
STRIP_ROWS = 256
TAILNET_IPV4 = ipaddress.IPv4Network("100.64.0.0/10")
ASSETS = Path(__file__).with_name("web")
FILES = {"/": ("index.html", "text/html; charset=utf-8"),
         "/receipt-tab.png": ("receipt-tab.png", "image/png"),
         "/receipt-touch.png": ("receipt-touch.png", "image/png"),
         "/favicon.ico": ("favicon.ico", "image/x-icon"),
         "/style.css": ("style.css", "text/css"),
         "/instant-paper.css": ("instant-paper.css", "text/css"),
         "/instant-paper.js": ("instant-paper.js", "text/javascript"),
         "/tab-draft.js": ("tab-draft.js", "text/javascript"),
         "/print-feedback.js": ("print-feedback.js", "text/javascript"),
         "/fourcut.css": ("fourcut.css", "text/css"),
         "/footer.css": ("footer.css", "text/css"),
         "/caption-fonts.css": ("caption-fonts.css", "text/css"),
         "/caption-layout.js": ("caption-layout.js", "text/javascript"),
         "/freetype-caption.js": ("freetype-caption.js", "text/javascript"),
         "/freetype.js": ("freetype.js", "text/javascript"),
         "/freetype.wasm": ("freetype.wasm", "application/wasm"),
         "/freetype-license.txt": ("freetype-license.txt", "text/plain; charset=utf-8"),
         "/caption-font-license.txt": ("caption-font-license.txt", "text/plain; charset=utf-8"),
         "/render.js": ("render.js", "text/javascript"),
         "/crop.js": ("crop.js", "text/javascript"),
         "/exif.js": ("exif.js", "text/javascript"),
         "/editing.js": ("editing.js", "text/javascript"),
         "/fourcut-frames.js": ("fourcut-frames.js", "text/javascript"),
         "/fourcut.js": ("fourcut.js", "text/javascript"),
         "/receipt-export.js": ("receipt-export.js", "text/javascript"),
         "/footer.js": ("footer.js", "text/javascript"),
         "/noise64.bin": ("noise64.bin", "application/octet-stream"),
         "/editor.js": ("editor.js", "text/javascript"),
         "/sample.jpg": ("sample.jpg", "image/jpeg")}
for font_path in sorted(ASSETS.glob("caption-*.woff2")):
    FILES[f"/{font_path.name}"] = (font_path.name, "font/woff2")
BUNDLED_FONT_FILES = frozenset(path for path in FILES if path.endswith(".woff2"))
STICKERS_DIR = ASSETS / "stickers"
if STICKERS_DIR.is_dir():
    if (STICKERS_DIR / "manifest.json").is_file():
        FILES["/stickers/manifest.json"] = ("stickers/manifest.json", "application/json")
    for sticker_path in sorted(STICKERS_DIR.glob("*.png")):
        FILES[f"/stickers/{sticker_path.name}"] = (f"stickers/{sticker_path.name}", "image/png")
FRAMES_DIR = ASSETS / "frames"
if FRAMES_DIR.is_dir():
    if (FRAMES_DIR / "manifest.json").is_file():
        FILES["/frames/manifest.json"] = ("frames/manifest.json", "application/json")
    for frame_path in sorted(FRAMES_DIR.glob("*.png")):
        FILES[f"/frames/{frame_path.name}"] = (f"frames/{frame_path.name}", "image/png")


# Feed to the cutting position plus n=40, then cut. No line feeds.
FINAL_CUT = b"\x1dV\x42\x28"
# The XP-80T has dropped jobs sent on back-to-back connections, so the next job waits
# for a fixed pause plus an estimate of how long the previous one takes to print.
SETTLE_SECONDS = 1.0
PRINTER_MM_PER_SECOND = 200
# About 13 mm from print head to cutter plus about 2 mm of extra cut feed.
END_FEED_MM = 15


def busy_seconds(rows, settle=SETTLE_SECONDS):
    return settle + (rows * 25.4 / 203 + END_FEED_MM) / PRINTER_MM_PER_SECOND


_GEOCODE_CACHE: dict[tuple[float, float], str | None] = {}
_GEOCODE_LOCK = threading.Lock()


def reverse_geocode(lat: float, lon: float) -> str | None:
    key = (round(lat, 3), round(lon, 3))
    with _GEOCODE_LOCK:
        if key in _GEOCODE_CACHE:
            return _GEOCODE_CACHE[key]
    label = None
    try:
        url = (
            "https://nominatim.openstreetmap.org/reverse"
            f"?format=jsonv2&lat={lat:.5f}&lon={lon:.5f}&accept-language=ko&zoom=14"
        )
        req = urllib.request.Request(url, headers={"User-Agent": "thermal-photo-box/1.0"})
        with urllib.request.urlopen(req, timeout=2.0) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        addr = data.get("address") or {}
        parts = []
        for k in ("city", "province", "state", "county", "borough", "district", "suburb", "town", "village"):
            val = addr.get(k)
            if val and val not in parts:
                parts.append(val)
            if len(parts) >= 2:
                break
        if parts:
            label = " · ".join(parts)
        elif data.get("name"):
            label = str(data["name"])
    except Exception:
        label = None
    with _GEOCODE_LOCK:
        if len(_GEOCODE_CACHE) > 128:
            _GEOCODE_CACHE.clear()
        _GEOCODE_CACHE[key] = label
    return label


def job_strips(source, length):
    while length:
        size = min(length, ROW_BYTES * STRIP_ROWS)
        strip = source.read(size)
        if len(strip) != size:
            raise EOFError("truncated raster")
        yield b"\x1dv0\x00" + struct.pack("<HH", ROW_BYTES, size // ROW_BYTES) + strip
        length -= size
    yield FINAL_CUT


def load_fonts(directory):
    """Read operator-installed fonts: fonts.json plus caption-<id>-<weight>.woff2 files."""
    if directory is None:
        return [], {}
    directory = Path(directory)
    entries = json.loads((directory / "fonts.json").read_text(encoding="utf-8"))
    fonts, files = [], {}
    for entry in entries:
        name, family, label = entry["id"], entry["family"], entry["label"]
        weights, grid = entry["weights"], entry.get("gridPx")
        # These values end up in page markup and CSS, so only plain text is accepted.
        if not (re.fullmatch(r"[a-z0-9]+", name) and re.fullmatch(r"[A-Za-z0-9 ]+", family)
                and re.fullmatch(r"[^<>&\"'`\\]+", label) and weights
                and all(type(weight) is int and 1 <= weight <= 1000 for weight in weights)
                and (grid is None or type(grid) is int and grid > 0)):
            raise ValueError(f"invalid font entry: {name!r}")
        for weight in weights:
            filename = f"caption-{name}-{weight}.woff2"
            url = f"/{filename}"
            if url in BUNDLED_FONT_FILES or url in files:
                raise ValueError(f"font file name already in use: {filename}")
            if not (directory / filename).is_file():
                raise ValueError(f"missing font file: {filename}")
            files[url] = directory / filename
        fonts.append({"id": name, "label": label, "family": family, "weights": weights,
                      "gridPx": grid})
    return fonts, files


class PhotoServer(ThreadingHTTPServer):
    def __init__(self, address, printer=None, fonts_dir=None):
        self.fonts, self.font_files = load_fonts(fonts_dir)
        self.printer = printer
        self.print_lock = threading.Lock()
        self.ready_at = 0.0  # time.monotonic() before which no new job is sent
        super().__init__(address, Handler)

    def printer_busy(self):
        return self.print_lock.locked() or time.monotonic() < self.ready_at


class Handler(BaseHTTPRequestHandler):
    timeout = 15

    def headers_for(self, status, length, kind, cache="no-store"):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'; img-src 'self' blob:; frame-ancestors 'none'",
        )
        self.end_headers()

    def reply(self, status, body, kind, cache="no-store"):
        self.headers_for(status, len(body), kind, cache=cache)
        self.wfile.write(body)

    def message(self, status, **data):
        self.reply(status, json.dumps(data).encode(), "application/json")

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/profile":
            return self.message(200, width=WIDTH, dpi=203, virtual=self.server.printer is None)
        if path == "/api/reverse-geocode":
            qs = parse_qs(urlparse(self.path).query)
            try:
                lat = float(qs.get("lat", [""])[0])
                lon = float(qs.get("lon", [""])[0])
            except ValueError:
                return self.message(400, label=None)
            if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
                return self.message(400, label=None)
            return self.message(200, label=reverse_geocode(lat, lon))
        if path == "/api/printer-status":
            if self.server.printer is None:
                return self.message(200, mode="virtual", online=True)
            if self.server.printer_busy():
                return self.message(200, mode="lan", online=True, busy=True)
            try:
                with socket.create_connection(self.server.printer, timeout=1.0):
                    pass
            except OSError:
                return self.message(200, mode="lan", online=False)
            return self.message(200, mode="lan", online=True)
        if path == "/fonts.json":
            body = json.dumps(self.server.fonts, ensure_ascii=False).encode()
            return self.reply(200, body, "application/json")
        if path in self.server.font_files:
            return self.reply(200, self.server.font_files[path].read_bytes(), "font/woff2",
                              cache="public, max-age=31536000, immutable")
        if path not in FILES:
            return self.send_error(404)
        name, kind = FILES[path]
        cache = (
            "public, max-age=31536000, immutable"
            if kind in ("font/woff2", "application/wasm")
            else "no-store"
        )
        self.reply(200, (ASSETS / name).read_bytes(), kind, cache=cache)

    def do_POST(self):
        if self.path != "/api/print":
            return self.send_error(404)
        host, port = self.server.server_address
        origin = self.headers.get("Origin")
        authority = self.headers.get("Host")
        allowed_hosts = {f"{host}:{port}"}
        if host == "127.0.0.1":
            allowed_hosts.add(f"localhost:{port}")
        if authority not in allowed_hosts or (origin and origin != f"http://{authority}"):
            return self.send_error(403)
        if self.headers.get("Content-Type") != "application/octet-stream":
            return self.send_error(415)
        mode = "virtual" if self.server.printer is None else "lan"
        if self.headers.get("X-Print-Mode") != mode:
            return self.message(409, error="출력 모드가 변경되었습니다. 페이지를 새로고침하세요.")
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            return self.send_error(400)
        if length < ROW_BYTES or length % ROW_BYTES or self.headers.get("Transfer-Encoding"):
            return self.send_error(400)
        strips = job_strips(self.rfile, length)
        if self.server.printer is None:
            # Finish receiving before replying: browsers need not read a response mid-upload.
            with tempfile.TemporaryFile() as preview:
                try:
                    for data in strips:
                        preview.write(data)
                except (EOFError, TimeoutError):
                    return self.send_error(400)
                self.headers_for(200, preview.tell(), "application/octet-stream")
                preview.seek(0)
                shutil.copyfileobj(preview, self.wfile)
            return
        with self.server.print_lock:
            time.sleep(max(0.0, self.server.ready_at - time.monotonic()))
            try:
                printer = socket.create_connection(self.server.printer, timeout=8)
            except OSError:
                return self.message(503, error="프린터에 연결할 수 없습니다.")
            try:
                try:
                    with printer:
                        for data in strips:
                            printer.sendall(data)
                finally:
                    # A partly sent job may still be printing, so it delays the next one too.
                    self.server.ready_at = time.monotonic() + busy_seconds(length // ROW_BYTES)
            except (OSError, EOFError):
                return self.message(502, error="전송이 끊겼습니다. 재인쇄 전에 출력물을 확인하세요.")
        self.message(200, sent=True)


def lan_address(value):
    networks = ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8")
    address = ipaddress.IPv4Address(value)
    if not any(address in ipaddress.ip_network(net) for net in networks):
        raise argparse.ArgumentTypeError("use a private LAN or loopback IPv4 address")
    return str(address)


def listen_address(value):
    if ipaddress.IPv4Address(value) in TAILNET_IPV4:
        return value
    return lan_address(value)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bind", default="127.0.0.1", type=listen_address)
    parser.add_argument("--port", default=8080, type=int)
    parser.add_argument("--printer", type=lan_address, help="fixed printer IPv4 address (default: virtual)")
    parser.add_argument("--printer-port", type=int, default=9100)
    parser.add_argument("--fonts-dir", help="folder with fonts.json and extra WOFF2 fonts")
    args = parser.parse_args()
    printer = (args.printer, args.printer_port) if args.printer else None
    with PhotoServer((args.bind, args.port), printer, args.fonts_dir) as server:
        print(f"http://{args.bind}:{server.server_port} ({'LAN printer' if printer else 'virtual printer'})", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
