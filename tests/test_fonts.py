from http.client import HTTPConnection
import json
from pathlib import Path
import re
import tempfile
import unittest

from tests.test_web_service import serve
from thermal_photo_box.web_service import ASSETS, load_fonts


def get(address, path):
    conn = HTTPConnection(*address, timeout=3)
    try:
        conn.request("GET", path)
        response = conn.getresponse()
        return response.status, response.read()
    finally:
        conn.close()


def write_fonts(folder, **changes):
    entry = {"id": "myfont", "label": "내 글꼴", "family": "Receipt MyFont", "weights": [400], **changes}
    (Path(folder) / "fonts.json").write_text(json.dumps([entry]), encoding="utf-8")
    (Path(folder) / "caption-myfont-400.woff2").write_bytes(b"font bytes")


class BundledFontTest(unittest.TestCase):
    def test_catalog_css_and_files_match(self):
        layout = (ASSETS / "caption-layout.js").read_text(encoding="utf-8")
        css = (ASSETS / "caption-fonts.css").read_text(encoding="utf-8")
        files = {path.name for path in ASSETS.glob("caption-*.woff2")}
        self.assertEqual(set(re.findall(r"caption-[a-z0-9]+-\d+\.woff2", css)), files)
        catalog = set(re.findall(r'^    id: "([a-z0-9]+)",$', layout, re.M))
        self.assertEqual({name.split("-")[1] for name in files}, catalog)


class ExternalFontTest(unittest.TestCase):
    def test_without_fonts_dir_the_list_is_empty(self):
        with serve() as address:
            self.assertEqual(get(address, "/fonts.json"), (200, b"[]"))

    def test_installed_font_is_listed_and_served(self):
        with tempfile.TemporaryDirectory() as folder:
            write_fonts(folder)
            with serve(fonts_dir=folder) as address:
                status, body = get(address, "/fonts.json")
                self.assertEqual(status, 200)
                self.assertEqual([font["id"] for font in json.loads(body)], ["myfont"])
                self.assertEqual(get(address, "/caption-myfont-400.woff2?v=5"), (200, b"font bytes"))
                self.assertEqual(get(address, "/fonts.json.bak")[0], 404)

    def test_rejects_unsafe_missing_or_clashing_entries(self):
        for changes in ({"id": "../secret"}, {"label": "<img>"}, {"family": 'x"; }'},
                        {"weights": [700]}, {"id": "mono"}):
            with self.subTest(changes), tempfile.TemporaryDirectory() as folder:
                write_fonts(folder, **changes)
                with self.assertRaises(ValueError):
                    load_fonts(folder)


if __name__ == "__main__":
    unittest.main()
