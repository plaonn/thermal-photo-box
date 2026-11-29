from contextlib import contextmanager
from http.client import HTTPConnection
import json
import socket
from threading import Thread
import time
import unittest
from unittest.mock import patch

from thermal_photo_box.web_service import FINAL_CUT, PhotoServer, ROW_BYTES, busy_seconds


@contextmanager
def serve(printer=None, fonts_dir=None):
    with PhotoServer(("127.0.0.1", 0), printer, fonts_dir) as server:
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        try:
            yield server.server_address
        finally:
            server.shutdown()
            thread.join()


def post(address, raster, mode="virtual", **headers):
    conn = HTTPConnection(*address, timeout=3)
    try:
        conn.request("POST", "/api/print", raster, {
            "Content-Type": "application/octet-stream", "X-Print-Mode": mode, **headers})
        response = conn.getresponse()
        return response.status, response.read()
    finally:
        conn.close()


class PrinterRelayTest(unittest.TestCase):
    def test_virtual_matches_loopback_printer_across_strip_boundary(self):
        first = bytes(range(ROW_BYTES)) * 256
        last = bytes(reversed(range(ROW_BYTES)))
        expected = b"\x1dv0\x00\x48\x00\x00\x01" + first + b"\x1dv0\x00\x48\x00\x01\x00" + last + FINAL_CUT
        with serve() as address:
            self.assertEqual(post(address, first + last), (200, expected))

        with socket.create_server(("127.0.0.1", 0)) as listener:
            listener.settimeout(2)
            with serve(listener.getsockname()) as address:
                self.assertEqual(post(address, first + last, "lan")[0], 200)
            peer, _ = listener.accept()
            with peer, peer.makefile("rb") as stream:
                self.assertEqual(stream.read(), expected)

    def test_busy_time_grows_with_job_length(self):
        self.assertAlmostEqual(busy_seconds(0), 1.075)
        self.assertAlmostEqual(busy_seconds(1624) - busy_seconds(0), 1.016, places=3)

    def test_job_ends_with_cut_feed_and_no_line_feeds(self):
        self.assertEqual(FINAL_CUT, bytes.fromhex("1d 56 42 28"))

    def test_next_job_waits_but_first_reply_does_not(self):
        arrivals = []
        with socket.create_server(("127.0.0.1", 0)) as listener, patch(
                "thermal_photo_box.web_service.busy_seconds", return_value=0.4):
            listener.settimeout(2)
            with serve(listener.getsockname()) as address:
                for _ in range(2):
                    start = time.monotonic()
                    self.assertEqual(post(address, bytes(ROW_BYTES), "lan")[0], 200)
                    arrivals.append((start, time.monotonic()))
        (first_start, first_end), (_, second_end) = arrivals
        self.assertLess(first_end - first_start, 0.3)
        self.assertGreaterEqual(second_end - first_end, 0.35)

    def test_status_during_wait_is_busy_without_connecting(self):
        with socket.create_server(("127.0.0.1", 0)) as listener:
            with serve(listener.getsockname()) as address:
                self.assertEqual(post(address, bytes(ROW_BYTES), "lan")[0], 200)
                with patch("thermal_photo_box.web_service.socket.create_connection",
                           wraps=socket.create_connection) as connect:
                    conn = HTTPConnection(*address, timeout=3)
                    try:
                        conn.request("GET", "/api/printer-status")
                        body = json.loads(conn.getresponse().read())
                    finally:
                        conn.close()
                    self.assertEqual(body, {"mode": "lan", "online": True, "busy": True})
                    self.assertTrue(all(call.args[0] == address for call in connect.call_args_list))

    def test_partly_sent_job_delays_the_next_but_failed_connection_does_not(self):
        class BrokenPrinter:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def sendall(self, data):
                raise OSError("cut off")

        real_connect = socket.create_connection
        printer = ("127.0.0.1", 9)
        for connected, status in ((True, 502), (False, 503)):
            def connect(target, *args, **kwargs):
                if target != printer:
                    return real_connect(target, *args, **kwargs)
                if connected:
                    return BrokenPrinter()
                raise OSError("offline")

            with PhotoServer(("127.0.0.1", 0), printer) as server:
                thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
                thread.start()
                try:
                    with patch("thermal_photo_box.web_service.socket.create_connection", connect):
                        self.assertEqual(post(server.server_address, bytes(ROW_BYTES), "lan")[0], status)
                finally:
                    server.shutdown()
                    thread.join()
            self.assertEqual(server.ready_at > time.monotonic(), connected)

    def test_long_job_has_only_one_final_feed(self):
        strip = bytes(range(72)) * 256
        command = b"\x1dv0\x00\x48\x00\x00\x01" + strip
        with serve() as address:
            self.assertEqual(post(address, strip * 17), (200, command * 17 + FINAL_CUT))

    def test_invalid_requests_never_reach_printer(self):
        raster = bytes(ROW_BYTES)
        with serve(("127.0.0.1", 9100)) as address, patch("thermal_photo_box.web_service.socket.create_connection", wraps=socket.create_connection) as connect:
            self.assertEqual(post(address, raster)[0], 409)
            for bad in (b"", b"x", bytes(ROW_BYTES + 1)):
                self.assertEqual(post(address, bad, "lan")[0], 400)
            self.assertEqual(post(address, raster, "lan", Origin="http://example.invalid")[0], 403)
            self.assertEqual(post(address, raster, "lan", Host="example.invalid")[0], 403)
            self.assertEqual(post(address, raster, "lan", **{"Content-Type": "text/plain"})[0], 415)
            self.assertTrue(all(call.args[0] == address for call in connect.call_args_list))

    def test_font_assets_are_cacheable_with_version_query(self):
        with serve() as address:
            conn = HTTPConnection(*address, timeout=3)
            try:
                conn.request("GET", "/caption-mono-400.woff2?v=2")
                resp = conn.getresponse()
                body = resp.read()
                self.assertEqual(resp.status, 200)
                self.assertGreater(len(body), 1000)
                self.assertEqual(resp.getheader("Content-Type"), "font/woff2")
                self.assertIn("immutable", resp.getheader("Cache-Control", ""))

                conn.request("GET", "/caption-fonts.css")
                css_resp = conn.getresponse()
                css_resp.read()
                self.assertEqual(css_resp.status, 200)
                self.assertEqual(css_resp.getheader("Cache-Control"), "no-store")

                conn.request("GET", "/fourcut-frames.js")
                js_resp = conn.getresponse()
                js_resp.read()
                self.assertEqual(js_resp.status, 200)
                self.assertEqual(js_resp.getheader("Content-Type"), "text/javascript")

                conn.request("GET", "/receipt-export.js")
                exp_resp = conn.getresponse()
                exp_resp.read()
                self.assertEqual(exp_resp.status, 200)
                self.assertEqual(exp_resp.getheader("Content-Type"), "text/javascript")

                conn.request("GET", "/frames/manifest.json")
                manifest_resp = conn.getresponse()
                manifest_body = json.loads(manifest_resp.read())
                self.assertEqual(manifest_resp.status, 200)
                self.assertIsInstance(manifest_body, list)
            finally:
                conn.close()

    def test_printer_status_virtual_online_and_offline(self):
        def get_status(address):
            conn = HTTPConnection(*address, timeout=3)
            try:
                conn.request("GET", "/api/printer-status")
                resp = conn.getresponse()
                body = resp.read()
                return resp.status, json.loads(body)
            finally:
                conn.close()

        with serve() as address:
            self.assertEqual(get_status(address), (200, {"mode": "virtual", "online": True}))

        with socket.create_server(("127.0.0.1", 0)) as listener:
            with serve(listener.getsockname()) as address:
                self.assertEqual(get_status(address), (200, {"mode": "lan", "online": True}))

        with socket.create_server(("127.0.0.1", 0)) as probe:
            closed_address = probe.getsockname()
        with serve(closed_address) as address:
            self.assertEqual(get_status(address), (200, {"mode": "lan", "online": False}))
