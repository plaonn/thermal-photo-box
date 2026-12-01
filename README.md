# thermal-photo-box

Photo printing experiments for **80 mm ESC/POS thermal receipt printers**, initially tested on **Xprinter XP-80T** (USB `1fc9:2016`, 203 dpi).

This repository preserves empirical findings and a small, runnable Python prototype. It is **not** a calibrated image-quality benchmark or a universal printer driver.

## Home photo editor (PC or phone)

Run from this checkout with Python 3.10+ on a development computer or Pi2.
The web service needs only Python's standard library. All JS, CSS and the rocket sample (SpaceX, public domain, via scikit-image) are served locally.

```sh
PYTHONPATH=src python3 -m thermal_photo_box.web_service
```

Open **http://127.0.0.1:8080**. **즉석사진** opens with a rocket sample.
Choose **사진 추가** on the sample to start. Use **사진 추가** at any boundary
to insert one or more photos there in the selected order. Each photo has
edit and delete buttons in its center. Hold a photo to show the move controls,
then drag or use the arrows to move it together with its caption and margins.
Tap outside the controls to finish.

Use **여백·문구 추가** after a photo to give it a caption or writing space.
Three icons sit together at the edge of the caption or writing space.
From left to right, use the dark green photo-plus to insert photos at that
point, the pencil to edit, or the bin to delete. The buttons sit on the left for
right-aligned text and on the right for other alignments and blank space.
Photo and caption deletions can each be undone briefly.
The editor opens on **여백** first: set the spare margin height excluding the
text area (with the total height including text shown in parentheses), then
drag the text up or down directly on the preview or snap it to top, center or
bottom. Leave the text empty to reserve writing space.
In **문구**, type directly on the receipt preview (with surrounding margins
visible, or a placeholder slot when empty) and set the typeface from the
dropdown menu (bitmap and vector Korean typefaces), alignment icon, weight icon (up to four weights depending on the
typeface) and size (2.5–8 mm) together. The bundled fonts are served locally under the
[SIL Open Font License, plus Apache 2.0 for Dalmoori](src/thermal_photo_box/web/caption-font-license.txt).
The editor shows a larger view of the current photo, the caption area and the
top of the next photo with the receipt's minimum photo gap applied. At the end
it shows the estimated paper feed below the caption.

In **네컷사진**, choose a vertical strip or a 2×2 frame. Tap an empty slot to
add a photo, or select several to fill successive empty slots. Tap a filled
slot to open **칸 맞춤** and edit it within the frame's aspect ratio. The frame
can carry a shared title and date. Fill all four slots to print. Switching
between the two modes keeps both drafts.

Returning to the same tab after a reload restores both modes, photo order,
edits and text, including the photo or caption editor you had open. The
browser keeps the layout in the tab's session storage and the original photos
in local IndexedDB. A fresh tab starts with the sample. Closing a tab can
leave cached originals on this device. After the browser session changes,
the editor marks old sessions on a later visit and reclaims their remaining
photos on a visit at least 30 days later. Clearing the site's browser data
removes the local drafts and photos.

In **위치**, tap **회전** to turn the photo 90° clockwise or **좌우반전** to
flip it horizontally. Both actions animate in the preview. In **자르기**,
drag the photo to position it, or pinch or use the wheel to zoom. Dragging any
edge or corner switches to **직접 조절**. The frame keeps a gutter for the
handles. Pull a handle into the gutter to ease the photo outward and include
more of it. On release the chosen area eases back to a centered fit. This last
movement changes only the on-screen view. Opening or leaving a crop and choosing
a new aspect ratio animate the preview around the selected photo area. **원본** matches the photo’s aspect
ratio in its current orientation.

**기울기** has three dials. The first adjusts the angle to 0.01° over ±45°.
**수평** and **수직** correct horizontal and vertical perspective. Only
**자르기** and **기울기** show the dimmed photo outside the print frame.
During a gesture, newly exposed detail comes from the source photo until the
browser refreshes the print preview.
Tap **원본 보기** to keep the edited source visible, then tap **출력 보기** to return.
Holding the button compares only until release.
Both views include the crop, tone adjustments, stickers and text. Supported touch
devices request a 6 ms tick while stepping the dial and a 12 ms tick on
reaching neutral or either endpoint. The dial shows the current value and limits.
Flick a dial to let it coast and touch it again to stop. Tap the displayed value
to reset just that adjustment. Fast scrubs coalesce ticks with a 14 ms quiet interval.
The editor supports undo and redo.
**완료** commits the draft; **취소** discards it.

The web editor’s **JJN + noise64** uses the existing Python void-and-cluster rank
table (size 64, sigma 1.5, seed 1) as a local little-endian uint16 asset.
The threshold varies by approximately ±32 levels in each photo's print-dot
coordinates. Physical results depend
on the printer and paper.

The receipt scrolls with the page. On larger screens the photo can use up to
576 CSS pixels, one for each dot across the print head. On phones the paper
fits the available width, with about one unprinted margin of space on each
side. **보기 배율** scales this view from 100% down to 25%. Tap the percentage
to return to 100%. Printed dimensions and photo spacing stay at their chosen
values. At small scales the editing buttons can extend beyond the paper
edge to keep them easy to tap.
**미리보기** shows the paper at the selected scale with the actual output spacing.
The 80 mm roll surrounds the centered 576-dot image
area (about 72.1 mm at 203 dpi). The browser sends no blank raster before the
first photo. Use − or + to set the minimum gap between successive photos from
0 to 8 mm in 1 mm steps, even before adding a second photo. A photo's trailing writing space or bottom caption
margin counts toward this minimum. With a 4 mm minimum and a 2 mm bottom
margin, the browser inserts 2 mm before the next photo. The default is zero.
The web service prints each receipt rotated 180 degrees, so the printer's wide
leading margin ends up below the photo. The editor, previews and saved PNG stay
upright. The preview and the sent scene draw 4 mm top, 13 mm bottom, 4 mm left and
3 mm right margins. These are measurements of an unrotated test receipt turned
around; rotated printing worked on paper, though the exact rotated margins have
not been hand-measured. The values live in `web/receipt-export.js`; see the
[margin test](docs/experiments-xp80t.md#receipt-margins-and-cut-feed-2026-11-29).

The size readout gives both paper and image-strip dimensions. The preview
averages neighboring print dots before scaling to reduce moiré. A pinch zoom
progressively reveals the original black and white dots. The receipt runs
vertically, with each photo in its edited orientation.
The browser assembles the selected photos and blank rows into one request.
Pi2 transmits groups of up to 256 rows over one connection, serialized per job.
After a job, including a partly sent one, the next waits 1 s plus its length and
about 15 mm of end feed at 200 mm/s. Only the waiting job is delayed, and the
status check reports busy without connecting meanwhile. This estimate is meant to
avoid dropped jobs; it has not been verified on the printer, does not read printer
status, and does not cover the CLI or other tools.
Virtual mode spools the ESC/POS output to a temporary file for the duration
of the response. Original photos stay in the browser unless you save a slot on a service with
accounts.

To test from a phone on the same Wi-Fi, set `--bind` to the development
computer’s home-LAN IPv4 address and visit that address on the phone.
Keep the service on the trusted home network without WAN forwarding or a
public proxy. Specifying a bind address alone does not enforce router policy.
To publish it, use accounts as described below.

To try the printer-connected UI without a printer, run the fake printer and
point the web service at it. It accepts jobs, logs their size and discards them.
Stop it to see the offline state. It does not simulate transfer delays, failures
or printer status replies.

```sh
python3 tools/fake_printer.py
# In a second terminal; use the LAN IPv4 address for --bind to test from a phone.
PYTHONPATH=src python3 -m thermal_photo_box.web_service --port 18080 --printer 127.0.0.1 --printer-port 19100
```

To compare two versions, run each checkout's web service on its own `--port`.

### Accounts and save slots (publishing the editor)

By default the service has no login and is meant for direct local use. It
refuses requests that arrive through a proxy (those carrying
`X-Forwarded-For`). To reach the editor from outside home, run it behind a
reverse proxy on the same machine with accounts turned on:

```sh
PYTHONPATH=src python3 -m thermal_photo_box.web_service --port 9474 \
  --printer 192.168.0.30 --state-dir /var/lib/thermal-photo-box \
  --public-origin https://photos.example --home-net 192.168.0.0/24
```

The proxy must terminate HTTPS and **replace** `X-Forwarded-For` with the
address it sees. With Caddy:

```
photos.example {
	reverse_proxy 127.0.0.1:9474 {
		header_up X-Forwarded-For {remote_host}
	}
}
```

Everything except the login and password setup pages needs a login. Changes
are accepted only from `--public-origin`.

- **Printing** (including reprints) works only when the visitor's address is in
  `--home-net`. Editing, saving images, slots and account management work from
  anywhere. A home visitor who comes through the public name may appear as the
  router's address, which is normally in the same network. A visitor on another
  VPN or subnet counts as away.
- **Roles.** An administrator (**관리자**) can create family accounts, issue
  password reset links and disable accounts. A family account (**가족**) uses
  the editor, its own slots and printing. There is no self sign-up.
- **Setup links** replace temporary passwords. A link works once, within 72
  hours, and is used up only when the password is saved. Issuing a new one
  cancels the old one. A reset also removes the old password and every login.
- A login lasts 90 days from its last use. Disabling an account or changing its
  password ends its logins. Accounts are disabled, not deleted.
- Passwords need 10 characters and are stored as scrypt hashes. Repeated
  failures are delayed. An administrator's password controls every account, so
  use a long, unique one.

Create the first administrator on the server, as the user that runs the
service. Open the printed link yourself; whoever opens it sets the password.
`reset` in place of `create-admin` recovers a forgotten administrator password.

```sh
PYTHONPATH=src python3 -m thermal_photo_box.accounts \
  --state-dir /var/lib/thermal-photo-box \
  --public-origin https://photos.example create-admin NAME
```

**슬롯** keeps the editable work on the server: both modes, edits, captions,
spacing and the photos. Photos are saved as JPEG copies with a long edge of at
most 2048 px, so work saved outside can be loaded, edited further and printed
at home. The capture date and GPS position are kept beside each photo and stay
on the server. Each account sees only its own slots, including an
administrator in the app; anyone who can read the server's files can read them
all. Limits: 10 slots per account, 24 photos and 20 MB per slot, 500 MB in
total, and saving stops when the disk has less than 500 MB free. The state
directory holds the account database and slot files; back it up if they matter.

Signing out clears the unfinished work kept in that browser. If a login
expires while editing, signing in again keeps the work on screen. A print is
never sent automatically after signing in again.

### Location lookup sends coordinates to OpenStreetMap

When you edit a photo that carries GPS data, or tap **현재 위치**, the web
service sends the coordinates to the public
[Nominatim](https://nominatim.openstreetmap.org/) server to turn them into a
place name. For a photo with GPS data this happens as soon as its editor opens,
even if you do not add a location stamp. The photo itself is not sent. Follow
the [Nominatim usage policy](https://operations.osmfoundation.org/policies/nominatim/).
Place names are © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).

### Adding your own fonts

Fonts that this repository cannot redistribute can be installed on your own
server. Check each font's license yourself. Put the files in a folder outside
the checkout and start the service with `--fonts-dir <folder>`. The folder
holds one `caption-<id>-<weight>.woff2` per face and a `fonts.json`:

```json
[
  {"id": "myfont", "label": "My Font", "family": "Receipt MyFont", "weights": [400, 700]},
  {"id": "mypixel", "label": "My Pixel", "family": "Receipt MyPixel", "weights": [400], "gridPx": 16}
]
```

`gridPx` marks a bitmap font and gives its native pixel size. `id` takes
lowercase letters and digits, and `family` takes letters, digits and spaces.
The service reads the folder at startup and stops with an error if an entry is
invalid or a file is missing. Text that uses a font which is not installed is
drawn with another font.

For remote virtual-print testing over Tailscale, bind to this computer’s
Tailscale IPv4 address. On another connected tailnet device, open the exact
HTTP address printed at startup. Access follows the tailnet’s existing rules.

```sh
PYTHONPATH=src python3 -m thermal_photo_box.web_service --bind "$(tailscale ip -4)"
```

When the XP-80T is installed, the same service can send jobs one at a time to
a fixed LAN printer. For example, substitute the actual Pi2 and printer IPs:

```sh
PYTHONPATH=src python3 -m thermal_photo_box.web_service --bind 192.168.0.20 --printer 192.168.0.30 --printer-port 9100
```

Raw TCP on port 9100 is a configurable assumption pending a hardware test.
Only the earlier USB experiments have physical print evidence. Check the actual
Ethernet interface, port and receipt once on site, then repeat the same job
over the ipTIME N604-series wireless bridge. The exact router suffix is unknown.
The web service sends raster strips and a cut command with extra feed
(`GS V 66 40`), with no line feeds and no density change. A successful LAN
response confirms transmission only.

## Quick start (macOS)

Connect the XP-80T over USB and power it on. On Apple Silicon macOS, `system_profiler SPUSBHostDataType` showed the device as **USB Printer Port**; a `/dev/cu.usb*` node is not required.

```bash
brew install libusb
python3 -m venv .venv
source .venv/bin/activate
pip install -e .
```

Generate **preview files only** from your own JPEG/PNG (no printer access):

```bash
thermal-photo-box render ~/Pictures/test.jpg --method jjn --output output
```

This creates `output/grayscale.png` and `output/jjn.png`. The rendering defaults match the experiment: width 576 px, gamma 0.70, contrast 0.90, Gaussian blur 0.35 px. `--method jjn-noise` adds blue-noise threshold noise to JJN, which removed most regular patterns in simulation ([research summary](docs/findings.md)); it has not been printed yet.

Print an existing **1-bit, 576-pixel-wide** image without re-dithering:

```bash
thermal-photo-box print output/jjn.png --density 4 --cut
```

Preview an approximation of how a 1-bit image might look on paper. Dots are rendered as summed heat spots (or, with `--model overlap`, as hard overlapping ellipses; `--model square` gives the plain square-pixel view for comparison) instead of square pixels. The model is **uncalibrated**; see the [dithering comparison](docs/dither-comparison.md#simulated-print-uncalibrated):

```bash
thermal-photo-box simulate output/jjn.png --scale 8
```

Set density independently:

```bash
thermal-photo-box density 4
```

**Hardware caution:** The experimental `1F 1B 1F 13 14 nn` density command had an observable effect on the tested XP-80T and appeared to survive restart. It **may modify persistent device settings**. Do not assume support on other devices or firmware. The factory default was not established. Omitting `--density` during print avoids issuing a density command.

## Findings

On the tested portrait and paper, **Jarvis–Judice–Ninke (JJN)** with density **4** was preferred over Floyd–Steinberg, serpentine Floyd–Steinberg, Ostromoukhov and Zhou–Fang. This is a subjective, image-specific physical-print observation; the more promising preview did not always produce the better printed result.

See [XP-80T experiment log](docs/experiments-xp80t.md) for the device parameters, density commands, settings, alternatives tested and limitations.

The [research summary](docs/findings.md) collects the conclusions so far, the recommended method (JJN with blue-noise threshold noise, not yet printed) and the plan for the next physical print.

For an on-screen comparison of the methods, see the [dithering comparison](docs/dither-comparison.md). It uses a public-domain sample photo and shows previews, not printed results. It also scores simulated prints against the original (perceptual tone and texture error) and maps dithering artifacts such as worms, diagonal lines and grids. A gallery shows simulated prints of 24 methods, including 16 experimental ones that were never printed, on eight public-domain or CC0 samples. The most stable candidates, JJN and Atkinson with and without threshold noise, are [compared at several dot sizes](docs/candidates.md). [What a square-pixel preview hides](docs/square-preview.md) explains why the plain on-screen view of a bitmap is misleading.

![Enlarged crops of each dithering method](docs/images/astronaut/detail.png)

The comparison scripts are in [`experiments/`](experiments/).

## Project scope

- Image preprocessing and binary raster generation
- ESC/POS printing of precomputed image rasters
- Empirical printer-density experiments and reproducible comparisons
- Additional printer models and processing algorithms may be added later; they are not claimed as supported now

External reference implementations (e.g. [dalpil/structure-aware-dithering](https://github.com/dalpil/structure-aware-dithering)) are **not** included. Private test portraits, USB serial numbers and private photos of people are not included. The editor includes the public-domain SpaceX rocket photo. For the public-domain NASA research sample, see its [attribution](docs/dither-comparison.md#sample-image).

## License

The code and documentation in this repository by plaonn are source-available
under the [PolyForm Noncommercial License 1.0.0](LICENSE). You may use, change
and share them for noncommercial purposes under its terms. Commercial use needs
separate permission; open a [GitHub issue](https://github.com/plaonn/thermal-photo-box/issues)
to ask. Pull requests and other contributions are not planned.

Versions published up to commit
[`5ac73af`](https://github.com/plaonn/thermal-photo-box/tree/5ac73af5cac888c67195029c86258e5a4da963c4)
were released under the MIT License, and those versions remain available under it.

The license above does not cover third-party material, which keeps its own terms:

- **Fonts** (`caption-*.woff2`): SIL Open Font License 1.1, and Apache 2.0 for
  Dalmoori. See [the font notices](src/thermal_photo_box/web/caption-font-license.txt).
- **FreeType in the browser** (`freetype.js`, `freetype.wasm`):
  [freetype-wasm](https://github.com/Ciantic/freetype-wasm)
  ([MIT](src/thermal_photo_box/web/freetype-license.txt)), built with
  [FreeType](https://github.com/freetype/freetype/blob/master/LICENSE.TXT) and
  [Brotli](https://github.com/google/brotli/blob/master/LICENSE) (MIT). Portions of this
  software are copyright © The FreeType Project (www.freetype.org). All rights reserved.
- **Sample photos** and the images derived from them: public domain or CC0. See
  [the sample sources](experiments/benchmark.py) and the
  [attribution](docs/dither-comparison.md#sample-image).
- **Python dependencies** and external reference implementations are not part of
  this repository and have their own licenses.

The sticker images were made with a generative AI tool. Any rights plaonn holds
in them are offered under the same noncommercial license.
