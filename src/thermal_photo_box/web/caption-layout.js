import { dither, freshEdits } from "./render.js";
import { registerFreeTypeFont, renderLineFreeType, resolveFreeTypeFace } from "./freetype-caption.js";

const defaultProfile = { width: 576, dpi: 203 };
// Use the photo dither pipeline with unit effective contrast (0.9 * 100/0.9 = 1)
// so pure white paper stays 255.0 without accumulating stray dots.
const captionEdits = { ...freshEdits(), contrast: 100 / 0.9 };
export const fontCatalog = [
  // Bitmap / pixel-grid fonts (crisp 1-bit at native pixel multiples)
  {
    id: "galmuri",
    label: "Galmuri11",
    family: '"Receipt Galmuri", sans-serif',
    weights: [400, 700],
    gridPx: 12,
    bitmap: true,
  },
  {
    id: "neodgm",
    label: "Neo둥근모",
    family: '"Receipt NeoDGM", monospace',
    weights: [400],
    gridPx: 16,
    bitmap: true,
  },
  {
    id: "mulmaru",
    label: "물마루",
    family: '"Receipt Mulmaru", sans-serif',
    weights: [400],
    gridPx: 12,
    bitmap: true,
  },
  {
    id: "maruminya",
    label: "마루미냐 한글",
    family: '"Receipt Maruminya", sans-serif',
    weights: [400],
    gridPx: 12,
    bitmap: true,
  },
  {
    id: "galmuri9",
    label: "Galmuri9",
    family: '"Receipt Galmuri9", sans-serif',
    weights: [400],
    gridPx: 10,
    bitmap: true,
  },
  {
    id: "galmuri14",
    label: "Galmuri14",
    family: '"Receipt Galmuri14", sans-serif',
    weights: [400],
    gridPx: 15,
    bitmap: true,
  },
  {
    id: "dalmoori",
    label: "달무리",
    family: '"Receipt Dalmoori", sans-serif',
    weights: [400],
    gridPx: 8,
    bitmap: true,
  },
  // Vector fonts (rendered with FreeType Mono; small sizes may look rougher than bitmap fonts)
  {
    id: "neo",
    label: "나눔스퀘어 네오",
    family: '"Receipt Neo", sans-serif',
    weights: [300, 400, 700, 800],
    bitmap: false,
  },
  {
    id: "plex",
    label: "IBM Plex Sans KR",
    family: '"Receipt Plex", sans-serif',
    weights: [300, 400, 700],
    bitmap: false,
  },
  {
    id: "dodum",
    label: "고운돋움",
    family: '"Receipt Dodum", sans-serif',
    weights: [400, 700],
    bitmap: false,
  },
  {
    id: "serif",
    label: "나눔명조",
    family: '"Receipt Serif", "AppleMyungjo", "Batang", serif',
    weights: [400, 700, 800],
    bitmap: false,
  },
  {
    id: "gowun",
    label: "고운바탕",
    family: '"Receipt Gowun", serif',
    weights: [400, 700],
    bitmap: false,
  },
  {
    id: "hand",
    label: "Single Day",
    family: '"Receipt Hand", sans-serif',
    weights: [400, 700],
    bitmap: false,
  },
  {
    id: "barunpen",
    label: "나눔바른펜",
    family: '"Receipt Barunpen", sans-serif',
    weights: [400, 700],
    bitmap: false,
  },
  {
    id: "pen",
    label: "나눔손글씨 펜",
    family: '"Receipt Pen", sans-serif',
    weights: [400, 700],
    bitmap: false,
  },
  {
    id: "brush",
    label: "나눔손글씨 붓",
    family: '"Receipt Brush", sans-serif',
    weights: [400, 700],
    bitmap: false,
  },
  {
    id: "story",
    label: "Poor Story",
    family: '"Receipt Story", sans-serif',
    weights: [400, 700],
    bitmap: false,
  },
  {
    id: "retro",
    label: "Stylish",
    family: '"Receipt Retro", sans-serif',
    weights: [400, 700],
    bitmap: false,
  },
  {
    id: "mono",
    label: "D2Coding",
    family: '"Receipt Mono", ui-monospace, monospace',
    weights: [400, 700],
    bitmap: false,
  },
];

// Fonts the operator installed with --fonts-dir. They are not part of this repository.
// Importers wait for this, so menus and saved settings see the complete catalog.
async function externalFonts() {
  try {
    const response = await fetch("/fonts.json");
    return response.ok ? await response.json() : [];
  } catch {
    return [];
  }
}
for (const { id, label, family, weights, gridPx } of await externalFonts()) {
  // The page's content security policy blocks injected <style> rules.
  for (const weight of weights) {
    const source = `url("/caption-${id}-${weight}.woff2?v=5") format("woff2")`;
    document.fonts.add(new FontFace(family, source, { weight: String(weight), display: "swap" }));
  }
  registerFreeTypeFont(id, weights);
  const entry = { id, label, family: `"${family}", sans-serif`, weights, bitmap: Boolean(gridPx) };
  if (gridPx) entry.gridPx = gridPx;
  fontCatalog.push(entry);
}
const defaultFont = "neo";
const families = Object.fromEntries(fontCatalog.map((f) => [f.id, f.family]));
const fontGrid = Object.fromEntries(
  fontCatalog.filter((f) => f.gridPx).map((f) => [f.id, f.gridPx]),
);
const fontBitmap = Object.fromEntries(fontCatalog.map((f) => [f.id, Boolean(f.bitmap)]));
export const fontWeights = Object.fromEntries(fontCatalog.map((f) => [f.id, f.weights]));
export function captionFamily(font) {
  return families[Object.hasOwn(families, font) ? font : defaultFont];
}
export function resolveWeight(font, weight) {
  const allowed = fontWeights[Object.hasOwn(fontWeights, font) ? font : defaultFont];
  const num = Number(weight);
  if (allowed.includes(num)) return num;
  return allowed.reduce((best, w) => (Math.abs(w - num) < Math.abs(best - num) ? w : best), 400);
}
const measure = document.createElement("canvas").getContext("2d");
const graphemes = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("ko") : null;

function* clustersOf(word) {
  if (graphemes) {
    for (const { segment } of graphemes.segment(word)) yield segment;
    return;
  }
  // Older browsers still keep combining marks, emoji modifiers, joined emoji
  // and flag pairs together. NFC also composes adjacent Hangul jamo.
  const base =
    /\p{Regional_Indicator}{2}|.(?:[\p{Mark}\p{Emoji_Modifier}\u{E0020}-\u{E007F}]|\u200D.)*/gu;
  for (const match of word.normalize("NFC").matchAll(base)) yield match[0];
}

function nonnegativeMm(value) {
  const mm = Number(value);
  return Number.isFinite(mm) ? Math.max(0, mm) : 0;
}

export function normalizeCaption(footer = {}) {
  footer = footer ?? {};
  const caption = String(footer.caption ?? "").replace(/\r\n?/g, "\n");
  const font = Object.hasOwn(families, footer.font) ? footer.font : defaultFont;
  const weight = resolveWeight(font, Number.isFinite(Number(footer.weight)) ? footer.weight : 400);
  const style = {
    caption,
    font,
    sizeMm: nonnegativeMm(footer.sizeMm) || 3.5,
    weight,
    align: ["left", "right"].includes(footer.align) ? footer.align : "center",
    render: ["freetype", "skeleton", "threshold"].includes(footer.render)
      ? footer.render
      : "freetype",
  };
  const positionNum = Number(footer.position ?? 50);
  const position = Number.isFinite(positionNum) ? Math.max(0, Math.min(100, positionNum)) : 50;
  if ("spaceMm" in footer) {
    return { ...style, spaceMm: nonnegativeMm(footer.spaceMm), position };
  }
  if ("heightMm" in footer) {
    return { ...style, heightMm: nonnegativeMm(footer.heightMm), position };
  }
  if ("topMm" in footer || "bottomMm" in footer) {
    return {
      ...style,
      topMm: nonnegativeMm(footer.topMm),
      bottomMm: nonnegativeMm(footer.bottomMm),
    };
  }
  if ("marginMm" in footer) {
    // The first caption editor reserved a centered block of at least 8 mm for text.
    const legacyHeight = Math.max(nonnegativeMm(footer.marginMm), caption.trim() ? 8 : 0);
    return { ...style, heightMm: legacyHeight, position };
  }
  return { ...style, spaceMm: 0, position };
}

function fontDotSize(font, sizeMm, dpi) {
  const raw = Math.max(1, Math.round((sizeMm * dpi) / 25.4));
  const grid = fontGrid[font];
  return grid ? Math.max(grid, Math.round(raw / grid) * grid) : raw;
}

export function captionFont(draft, profile = defaultProfile) {
  const { weight, sizeMm, font } = normalizeCaption(draft);
  const size = fontDotSize(font, sizeMm, profile.dpi);
  return `${weight} ${size}px ${families[font]}`;
}

export function ensureCaptionFont(draft, profile = defaultProfile, { always = false } = {}) {
  if (!always && !draft?.caption?.trim()) return Promise.resolve();
  const normalized = normalizeCaption(draft);
  const tasks = [document.fonts.load(captionFont(normalized, profile), "가A")];
  if (normalized.render === "skeleton" || normalized.render === "freetype") {
    tasks.push(resolveFreeTypeFace(normalized.font, normalized.weight));
  }
  return Promise.all(tasks);
}

let preloadStarted = false;
export function preloadCaptionFonts() {
  if (preloadStarted || !document.fonts?.load) return;
  preloadStarted = true;
  const run = async () => {
    // Load only the base 400 faces lazily when the font menu opens so initial
    // page load never stalls decoding dozens of CJK WOFF2 files.
    const base = Object.keys(families).map((font) => [font, 400]);
    for (const [font, weight] of base) {
      try {
        await document.fonts.load(`${weight} 24px ${families[font]}`, "가A");
      } catch {
        // Ignore background preload failures; ensureCaptionFont retries on demand.
      }
    }
  };
  if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 2000 });
  else setTimeout(run, 100);
}

function wrapParagraph(paragraph, maxWidth, lines) {
  let line = "";
  let space = "";
  const fits = (text) => measure.measureText(text).width <= maxWidth;

  for (const word of paragraph.match(/\s+|\S+/gu) ?? []) {
    if (/^\s/u.test(word)) {
      space = word;
      continue;
    }
    if (fits(line + space + word)) {
      line += space + word;
      space = "";
      continue;
    }
    if (line) lines.push(line);
    line = "";
    space = "";
    if (fits(word)) {
      line = word;
      continue;
    }
    // Only split a word if it cannot fit even on an empty line. Keep emoji
    // sequences and combining marks together when breaking long unspaced text.
    for (const cluster of clustersOf(word)) {
      if (line && !fits(line + cluster)) {
        lines.push(line);
        line = "";
      }
      line += cluster;
    }
  }
  lines.push(line);
}

export function layoutCaption(draft, profile = defaultProfile) {
  const footer = normalizeCaption(draft);
  const dotsPerMm = profile.dpi / 25.4;
  const maxWidth = Math.max(1, profile.width - 2 * Math.round(2 * dotsPerMm));
  const font = captionFont(footer, profile);
  measure.font = font;
  const lines = [];
  if (footer.caption.trim()) {
    for (const paragraph of footer.caption.split("\n")) wrapParagraph(paragraph, maxWidth, lines);
  }
  const size = Math.max(1, Math.round(footer.sizeMm * dotsPerMm));
  const metrics = measure.measureText("한Ágj");
  let ascent = metrics.fontBoundingBoxAscent ?? metrics.actualBoundingBoxAscent;
  let descent = metrics.fontBoundingBoxDescent ?? metrics.actualBoundingBoxDescent;
  for (const text of lines) {
    if (!text) continue;
    const ink = measure.measureText(text);
    ascent = Math.max(ascent, ink.actualBoundingBoxAscent);
    descent = Math.max(descent, ink.actualBoundingBoxDescent);
  }
  const lineRows = Math.ceil(Math.max(size * 1.35, ascent + descent + 2));
  const baseline = Math.round((lineRows - ascent - descent) / 2 + ascent);
  const textRows = lines.length * lineRows;
  let topRows, bottomRows;
  if ("spaceMm" in footer) {
    const spareRows = Math.round(footer.spaceMm * dotsPerMm);
    topRows = textRows ? Math.round((spareRows * footer.position) / 100) : 0;
    bottomRows = spareRows - topRows;
  } else if ("heightMm" in footer) {
    const spareRows = Math.max(0, Math.round(footer.heightMm * dotsPerMm) - textRows);
    topRows = textRows ? Math.round((spareRows * footer.position) / 100) : 0;
    bottomRows = spareRows - topRows;
  } else {
    topRows = Math.round(footer.topMm * dotsPerMm);
    bottomRows = Math.round(footer.bottomMm * dotsPerMm);
  }
  const spareRows = topRows + bottomRows;
  const rows = spareRows + textRows;
  return {
    lines,
    rows,
    textRows,
    spareRows,
    lineRows,
    baseline,
    topRows,
    bottomRows,
    maxWidth,
    font,
  };
}

// Convert legacy height or two-margin captions after their font has loaded so
// saved drafts preserve exact print-dot positions in the spare-height model.
export function editableCaption(draft, profile = defaultProfile) {
  const footer = normalizeCaption(draft);
  if ("spaceMm" in footer) return footer;
  const { heightMm, topMm, bottomMm, ...style } = footer;
  const { textRows, topRows, spareRows } = layoutCaption(footer, profile);
  return {
    ...style,
    spaceMm: (spareRows * 25.4) / profile.dpi,
    position: textRows && spareRows ? (topRows * 100) / spareRows : 50,
  };
}

export function renderCaption(draft, profile = defaultProfile) {
  const layout = layoutCaption(draft, profile);
  const { rows, textRows, topRows, bottomRows, lineRows, lines } = layout;
  const stride = profile.width / 8;
  const bits = new Uint8Array(rows * stride);
  if (lines.length) {
    // Rasterize one line at a time. Long captions do not require a tall
    // browser canvas, and explicit blank lines are already zero in the raster.
    const canvas = document.createElement("canvas");
    canvas.width = profile.width;
    canvas.height = lineRows;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.font = layout.font;
    const { align, render, font: fontId, weight, sizeMm } = normalizeCaption(draft);
    const sizePx = fontDotSize(fontId, sizeMm, profile.dpi);
    const inset = Math.round((canvas.width - layout.maxWidth) / 2);
    const anchor = { left: inset, center: canvas.width / 2, right: canvas.width - inset }[align];
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "black";
    for (const [n, text] of lines.entries()) {
      if (!text) continue;
      const offset = (topRows + n * lineRows) * stride;
      const w = canvas.width;
      const h = lineRows;
      if (render === "skeleton" || render === "freetype") {
        const ok = renderLineFreeType({
          text,
          clusters: Array.from(clustersOf(text)),
          fontId,
          bitmap: Boolean(fontBitmap[fontId]),
          weight,
          sizePx,
          align,
          mode: render === "skeleton" ? "skeleton" : "mono",
          width: w,
          lineRows: h,
          baseline: layout.baseline,
          inset,
          bits,
          offset,
          stride,
          ctx,
          dither,
          captionEdits,
        });
        if (ok) continue;
      }
      let drawLine;
      if (render === "threshold") {
        drawLine = (bgWhite) => {
          ctx.textAlign = align;
          if (bgWhite) {
            ctx.fillStyle = "white";
            ctx.fillRect(0, 0, w, h);
          } else {
            ctx.clearRect(0, 0, w, h);
          }
          ctx.fillStyle = "black";
          ctx.fillText(text, anchor, layout.baseline, layout.maxWidth);
        };
      } else {
        // Snap each grapheme cluster to an integer dot X so repeated Hangul
        // glyphs (e.g. "누누누") share identical subpixel phase and stem width.
        const clusters = Array.from(clustersOf(text));
        const widths = clusters.map((ch) => ctx.measureText(ch).width);
        const totalW = widths.reduce((sum, cw) => sum + cw, 0);
        const startX =
          align === "left"
            ? inset
            : align === "right"
              ? Math.round(w - inset - totalW)
              : Math.round((w - totalW) / 2);
        drawLine = (bgWhite) => {
          ctx.textAlign = "left";
          if (bgWhite) {
            ctx.fillStyle = "white";
            ctx.fillRect(0, 0, w, h);
          } else {
            ctx.clearRect(0, 0, w, h);
          }
          ctx.fillStyle = "black";
          let cur = startX;
          for (let i = 0; i < clusters.length; i++) {
            ctx.fillText(clusters[i], Math.round(cur), layout.baseline);
            cur += widths[i];
          }
        };
      }
      // Normal text stays on crisp 1-bit threshold; color emoji pixels always
      // use the photo JJN + blue-noise dither pipeline.
      drawLine(false);
      const rgba = ctx.getImageData(0, 0, w, h).data;
      const emojiMask = new Uint8Array(w * h);
      let hasEmoji = false;
      for (let p = 0; p < w * h; p++) {
        const i = p * 4;
        const a = rgba[i + 3];
        if (a > 24 && (rgba[i] > 4 || rgba[i + 1] > 4 || rgba[i + 2] > 4)) {
          emojiMask[p] = 1;
          hasEmoji = true;
        } else if (a > 127) {
          bits[offset + (p >> 3)] |= 128 >> (p % 8);
        }
      }
      if (hasEmoji) {
        drawLine(true);
        const lineBits = dither(ctx.getImageData(0, 0, w, h), captionEdits);
        for (let p = 0; p < w * h; p++) {
          if (emojiMask[p] && lineBits[p >> 3] & (128 >> (p % 8))) {
            bits[offset + (p >> 3)] |= 128 >> (p % 8);
          }
        }
      }
    }
  }
  return {
    bits,
    rows,
    textRows,
    spareRows: layout.spareRows,
    lineRows,
    topRows,
    bottomRows,
    trailingEmptyRows: textRows ? bottomRows : rows,
  };
}

export function withInstantFooter(photoProof, footer, profile = defaultProfile) {
  const block = renderCaption(footer, profile);
  const rows = photoProof.rows + block.rows;
  if (!block.rows) return { bits: photoProof.bits, rows, footerRows: 0, trailingEmptyRows: 0 };
  const bits = new Uint8Array(photoProof.bits.length + block.bits.length);
  bits.set(photoProof.bits);
  bits.set(block.bits, photoProof.bits.length);
  return { bits, rows, footerRows: block.rows, trailingEmptyRows: block.trailingEmptyRows };
}

// Measure the printed caption itself so editing controls can avoid its ink.
// Both caption formats put their packed rows at the end of the photo proof.
export function captionInkBounds(proof, width) {
  if (!proof?.footerRows) return null;
  const { bits, rows, footerRows } = proof;
  const stride = width / 8;
  const columns = new Uint8Array(stride);
  let offset = (rows - footerRows) * stride;
  let top = footerRows;
  let bottom = 0;
  for (let y = 0; y < footerRows; y++) {
    let rowInk = 0;
    for (let x = 0; x < stride; x++) {
      const byte = bits[offset++];
      columns[x] |= byte;
      rowInk |= byte;
    }
    if (rowInk) {
      top = Math.min(top, y);
      bottom = y + 1;
    }
  }
  if (!bottom) return null;
  const hasInk = (x) => columns[x >> 3] & (128 >> (x % 8));
  let left = 0;
  let right = width;
  while (!hasInk(left)) left++;
  while (!hasInk(right - 1)) right--;
  return {
    left: left / width,
    right: right / width,
    top: top / footerRows,
    bottom: bottom / footerRows,
  };
}
