import { freshEdits, loadMask, renderFrame } from "./render.js";
import { getEditorDraft, openEditor } from "./editing.js";
import { newSourceId, tabDraft } from "./tab-draft.js";
import { account, ensureSession, loadAccount, signInAgain } from "./session.js";
import { initAccount } from "./account.js";
import { createSlots } from "./slots.js";
import { createPrintFeedback } from "./print-feedback.js";
import {
  captionInkBounds,
  ensureCaptionFont,
  preloadCaptionFonts,
  withInstantFooter,
} from "./caption-layout.js";
import { createInstantPaper } from "./instant-paper.js";
import { createFourcut } from "./fourcut.js";
import { createFooterEditor, withFooter } from "./footer.js";
import {
  buildReceiptFilename,
  canShareFiles,
  detectPassthroughRaster,
  encodeReceiptPng,
  RECEIPT_MARGINS_MM,
  rotateRaster,
} from "./receipt-export.js";

const el = (id) => document.getElementById(id);
const filePicker = el("file");
const frames = [];
let profile,
  removed,
  undoTimer,
  downloadUrl,
  revision = 0,
  busy = false,
  insertion;
let mode = "instant";
let renderedProofs = [];
let draftReady = false;
let draftTimer,
  saveVersion = 0;
const openFooter = createFooterEditor(
  (frame) => {
    if (frame.isFourcut) {
      fourcut.setFooter(frame.footer);
      return;
    }
    if (removed?.kind === "footer" && removed.frame === frame) clearUndo();
    refresh(frame, "footer");
  },
  (canvas, frame, edge) => {
    const proof = frame.isFourcut ? fourcut.bodyProof() : photoProof(frame, options());
    if (!proof) return;
    const width = profile.width;
    // Show the full target photo above the caption; peek only at the top of the next photo.
    const rows = frame.isFourcut
      ? Math.min(proof.rows, Math.ceil(width * 0.55))
      : edge === "bottom"
        ? proof.rows
        : Math.min(proof.rows, Math.ceil(width * 0.4));
    const startRow = frame.isFourcut ? Math.max(0, proof.rows - rows) : 0;
    const bits = frame.isFourcut
      ? proof.bits.subarray((startRow * width) / 8, ((startRow + rows) * width) / 8)
      : edge === "bottom"
        ? proof.bits
        : proof.bits.subarray(0, (rows * width) / 8);
    fitProof(canvas, { bits, rows }, canvas.getBoundingClientRect().width);
    canvas.style.aspectRatio = width + " / " + rows;
  },
  (canvas, strip, visibleWidth) => fitProof(canvas, strip, visibleWidth),
);
const fourcut = createFourcut({
  panel: el("fourcut-panel"),
  readPhoto,
  onImport: saveDraft,
  edit: openEditor,
  editFooter: (currentFooter, draft) => {
    if (busy || !profile) return;
    const virtualFrame = { isFourcut: true, sourceId: "__fourcut_footer__", footer: currentFooter };
    openFooter(virtualFrame, "네컷사진 하단", profile, draft, {
      before: [],
      after: [],
      next: null,
      gapAfter: () => 0,
    });
  },
  dispose,
  onChange: () => {
    if (mode === "fourcut" && profile) refresh();
    else saveDraft();
  },
  profile: () => profile,
});
const options = () => ({
  width: profile.width,
  horizontal: false,
});
function dispose(frame) {
  frame.proof = null;
  if (frame.url.startsWith("blob:")) URL.revokeObjectURL(frame.url);
}
function showUndo() {
  el("undo-bar").hidden = !removed || mode !== "instant";
}
function clearUndo() {
  clearTimeout(undoTimer);
  if (removed?.kind === "photo") dispose(removed.frame);
  removed = null;
  showUndo();
}
function rememberRemoval(change) {
  clearUndo();
  removed = change;
  el("undo-message").textContent =
    change.kind === "photo" ? "사진을 삭제했습니다." : "문구·여백을 삭제했습니다.";
  showUndo();
  undoTimer = setTimeout(clearUndo, 7000);
}
function clearDownload() {
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  downloadUrl = null;
  el("download").hidden = true;
  el("download").removeAttribute("href");
}
async function readPhoto(file, sourceId = newSourceId()) {
  const url = URL.createObjectURL(file);
  const photo = new Image();
  try {
    photo.src = url;
    await photo.decode();
    return { photo, url, sourceId, file, edits: freshEdits(), proof: null };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}
function edit(frame, draft) {
  if (busy || !profile) return;
  const title = frames.indexOf(frame) + 1 + "번 사진 편집";
  openEditor(
    frame,
    options(),
    title,
    (edits) => {
      frame.edits = edits;
      frame.proof = null;
      refresh(frame);
    },
    draft,
  );
}

function editFooter(frame, draft) {
  if (busy || !profile) return;
  const index = frames.indexOf(frame);
  if (index < 0) return;
  const before = [];
  for (let i = 0; i < index; i++) {
    const proof = renderedProofs[i];
    if (proof) {
      before.push({
        proof,
        gapAfterRows: interPhotoGapRows(proof.trailingEmptyRows ?? 0),
      });
    }
  }
  const after = [];
  for (let i = index + 1; i < frames.length; i++) {
    const proof = renderedProofs[i];
    if (proof) {
      after.push({
        proof,
        gapAfterRows:
          i + 1 < frames.length ? interPhotoGapRows(proof.trailingEmptyRows ?? 0) : 0,
      });
    }
  }
  const next = index + 1 < frames.length ? frames[index + 1] : null;
  openFooter(frame, index + 1 + "번 사진", profile, draft, {
    before,
    after,
    next,
    gapAfter: next ? interPhotoGapRows : () => (RECEIPT_MARGINS_MM.bottom * profile.dpi) / 25.4,
  });
}

function move(frame, delta) {
  const index = frames.indexOf(frame);
  const next = index + delta;
  if (busy || index < 0 || next < 0 || next >= frames.length) return;
  frames.splice(index, 1);
  frames.splice(next, 0, frame);
  refresh(frame);
}

function remove(frame) {
  const index = frames.indexOf(frame);
  if (busy || index < 0) return;
  rememberRemoval({
    kind: "photo",
    frame,
    index,
    previous: frames[index - 1],
    next: frames[index + 1],
  });
  frames.splice(index, 1);
  refresh(frames[index] || frames[index - 1]);
}

function removeFooter(frame) {
  if (busy || !frame.footer) return;
  rememberRemoval({ kind: "footer", frame, footer: frame.footer });
  frame.footer = null;
  refresh(frame, "after");
}

el("undo").onclick = () => {
  if (!removed || busy || mode !== "instant") return;
  const { frame, previous, next, index, kind, footer } = removed;
  removed = null;
  clearUndo();
  if (kind === "footer") {
    frame.footer = footer;
    refresh(frame, "footer");
    return;
  }
  const after = frames.indexOf(previous);
  const before = frames.indexOf(next);
  const position = before >= 0 ? before : after >= 0 ? after + 1 : Math.min(index, frames.length);
  frames.splice(position, 0, frame);
  refresh(frame);
};

function choosePhotos(after) {
  if (mode !== "instant" || busy || !profile) return;
  insertion = { after };
  filePicker.value = "";
  filePicker.click();
}

// Filter the final print dots before resampling. A [1, 2, 1] / 4 kernel in
// each direction cancels alternating dots, which otherwise form visible bands.
function previewTones(bits, width, rows, strength) {
  const tones = new Uint8ClampedArray(width * rows);
  for (let p = 0; p < tones.length; p++) {
    tones[p] = bits[p >> 3] & (128 >> (p % 8)) ? 0 : 255;
  }
  if (!strength) return tones;
  const weight = strength / 4;
  for (let y = 0; y < rows; y++) {
    const start = y * width;
    const end = start + width - 1;
    let left = tones[start];
    for (let p = start; p <= end; p++) {
      const center = tones[p];
      const right = tones[Math.min(p + 1, end)];
      tones[p] = center + weight * (left + right - 2 * center);
      left = center;
    }
  }
  const previous = tones.slice(0, width);
  for (let y = 0; y < rows; y++) {
    const next = Math.min(y + 1, rows - 1) * width;
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const center = tones[p];
      tones[p] = center + weight * (previous[x] + tones[next + x] - 2 * center);
      previous[x] = center;
    }
  }
  return tones;
}

// Approximate on-paper thermal dot development using the uncalibrated heat model
// from thermal_photo_box.simulate (scale=4, radius=0.55, aspect=1.15, threshold=0.4,
// softness=0.08) so round/elliptical dots and neighbor heat merging match the tests.
const heatModel = (() => {
  const scale = 4;
  const radius = 0.55;
  const aspect = 1.15;
  const threshold = 0.4;
  const softness = 0.08;
  const sx = radius / Math.sqrt(-2 * Math.log(threshold));
  const sy = sx * aspect;
  const pos = Array.from({ length: scale }, (_, s) => (s + 0.5) / scale - 0.5);
  const wx = pos.map((u) => [-2, -1, 0, 1, 2].map((d) => Math.exp(-0.5 * ((u - d) / sx) ** 2)));
  const wy = pos.map((u) => [-2, -1, 0, 1, 2].map((d) => Math.exp(-0.5 * ((u - d) / sy) ** 2)));
  const curve = (h) => 1 / (1 + Math.exp(-(h - threshold) / softness));
  const lo = curve(0);
  const srgbToLin = (v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const linToSrgb = (l) => 255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055);
  const paperLin = srgbToLin(255);
  const inkLin = srgbToLin(35);
  return {
    scale,
    wx,
    wy,
    toLinear(h) {
      const cov = Math.max(0, Math.min(1, (curve(h) - lo) / (1 - lo)));
      return paperLin * (1 - cov) + inkLin * cov;
    },
    linToSrgb,
  };
})();

function fitProof(canvas, proof, visibleWidth) {
  const width = profile.width,
    rows = proof.rows;
  const scale = heatModel.scale;
  const w4 = width * scale,
    h4 = rows * scale;
  const deviceWidth = visibleWidth * window.devicePixelRatio;
  const destW = Math.min(w4, Math.max(1, Math.round(deviceWidth)));
  const destH = Math.max(1, Math.round((h4 * destW) / w4));
  const paintKey = ["heat4", destW, destH, rows].join("/");
  if (canvas.dataset.painted === paintKey) return;
  canvas.width = destW;
  canvas.height = destH;

  // Horizontal 5-tap Gaussian heat pass: (width * 4) x rows.
  const horiz = new Float32Array(w4 * rows);
  const stride = width >> 3;
  const wx = heatModel.wx;
  const bits = proof.bits;
  const dot = (rowByte, x) =>
    x >= 0 && x < width && bits[rowByte + (x >> 3)] & (128 >> (x & 7)) ? 1 : 0;
  for (let y = 0; y < rows; y++) {
    const rowByte = y * stride;
    const hRow = y * w4;
    for (let x = 0; x < width; x++) {
      const d0 = dot(rowByte, x - 2);
      const d1 = dot(rowByte, x - 1);
      const d2 = dot(rowByte, x);
      const d3 = dot(rowByte, x + 1);
      const d4 = dot(rowByte, x + 2);
      if (!(d0 | d1 | d2 | d3 | d4)) continue;
      const base = hRow + x * scale;
      for (let s = 0; s < scale; s++) {
        const w = wx[s];
        horiz[base + s] = d0 * w[0] + d1 * w[1] + d2 * w[2] + d3 * w[3] + d4 * w[4];
      }
    }
  }

  // Stream vertical 5-tap pass + sigmoid + linear-light area downscale row by row.
  const wy = heatModel.wy;
  const sx = w4 / destW,
    sy = h4 / destH;
  const rowLin = new Float32Array(w4);
  const acc = new Float32Array(destW * destH);
  for (let y = 0; y < rows; y++) {
    const r0 = y >= 2 ? (y - 2) * w4 : -1;
    const r1 = y >= 1 ? (y - 1) * w4 : -1;
    const r2 = y * w4;
    const r3 = y + 1 < rows ? (y + 1) * w4 : -1;
    const r4 = y + 2 < rows ? (y + 2) * w4 : -1;
    for (let s = 0; s < scale; s++) {
      const w = wy[s];
      for (let x = 0; x < w4; x++) {
        const h =
          (r0 >= 0 ? horiz[r0 + x] : 0) * w[0] +
          (r1 >= 0 ? horiz[r1 + x] : 0) * w[1] +
          horiz[r2 + x] * w[2] +
          (r3 >= 0 ? horiz[r3 + x] : 0) * w[3] +
          (r4 >= 0 ? horiz[r4 + x] : 0) * w[4];
        rowLin[x] = heatModel.toLinear(h);
      }
      const iy = y * scale + s;
      const dy0 = Math.floor(iy / sy);
      const dy1 = Math.min(destH - 1, Math.floor((iy + 1 - 1e-9) / sy));
      for (let dy = dy0; dy <= dy1; dy++) {
        const overlapY = Math.min(iy + 1, (dy + 1) * sy) - Math.max(iy, dy * sy);
        if (overlapY <= 0) continue;
        const outRow = dy * destW;
        for (let dx = 0; dx < destW; dx++) {
          const left = dx * sx;
          const right = Math.min(w4, (dx + 1) * sx);
          let sum = 0;
          for (let ix = Math.floor(left); ix < right; ix++) {
            sum += rowLin[ix] * (Math.min(ix + 1, right) - Math.max(ix, left));
          }
          acc[outRow + dx] += sum * overlapY;
        }
      }
    }
  }

  const context = canvas.getContext("2d");
  const image = context.createImageData(destW, destH);
  const area = sx * sy;
  for (let p = 0; p < destW * destH; p++) {
    const srgb = heatModel.linToSrgb(acc[p] / area);
    const i = p * 4;
    image.data[i] = image.data[i + 1] = image.data[i + 2] = srgb;
    image.data[i + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  canvas.classList.remove("print-dots");
  canvas.dataset.painted = paintKey;
}
const displayed = new WeakMap();
const paper = el("paper");
const receipt = paper.closest(".receipt-section");
const instantPaper = createInstantPaper({
  paper,
  edit,
  remove,
  removeFooter,
  move,
  footer: editFooter,
  insert: choosePhotos,
  chooseFirst: () => choosePhotos(null),
});
// The XP-80T uses a nominal 80 mm roll. Drawn proportions use the measured margins.
const paperWidthMm = 80;
const maxGapMm = 8;
let gapMm = 0;
function interPhotoGapRows(trailingEmptyRows) {
  return Math.max(0, Math.round((gapMm * profile.dpi) / 25.4) - trailingEmptyRows);
}
function receiptLayout() {
  const mmPerDot = 25.4 / profile.dpi;
  const gapsBefore = renderedProofs.map((_, index) =>
    index && mode === "instant"
      ? interPhotoGapRows(renderedProofs[index - 1].trailingEmptyRows ?? 0)
      : 0,
  );
  return { mmPerDot, gapsBefore };
}
function updatePaper() {
  const { mmPerDot, gapsBefore } = receiptLayout();
  const imageWidthMm = profile.width * mmPerDot;
  // On a roomy screen allow one CSS pixel per print dot, plus the paper margins.
  const { left, right, top, bottom } = RECEIPT_MARGINS_MM;
  const drawnWidthMm = left + imageWidthMm + right;
  const percent = (mm) => (100 * mm) / drawnWidthMm + "%";
  receipt.style.setProperty("--roll-width", drawnWidthMm / mmPerDot + "px");
  // The surround has one paper margin on either side of the roll.
  receipt.style.setProperty("--paper-fraction", drawnWidthMm / (drawnWidthMm + left + right));
  paper.style.setProperty("--paper-left", percent(left));
  paper.style.setProperty("--paper-right", percent(right));
  paper.style.setProperty("--paper-top", percent(top));
  paper.style.setProperty("--paper-bottom", percent(bottom));
  el("gap-control").hidden = mode !== "instant";
  el("fourcut-clear-all").hidden = mode !== "fourcut";
  el("fourcut-clear-all").disabled = !fourcut.hasPhotos;
  el("photo-gap").value = gapMm + " mm";
  el("gap-minus").disabled = gapMm === 0;
  el("gap-plus").disabled = gapMm === maxGapMm;
  if (!renderedProofs.length) {
    el("paper-size").textContent = "";
    el("image-size").textContent = "";
    return;
  }
  // Percentage margins use the printable width inside the paper.
  paper.querySelectorAll(":scope > .proof-sheet").forEach((sheet, index) => {
    sheet.style.setProperty("--photo-gap", (100 * gapsBefore[index]) / profile.width + "%");
  });
  const rows = renderedProofs.reduce(
    (sum, proof, index) => sum + proof.rows + gapsBefore[index],
    0,
  );
  const mm = (n) => Number(n.toFixed(1));
  const length = top + rows * mmPerDot + bottom;
  el("paper-size").textContent = `용지 약 ${paperWidthMm} × ${mm(length)} mm`;
  el("image-size").textContent =
    `인쇄 ${profile.width} × ${rows} 도트 · ${mm(imageWidthMm)} × ${mm(rows * mmPerDot)} mm`;
}
function changeGap(delta) {
  gapMm = Math.min(maxGapMm, Math.max(0, gapMm + delta));
  if (frames.length > 1) {
    clearDownload();
    el("status").textContent = "";
  }
  updatePaper();
  saveDraft();
}
el("gap-minus").onclick = () => changeGap(-1);
el("gap-plus").onclick = () => changeGap(1);
el("fourcut-clear-all").onclick = () => {
  if (!busy && mode === "fourcut") fourcut.clearAll();
};

function displayPhotos() {
  const canvases = paper.querySelectorAll(".print-proof");
  if (!canvases.length) return;
  const visibleWidth =
    canvases[0].getBoundingClientRect().width * (window.visualViewport?.scale ?? 1);
  if (visibleWidth > 0)
    for (const canvas of canvases) fitProof(canvas, displayed.get(canvas), visibleWidth);
}
// Resize the paper immediately. Resample the packed dots when motion settles
// rather than processing every photo on every slider or pinch event.
let proofResizeTimer;
let scalingPreview = false;
function scheduleDisplay() {
  if (scalingPreview) return;
  clearTimeout(proofResizeTimer);
  proofResizeTimer = setTimeout(displayPhotos, 180);
}
new ResizeObserver(scheduleDisplay).observe(paper);
(window.visualViewport ?? window).addEventListener("resize", scheduleDisplay);

const previewScale = el("preview-scale");
const scaleReadout = el("preview-scale-value");
function updatePreviewScale() {
  const percent = previewScale.valueAsNumber;
  receipt.style.setProperty("--preview-scale", percent / 100);
  previewScale.setAttribute("aria-valuetext", percent + "%");
  scaleReadout.textContent = percent + "%";
  scaleReadout.setAttribute("aria-label", `현재 보기 배율 ${percent}%, 100%로 복귀`);
}
function finishPreviewScale() {
  scalingPreview = false;
  updatePreviewScale();
  clearTimeout(proofResizeTimer);
  displayPhotos();
  saveDraft();
}
function beginPreviewScale() {
  scalingPreview = true;
  clearTimeout(proofResizeTimer);
}
previewScale.addEventListener("pointerdown", beginPreviewScale);
previewScale.addEventListener("touchstart", beginPreviewScale, { passive: true });
window.addEventListener("pointerup", () => {
  if (scalingPreview) finishPreviewScale();
});
window.addEventListener("pointercancel", () => {
  if (scalingPreview) finishPreviewScale();
});
previewScale.oninput = () => {
  updatePreviewScale();
  if (!scalingPreview) scheduleDraft();
};
previewScale.onchange = finishPreviewScale;
scaleReadout.onclick = () => {
  previewScale.value = previewScale.max;
  finishPreviewScale();
};
updatePreviewScale();

function sheetFor(proof, label) {
  const sheet = document.createElement("div");
  sheet.className = "proof-sheet";
  // Bound each preview surface independently of the total receipt length.
  const stride = profile.width / 8;
  for (let y = 0; y < proof.rows; y += 4096) {
    const rows = Math.min(4096, proof.rows - y);
    const strip = {
      rows,
      bits: proof.bits.subarray(y * stride, (y + rows) * stride),
    };
    const canvas = document.createElement("canvas");
    canvas.className = "print-proof";
    canvas.style.aspectRatio = profile.width + " / " + rows;
    canvas.setAttribute("aria-label", label);
    displayed.set(canvas, strip);
    sheet.append(canvas);
  }
  return sheet;
}

function exportable() {
  return renderedProofs.length > 0 && (mode === "instant" ? frames.length > 0 : fourcut.ready);
}

function printable() {
  return printerOnline && exportable();
}

function syncExportButtons() {
  const canExport = exportable() && !busy;
  el("save-png").disabled = !canExport;
  el("share-png").disabled = !canExport;
}

function photoProof(frame, settings) {
  if (!frame.proof) {
    const { canvas, bits } = renderFrame(frame.photo, frame.edits, settings);
    frame.proof = { bits, rows: canvas.height };
  }
  return frame.proof;
}

async function instantProof(frame, settings) {
  const photo = photoProof(frame, settings);
  if (
    frame.footer &&
    ("spaceMm" in frame.footer ||
      "heightMm" in frame.footer ||
      "topMm" in frame.footer ||
      "bottomMm" in frame.footer)
  ) {
    await ensureCaptionFont(frame.footer, profile);
    return withInstantFooter(photo, frame.footer, profile);
  }
  return withFooter(photo, frame.footer, profile);
}

async function refresh(focusFrame, focusPart = "photo") {
  saveDraft();
  const version = ++revision;
  const instant = mode === "instant";
  renderedProofs = [];
  el("preview-button").disabled = el("print").disabled = true;
  el("save-png").disabled = el("share-png").disabled = true;
  clearDownload();
  receipt.hidden = !instant && !fourcut.layoutSelected;
  el("paper-size").textContent = el("image-size").textContent = "";
  el("status").textContent = "";
  instantPaper.reset();
  if (receipt.hidden) {
    paper.replaceChildren();
    return;
  }
  if (instant && !frames.length) {
    const sheet = document.createElement("div");
    sheet.className = "proof-sheet paper-empty-sheet";
    sheet.innerHTML =
      `<div class="paper-empty-art" aria-hidden="true">` +
      `<svg viewBox="0 0 60 40">` +
      `<rect x="2" y="2" width="56" height="36" rx="3"/>` +
      `<circle cx="19" cy="14" r="3.5"/>` +
      `<path d="M5 35l14-14 10 10 8-8 18 12"/>` +
      `</svg>` +
      `</div>`;
    instantPaper.mountEmpty(sheet);
    paper.replaceChildren(sheet);
    updatePaper();
    paper.inert = false;
    return;
  }
  // Keep the previous roll in the document until the new one is ready so
  // editing in the middle of a long receipt preserves the page scroll.
  paper.inert = true;

  const sheets = document.createDocumentFragment();
  const proofs = [];
  try {
    if (instant) {
      const photos = frames.slice();
      const settings = options();
      const failed = [];
      for (const [index, frame] of photos.entries()) {
        let sheet, proof;
        try {
          proof = await instantProof(frame, settings);
        } catch {
          failed.push(index + 1);
        }
        if (version !== revision) return;
        if (proof) {
          sheet = sheetFor(proof, "출력 사진 " + (index + 1));
          proofs.push(proof);
        } else {
          sheet = document.createElement("div");
          sheet.className = "proof-sheet failed-proof";
          sheet.textContent = index + 1 + "번 사진 미리보기 오류";
        }
        instantPaper.mount(sheet, {
          frame,
          index,
          count: photos.length,
          photoRows: proof ? proof.rows - proof.footerRows : 1,
          footerRows: proof?.footerRows || 0,
          footerInk: frame.footer?.caption?.trim() ? captionInkBounds(proof, settings.width) : null,
        });
        sheets.append(sheet);
      }
      if (failed.length) {
        proofs.length = 0;
        el("status").textContent = failed.join(", ") + "번 사진을 선택해 편집하거나 삭제해 주세요.";
      }
    } else {
      const proof = await fourcut.proof();
      if (!proof || version !== revision) return;
      const sheet = sheetFor(proof, "네컷사진 출력 미리보기");
      fourcut.mountSlots(sheet);
      el("status").textContent = fourcut.status;
      proofs.push(proof);
      sheets.append(sheet);
    }
    if (version !== revision) return;
    paper.replaceChildren(sheets);
    renderedProofs = proofs;
    updatePaper();
    displayPhotos();
    paper.inert = false;
    if (instant && focusFrame) instantPaper.focus(focusFrame, focusPart);
    el("preview-button").disabled = !renderedProofs.length;
    el("print").disabled = !printable() || busy;
    syncExportButtons();
  } catch {
    if (version === revision) {
      renderedProofs = [];
      el("status").textContent = "미리보기를 만들 수 없습니다. 사진의 자르기 영역을 조정하세요.";
    }
  } finally {
    if (version === revision) paper.inert = false;
  }
}

const modeInputs = document.querySelectorAll("[name=mode]");
const modeScales = { instant: 100, fourcut: 100 };
function showMode(value) {
  mode = value;
  for (const input of modeInputs) input.checked = input.value === mode;
  insertion = null;
  showUndo();
  fourcut.setActive(mode === "fourcut");
  previewScale.value = modeScales[mode];
  updatePreviewScale();
}
for (const input of modeInputs) {
  input.onchange = () => {
    if (busy || !profile || mode === input.value) return;
    modeScales[mode] = previewScale.valueAsNumber;
    showMode(input.value);
    refresh();
  };
}

filePicker.oncancel = () => {
  insertion = null;
};
filePicker.onchange = async () => {
  const target = insertion;
  insertion = null;
  const files = Array.from(filePicker.files);
  filePicker.value = "";
  if (!files.length || busy || mode !== "instant" || !target) return;
  const preceding = target.after ? frames.indexOf(target.after) : -1;
  if (target.after && preceding < 0) return;
  let next = preceding + 1;
  let firstAdded;
  let failed = 0;
  busy = true;
  filePicker.disabled = el("print").disabled = true;
  syncExportButtons();
  document.querySelector("main").inert = true;
  try {
    for (const file of files) {
      try {
        const frame = await readPhoto(file);
        frames.splice(next++, 0, frame);
        firstAdded ??= frame;
        await saveDraft();
      } catch {
        failed++;
      }
    }
  } finally {
    busy = filePicker.disabled = false;
    document.querySelector("main").inert = false;
    await refresh(firstAdded);
    if (failed) el("status").textContent = failed + "장의 사진을 열 수 없습니다.";
  }
};
const shareBtn = el("share-png");
const savePngBtn = el("save-png");
const shareSupported = canShareFiles();
// aria-disabled keeps the button tappable so it can explain why sharing is unavailable.
if (!shareSupported) shareBtn.setAttribute("aria-disabled", "true");

async function buildExportPng() {
  const { gapsBefore } = receiptLayout();
  const blob = await encodeReceiptPng(renderedProofs, gapsBefore, profile.width);
  return { blob, filename: buildReceiptFilename(mode) };
}

async function saveReceipt(report) {
  if (busy || !exportable()) return;
  busy = true;
  syncExportButtons();
  try {
    const { blob, filename } = await buildExportPng();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    report("이미지로 저장했습니다. 나중에 다시 올리면 원본 1-bit 그대로 인쇄됩니다.");
  } catch {
    report("이미지를 저장할 수 없습니다.");
  } finally {
    busy = false;
    syncExportButtons();
    el("print").disabled = !printable();
  }
}

async function shareReceipt(report) {
  if (busy || !exportable()) return;
  if (!shareSupported) {
    report("이 접속 환경에서는 공유할 수 없어요. 저장을 이용해 주세요.");
    return;
  }
  busy = true;
  syncExportButtons();
  try {
    const { blob, filename } = await buildExportPng();
    const file = new File([blob], filename, { type: "image/png" });
    await navigator.share({ files: [file], title: "영수증 사진관" });
  } catch (error) {
    if (error?.name !== "AbortError") {
      report("공유할 수 없습니다. 저장 버튼을 이용해 주세요.");
    }
  } finally {
    busy = false;
    syncExportButtons();
    el("print").disabled = !printable();
  }
}

const showStatus = (text) => (el("status").textContent = text);
savePngBtn.onclick = () => saveReceipt(showStatus);
shareBtn.onclick = () => shareReceipt(showStatus);

// The job is already sent, so a failed animation must not be reported as a print failure.
function showSent(feedback, parts, actions) {
  const { width, dpi } = profile;
  feedback
    .sent(parts, { width, dpi, paint: fitProof, actions })
    .catch((error) => console.error(error));
}

async function sendPrintJob(parts) {
  // Printed upside down so the printer's wide leading margin ends up below the photo.
  const upright = new Uint8Array(await new Blob(parts).arrayBuffer());
  const body = new Blob([rotateRaster(upright)], { type: "application/octet-stream" });
  // Printing never starts by itself after a new sign-in: the person presses again.
  if (await ensureSession()) throw Error("다시 로그인했습니다. 인쇄 버튼을 다시 눌러 주세요.");
  if (!account.home) throw Error(AWAY_MSG);
  const response = await fetch("/api/print", {
    method: "POST",
    headers: { "X-Print-Mode": profile.virtual ? "virtual" : "lan" },
    body,
  });
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    throw Error(details.error || "출력 요청을 확인하세요.");
  }
  if (profile.virtual) {
    return { virtual: true, url: URL.createObjectURL(await response.blob()) };
  }
  printerOffline.hidden = true;
  return { virtual: false };
}

const printFeedback = createPrintFeedback(el("print"), el("print-label"));

el("print").onclick = async () => {
  if (printFeedback.holding || busy || el("print").disabled || !printable()) return;
  busy = true;
  el("print").disabled = true;
  document.querySelector("main").inert = true;
  clearDownload();
  el("status").textContent = "";
  printFeedback.sending();
  try {
    const { gapsBefore } = receiptLayout();
    const rowBytes = profile.width / 8;
    const parts = [];
    renderedProofs.forEach((proof, i) => {
      if (gapsBefore[i]) parts.push(new Uint8Array(gapsBefore[i] * rowBytes));
      parts.push(proof.bits);
    });
    const result = await sendPrintJob(parts);
    if (result.virtual) {
      printFeedback.reset();
      downloadUrl = result.url;
      el("download").href = downloadUrl;
      el("download").hidden = false;
      el("status").textContent = "가상 출력 완료 · ESC/POS 파일을 저장할 수 있습니다.";
    } else {
      el("status").textContent = "프린터로 전송했습니다. 출력물을 확인하세요.";
      showSent(printFeedback, parts, [
        { source: savePngBtn, run: saveReceipt },
        { source: shareBtn, run: shareReceipt },
      ]);
    }
  } catch (error) {
    printFeedback.reset();
    el("status").textContent =
      error instanceof TypeError
        ? "응답이 끊겼습니다. 재인쇄 전에 출력 상태를 확인하세요."
        : error.message;
    checkPrinterStatus();
  } finally {
    busy = false;
    document.querySelector("main").inert = false;
    el("print").disabled = !printable();
  }
};

function draftMessage(message = "") {
  const output = el("draft-status");
  output.textContent = message;
  output.hidden = !message;
}

// The editable state, as kept in the tab draft and in server save slots.
function workState(describe) {
  const strip = fourcut.snapshot();
  return {
    version: 1,
    mode,
    gapMm,
    scales: { ...modeScales, [mode]: previewScale.valueAsNumber },
    instant: frames.map(describe),
    fourcut: { ...strip, photos: strip.photos.map(describe) },
  };
}

async function saveDraft() {
  clearTimeout(draftTimer);
  draftTimer = null;
  if (!draftReady) return;
  const version = ++saveVersion;
  try {
    const sources = new Map();
    function describe(frame) {
      if (!frame) return null;
      if (frame.file) sources.set(frame.sourceId, frame.file);
      const { sourceId, edits, footer, exif } = frame;
      return { sourceId, edits, footer, exif };
    }
    const photoDraft = getEditorDraft();
    const dialog = photoDraft || openFooter.getDraft();
    const state = {
      ...workState(describe),
      owner: account.id,
      dialog: dialog && {
        kind: photoDraft ? "photo" : "footer",
        sourceId: dialog.frame.sourceId,
        state: dialog.state,
      },
    };
    await tabDraft.save(state, sources);
    if (version === saveVersion) draftMessage();
  } catch {
    if (version === saveVersion)
      draftMessage(
        "이 기기에 최신 작업을 저장하지 못했습니다. 새로고침하면 최근 변경이 사라질 수 있습니다.",
      );
  }
}
function scheduleDraft() {
  if (draftReady && !draftTimer) draftTimer = setTimeout(saveDraft, 150);
}
const printerOffline = el("printer-offline");
const printerRecheck = el("printer-recheck");
const reprintDialog = el("reprint-dialog");
let printerStatusCheck = 0;
let printerOnline = true;

function syncPrintButton() {
  el("print").disabled = !printable() || busy;
  if (reprintDialog?.open) syncReprintButton();
}

const AWAY_MSG = "집 Wi-Fi 연결 시 인쇄 가능합니다.";
const offlineMessage = el("printer-offline-message");
const printerOfflineText = offlineMessage.textContent;

async function checkPrinterStatus() {
  if (!profile || (profile.virtual && !account.auth)) {
    printerOnline = true;
    printerOffline.hidden = true;
    syncPrintButton();
    return;
  }
  const ticket = ++printerStatusCheck;
  printerRecheck.disabled = true;
  try {
    const response = await fetch("/api/printer-status", { cache: "no-store" });
    if (ticket !== printerStatusCheck) return;
    if (response.status === 401 && account.auth) {
      if (document.visibilityState === "visible")
        signInAgain().then(checkPrinterStatus, () => {});
      return;
    }
    if (!response.ok) return;
    const data = await response.json();
    if (ticket !== printerStatusCheck) return;
    account.home = data.home !== false;
    offlineMessage.textContent = account.home
      ? printerOfflineText
      : AWAY_MSG + " 편집·저장·슬롯은 어디서나 쓸 수 있습니다.";
    printerOnline = account.home && !(data.mode === "lan" && !data.online);
    printerOffline.hidden = printerOnline;
    syncPrintButton();
  } catch {
    // Ignore transient network errors when checking printer status.
  } finally {
    if (ticket === printerStatusCheck) printerRecheck.disabled = false;
  }
}
printerRecheck.onclick = () => checkPrinterStatus();

document.addEventListener("receipt-draft-change", scheduleDraft);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") saveDraft();
  else checkPrinterStatus();
});
window.addEventListener("focus", () => checkPrinterStatus());
document.addEventListener("freeze", saveDraft);
window.addEventListener("pagehide", saveDraft);

function checkWork(state) {
  if (
    state.version !== 1 ||
    !["instant", "fourcut"].includes(state.mode) ||
    !Array.isArray(state.instant) ||
    state.instant.some((frame) => !frame?.edits) ||
    !Array.isArray(state.fourcut?.photos) ||
    state.fourcut.photos.length !== 4
  ) {
    throw Error("Unknown receipt draft");
  }
}

// Decode every photo before anything on screen changes.
async function decodeWork(state, openRecord) {
  const opened = [];
  async function decode(record) {
    if (!record) return null;
    const frame = await openRecord(record);
    opened.push(frame);
    frame.edits = record.edits;
    frame.footer = record.footer;
    return frame;
  }
  const photos = [],
    slots = [];
  try {
    for (const record of state.instant) photos.push(await decode(record));
    for (const record of state.fourcut.photos) slots.push(await decode(record));
  } catch (error) {
    for (const frame of opened) dispose(frame);
    throw error;
  }
  return { photos, slots };
}

// Publish both modes together, including empty four-cut places.
function showWork(state, { photos, slots }) {
  fourcut.restore({ ...state.fourcut, photos: slots });
  frames.push(...photos);
  gapMm = state.gapMm;
  Object.assign(modeScales, state.scales);
  showMode(state.mode);
}

async function restoreDraft() {
  const saved = await tabDraft.restore();
  if (!saved) return null;
  const { state, sources } = saved;
  // Another account's unfinished work in this tab is not shown.
  if (account.auth && state.owner && state.owner !== account.id) return null;
  checkWork(state);
  const work = await decodeWork(state, async (record) => {
    const file = sources.get(record.sourceId);
    if (!file) throw Error("Missing photo");
    const frame = await readPhoto(file, record.sourceId);
    if (record.exif) frame.exif = record.exif;
    return frame;
  });
  showWork(state, work);
  return state.dialog;
}

// What a save slot stores: the state plus the photo behind each source id.
async function captureWork() {
  const used = new Map();
  const state = workState((frame) => {
    if (!frame) return null;
    used.set(frame.sourceId, frame);
    const { sourceId, edits, footer } = frame;
    return { sourceId, edits, footer };
  });
  return { state: structuredClone(state), frames: used };
}

async function applyWork(state, files) {
  checkWork(state);
  // Loaded photos get new ids: a stored draft original is never overwritten.
  const ids = new Map(Array.from(files.keys(), (id) => [id, newSourceId()]));
  let work;
  try {
    work = await decodeWork(state, async (record) => {
      const source = files.get(record.sourceId);
      if (!source) throw Error("Missing photo");
      const frame = await readPhoto(source.blob, ids.get(record.sourceId));
      if (source.exif) frame.exif = source.exif;
      return frame;
    });
  } catch {
    throw Error("슬롯의 사진을 열 수 없습니다. 지금 작업은 그대로입니다.");
  }
  clearUndo();
  clearDownload();
  for (const frame of fourcut.snapshot().photos) if (frame) dispose(frame);
  for (const frame of frames.splice(0)) dispose(frame);
  renderedProofs = [];
  showWork(state, work);
  // A slot loaded after a failed draft recovery should be kept from here on.
  draftReady = true;
  draftMessage();
  await refresh();
  showStatus("슬롯을 불러왔습니다.");
}

const hasWork = () => {
  const strip = fourcut.snapshot();
  return Boolean(frames.length || strip.footer || strip.photos.some(Boolean));
};

createSlots({
  capture: captureWork,
  apply: applyWork,
  hasWork,
  setBusy(value) {
    if (value && busy) return false;
    busy = value;
    document.querySelector("main").inert = value;
    syncExportButtons();
    syncPrintButton();
    return true;
  },
});

let draftWasReady = false;
initAccount({
  beforeSignOut() {
    // Leaving the page saves the draft, so stop that before clearing it.
    draftWasReady = draftReady;
    draftReady = false;
    clearTimeout(draftTimer);
    draftTimer = null;
  },
  signOutFailed() {
    draftReady = draftWasReady;
  },
  clearWork: () => tabDraft.clear(),
});

function restoreDialog(dialog) {
  if (!dialog) return;
  if (mode === "fourcut") {
    if (dialog.kind === "footer" && dialog.sourceId === "__fourcut_footer__") {
      fourcut.openFooter(dialog.state);
      return;
    }
    const index = fourcut
      .snapshot()
      .photos.findIndex((frame) => frame?.sourceId === dialog.sourceId);
    if (index >= 0) fourcut.openSlot(index, dialog.state);
  } else {
    const frame = frames.find((photo) => photo.sourceId === dialog.sourceId);
    if (frame) (dialog.kind === "footer" ? editFooter : edit)(frame, dialog.state);
  }
}

try {
  await loadAccount();
  el("account-open").hidden = el("slot-open").hidden = !account.auth;
  printerOnline = account.home;
  const [response] = await Promise.all([fetch("/api/profile"), loadMask()]);
  if (!response.ok) throw Error();
  profile = await response.json();
  let dialog;
  let recovered = false;
  try {
    dialog = await restoreDraft();
    recovered = true;
  } catch {
    draftMessage(
      "이 탭의 작업을 복구하지 못했습니다. 복구를 다시 시도하려면 새로고침하세요. 새 작업은 새 탭에서 시작할 수 있습니다.",
    );
  }
  await refresh();
  restoreDialog(dialog);
  draftReady = recovered;
  for (const input of modeInputs) input.disabled = false;
  el("file").disabled = false;
  el("reprint-open").disabled = false;
  el("slot-open").disabled = false;
  el("print-label").textContent = profile.virtual ? "가상 출력" : "프린터로 인쇄";
  el("reprint-print-label").textContent = profile.virtual ? "가상 출력" : "프린터로 인쇄";
  checkPrinterStatus();
} catch {
  el("status").textContent = "편집기를 불러올 수 없습니다. 페이지를 새로고침하세요.";
}

const cleanPreview = el("clean-preview");
const previewScroll = cleanPreview.querySelector(".clean-preview-scroll");
const roll = paper.parentElement;
const spool = roll.parentElement;
const rollPlaceholder = document.createElement("div");
let returnScroll;

function fitCleanPreview() {
  if (cleanPreview.open)
    previewScroll.style.setProperty(
      "--clean-roll-width",
      spool.getBoundingClientRect().width + "px",
    );
}
new ResizeObserver(fitCleanPreview).observe(spool);

el("preview-button").onclick = () => {
  if (busy || !renderedProofs.length || cleanPreview.open) return;
  // Lend the preview the actual paper, including its painted raster strips. A
  // placeholder keeps the calling button and the page scroll in their places.
  const { width, height } = roll.getBoundingClientRect();
  rollPlaceholder.style.aspectRatio = width + " / " + height;
  returnScroll = { left: window.scrollX, top: window.scrollY, behavior: "instant" };
  roll.replaceWith(rollPlaceholder);
  roll.inert = true;
  previewScroll.append(roll);
  cleanPreview.showModal();
  fitCleanPreview();
  previewScroll.scrollTop = 0;
  displayPhotos();
};
el("close-preview").onclick = () => cleanPreview.close();
cleanPreview.addEventListener("close", () => {
  rollPlaceholder.replaceWith(roll);
  roll.inert = false;
  displayPhotos();
  el("preview-button").focus({ preventScroll: true });
  window.scrollTo(returnScroll);
});

// Dedicated reprint modal for saved 576px 1-bit receipt PNGs (untouched active workspace).
const reprintFile = el("reprint-file");
const reprintPaper = el("reprint-paper");
const reprintEmpty = el("reprint-empty");
const reprintPreview = el("reprint-preview");
const reprintMeta = el("reprint-meta");
const reprintStatus = el("reprint-status");
const reprintPrintBtn = el("reprint-print");
const reprintReplaceBtn = el("reprint-replace");
const reprintDownload = el("reprint-download");
let reprintProof = null;
let reprintBusy = false;
let reprintDownloadUrl = null;

function clearReprintDownload() {
  if (reprintDownloadUrl) URL.revokeObjectURL(reprintDownloadUrl);
  reprintDownloadUrl = null;
  reprintDownload.hidden = true;
  reprintDownload.removeAttribute("href");
}

const REPRINT_OFFLINE_MSG = "프린터가 오프라인입니다. 프린터 연결을 확인해 주세요.";

function syncReprintButton() {
  reprintPrintBtn.disabled = !reprintProof || !printerOnline || reprintBusy;
  const blocked = account.home ? REPRINT_OFFLINE_MSG : AWAY_MSG;
  if (reprintProof && !printerOnline) {
    reprintStatus.textContent = blocked;
  } else if ([REPRINT_OFFLINE_MSG, AWAY_MSG].includes(reprintStatus.textContent)) {
    reprintStatus.textContent = "";
  }
}

function paintReprintPaper() {
  if (!reprintProof || !profile) return;
  const width = profile.width;
  const stride = width / 8;
  const visibleWidth = reprintPaper.clientWidth || 320;
  const frag = document.createDocumentFragment();
  for (let y = 0; y < reprintProof.rows; y += 4096) {
    const rows = Math.min(4096, reprintProof.rows - y);
    const canvas = document.createElement("canvas");
    canvas.style.aspectRatio = width + " / " + rows;
    const strip = { rows, bits: reprintProof.bits.subarray(y * stride, (y + rows) * stride) };
    fitProof(canvas, strip, visibleWidth);
    frag.append(canvas);
  }
  reprintPaper.replaceChildren(frag);
}

el("reprint-open").onclick = () => {
  if (busy || !profile) return;
  reprintDialog.showModal();
  syncReprintButton();
  if (reprintProof) requestAnimationFrame(paintReprintPaper);
};
el("close-reprint").onclick = () => reprintDialog.close();
el("reprint-choose").onclick = () => {
  if (reprintBusy) return;
  reprintFile.value = "";
  reprintFile.click();
};
reprintReplaceBtn.onclick = () => {
  if (reprintBusy) return;
  reprintFile.value = "";
  reprintFile.click();
};

reprintFile.onchange = async () => {
  const file = reprintFile.files?.[0];
  reprintFile.value = "";
  if (!file || !profile) return;
  clearReprintDownload();
  reprintStatus.textContent = "파일을 확인하는 중…";
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const detected = await detectPassthroughRaster(file, img, profile.width);
    if (!detected) {
      reprintStatus.textContent =
        "저장된 영수증 PNG(576px 1-bit)만 재인쇄할 수 있습니다. 일반 사진은 즉석사진·네컷사진 모드를 이용해 주세요.";
      return;
    }
    reprintProof = detected;
    reprintEmpty.hidden = true;
    reprintPreview.hidden = false;
    reprintReplaceBtn.hidden = false;
    const mmPerDot = 25.4 / profile.dpi;
    const { top, bottom } = RECEIPT_MARGINS_MM;
    const lengthMm = (top + detected.rows * mmPerDot + bottom).toFixed(1);
    reprintMeta.textContent = `${file.name} · 약 ${paperWidthMm} × ${lengthMm} mm (${profile.width} × ${detected.rows} 도트)`;
    reprintStatus.textContent = "";
    requestAnimationFrame(paintReprintPaper);
    syncReprintButton();
  } catch {
    reprintStatus.textContent = "PNG 파일을 읽을 수 없습니다.";
  } finally {
    URL.revokeObjectURL(url);
  }
};

const reprintFeedback = createPrintFeedback(reprintPrintBtn, el("reprint-print-label"));

reprintPrintBtn.onclick = async () => {
  if (reprintFeedback.holding || reprintBusy || !reprintProof || !printerOnline) return;
  reprintBusy = true;
  syncReprintButton();
  clearReprintDownload();
  reprintStatus.textContent = "";
  reprintFeedback.sending();
  try {
    const parts = [reprintProof.bits];
    const result = await sendPrintJob(parts);
    if (result.virtual) {
      reprintFeedback.reset();
      reprintDownloadUrl = result.url;
      reprintDownload.href = reprintDownloadUrl;
      reprintDownload.hidden = false;
      reprintStatus.textContent = "가상 출력 완료 · ESC/POS 파일을 저장할 수 있습니다.";
    } else {
      reprintStatus.textContent = "프린터로 전송했습니다. 출력물을 확인하세요.";
      showSent(reprintFeedback, parts);
    }
  } catch (error) {
    reprintFeedback.reset();
    reprintStatus.textContent =
      error instanceof TypeError
        ? "응답이 끊겼습니다. 재인쇄 전에 출력 상태를 확인하세요."
        : error.message;
    checkPrinterStatus();
  } finally {
    reprintBusy = false;
    syncReprintButton();
  }
};
