"""Print receipts that reveal the printable area, line feed length and cut feed.

Each job uses the web service's raster commands and differs only in its ending:
A is the earlier web ending, B drops the two line feeds, C also asks for extra cut
feed (the current web ending). Charts are not rotated.
"""
import argparse
import io
from pathlib import Path
import socket

from PIL import Image, ImageDraw, ImageFont

from thermal_photo_box.web_service import FINAL_CUT, ROW_BYTES, WIDTH, job_strips

HEIGHT = 400  # 50.05 mm at 203 dpi
BAR = 4
JOBS = {
    "A": ("2 x LF + cut n=0", b"\n\n\x1dV\x42\x00"),
    "B": ("no LF + cut n=0", b"\x1dV\x42\x00"),
    "C": ("no LF + cut n=40", b"\x1dV\x42\x28"),
}


def chart(name):
    image = Image.new("1", (WIDTH, HEIGHT), 1)
    draw = ImageDraw.Draw(image)
    # The outer edges of these four bars are the first and last dots of the image.
    for box in ((0, 0, WIDTH - 1, BAR - 1), (0, HEIGHT - BAR, WIDTH - 1, HEIGHT - 1),
                (0, 0, BAR - 1, HEIGHT - 1), (WIDTH - BAR, 0, WIDTH - 1, HEIGHT - 1)):
        draw.rectangle(box, fill=0)
    large, small = ImageFont.load_default(size=72), ImageFont.load_default(size=26)
    middle = WIDTH // 2
    draw.text((middle, 120), name, font=large, fill=0, anchor="mm")
    draw.text((middle, 200), JOBS[name][0], font=small, fill=0, anchor="mm")
    draw.text((middle, 250), "image 576 x 400 dots", font=small, fill=0, anchor="mm")
    draw.text((middle, 290), "about 72.1 x 50.1 mm", font=small, fill=0, anchor="mm")
    return image


def job(name):
    # Pillow packs white as 1; the printer prints 1 as black.
    raster = bytes(b ^ 0xFF for b in chart(name).tobytes())
    assert len(raster) == ROW_BYTES * HEIGHT
    strips = list(job_strips(io.BytesIO(raster), len(raster)))
    assert strips.pop() == FINAL_CUT
    return b"".join(strips) + JOBS[name][1]


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("names", nargs="*", metavar="A|B|C", help="receipts to print, in order (default: all)")
    parser.add_argument("--preview", type=Path, help="write chart PNGs here")
    parser.add_argument("--printer", help="printer IPv4 address; nothing is printed without it")
    parser.add_argument("--printer-port", type=int, default=9100)
    args = parser.parse_args()
    names = args.names or list(JOBS)
    if not set(names) <= set(JOBS):
        parser.error("receipts are A, B or C")
    jobs = {name: job(name) for name in names}
    for name, data in jobs.items():
        if args.preview:
            chart(name).save(args.preview / f"{name}.png")
        print(name, len(data), "bytes, ends", data[-6:].hex(" "))
    if args.printer:
        # One connection for all receipts: on the XP-80T, only the first of three
        # back-to-back connections came out.
        with socket.create_connection((args.printer, args.printer_port), timeout=8) as printer:
            printer.sendall(b"".join(jobs.values()))
    print("sent" if args.printer else "not sent")

if __name__ == "__main__":
    main()
