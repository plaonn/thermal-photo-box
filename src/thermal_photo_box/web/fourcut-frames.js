import { editableCaption, ensureCaptionFont, renderCaption } from "./caption-layout.js";

export const FOURCUT_LAYOUTS = [
  { id: "strip", name: "세로 네 컷", columns: 1, ratio: 1.6 },
  { id: "grid", name: "바둑판 1:1", columns: 2, ratio: 1 },
  { id: "portrait", name: "바둑판 3:4", columns: 2, ratio: 0.75 },
];

export const FOURCUT_CATEGORIES = [
  { id: "all", label: "전체" },
  { id: "basic", label: "베이직" },
  { id: "receipt", label: "영수증·티켓" },
  { id: "pattern", label: "패턴" },
  { id: "theme", label: "테마" },
];

export const FOURCUT_THEMES = [
  // Basic (3)
  { id: "white", name: "화이트", category: "basic", dark: false },
  { id: "black", name: "블랙", category: "basic", dark: true },
  { id: "classic", name: "클래식 액자", category: "basic", dark: false },
  // Receipt & Ticket — thermal printer specials (6)
  { id: "receipt", name: "영수증 티켓", category: "receipt", dark: false },
  { id: "mart", name: "편의점 영수증", category: "receipt", dark: false },
  { id: "boarding", name: "보딩패스", category: "receipt", dark: false },
  { id: "cinema", name: "영화 티켓", category: "receipt", dark: true },
  { id: "parcel", name: "택배 송장", category: "receipt", dark: false },
  { id: "newspaper", name: "신문 호외", category: "receipt", dark: false },
  // Pattern (7)
  { id: "film", name: "35mm 필름", category: "pattern", dark: true },
  { id: "gingham", name: "깅엄 체크", category: "pattern", dark: false },
  { id: "dots", name: "폴카닷", category: "pattern", dark: false },
  { id: "stripe", name: "스트라이프", category: "pattern", dark: false },
  { id: "gridnote", name: "모눈종이", category: "pattern", dark: false },
  { id: "stamp", name: "우표 천공", category: "pattern", dark: false },
  { id: "halftone", name: "하프톤", category: "pattern", dark: false },
  // Theme (8)
  { id: "window", name: "레트로 창", category: "theme", dark: false },
  { id: "playlist", name: "플레이리스트", category: "theme", dark: false },
  { id: "birthday", name: "생일 파티", category: "theme", dark: false },
  { id: "doodle", name: "두들", category: "theme", dark: false },
  { id: "diary", name: "다이어리", category: "theme", dark: false },
  { id: "polaroid", name: "폴라로이드", category: "theme", dark: false },
  { id: "gameboy", name: "픽셀 게임기", category: "theme", dark: false },
  { id: "comic", name: "만화 4컷", category: "theme", dark: false },
];

const PIXEL_FONT = '"Receipt NeoDGM", "Receipt Galmuri", ui-monospace, monospace';
const SERIF_FONT = '"Receipt Serif", Georgia, serif';

const assetCache = new Map();
let manifestLoaded = false;
let frameFontsPromise = null;

function preloadFrameFonts() {
  if (!frameFontsPromise) {
    frameFontsPromise = Promise.all([
      document.fonts.load(`400 16px "Receipt NeoDGM"`, "가A0"),
      document.fonts.load(`700 24px "Receipt Galmuri"`, "가A0"),
      document.fonts.load(`700 32px "Receipt Serif"`, "THE"),
    ]).catch(() => {});
  }
  return frameFontsPromise;
}

function loadImage(src) {
  if (assetCache.has(src)) return assetCache.get(src);
  const promise = new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
  assetCache.set(src, promise);
  return promise;
}

export async function loadFrameManifest() {
  preloadFrameFonts();
  if (manifestLoaded) return FOURCUT_THEMES;
  manifestLoaded = true;
  try {
    const res = await fetch("/frames/manifest.json", { cache: "no-store" });
    if (!res.ok) return FOURCUT_THEMES;
    const entries = await res.json();
    if (!Array.isArray(entries)) return FOURCUT_THEMES;
    for (const entry of entries) {
      if (!entry?.id || FOURCUT_THEMES.some((t) => t.id === entry.id)) continue;
      FOURCUT_THEMES.push({
        id: String(entry.id),
        name: String(entry.name || entry.id),
        category: ["basic", "receipt", "pattern", "theme"].includes(entry.category)
          ? entry.category
          : "theme",
        dark: Boolean(entry.dark),
        customAssets: entry,
      });
    }
  } catch {
    // Manifest is optional; built-in themes always work.
  }
  await preloadFrameFonts();
  return FOURCUT_THEMES;
}

const DOODLE_STICKERS = [
  "/stickers/cherry.png",
  "/stickers/triple-heart.png",
  "/stickers/ribbon.png",
  "/stickers/sparkle.png",
  "/stickers/star.png",
  "/stickers/daisy.png",
];

async function preloadThemeAssets(theme) {
  const loaded = {};
  if (theme.id === "doodle") {
    const imgs = await Promise.all(DOODLE_STICKERS.map(loadImage));
    loaded.stickers = imgs.filter(Boolean);
  }
  if (theme.customAssets) {
    const { header, footer, corners } = theme.customAssets;
    if (header) loaded.header = await loadImage(header);
    if (footer) loaded.footer = await loadImage(footer);
    if (Array.isArray(corners)) {
      loaded.corners = (await Promise.all(corners.map(loadImage))).filter(Boolean);
    }
  }
  return loaded;
}

function themeMetrics(themeId, layout) {
  const isStrip = layout.columns === 1;
  switch (themeId) {
    case "film":
      return { padX: 48, padTop: 54, gapX: 22, gapY: 28, footerBase: 54, tailH: 14, mat: 3 };
    case "receipt":
      return { padX: 28, padTop: 94, gapX: 18, gapY: 20, footerBase: 48, tailH: 60, mat: 2 };
    case "mart":
      return { padX: 26, padTop: 126, gapX: 16, gapY: 18, footerBase: 48, tailH: 88, mat: 2 };
    case "boarding":
      return { padX: 26, padTop: 112, gapX: 18, gapY: 18, footerBase: 48, tailH: 68, mat: 2 };
    case "cinema":
      return { padX: 32, padTop: 88, gapX: 20, gapY: 22, footerBase: 50, tailH: 50, mat: 3 };
    case "parcel":
      return { padX: 24, padTop: 116, gapX: 16, gapY: 16, footerBase: 48, tailH: 74, mat: 2 };
    case "newspaper":
      return { padX: 24, padTop: 108, gapX: 16, gapY: 18, footerBase: 48, tailH: 30, mat: 2 };
    case "window":
      return { padX: 28, padTop: 72, gapX: 18, gapY: 18, footerBase: 48, tailH: 22, mat: 2 };
    case "playlist":
      return { padX: 28, padTop: 58, gapX: 18, gapY: 18, footerBase: 48, tailH: 92, mat: 2 };
    case "birthday":
      return { padX: 30, padTop: 96, gapX: 20, gapY: 20, footerBase: 64, tailH: 20, mat: 3 };
    case "diary":
      return { padX: 30, padTop: 66, gapX: 20, gapY: 38, footerBase: 54, tailH: 18, mat: 3 };
    case "polaroid":
      return { padX: 28, padTop: 32, gapX: 24, gapY: 42, footerBase: 56, tailH: 16, mat: 0 };
    case "gameboy":
      return { padX: 36, padTop: 62, gapX: 18, gapY: 18, footerBase: 52, tailH: 118, mat: 3 };
    case "comic":
      return { padX: 24, padTop: 28, gapX: 16, gapY: 16, footerBase: 52, tailH: 36, mat: 0 };
    case "stamp":
      return { padX: 34, padTop: 50, gapX: 20, gapY: 20, footerBase: 54, tailH: 22, mat: 4 };
    case "gridnote":
      return { padX: 28, padTop: 56, gapX: 20, gapY: 20, footerBase: 54, tailH: 16, mat: 4 };
    case "classic":
      return { padX: 36, padTop: 42, gapX: 20, gapY: 20, footerBase: 56, tailH: 22, mat: 4 };
    case "gingham":
    case "dots":
    case "stripe":
    case "halftone":
      return { padX: 28, padTop: 32, gapX: 22, gapY: 22, footerBase: 58, tailH: 18, mat: 8 };
    case "doodle":
      return { padX: 30, padTop: 44, gapX: 22, gapY: 24, footerBase: 64, tailH: 18, mat: 4 };
    case "black":
      return { padX: 24, padTop: 28, gapX: 20, gapY: 20, footerBase: 56, tailH: 16, mat: 3 };
    default:
      return { padX: isStrip ? 22 : 20, padTop: 24, gapX: 18, gapY: 18, footerBase: 56, tailH: 16, mat: 0 };
  }
}

export function fourcutGeometry(layout, theme, width, captionRows = 0) {
  const m = themeMetrics(theme.id, layout);
  const columns = layout.columns;
  const rowCount = 4 / columns;
  const usable = width - 2 * m.padX - (columns - 1) * m.gapX;
  const slotWidth = 8 * Math.floor(usable / (8 * columns));
  const slotHeight = Math.round(slotWidth / layout.ratio);
  const left = Math.round((width - columns * slotWidth - (columns - 1) * m.gapX) / 2);
  const cells = Array.from({ length: 4 }, (_, i) => ({
    x: left + (i % columns) * (slotWidth + m.gapX),
    y: m.padTop + Math.floor(i / columns) * (slotHeight + m.gapY),
  }));
  const extraGapBottom = theme.id === "polaroid" ? 28 : theme.id === "diary" ? 24 : 0;
  const contentBottom = m.padTop + rowCount * slotHeight + (rowCount - 1) * m.gapY + extraGapBottom;
  const captionZoneH = captionRows > 0 ? Math.max(m.footerBase, captionRows + 16) : m.footerBase;
  const footerH = captionZoneH + m.tailH;
  const rows = contentBottom + footerH;
  const settings = { width: slotWidth, horizontal: false, slotRatio: slotWidth / slotHeight };
  return {
    width,
    rows,
    cells,
    slotWidth,
    slotHeight,
    contentBottom,
    footerY: contentBottom,
    captionZoneY: contentBottom + 8,
    captionZoneH,
    footerH,
    tailH: m.tailH,
    mat: m.mat,
    padX: m.padX,
    padTop: m.padTop,
    settings,
  };
}

// ── Crisp Integer 1-bit Primitives ───────────────────────────────

function strokeBox(ctx, x, y, w, h, t = 2, color = "#000") {
  x = Math.round(x);
  y = Math.round(y);
  w = Math.round(w);
  h = Math.round(h);
  t = Math.max(1, Math.round(t));
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, t);
  ctx.fillRect(x, y + h - t, w, t);
  ctx.fillRect(x, y, t, h);
  ctx.fillRect(x + w - t, y, t, h);
}

function drawDashedHLine(ctx, x0, x1, y, dash = 8, gap = 6, t = 2, color = "#000") {
  ctx.fillStyle = color;
  for (let x = Math.round(x0); x < x1; x += dash + gap) {
    ctx.fillRect(x, Math.round(y), Math.min(dash, x1 - x), t);
  }
}

function makePatternCanvas(w, h, draw) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, w, h);
  draw(g, w, h);
  return c;
}

function drawBarcode(ctx, width, y, h, margin = 120) {
  const pattern = [
    2, 1, 3, 1, 1, 2, 3, 1, 2, 1, 1, 3, 2, 2, 1, 1, 3, 1, 2, 1, 2, 3, 1, 1, 2, 1, 3, 2, 1, 2, 1,
    1, 3, 1, 2,
  ];
  let totalUnits = 0;
  for (let i = 0; i < pattern.length; i++) totalUnits += pattern[i] + 1;
  const unit = Math.max(2, Math.floor((width - margin) / totalUnits));
  let bx = Math.round((width - totalUnits * unit) / 2);
  ctx.fillStyle = "#000";
  for (const w of pattern) {
    ctx.fillRect(bx, Math.round(y), w * unit, Math.round(h));
    bx += (w + 1) * unit;
  }
}

function drawStar(ctx, cx, cy, r, fill = true) {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const rad = i % 2 === 0 ? r : r * 0.36;
    const x = cx + Math.cos(a) * rad;
    const y = cy + Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  if (fill) ctx.fill();
  else {
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

function drawSerratedTop(ctx, width, depth = 10, tooth = 16) {
  ctx.fillStyle = "#000";
  ctx.beginPath();
  ctx.moveTo(0, 0);
  for (let x = 0; x < width; x += tooth) {
    ctx.lineTo(x + tooth / 2, depth);
    ctx.lineTo(x + tooth, 0);
  }
  ctx.closePath();
  ctx.fill();
}

// ── Pattern Backgrounds ───────────────────────────────────────────

function drawGingham(ctx, width, height) {
  // 2x2 dot gingham: clean at 203dpi thermal without 1px heat moire.
  const cell = 24;
  const tile = makePatternCanvas(cell * 2, cell * 2, (g) => {
    g.fillStyle = "#000";
    for (let y = 0; y < cell * 2; y += 2) {
      for (let x = 0; x < cell * 2; x += 2) {
        const inCol = x < cell;
        const inRow = y < cell;
        if (inCol && inRow) {
          if (((x >> 1) + (y >> 1)) % 2 === 0) g.fillRect(x, y, 2, 2);
        } else if (inCol || inRow) {
          if ((x >> 1) % 2 === 0 && (y >> 1) % 2 === 0) g.fillRect(x, y, 2, 2);
        }
      }
    }
  });
  ctx.fillStyle = ctx.createPattern(tile, "repeat");
  ctx.fillRect(0, 0, width, height);
}

function drawDots(ctx, width, height) {
  const tile = makePatternCanvas(28, 28, (g) => {
    g.fillStyle = "#000";
    g.beginPath();
    g.arc(7, 7, 3.5, 0, Math.PI * 2);
    g.arc(21, 21, 3.5, 0, Math.PI * 2);
    g.fill();
  });
  ctx.fillStyle = ctx.createPattern(tile, "repeat");
  ctx.fillRect(0, 0, width, height);
}

function drawStripe(ctx, width, height) {
  const tile = makePatternCanvas(20, 20, (g) => {
    g.strokeStyle = "#000";
    g.lineWidth = 4;
    g.beginPath();
    g.moveTo(-4, 20);
    g.lineTo(20, -4);
    g.moveTo(0, 36);
    g.lineTo(36, 0);
    g.stroke();
  });
  ctx.fillStyle = ctx.createPattern(tile, "repeat");
  ctx.fillRect(0, 0, width, height);
}

function drawHalftone(ctx, width, height) {
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#000";
  const step = 14;
  for (let y = step / 2; y < height; y += step) {
    const edgeDist = Math.min(y, height - y) / (height * 0.45);
    const t = Math.max(0, 1 - edgeDist);
    const r = 1.4 + t * 3.6;
    const offset = Math.floor(y / step) % 2 ? step / 2 : 0;
    for (let x = offset; x < width; x += step) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawGridNote(ctx, width, height) {
  const step = 20;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#000";
  for (let x = step; x < width; x += step) {
    for (let y = 36; y < height; y += 6) ctx.fillRect(x, y, 2, 2);
  }
  for (let y = 36; y < height; y += step) {
    for (let x = 0; x < width; x += 6) ctx.fillRect(x, y, 2, 2);
  }
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, 34);
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 34, width, 2);
  const count = 11;
  const span = (width - 80) / (count - 1);
  for (let i = 0; i < count; i++) {
    const cx = Math.round(40 + i * span);
    ctx.beginPath();
    ctx.arc(cx, 20, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.arc(cx, 20, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#000";
    ctx.fillRect(cx - 2, 0, 4, 15);
  }
}

function drawStamp(ctx, width, height) {
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#fff";
  ctx.fillRect(10, 10, width - 20, height - 20);
  const pitch = 22;
  const r = 7;
  ctx.fillStyle = "#fff";
  for (let x = 16; x <= width - 16; x += pitch) {
    ctx.beginPath();
    ctx.arc(x, 0, r, 0, Math.PI * 2);
    ctx.arc(x, height, r, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let y = 16; y <= height - 16; y += pitch) {
    ctx.beginPath();
    ctx.arc(0, y, r, 0, Math.PI * 2);
    ctx.arc(width, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 4]);
  ctx.strokeRect(18, 18, width - 36, height - 36);
  ctx.setLineDash([]);
  ctx.save();
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 2;
  const px = width - 58;
  const py = 34;
  ctx.beginPath();
  ctx.arc(px, py, 12, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(px, py, 7, 0, Math.PI * 2);
  ctx.stroke();
  for (let i = -1; i <= 1; i++) {
    ctx.beginPath();
    ctx.moveTo(px - 44, py + i * 5);
    ctx.quadraticCurveTo(px - 31, py + i * 5 - 3, px - 18, py + i * 5);
    ctx.stroke();
  }
  ctx.restore();
}

function drawFilm(ctx, geo) {
  const { width, rows, cells, slotHeight } = geo;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, width, rows);
  ctx.fillStyle = "#fff";
  const holeW = 18;
  const holeH = 26;
  const pitch = 46;
  for (let y = 26; y + holeH < rows - 16; y += pitch) {
    ctx.beginPath();
    ctx.roundRect(12, y, holeW, holeH, 4);
    ctx.roundRect(width - 12 - holeW, y, holeW, holeH, 4);
    ctx.fill();
  }
  ctx.fillStyle = "#fff";
  ctx.font = `400 16px ${PIXEL_FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText("▶ THERMAL 203", 48, 28);
  ctx.textAlign = "right";
  ctx.fillText("400TX · ISO 400", width - 48, 28);
  // Crisp vertical frame numbers on right rail (between sprockets).
  ctx.textAlign = "center";
  cells.forEach((cell, i) => {
    ctx.fillText(`${i + 1}A`, width - 21, cell.y + slotHeight / 2);
  });
}

function drawClassic(ctx, width, height) {
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  strokeBox(ctx, 10, 10, width - 20, height - 20, 4, "#000");
  strokeBox(ctx, 18, 18, width - 36, height - 36, 2, "#000");
  const corners = [
    [19, 19],
    [width - 19, 19],
    [19, height - 19],
    [width - 19, height - 19],
  ];
  ctx.fillStyle = "#000";
  for (const [cx, cy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx, cy - 7);
    ctx.lineTo(cx + 7, cy);
    ctx.lineTo(cx, cy + 7);
    ctx.lineTo(cx - 7, cy);
    ctx.closePath();
    ctx.fill();
  }
}

// ── Receipt & Ticket Specials (Thermal Printer Native) ───────────

function drawReceiptTicket(ctx, geo) {
  const { width, rows, footerY, captionZoneH } = geo;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, rows);
  drawSerratedTop(ctx, width, 10, 16);
  ctx.fillStyle = "#000";
  ctx.font = `700 24px ${PIXEL_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("★ RECEIPT PHOTO BOX ★", width / 2, 38);
  ctx.font = `400 16px ${PIXEL_FONT}`;
  ctx.fillText("NO.0203 · ADMIT FOUR · 80MM", width / 2, 66);
  drawDashedHLine(ctx, 24, width - 24, 82, 8, 6, 2, "#000");
  drawDashedHLine(ctx, 24, width - 24, footerY + captionZoneH + 4, 8, 6, 2, "#000");
  drawBarcode(ctx, width, rows - 44, 30, 140);
}

function drawMartReceipt(ctx, geo) {
  const { width, rows, footerY, captionZoneH } = geo;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, rows);
  drawSerratedTop(ctx, width, 8, 14);
  ctx.fillStyle = "#000";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `400 32px ${PIXEL_FONT}`;
  ctx.fillText("영수증 사진관", width / 2, 38);
  ctx.font = `400 16px ${PIXEL_FONT}`;
  ctx.fillText("THERMAL 203DPI · POS #01", width / 2, 66);
  ctx.fillRect(24, 80, width - 48, 2);
  ctx.textAlign = "left";
  ctx.fillText("ITEM", 28, 98);
  ctx.textAlign = "center";
  ctx.fillText("QTY", width / 2 + 40, 98);
  ctx.textAlign = "right";
  ctx.fillText("AMT", width - 28, 98);
  ctx.fillRect(24, 112, width - 48, 2);

  const sumY = footerY + captionZoneH + 8;
  ctx.fillRect(24, sumY, width - 48, 2);
  ctx.font = `400 16px ${PIXEL_FONT}`;
  ctx.textAlign = "left";
  ctx.fillText("4-CUT PHOTO MEMORY", 28, sumY + 22);
  ctx.textAlign = "right";
  ctx.fillText("PRICELESS", width - 28, sumY + 22);
  drawBarcode(ctx, width, rows - 44, 28, 160);
}

function drawBoardingPass(ctx, geo) {
  const { width, rows, footerY, captionZoneH } = geo;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, rows);
  strokeBox(ctx, 14, 14, width - 28, rows - 28, 3, "#000");
  ctx.fillStyle = "#000";
  ctx.fillRect(14, 14, width - 28, 44);
  ctx.fillStyle = "#fff";
  ctx.font = `400 24px ${PIXEL_FONT}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("✈ BOARDING PASS", 28, 37);
  ctx.textAlign = "right";
  ctx.font = `400 16px ${PIXEL_FONT}`;
  ctx.fillText("FIRST CLASS", width - 28, 37);

  ctx.fillStyle = "#000";
  ctx.font = `400 24px ${PIXEL_FONT}`;
  ctx.textAlign = "left";
  ctx.fillText("NOW -> MEM", 28, 82);
  ctx.font = `400 16px ${PIXEL_FONT}`;
  ctx.textAlign = "right";
  ctx.fillText("GATE 04 · SEAT 4A", width - 28, 82);
  ctx.fillRect(14, 100, width - 28, 2);

  const tearY = footerY + captionZoneH + 10;
  drawDashedHLine(ctx, 28, width - 28, tearY, 8, 6, 2, "#000");
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(14, tearY, 10, 0, Math.PI * 2);
  ctx.arc(width - 14, tearY, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(14, tearY, 10, -Math.PI / 2, Math.PI / 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(width - 14, tearY, 10, Math.PI / 2, (Math.PI * 3) / 2);
  ctx.stroke();
  drawBarcode(ctx, width, rows - 50, 26, 140);
}

function drawCinemaTicket(ctx, geo) {
  const { width, rows, footerY, captionZoneH } = geo;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, width, rows);
  strokeBox(ctx, 14, 14, width - 28, rows - 28, 3, "#fff");
  ctx.fillStyle = "#fff";
  for (const [cx, cy] of [
    [14, 14],
    [width - 14, 14],
    [14, rows - 14],
    [width - 14, rows - 14],
  ]) {
    ctx.beginPath();
    ctx.arc(cx, cy, 12, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `400 24px ${PIXEL_FONT}`;
  ctx.fillText("★ CINEMA · ADMIT ONE ★", width / 2, 42);
  ctx.font = `400 16px ${PIXEL_FONT}`;
  ctx.fillText("SCREEN 04 · ROW A · SEAT 01-04", width / 2, 68);

  const stubY = footerY + captionZoneH + 10;
  drawDashedHLine(ctx, 28, width - 28, stubY, 8, 6, 2, "#fff");
  ctx.fillStyle = "#fff";
  ctx.font = `400 16px ${PIXEL_FONT}`;
  ctx.fillText("NO.203-0404 · KEEP THIS STUB", width / 2, rows - 26);
}

function drawParcelLabel(ctx, geo) {
  const { width, rows, footerY, captionZoneH } = geo;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, rows);
  strokeBox(ctx, 10, 10, width - 20, rows - 20, 4, "#000");
  ctx.fillStyle = "#000";
  ctx.fillRect(10, 10, 118, 90);
  ctx.fillStyle = "#fff";
  ctx.font = `400 48px ${PIXEL_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("4C", 69, 57);

  ctx.fillStyle = "#000";
  ctx.textAlign = "left";
  ctx.font = `400 24px ${PIXEL_FONT}`;
  ctx.fillText("PRIORITY PHOTO", 142, 34);
  ctx.font = `400 16px ${PIXEL_FONT}`;
  ctx.fillText("FRAGILE · HANDLE WITH CARE", 142, 62);
  ctx.fillText("ZONE 203-DPI / WT 80MM", 142, 84);
  ctx.fillRect(10, 100, width - 20, 4);

  const barTop = footerY + captionZoneH + 8;
  ctx.fillRect(10, barTop, width - 20, 4);
  drawBarcode(ctx, width, barTop + 12, 32, 90);
  ctx.font = `400 16px ${PIXEL_FONT}`;
  ctx.textAlign = "center";
  ctx.fillText("TRK# 4CUT-2030-8080-0004", width / 2, rows - 20);
}

function drawNewspaper(ctx, geo) {
  const { width, rows } = geo;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, rows);
  ctx.fillStyle = "#000";
  ctx.fillRect(16, 14, width - 32, 6);
  ctx.fillRect(16, 23, width - 32, 2);
  ctx.font = `700 30px ${SERIF_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("THE DAILY FOURCUT", width / 2, 50);
  ctx.fillRect(16, 70, width - 32, 2);
  ctx.font = `400 16px ${PIXEL_FONT}`;
  ctx.textAlign = "left";
  ctx.fillText("VOL.04 · EXTRA", 20, 86);
  ctx.textAlign = "right";
  ctx.fillText("THERMAL PRESS 203", width - 20, 86);
  ctx.fillRect(16, 98, width - 32, 4);
  ctx.fillRect(16, rows - 22, width - 32, 2);
  ctx.fillRect(16, rows - 17, width - 32, 4);
}

// ── Theme Backgrounds ─────────────────────────────────────────────

function drawWindow(ctx, width, height) {
  // Authentic Classic Mac / retro 1-bit window: white title bar + crisp 2px black pinstripes.
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  // Crisp integer drop shadow (6px offset).
  ctx.fillStyle = "#000";
  ctx.fillRect(14, 14, width - 22, height - 22);
  // Window body.
  ctx.fillStyle = "#fff";
  ctx.fillRect(8, 8, width - 22, height - 22);
  strokeBox(ctx, 8, 8, width - 22, height - 22, 3, "#000");

  // Title bar divider (44px tall).
  const barBottom = 52;
  ctx.fillStyle = "#000";
  ctx.fillRect(8, barBottom, width - 22, 3);

  // Horizontal black pinstripes with generous 4px white breathing room (heat-safe).
  for (let y = 16; y <= 44; y += 6) {
    ctx.fillRect(16, y, width - 38, 2);
  }

  // Left Classic Mac close box (white gutter + crisp 2px box + inner square).
  ctx.fillStyle = "#fff";
  ctx.fillRect(18, 15, 28, 30);
  strokeBox(ctx, 21, 18, 22, 24, 2, "#000");
  strokeBox(ctx, 27, 24, 10, 12, 2, "#000");

  // Right zoom / collapse boxes (pure integer rects, zero anti-aliased diagonals).
  ctx.fillStyle = "#fff";
  ctx.fillRect(width - 78, 15, 56, 30);
  strokeBox(ctx, width - 74, 18, 22, 24, 2, "#000");
  ctx.fillStyle = "#000";
  ctx.fillRect(width - 69, 34, 12, 3);
  strokeBox(ctx, width - 48, 18, 22, 24, 2, "#000");
  strokeBox(ctx, width - 44, 22, 14, 16, 2, "#000");

  // Centered white title pill + crisp 16px pixel font.
  ctx.fillStyle = "#fff";
  ctx.fillRect(width / 2 - 104, 14, 208, 32);
  ctx.fillStyle = "#000";
  ctx.font = `400 16px ${PIXEL_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("FOURCUT.BMP", width / 2, 31);
}

function drawPlaylist(ctx, geo) {
  const { width, rows, footerY, captionZoneH } = geo;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, rows);
  strokeBox(ctx, 10, 10, width - 20, rows - 20, 3, "#000");
  ctx.fillStyle = "#000";
  ctx.font = `400 16px ${PIXEL_FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText("♪ NOW PLAYING", 28, 35);
  ctx.textAlign = "right";
  ctx.fillText("•••", width - 28, 35);
  const ctrlY = footerY + captionZoneH + 34;
  const barLeft = 36;
  const barRight = width - 36;
  const barW = barRight - barLeft;
  ctx.fillStyle = "#000";
  ctx.fillRect(barLeft, ctrlY - 22, barW, 3);
  ctx.fillRect(barLeft, ctrlY - 24, Math.round(barW * 0.42), 7);
  ctx.beginPath();
  ctx.arc(barLeft + Math.round(barW * 0.42), ctrlY - 21, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = `400 16px ${PIXEL_FONT}`;
  ctx.textAlign = "left";
  ctx.fillText("01:24", barLeft, ctrlY - 4);
  ctx.textAlign = "right";
  ctx.fillText("03:18", barRight, ctrlY - 4);
  const cx = width / 2;
  const py = ctrlY + 26;
  ctx.beginPath();
  ctx.arc(cx, py, 20, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.moveTo(cx - 5, py - 9);
  ctx.lineTo(cx + 10, py);
  ctx.lineTo(cx - 5, py + 9);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#000";
  ctx.fillRect(cx - 72, py - 9, 4, 18);
  ctx.beginPath();
  ctx.moveTo(cx - 50, py - 9);
  ctx.lineTo(cx - 67, py);
  ctx.lineTo(cx - 50, py + 9);
  ctx.closePath();
  ctx.fill();
  ctx.fillRect(cx + 68, py - 9, 4, 18);
  ctx.beginPath();
  ctx.moveTo(cx + 50, py - 9);
  ctx.lineTo(cx + 67, py);
  ctx.lineTo(cx + 50, py + 9);
  ctx.closePath();
  ctx.fill();
}

function drawBirthday(ctx, geo) {
  const { width, rows, footerY, captionZoneH } = geo;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, rows);
  strokeBox(ctx, 10, 10, width - 20, rows - 20, 3, "#000");
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(10, 18);
  ctx.quadraticCurveTo(width / 2, 46, width - 10, 18);
  ctx.stroke();
  const flags = 9;
  for (let i = 0; i < flags; i++) {
    const t0 = (i + 0.15) / flags;
    const t1 = (i + 0.85) / flags;
    const tm = (t0 + t1) / 2;
    const x0 = 14 + t0 * (width - 28);
    const x1 = 14 + t1 * (width - 28);
    const xm = 14 + tm * (width - 28);
    const curveY = (t) => 18 + 28 * 2 * t * (1 - t);
    ctx.beginPath();
    ctx.moveTo(x0, curveY(t0));
    ctx.lineTo(x1, curveY(t1));
    ctx.lineTo(xm, curveY(tm) + 22);
    ctx.closePath();
    if (i % 2 === 0) {
      ctx.fillStyle = "#000";
      ctx.fill();
    } else {
      ctx.fillStyle = "#fff";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }
  ctx.fillStyle = "#000";
  ctx.font = `400 24px ${PIXEL_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("HAPPY BIRTHDAY!", width / 2, 74);
  drawStar(ctx, 48, 72, 11, true);
  drawStar(ctx, width - 48, 72, 11, true);
  const cakeX = 44;
  const cakeY = footerY + captionZoneH / 2 + 4;
  strokeBox(ctx, cakeX - 14, cakeY - 6, 28, 16, 2, "#000");
  ctx.fillStyle = "#000";
  ctx.fillRect(cakeX - 2, cakeY - 15, 4, 9);
  ctx.beginPath();
  ctx.arc(cakeX, cakeY - 19, 3, 0, Math.PI * 2);
  ctx.fill();
  drawStar(ctx, width - 44, footerY + captionZoneH / 2, 11, false);
}

function drawDiary(ctx, geo) {
  const { width, rows, cells, slotWidth, slotHeight } = geo;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, rows);
  strokeBox(ctx, 12, 12, width - 24, rows - 24, 3, "#000");
  ctx.fillStyle = "#000";
  ctx.font = `400 24px ${PIXEL_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("PHOTO DIARY · 4 CUTS", width / 2, 40);
  for (const [cx, rot] of [
    [42, -0.35],
    [width - 42, 0.35],
  ]) {
    ctx.save();
    ctx.translate(cx, 24);
    ctx.rotate(rot);
    ctx.fillStyle = "#fff";
    ctx.fillRect(-26, -8, 52, 16);
    strokeBox(ctx, -26, -8, 52, 16, 2, "#000");
    ctx.restore();
  }
  ctx.fillStyle = "#000";
  ctx.font = `400 16px ${PIXEL_FONT}`;
  ctx.textAlign = "left";
  cells.forEach((cell, i) => {
    const y = cell.y + slotHeight + 19;
    ctx.fillText(`#0${i + 1}`, cell.x + 2, y);
    ctx.fillRect(cell.x + 44, y + 4, slotWidth - 48, 2);
  });
}

function drawPolaroid(ctx, geo) {
  const { width, rows, cells, slotWidth, slotHeight } = geo;
  // Clean 2x2 sparse desk dots (no 1px heat moire).
  const tile = makePatternCanvas(12, 12, (g) => {
    g.fillStyle = "#000";
    g.fillRect(0, 0, 2, 2);
    g.fillRect(6, 6, 2, 2);
  });
  ctx.fillStyle = ctx.createPattern(tile, "repeat");
  ctx.fillRect(0, 0, width, rows);
  for (const cell of cells) {
    const px = cell.x - 10;
    const py = cell.y - 10;
    const pw = slotWidth + 20;
    const ph = slotHeight + 38;
    ctx.fillStyle = "#000";
    ctx.fillRect(px + 6, py + 6, pw, ph);
    ctx.fillStyle = "#fff";
    ctx.fillRect(px, py, pw, ph);
    strokeBox(ctx, px, py, pw, ph, 2, "#000");
  }
}

function drawGameboy(ctx, geo) {
  const { width, rows, footerY, captionZoneH } = geo;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, rows);
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(12, 12, width - 24, rows - 24, [14, 14, 44, 14]);
  ctx.stroke();
  const bezelTop = 26;
  const bezelBottom = footerY + 10;
  ctx.fillStyle = "#000";
  ctx.beginPath();
  ctx.roundRect(24, bezelTop, width - 48, bezelBottom - bezelTop, [10, 10, 26, 10]);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.font = `400 16px ${PIXEL_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("DOT MATRIX · THERMAL", width / 2, bezelTop + 18);
  ctx.beginPath();
  ctx.arc(40, bezelTop + 18, 4, 0, Math.PI * 2);
  ctx.fill();

  const padY = footerY + captionZoneH + 54;
  const dX = 88;
  ctx.fillStyle = "#000";
  ctx.fillRect(dX - 12, padY - 34, 24, 68);
  ctx.fillRect(dX - 34, padY - 12, 68, 24);
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(dX, padY, 7, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#000";
  for (const [bx, by, label] of [
    [width - 126, padY + 12, "B"],
    [width - 72, padY - 12, "A"],
  ]) {
    ctx.beginPath();
    ctx.arc(bx, by, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.font = `400 16px ${PIXEL_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, bx, by + 1);
    ctx.fillStyle = "#000";
  }
  for (const sx of [width / 2 - 42, width / 2 + 10]) {
    ctx.save();
    ctx.translate(sx + 16, padY + 34);
    ctx.rotate(-0.35);
    ctx.beginPath();
    ctx.roundRect(-18, -5, 36, 10, 5);
    ctx.fill();
    ctx.restore();
  }
}

function drawComic(ctx, geo) {
  const { width, rows, cells, slotWidth, slotHeight } = geo;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, rows);
  for (const cell of cells) {
    ctx.fillStyle = "#000";
    ctx.fillRect(cell.x + 6, cell.y + 6, slotWidth, slotHeight);
    ctx.fillStyle = "#fff";
    ctx.fillRect(cell.x, cell.y, slotWidth, slotHeight);
    strokeBox(ctx, cell.x - 4, cell.y - 4, slotWidth + 8, slotHeight + 8, 4, "#000");
  }
  ctx.fillStyle = "#000";
  ctx.font = `400 16px ${PIXEL_FONT}`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillText("TO BE CONTINUED... ▶", width - 24, rows - 18);
}

function drawDoodleOverlay(ctx, geo, assets) {
  const { width, rows, footerY, captionZoneH } = geo;
  const stickers = assets?.stickers || [];
  if (stickers.length) {
    const spots = [
      { idx: 0, x: 34, y: 24, size: 40, angle: -0.2 },
      { idx: 3, x: width - 34, y: 24, size: 36, angle: 0.15 },
      { idx: 1, x: 42, y: footerY + captionZoneH / 2, size: 42, angle: -0.15 },
      { idx: 2, x: width - 42, y: footerY + captionZoneH / 2, size: 42, angle: 0.18 },
    ];
    for (const s of spots) {
      const img = stickers[s.idx % stickers.length];
      if (!img) continue;
      const scale = Math.min(s.size / img.naturalWidth, s.size / img.naturalHeight);
      const dw = img.naturalWidth * scale;
      const dh = img.naturalHeight * scale;
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(s.angle);
      ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
    }
  } else {
    ctx.fillStyle = "#000";
    drawStar(ctx, 32, 24, 10, true);
    drawStar(ctx, width - 32, 24, 10, true);
    drawStar(ctx, 40, footerY + captionZoneH / 2, 11, false);
    drawStar(ctx, width - 40, footerY + captionZoneH / 2, 11, false);
  }
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(11, 11, width - 22, rows - 22, 14);
  ctx.stroke();
}

function drawBackground(ctx, theme, geo) {
  const { width, rows } = geo;
  switch (theme.id) {
    case "black":
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, width, rows);
      break;
    case "classic":
      drawClassic(ctx, width, rows);
      break;
    case "receipt":
      drawReceiptTicket(ctx, geo);
      break;
    case "mart":
      drawMartReceipt(ctx, geo);
      break;
    case "boarding":
      drawBoardingPass(ctx, geo);
      break;
    case "cinema":
      drawCinemaTicket(ctx, geo);
      break;
    case "parcel":
      drawParcelLabel(ctx, geo);
      break;
    case "newspaper":
      drawNewspaper(ctx, geo);
      break;
    case "film":
      drawFilm(ctx, geo);
      break;
    case "gingham":
      drawGingham(ctx, width, rows);
      break;
    case "dots":
      drawDots(ctx, width, rows);
      break;
    case "stripe":
      drawStripe(ctx, width, rows);
      break;
    case "gridnote":
      drawGridNote(ctx, width, rows);
      break;
    case "stamp":
      drawStamp(ctx, width, rows);
      break;
    case "halftone":
      drawHalftone(ctx, width, rows);
      break;
    case "window":
      drawWindow(ctx, width, rows);
      break;
    case "playlist":
      drawPlaylist(ctx, geo);
      break;
    case "birthday":
      drawBirthday(ctx, geo);
      break;
    case "diary":
      drawDiary(ctx, geo);
      break;
    case "polaroid":
      drawPolaroid(ctx, geo);
      break;
    case "gameboy":
      drawGameboy(ctx, geo);
      break;
    case "comic":
      drawComic(ctx, geo);
      break;
    default:
      ctx.fillStyle = theme.dark ? "#000" : "#fff";
      ctx.fillRect(0, 0, width, rows);
  }
}

function drawSlotMat(ctx, theme, geo) {
  const { cells, slotWidth, slotHeight, mat } = geo;
  const outlined = new Set([
    "gingham",
    "dots",
    "stripe",
    "halftone",
    "window",
    "diary",
    "classic",
    "polaroid",
    "newspaper",
  ]);
  for (const { x, y } of cells) {
    if (mat > 0) {
      ctx.fillStyle = "#fff";
      ctx.fillRect(x - mat, y - mat, slotWidth + mat * 2, slotHeight + mat * 2);
    }
    ctx.fillStyle = "#fff";
    ctx.fillRect(x, y, slotWidth, slotHeight);
    if (!theme.dark && outlined.has(theme.id)) {
      strokeBox(ctx, x - 2, y - 2, slotWidth + 4, slotHeight + 4, 2, "#000");
    }
  }
}

const PATTERN_MAT_THEMES = new Set(["gingham", "dots", "stripe", "halftone"]);

function compositeCaptionBlock(ctx, theme, geo, block) {
  if (!block || !block.rows) return;
  const startY = geo.captionZoneY + Math.max(0, Math.floor((geo.captionZoneH - block.rows) / 2));

  if (PATTERN_MAT_THEMES.has(theme.id)) {
    const first = geo.cells[0];
    const last = geo.cells[geo.cells.length - 1];
    const matLeft = first.x - geo.mat;
    const matRight = last.x + geo.slotWidth + geo.mat;
    ctx.fillStyle = "#fff";
    ctx.fillRect(matLeft, startY - 4, matRight - matLeft, block.rows + 8);
    strokeBox(ctx, matLeft, startY - 4, matRight - matLeft, block.rows + 8, 2, "#000");
  }

  const halo = theme.id === "polaroid" ? 3 : 0;
  const topY = Math.max(0, startY - halo);
  const botY = Math.min(geo.rows, startY + block.rows + halo);
  const spanH = botY - topY;
  const img = ctx.getImageData(0, topY, geo.width, spanH);
  const data = img.data;
  const stride = geo.width / 8;
  const fg = theme.dark ? 255 : 0;

  if (halo > 0) {
    // Clear sparse background dots around each glyph without drawing any box.
    for (let row = 0; row < block.rows; row++) {
      const srcRow = row * stride;
      for (let col = 0; col < geo.width; col++) {
        if (!(block.bits[srcRow + (col >> 3)] & (128 >> (col & 7)))) continue;
        const cy = startY + row - topY;
        const y0 = Math.max(0, cy - halo);
        const y1 = Math.min(spanH - 1, cy + halo);
        const x0 = Math.max(0, col - halo);
        const x1 = Math.min(geo.width - 1, col + halo);
        for (let y = y0; y <= y1; y++) {
          const dstRow = y * geo.width;
          for (let x = x0; x <= x1; x++) {
            const p = (dstRow + x) * 4;
            data[p] = 255;
            data[p + 1] = 255;
            data[p + 2] = 255;
            data[p + 3] = 255;
          }
        }
      }
    }
  }

  for (let row = 0; row < block.rows; row++) {
    const srcRow = row * stride;
    const dstRow = (startY + row - topY) * geo.width;
    for (let col = 0; col < geo.width; col++) {
      if (block.bits[srcRow + (col >> 3)] & (128 >> (col & 7))) {
        const p = (dstRow + col) * 4;
        data[p] = fg;
        data[p + 1] = fg;
        data[p + 2] = fg;
        data[p + 3] = 255;
      }
    }
  }
  ctx.putImageData(img, 0, topY);
}

function drawCustomAssets(ctx, geo, assets) {
  if (!assets) return;
  if (assets.header) {
    const img = assets.header;
    const scale = Math.min((geo.width - 40) / img.naturalWidth, (geo.padTop - 8) / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    ctx.drawImage(img, (geo.width - dw) / 2, (geo.padTop - dh) / 2, dw, dh);
  }
  if (assets.footer) {
    const img = assets.footer;
    const scale = Math.min((geo.width - 40) / img.naturalWidth, (geo.footerH - 12) / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    ctx.drawImage(img, (geo.width - dw) / 2, geo.footerY + (geo.footerH - dh) / 2, dw, dh);
  }
}

export async function renderFourcutSheet({ layout, theme, profile, photos, renderSlot, footer }) {
  const hasFooter = Boolean(footer && (footer.caption?.trim() || footer.spaceMm > 0));
  const [assets] = await Promise.all([
    preloadThemeAssets(theme),
    preloadFrameFonts(),
    hasFooter ? ensureCaptionFont(footer, profile) : Promise.resolve(),
  ]);

  let captionBlock = null;
  if (hasFooter) {
    captionBlock = renderCaption(editableCaption(footer, profile), profile);
  }

  const geo = fourcutGeometry(layout, theme, profile.width, captionBlock?.rows ?? 0);
  const canvas = document.createElement("canvas");
  canvas.width = geo.width;
  canvas.height = geo.rows;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  drawBackground(ctx, theme, geo);
  drawSlotMat(ctx, theme, geo);

  const imgData = ctx.getImageData(0, 0, geo.width, geo.rows);
  const data = imgData.data;
  const slotBytes = geo.slotWidth / 8;

  photos.forEach((frame, index) => {
    if (!frame) return;
    const slotBits = renderSlot(frame, geo.settings);
    const { x, y } = geo.cells[index];
    for (let row = 0; row < geo.slotHeight; row++) {
      const srcRow = row * slotBytes;
      const dstRow = (y + row) * geo.width + x;
      for (let col = 0; col < geo.slotWidth; col++) {
        const black = Boolean(slotBits[srcRow + (col >> 3)] & (128 >> (col & 7)));
        const v = black ? 0 : 255;
        const p = (dstRow + col) * 4;
        data[p] = v;
        data[p + 1] = v;
        data[p + 2] = v;
        data[p + 3] = 255;
      }
    }
  });
  ctx.putImageData(imgData, 0, 0);

  if (theme.id === "doodle") drawDoodleOverlay(ctx, geo, assets);
  if (theme.customAssets) drawCustomAssets(ctx, geo, assets);
  if (captionBlock) compositeCaptionBlock(ctx, theme, geo, captionBlock);

  const finalPixels = ctx.getImageData(0, 0, geo.width, geo.rows).data;
  const rowBytes = geo.width / 8;
  const bits = new Uint8Array(rowBytes * geo.rows);
  for (let p = 0; p < geo.width * geo.rows; p++) {
    const i = p * 4;
    const luma = 0.299 * finalPixels[i] + 0.587 * finalPixels[i + 1] + 0.114 * finalPixels[i + 2];
    if (luma < 128) bits[p >> 3] |= 128 >> (p & 7);
  }
  return { bits, rows: geo.rows, geo, bodyRows: geo.contentBottom };
}

export function renderThemeThumbnail(theme, canvas) {
  const w = 84;
  const h = 112;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.save();
  // Always render at full 576px print width so every theme's layout matches real output 1:1.
  const layout = FOURCUT_LAYOUTS[1];
  const geo = fourcutGeometry(layout, theme, 576, 0);
  const off = document.createElement("canvas");
  off.width = geo.width;
  off.height = geo.rows;
  const g = off.getContext("2d");
  drawBackground(g, theme, geo);
  drawSlotMat(g, theme, geo);
  g.fillStyle = "#d9dfd6";
  for (const { x, y } of geo.cells) {
    g.fillRect(x, y, geo.slotWidth, geo.slotHeight);
  }
  if (theme.id === "doodle") {
    g.fillStyle = "#000";
    drawStar(g, 36, 26, 12, true);
    drawStar(g, geo.width - 36, 26, 12, true);
    drawStar(g, 42, geo.footerY + geo.captionZoneH / 2, 13, false);
    drawStar(g, geo.width - 42, geo.footerY + geo.captionZoneH / 2, 13, false);
    g.strokeStyle = "#000";
    g.lineWidth = 3;
    g.beginPath();
    g.roundRect(11, 11, geo.width - 22, geo.rows - 22, 14);
    g.stroke();
  }
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  const scale = Math.min(w / off.width, h / off.height);
  const dw = off.width * scale;
  const dh = off.height * scale;
  ctx.drawImage(off, (w - dw) / 2, (h - dh) / 2, dw, dh);
  ctx.restore();
}
