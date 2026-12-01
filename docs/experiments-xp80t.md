# XP-80T experiment log (2026-11-01)

These are observations from one user's hardware and sample portrait, not universal printer benchmarks.

## Hardware and connection

- Model: Xprinter XP-80T, direct thermal, 203 dpi, 80 mm roll.
- Printable width used: **576 dots** (approx. 72 mm).
- USB vendor/product: **1FC9:2016**, macOS USB descriptor: **USB Printer Port**.
- Firmware reported on the factory test receipt: **7.010PR6G**.
- macOS recognized the device under `system_profiler SPUSBHostDataType`, not necessarily `SPUSBDataType`.
- On macOS, direct USB printing with `python-escpos` worked, avoiding fixed-page print-driver scaling.

## Density control

- `GS | n` / `1D 7C nn` with values 0, 4, 8 showed **no visible difference** in this device's raster prints.
- Alternative experimental command: `1F 1B 1F 13 14 nn` with `nn` in 1–8.
- Visually distinct printed results at levels 1 versus 8; intermediate levels 3, 4 and 6 were compared.
- Level 1 appeared unchanged after a printer power cycle, suggesting the setting persists; the exact persistence mechanism was not independently established.
- Level **4** was selected as a starting point for photographic testing (personal preference on the tested image). Level 6 looked comparatively dark; level 3 comparatively pale.
- **Caution:** The second command may alter persistent device settings. Its status outside the tested XP-80T firmware is unknown. Reversal in the tests was performed by selecting another level, e.g. 4; factory default was not verified.

## Preprocessing used

- Resize proportionally to 576 pixels wide.
- Convert to grayscale.
- Gamma exponent **0.70** (brightens midtones).
- Contrast multiplier **0.90**.
- Gaussian blur radius **0.35 px**.
- Dither to 1-bit PNG; send the bitmap unchanged using ESC/POS raster image output.

## Compared algorithms

| Method | Observation on the tested portrait |
| --- | --- |
| Floyd–Steinberg (Pillow) | Detail preserved; conspicuous texture/diagonal patterns on paper |
| Serpentine Floyd–Steinberg | Different but still noticeable texture |
| Atkinson | Paler, lost some dark detail |
| Bayer 8×8 | Regular grid was conspicuous |
| FFT high-pass threshold-mask approximation | Poor photographic preview; **not** a faithful optimized blue-noise algorithm |
| Jarvis–Judice–Ninke (JJN) | Best-looking physical print in these comparisons |
| Ostromoukhov (third-party implementation) | Softer/less defined when actually printed |
| Zhou–Fang (third-party implementation) | Promising PNG preview, but JJN preferred on paper |

The two last methods were tested using the third-party `dalpil/structure-aware-dithering` project. The original implementation is **not vendored** here. Check its license and methodology before reuse.

## Limits / next steps

- The visual ranking is specific to the image, paper and printer used.
- No repeatable objective image-quality metric or calibrated thermal-dot model was measured.
- Future experiments may compare JJN with local contrast (e.g., low-strength CLAHE) and multiple test images.
- Do not publish the private portrait, printer serial number or photographs of people without permission.

## References

- [Xprinter XP-80T product/support](https://www.xprintertech.com/pos/xp-80t)
- [Structure-aware dithering project](https://github.com/dalpil/structure-aware-dithering)

## LAN physical characterization & density sweep (2026-11-28)

Tested over LAN TCP (`<프린터 IP>:9100`) using 576-dot packed rasters with `GS v 0` and final auto-cut (`\n\n\x1dV\x42\x00`).

### 1. Spatial resolution, dot gain & thermal history (at Level 4)
- **Horizontal vs vertical 1-dot stripes**: Vertical 1px stripes (`V1`) stayed crisp and separated, whereas horizontal 1px stripes (`H1`) partially merged due to paper-feed-axis (Y) thermal bloom (`H2` separated cleanly).
- **Isolated dots vs holes**: Isolated 1×1 black dots (`B1`) printed reliably; isolated 1×1 white holes surrounded by black (`W1`) closed completely at Level 4, while 2×2 white holes (`W2`) remained clearly open.
- **Thermal history (vertical smearing)**: Immediately below a 48px solid black bar, a 1px white gap (`G1`) nearly closed, while a 2px white gap (`G2`) cleanly separated the following horizontal rule → vertical thermal trailing is ~1–1.5 dots.
- **Tone curve (`JJN + blue-noise`, 95%→5% white)**: Smooth, artifact-free gradation from 95% down to ~35%; below ~15% white (sRGB ≤ 40), patches saturated close to solid black due to `W1` hole closure.
- **Font readability on paper**: At 203 dpi, 8px bitmap (`Dalmoori`) is ~1 mm tall and too tiny for general captions; 10–16px bitmap fonts (`Galmuri9/11`, `MaruMinya`, `NeoDGM`) and 12–16px vector fonts rendered with FreeType Mono (`NanumSquareNeo`, `Gowun Batang`) all printed crisply on paper.

### 2. Density sweep (`1F 1B 1F 13 14 nn`, Levels 2–6)
- **Level 2**: `W1` 1×1 white holes partially stayed open and 25%→15%→5% dark patches remained distinguishable, but 95% highlights and solid black bars looked slightly pale.
- **Level 3**: Best balance for shadow gradation and fine detail — solid black and text (`Galmuri11`, `Neo 14px`, `Mulmaru 12px`) were crisp while keeping `H1` horizontal 1px lines and 15% vs 5% dark separation noticeably cleaner than Level 4.
- **Level 4**: Stronger text/black punch; `W1` closed and 15%→5% shadow separation narrowed (requires gamma lift such as 0.70 for photos).
- **Levels 5–6**: Heavy thermal bloom (`W1` and `G1` closed, 15%/5% merged, bold bitmap counters tightened); not recommended for photographic dithering or dense small text.

## Receipt margins and cut feed (2026-11-29)

Printed with `tools/margin_test_print.py` over LAN TCP: a 576 x 400 dot image with
no blank rows before it. Hand-measured in mm.

| Receipt | Ending | Top | Bottom |
|---|---|---|---|
| A | 2 x LF, `GS V 66 0` (web service at the time) | 13 | 9 |
| B | `GS V 66 0` | 13 | 2 |
| C | `GS V 66 40` | 13 | 4 |

- A also measured 3 left, 4 right and a 72 x 49 image (calculated: 72.1 x 50.1). Paper width: 79.
- Inferred from A and B: each line feed adds about 3.5.
- Inferred from B and C: `n=40` adds about 2. With readings this coarse, the length of one unit of `n` is not established.
- Delivery: A, B and C were first sent on three back-to-back connections without send errors, but only A printed. B and C, resent together on one connection, both printed. The cause is not established. The web service opens one connection per job.
- Follow-up: the web service now ends jobs like receipt C and prints them rotated 180 degrees, so the expected viewed margins are 4 top, 13 bottom, 4 left and 3 right. Between jobs it waits 1 s plus the estimated print time. Visual inspection of rotated prints on paper was satisfactory (2026-12-01); exact rotated margins and whether the wait prevents dropped back-to-back jobs have not been measured.
