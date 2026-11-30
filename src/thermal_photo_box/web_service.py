"""Serve the photo editor and relay packed rasters with the Python standard library."""
import argparse
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import json
import os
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

from thermal_photo_box.accounts import AccountError, Accounts, SESSION_SECONDS, setup_url
from thermal_photo_box.slots import (MAX_SLOTS, MAX_UPLOAD_BYTES, PHOTO_ID, SLOT_ID, SlotError,
                                     SlotStore)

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
         "/session.js": ("session.js", "text/javascript"),
         "/account.js": ("account.js", "text/javascript"),
         "/slots.js": ("slots.js", "text/javascript"),
         "/account.css": ("account.css", "text/css"),
         "/login": ("login.html", "text/html; charset=utf-8"),
         "/setup": ("setup.html", "text/html; charset=utf-8"),
         "/auth.js": ("auth.js", "text/javascript"),
         "/auth.css": ("auth.css", "text/css"),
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


# What a visitor without a login may load.
PUBLIC_PATHS = frozenset(("/login", "/setup", "/auth.js", "/auth.css", "/receipt-tab.png",
                          "/receipt-touch.png", "/favicon.ico"))
MAX_PRINT_BYTES = 32 * 1024 * 1024
MAX_JSON_BYTES = 4096
HOME_ONLY_MESSAGE = "집 Wi-Fi에 연결하면 인쇄할 수 있습니다."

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


class Auth:
    """Login requirement for a service published behind a local reverse proxy."""

    def __init__(self, state_dir, public_origin, home_net="192.168.0.0/24"):
        self.public_origin = public_origin_value(public_origin)
        self.home_net = ipaddress.ip_network(home_net)
        self.secure = self.public_origin.startswith("https://")
        # The __Host- prefix keeps other subdomains from planting a session cookie.
        self.cookie = "__Host-tpb_session" if self.secure else "tpb_session"
        self.accounts = Accounts(state_dir)
        self.slots = SlotStore(state_dir)

    def set_cookie(self, token, max_age=SESSION_SECONDS):
        value = f"{self.cookie}={token}; Path=/; Max-Age={max_age}; HttpOnly; SameSite=Lax"
        return value + "; Secure" if self.secure else value


def public_origin_value(value):
    parsed = urlparse(value)
    local = parsed.hostname in ("127.0.0.1", "localhost")
    if (not parsed.netloc or parsed.path or parsed.query or parsed.fragment
            or not (parsed.scheme == "https" or parsed.scheme == "http" and local)):
        raise ValueError("public origin must look like https://host without a path")
    return value


class PhotoServer(ThreadingHTTPServer):
    def __init__(self, address, printer=None, fonts_dir=None, auth=None):
        self.auth = auth
        self.fonts, self.font_files = load_fonts(fonts_dir)
        self.printer = printer
        self.print_lock = threading.Lock()
        self.ready_at = 0.0  # time.monotonic() before which no new job is sent
        super().__init__(address, Handler)

    def printer_busy(self):
        return self.print_lock.locked() or time.monotonic() < self.ready_at


class Handler(BaseHTTPRequestHandler):
    timeout = 15
    server_version = "thermal-photo-box"
    sys_version = ""

    def headers_for(self, status, length, kind, cache="no-store", cookie=None):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'; img-src 'self' blob:; frame-ancestors 'none'",
        )
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()

    def reply(self, status, body, kind, cache="no-store", cookie=None):
        self.headers_for(status, len(body), kind, cache=cache, cookie=cookie)
        self.wfile.write(body)

    def message(self, status, cookie=None, **data):
        self.reply(status, json.dumps(data).encode(), "application/json", cookie=cookie)

    def redirect(self, location):
        self.send_response(303)
        self.send_header("Location", location)
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def refuse(self, status, error, limit=64 * 1024):
        """Reply to a request whose body was not read, draining it so the reply arrives."""
        try:
            remaining = min(int(self.headers.get("Content-Length") or 0), limit)
            while remaining > 0:
                data = self.rfile.read(min(remaining, 65536))
                if not data:
                    break
                remaining -= len(data)
        except (ValueError, OSError):
            pass
        self.message(status, error=error)

    def session_token(self):
        auth = self.server.auth
        cookies = SimpleCookie()
        try:
            cookies.load(self.headers.get("Cookie", ""))
        except CookieError:
            return None
        morsel = cookies.get(auth.cookie)
        return morsel.value if morsel else None

    def current_user(self):
        return self.server.auth.accounts.session_user(self.session_token())

    def client_address_seen(self):
        """The visitor's address as reported by the proxy on this machine."""
        peer = self.client_address[0]
        if not ipaddress.ip_address(peer).is_loopback:
            return peer
        # The proxy appends the address it saw; earlier entries are not trusted.
        forwarded = ",".join(self.headers.get_all("X-Forwarded-For") or [])
        return forwarded.rsplit(",", 1)[-1].strip()

    def at_home(self):
        if self.server.auth is None:
            return True
        try:
            address = ipaddress.ip_address(self.client_address_seen())
        except ValueError:
            return False
        return address in self.server.auth.home_net

    def unprotected_proxy(self):
        # Without accounts the service is for direct local use only, never behind a proxy.
        return self.server.auth is None and self.headers.get("X-Forwarded-For") is not None

    def do_GET(self):
        if self.unprotected_proxy():
            return self.send_error(403)
        path = self.path.split("?", 1)[0]
        auth = self.server.auth
        user = cookie = None
        if auth is not None and path not in PUBLIC_PATHS:
            user = self.current_user()
            if user is None:
                if path == "/":
                    return self.redirect("/login")
                return self.message(401, error="로그인이 필요합니다.")
            if path in ("/", "/api/me"):
                cookie = auth.set_cookie(self.session_token())
        if path == "/api/me":
            if auth is None:
                return self.message(200, auth=False, home=True)
            return self.message(200, cookie=cookie, auth=True, home=self.at_home(), **user)
        if path == "/api/slots" or path.startswith("/api/slots/"):
            return self.get_slots(path, user)
        if path == "/api/admin/users":
            if user is None or user["role"] != "admin":
                return self.message(403, error="관리자만 사용할 수 있습니다.")
            return self.message(200, users=auth.accounts.list_users())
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
            status = self.printer_status()
            if auth is not None:
                status["home"] = self.at_home()
            return self.message(200, **status)
        if path == "/fonts.json":
            body = json.dumps(self.server.fonts, ensure_ascii=False).encode()
            return self.reply(200, body, "application/json")
        # Signed-in assets may be cached by the browser but not by anything shared.
        shared = "public" if auth is None else "private"
        if path in self.server.font_files:
            return self.reply(200, self.server.font_files[path].read_bytes(), "font/woff2",
                              cache=f"{shared}, max-age=31536000, immutable")
        if path not in FILES:
            return self.send_error(404)
        name, kind = FILES[path]
        cache = (
            f"{shared}, max-age=31536000, immutable"
            if kind in ("font/woff2", "application/wasm")
            else "no-store"
        )
        self.reply(200, (ASSETS / name).read_bytes(), kind, cache=cache, cookie=cookie)

    def printer_status(self):
        if self.server.printer is None:
            return {"mode": "virtual", "online": True}
        if not self.at_home():
            # Someone who cannot print has no reason to make the server probe the printer.
            return {"mode": "lan", "online": False}
        if self.server.printer_busy():
            return {"mode": "lan", "online": True, "busy": True}
        try:
            with socket.create_connection(self.server.printer, timeout=1.0):
                pass
        except OSError:
            return {"mode": "lan", "online": False}
        return {"mode": "lan", "online": True}

    def get_slots(self, path, user):
        if user is None:
            return self.send_error(404)
        store = self.server.auth.slots
        if path == "/api/slots":
            return self.message(200, slots=store.list(user["id"]), limit=MAX_SLOTS)
        match = re.fullmatch(f"/api/slots/({SLOT_ID})(?:/(thumb)|/photos/({PHOTO_ID}))?", path)
        if not match:
            return self.send_error(404)
        slot_id, thumb, photo = match.groups()
        name = "thumb.jpg" if thumb else f"{photo}.jpg" if photo else "state.json"
        try:
            body = store.read(user["id"], slot_id, name)
        except SlotError as error:
            return self.message(error.status, error=error.message)
        self.reply(200, body, "application/json" if name == "state.json" else "image/jpeg")

    def read_body(self, limit):
        """Return the whole request body, or None after replying with why it was refused."""
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            length = -1
        if length < 0 or self.headers.get("Transfer-Encoding"):
            self.message(400, error="요청 형식이 올바르지 않습니다.")
            return None
        if length > limit:
            self.refuse(413, "저장하거나 보낼 수 있는 크기를 넘었습니다.", limit=2 * limit)
            return None
        body = self.rfile.read(length)
        if len(body) != length:
            self.message(400, error="요청이 중간에 끊겼습니다.")
            return None
        return body

    def read_json(self):
        if self.headers.get("Content-Type") != "application/json":
            self.refuse(415, "요청 형식이 올바르지 않습니다.")
            return None
        body = self.read_body(MAX_JSON_BYTES)
        if body is None:
            return None
        try:
            data = json.loads(body)
        except (ValueError, RecursionError):
            data = None
        if not isinstance(data, dict):
            self.message(400, error="요청 형식이 올바르지 않습니다.")
            return None
        return data

    def change(self):
        """Gate every request that changes something, then route it."""
        if self.unprotected_proxy():
            return self.send_error(403)
        auth = self.server.auth
        if auth is None:
            if self.command == "POST" and self.path == "/api/print":
                return self.print_job()
            return self.send_error(404)
        if self.headers.get("Origin") != auth.public_origin:
            return self.refuse(403, "허용되지 않은 요청입니다.")
        try:
            if self.command == "POST" and self.path in ("/api/login", "/api/setup",
                                                        "/api/setup/check"):
                return self.sign_in()
            user = self.current_user()
            if user is None:
                return self.refuse(401, "로그인이 필요합니다.")
            if self.command == "POST" and self.path == "/api/print":
                return self.print_job()
            if self.command == "POST" and self.path == "/api/logout":
                auth.accounts.logout(self.session_token())
                return self.message(200, cookie=auth.set_cookie("", max_age=0), ok=True)
            if self.path == "/api/slots" or self.path.startswith("/api/slots/"):
                return self.change_slots(user)
            if self.command == "POST" and self.path.startswith("/api/admin/"):
                return self.administer(user)
            return self.send_error(404)
        except (AccountError, SlotError) as error:
            return self.message(error.status, error=error.message)

    do_POST = do_PUT = do_DELETE = change

    def sign_in(self):
        auth = self.server.auth
        data = self.read_json()
        if data is None:
            return
        agent = self.headers.get("User-Agent")
        if self.path == "/api/setup/check":
            return self.message(200, username=auth.accounts.link_username(data.get("code")))
        if self.path == "/api/setup":
            token = auth.accounts.complete_setup(data.get("code"), data.get("password"), agent)
        else:
            token = auth.accounts.login(data.get("username"), data.get("password"),
                                        self.client_address_seen(), agent)
        self.message(200, cookie=auth.set_cookie(token), ok=True)

    def change_slots(self, user):
        store = self.server.auth.slots
        match = re.fullmatch(f"/api/slots(?:/({SLOT_ID}))?", self.path)
        slot_id = match.group(1) if match else None
        if match and self.command == "DELETE" and slot_id:
            store.delete(user["id"], slot_id)
            return self.message(200, ok=True)
        saving = self.command == "POST" and not slot_id or self.command == "PUT" and slot_id
        if not (match and saving):
            return self.refuse(404, "요청한 기능이 없습니다.")
        if self.headers.get("Content-Type") != "application/octet-stream":
            return self.refuse(415, "요청 형식이 올바르지 않습니다.", limit=MAX_UPLOAD_BYTES)
        body = self.read_body(MAX_UPLOAD_BYTES)
        if body is None:
            return
        saved = store.save(user["id"], body, slot_id)
        self.message(200 if slot_id else 201, **saved)

    def administer(self, user):
        auth = self.server.auth
        if user["role"] != "admin":
            return self.refuse(403, "관리자만 사용할 수 있습니다.")
        if self.path == "/api/admin/users":
            data = self.read_json()
            if data is None:
                return
            _, code = auth.accounts.create_user(data.get("username"))
            return self.message(201, link=setup_url(auth.public_origin, code))
        match = re.fullmatch(f"/api/admin/users/({SLOT_ID})/(reset|disable|enable)", self.path)
        if not match:
            return self.refuse(404, "요청한 기능이 없습니다.")
        if self.read_json() is None:
            return
        user_id, action = match.groups()
        if action == "reset":
            code = auth.accounts.reset(user_id)
            return self.message(200, link=setup_url(auth.public_origin, code))
        auth.accounts.set_disabled(user_id, action == "disable")
        self.message(200, ok=True)

    def print_job(self):
        if not self.at_home():
            return self.refuse(403, HOME_ONLY_MESSAGE, limit=MAX_PRINT_BYTES)
        if self.server.auth is None:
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
        if (not ROW_BYTES <= length <= MAX_PRINT_BYTES or length % ROW_BYTES
                or self.headers.get("Transfer-Encoding")):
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
    parser.add_argument("--state-dir", help="folder for accounts and saved slots; requires login")
    parser.add_argument("--public-origin", help="address visitors use, e.g. https://photos.example")
    parser.add_argument("--home-net", default="192.168.0.0/24",
                        help="visitor addresses that may print when login is required")
    args = parser.parse_args()
    if bool(args.state_dir) != bool(args.public_origin):
        parser.error("--state-dir and --public-origin are used together")
    printer = (args.printer, args.printer_port) if args.printer else None
    os.umask(0o077)
    auth = Auth(args.state_dir, args.public_origin, args.home_net) if args.state_dir else None
    with PhotoServer((args.bind, args.port), printer, args.fonts_dir, auth) as server:
        print(f"http://{args.bind}:{server.server_port} ({'LAN printer' if printer else 'virtual printer'})", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
