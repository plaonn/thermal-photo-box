from contextlib import contextmanager, redirect_stdout
from http.client import HTTPConnection
import io
import json
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

from thermal_photo_box import accounts as accounts_module
from thermal_photo_box import slots as slots_module
from thermal_photo_box.accounts import AccountError, Accounts, Throttle
from thermal_photo_box.slots import SlotError, SlotStore
from thermal_photo_box.web_service import Auth, PhotoServer, ROW_BYTES, public_origin_value

ORIGIN = "https://photos.test"
HOME = "192.168.0.50"
AWAY = "203.0.113.7"
PASSWORD = "correct horse battery"
PHOTO = "a" * 32
JPEG = b"\xff\xd8\xff\xe0 photo bytes"


class Clock:
    def __init__(self):
        self.now = 1_000_000.0

    def __call__(self):
        return self.now


def upload(photo_ids=(PHOTO,), blob=JPEG, mode="instant"):
    manifest = json.dumps({
        "state": {"version": 1, "mode": mode,
                  "instant": [{"sourceId": name} for name in photo_ids],
                  "fourcut": {"photos": [None] * 4}},
        "photos": [{"id": name, "size": len(blob), "exif": {"gps": None}} for name in photo_ids],
        "thumbSize": len(JPEG),
    }).encode()
    return struct.pack(">I", len(manifest)) + manifest + JPEG + blob * len(photo_ids)


class Site:
    def __init__(self, server):
        self.server = server
        self.auth = server.auth

    def request(self, method, path, body=None, cookie=None, origin=ORIGIN, source=AWAY,
                headers=()):
        sent = dict(headers)
        if cookie:
            sent["Cookie"] = cookie
        if origin and method != "GET":
            sent["Origin"] = origin
        if source:
            sent["X-Forwarded-For"] = source
        if isinstance(body, dict):
            body = json.dumps(body).encode()
            sent.setdefault("Content-Type", "application/json")
        elif body is not None:
            sent.setdefault("Content-Type", "application/octet-stream")
        connection = HTTPConnection(*self.server.server_address, timeout=5)
        try:
            connection.request(method, path, body=body, headers=sent)
            response = connection.getresponse()
            data = response.read()
            if response.headers.get("Content-Type") == "application/json":
                data = json.loads(data)
            return response.status, data, response.headers
        finally:
            connection.close()

    def finish_setup(self, code, password=PASSWORD):
        status, _, headers = self.request("POST", "/api/setup",
                                          {"code": code, "password": password})
        assert status == 200, status
        return headers["Set-Cookie"].split(";")[0]

    def account(self, name="엄마", role="family"):
        _, code = self.auth.accounts.create_user(name, role)
        return self.finish_setup(code)


@contextmanager
def site(printer=None):
    with TemporaryDirectory() as state:
        with PhotoServer(("127.0.0.1", 0), printer, auth=Auth(state, ORIGIN)) as server:
            thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
            thread.start()
            try:
                yield Site(server)
            finally:
                server.shutdown()
                thread.join()


class AccessTest(unittest.TestCase):
    def test_only_the_login_page_is_public(self):
        with site() as web:
            for path in ("/login", "/setup", "/auth.js", "/auth.css"):
                self.assertEqual(web.request("GET", path)[0], 200, path)
            status, _, headers = web.request("GET", "/", source=HOME)
            self.assertEqual((status, headers["Location"]), (303, "/login"))
            for path in ("/editor.js", "/index.html", "/fonts.json", "/api/me", "/api/profile",
                         "/api/slots", "/api/reverse-geocode?lat=37&lon=127",
                         "/api/printer-status", "/api/admin/users"):
                self.assertEqual(web.request("GET", path, source=HOME)[0], 401, path)
            self.assertEqual(web.request("POST", "/api/print", b"x" * ROW_BYTES, source=HOME)[0],
                             401)
            self.assertEqual(web.request("POST", "/api/slots", upload(), source=HOME)[0], 401)

    def test_session_cookie_and_logout(self):
        with site() as web:
            _, code = web.auth.accounts.create_user("엄마")
            status, _, headers = web.request("POST", "/api/setup",
                                             {"code": code, "password": PASSWORD})
            cookie = headers["Set-Cookie"]
            for part in ("__Host-tpb_session=", "HttpOnly", "Secure", "SameSite=Lax", "Path=/",
                         "Max-Age=7776000"):
                self.assertIn(part, cookie)
            cookie = cookie.split(";")[0]
            status, me, headers = web.request("GET", "/api/me", cookie=cookie)
            self.assertEqual((status, me["username"], me["role"], me["home"]),
                             (200, "엄마", "family", False))
            self.assertIn("Max-Age=7776000", headers["Set-Cookie"])
            self.assertEqual(web.request("GET", "/", cookie=cookie)[0], 200)
            status, _, headers = web.request("GET", "/editor.js", cookie=cookie)
            self.assertEqual(status, 200)
            self.assertEqual(web.request("POST", "/api/logout", {}, cookie=cookie)[0], 200)
            self.assertEqual(web.request("GET", "/api/me", cookie=cookie)[0], 401)

    def test_changes_need_the_public_origin(self):
        with site() as web:
            cookie = web.account()
            login = {"username": "엄마", "password": PASSWORD}
            for origin in (None, "https://evil.test", "http://photos.test"):
                self.assertEqual(web.request("POST", "/api/login", login, origin=origin)[0], 403)
                self.assertEqual(web.request("POST", "/api/slots", upload(), cookie=cookie,
                                             origin=origin)[0], 403)
            self.assertEqual(web.request("POST", "/api/login", login)[0], 200)

    def test_only_home_visitors_print(self):
        with site() as web:
            cookie = web.account()
            raster = bytes(ROW_BYTES)
            sent = {"cookie": cookie, "headers": {"X-Print-Mode": "virtual"}}
            for source, home in ((HOME, True), ("192.168.0.1", True), (AWAY, False),
                                 ("192.168.1.20", False), ("10.66.66.2", False),
                                 (f"{HOME}, {AWAY}", False), (f"{AWAY}, {HOME}", True),
                                 ("nonsense", False), (None, False)):
                status, body, _ = web.request("POST", "/api/print", raster, source=source, **sent)
                self.assertEqual(status, 200 if home else 403, source)
                status, body, _ = web.request("GET", "/api/printer-status", cookie=cookie,
                                              source=source)
                self.assertEqual(body["home"], home, source)

    def test_remote_status_does_not_probe_the_printer(self):
        with site(printer=("192.0.2.1", 9100)) as web:
            cookie = web.account()
            web.server.printer_busy = lambda: self.fail("a remote visitor reached the printer")
            body = web.request("GET", "/api/printer-status", cookie=cookie)[1]
            self.assertEqual(body, {"mode": "lan", "online": False, "home": False})

    def test_without_accounts_a_proxied_request_is_refused(self):
        with PhotoServer(("127.0.0.1", 0)) as server:
            thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
            thread.start()
            try:
                web = Site(server)
                self.assertEqual(web.request("GET", "/", source=HOME)[0], 403)
                self.assertEqual(web.request("POST", "/api/print", b"x", source=HOME)[0], 403)
                status, me, _ = web.request("GET", "/api/me", source=None)
                self.assertEqual((status, me), (200, {"auth": False, "home": True}))
                self.assertEqual(web.request("GET", "/api/slots", source=None)[0], 404)
            finally:
                server.shutdown()
                thread.join()

    def test_public_origin_must_be_https_or_local(self):
        for value in ("https://photos.test", "http://127.0.0.1:9474", "http://localhost:1"):
            self.assertEqual(public_origin_value(value), value)
        for value in ("http://photos.test", "https://photos.test/", "photos.test"):
            with self.assertRaises(ValueError):
                public_origin_value(value)


class AccountTest(unittest.TestCase):
    def test_setup_link_is_single_use_and_survives_opening_and_bad_input(self):
        with site() as web:
            _, code = web.auth.accounts.create_user("dad")
            for _ in range(2):
                status, body, _ = web.request("POST", "/api/setup/check", {"code": code})
                self.assertEqual((status, body), (200, {"username": "dad"}))
            self.assertEqual(web.request("POST", "/api/setup",
                                         {"code": code, "password": "short"})[0], 400)
            web.finish_setup(code)
            self.assertEqual(web.request("POST", "/api/setup",
                                         {"code": code, "password": PASSWORD})[0], 404)
            self.assertEqual(web.request("POST", "/api/setup/check", {"code": code})[0], 404)

    def test_expiry_reissue_reset_and_disable(self):
        with TemporaryDirectory() as state:
            clock = Clock()
            store = Accounts(state, clock=clock)
            user_id, first = store.create_user("Dad")
            second = store.reset(user_id)
            with self.assertRaises(AccountError):
                store.link_username(first)
            clock.now += 72 * 3600 + 1
            with self.assertRaises(AccountError):
                store.complete_setup(second, PASSWORD, "")
            self.assertEqual(store.list_users()[0]["status"], "pending")
            token = store.complete_setup(store.reset(user_id), PASSWORD, "")
            self.assertEqual(store.session_user(token)["username"], "dad")
            self.assertEqual(store.list_users()[0]["status"], "active")

            code = store.reset(user_id)
            self.assertIsNone(store.session_user(token))
            with self.assertRaises(AccountError):
                store.login("dad", PASSWORD, HOME, "")
            token = store.complete_setup(code, PASSWORD + "!", "")

            store.set_disabled(user_id, True)
            self.assertIsNone(store.session_user(token))
            with self.assertRaises(AccountError):
                store.login("dad", PASSWORD + "!", HOME, "")
            with self.assertRaises(AccountError):
                store.reset(user_id)
            store.set_disabled(user_id, False)
            self.assertIsNone(store.session_user(token))
            self.assertTrue(store.login("DAD", PASSWORD + "!", HOME, ""))

    def test_session_lasts_ninety_days_since_last_use(self):
        with TemporaryDirectory() as state:
            clock = Clock()
            store = Accounts(state, clock=clock)
            _, code = store.create_user("dad")
            token = store.complete_setup(code, PASSWORD, "")
            for _ in range(3):
                clock.now += 89 * 86400
                self.assertIsNotNone(store.session_user(token))
            clock.now += 91 * 86400
            self.assertIsNone(store.session_user(token))

    def test_secrets_are_stored_only_as_hashes(self):
        with TemporaryDirectory() as state:
            store = Accounts(state)
            _, used = store.create_user("dad")
            token = store.complete_setup(used, PASSWORD, "")
            _, pending = store.create_user("mom")
            raw = (Path(state) / "accounts.sqlite3").read_bytes()
            for secret in (PASSWORD, token, pending):
                self.assertNotIn(secret.encode(), raw)
            self.assertEqual((Path(state) / "accounts.sqlite3").stat().st_mode & 0o777, 0o600)

    def test_repeated_failures_are_delayed_per_account_and_address(self):
        clock = Clock()
        throttle = Throttle(clock=clock)
        for _ in range(5):
            throttle.attempt(AWAY, "dad")
        with self.assertRaises(AccountError) as caught:
            throttle.attempt(AWAY, "dad")
        self.assertEqual(caught.exception.status, 429)
        throttle.attempt(HOME, "dad")  # Another address cannot be locked out by this one.
        clock.now += Throttle.WINDOW
        throttle.attempt(AWAY, "dad")
        for index in range(19):
            throttle.attempt(AWAY, f"guess{index}")
        with self.assertRaises(AccountError):
            throttle.attempt(AWAY, "one more")

    def test_admin_manages_family_accounts_over_http(self):
        with site() as web:
            admin = web.account("boss", "admin")
            status, body, _ = web.request("POST", "/api/admin/users", {"username": "엄마"},
                                          cookie=admin)
            self.assertEqual(status, 201)
            self.assertTrue(body["link"].startswith(ORIGIN + "/setup#"))
            family = web.finish_setup(body["link"].split("#")[1])
            self.assertEqual(web.request("POST", "/api/admin/users", {"username": "엄마"},
                                         cookie=admin)[0], 409)
            for call in (("GET", "/api/admin/users", None),
                         ("POST", "/api/admin/users", {"username": "friend"})):
                self.assertEqual(web.request(*call, cookie=family)[0], 403)
            users = web.request("GET", "/api/admin/users", cookie=admin)[1]["users"]
            ids = {user["username"]: user["id"] for user in users}
            self.assertEqual(web.request("POST", f"/api/admin/users/{ids['boss']}/disable", {},
                                         cookie=admin)[0], 403)
            path = f"/api/admin/users/{ids['엄마']}"
            self.assertEqual(web.request("POST", path + "/disable", {}, cookie=admin)[0], 200)
            self.assertEqual(web.request("GET", "/api/me", cookie=family)[0], 401)
            self.assertEqual(web.request("POST", path + "/enable", {}, cookie=admin)[0], 200)
            status, body, _ = web.request("POST", path + "/reset", {}, cookie=admin)
            self.assertEqual(status, 200)
            self.assertIn("/setup#", body["link"])

    def test_server_command_creates_and_recovers_an_admin(self):
        with TemporaryDirectory() as state:
            codes = []
            for command in ("create-admin", "reset"):
                output = io.StringIO()
                with redirect_stdout(output):
                    accounts_module.main(["--state-dir", state, "--public-origin", ORIGIN,
                                          command, "boss"])
                codes.append(output.getvalue().strip().rsplit("#", 1)[1])
            store = Accounts(state)
            with self.assertRaises(AccountError):
                store.link_username(codes[0])
            self.assertEqual(store.link_username(codes[1]), "boss")
            self.assertEqual(store.list_users()[0]["role"], "admin")


class SlotTest(unittest.TestCase):
    def test_crud_over_http_is_private_to_the_account(self):
        with site() as web:
            owner, other = web.account("owner"), web.account("other", "admin")
            status, saved, _ = web.request("POST", "/api/slots", upload(), cookie=owner)
            self.assertEqual((status, saved["photoCount"], saved["mode"]), (201, 1, "instant"))
            path = f"/api/slots/{saved['id']}"
            listing = web.request("GET", "/api/slots", cookie=owner)[1]
            self.assertEqual([slot["id"] for slot in listing["slots"]], [saved["id"]])
            self.assertEqual(listing["limit"], 10)
            document = web.request("GET", path, cookie=owner)[1]
            self.assertEqual(document["photos"], [{"id": PHOTO, "exif": {"gps": None}}])
            status, data, headers = web.request("GET", f"{path}/photos/{PHOTO}", cookie=owner)
            self.assertEqual((status, data, headers["Cache-Control"]), (200, JPEG, "no-store"))
            self.assertEqual(web.request("GET", f"{path}/thumb", cookie=owner)[1], JPEG)
            status, updated, _ = web.request("PUT", path, upload(("b" * 32, "c" * 32),
                                                                 mode="fourcut"), cookie=owner)
            self.assertEqual((status, updated["id"], updated["photoCount"]),
                             (200, saved["id"], 2))
            self.assertEqual(web.request("GET", f"{path}/photos/{PHOTO}", cookie=owner)[0], 404)

            self.assertEqual(web.request("GET", "/api/slots", cookie=other)[1]["slots"], [])
            for method, body in (("GET", None), ("PUT", upload()), ("DELETE", None)):
                self.assertEqual(web.request(method, path, body, cookie=other)[0], 404, method)
            for bad in (path + "/photos/../meta.json", "/api/slots/../../accounts.sqlite3"):
                self.assertEqual(web.request("GET", bad, cookie=owner)[0], 404, bad)

            self.assertEqual(web.request("DELETE", path, cookie=owner)[0], 200)
            self.assertEqual(web.request("GET", path, cookie=owner)[0], 404)

    def test_invalid_uploads_are_refused(self):
        with TemporaryDirectory() as state:
            store = SlotStore(state)
            good = upload()
            for body in (b"", b"\0\0\0\x02{}", good[:-1], good + b"x",
                         upload(blob=b"<svg/>"), upload(("../" + "a" * 29,)),
                         upload((PHOTO, PHOTO))):
                with self.assertRaises(SlotError) as caught:
                    store.save("user", body)
                self.assertEqual(caught.exception.status, 400)
            with self.assertRaises(SlotError) as caught:
                store.save("user", upload(tuple(f"{i:032x}" for i in range(25))))
            self.assertEqual(caught.exception.status, 413)
            self.assertEqual(store.list("user"), [])

    def test_limits_keep_the_previous_slot(self):
        with TemporaryDirectory() as state:
            store = SlotStore(state)
            ids = [store.save("user", upload())["id"] for _ in range(10)]
            with self.assertRaises(SlotError) as caught:
                store.save("user", upload())
            self.assertEqual(caught.exception.status, 409)
            store.save("user", upload(), ids[0])
            before = store.read("user", ids[0], "state.json")
            for name, value in (("MAX_TOTAL_BYTES", 10), ("MIN_FREE_BYTES", 1 << 60)):
                with patch.object(slots_module, name, value):
                    with self.assertRaises(SlotError) as caught:
                        store.save("user", upload(("b" * 32,)), ids[0])
                    self.assertEqual(caught.exception.status, 507)
            with patch("pathlib.Path.write_bytes", side_effect=OSError):
                with self.assertRaises(SlotError):
                    store.save("user", upload(("b" * 32,)), ids[0])
            self.assertEqual(store.read("user", ids[0], "state.json"), before)
            self.assertEqual(len(store.list("user")), 10)

    def test_interrupted_saves_are_recovered_at_startup(self):
        with TemporaryDirectory() as state:
            store = SlotStore(state)
            slot = store.save("user", upload())["id"]
            home = Path(state) / "slots" / "user"
            (home / slot).rename(home / f".old-{slot}")
            (home / f".tmp-{slot}").mkdir()
            restored = SlotStore(state)
            self.assertEqual([entry["id"] for entry in restored.list("user")], [slot])
            self.assertEqual(sorted(path.name for path in home.iterdir()), [slot])


if __name__ == "__main__":
    unittest.main()
