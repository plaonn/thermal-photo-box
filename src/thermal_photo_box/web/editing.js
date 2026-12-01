import { fontCatalog, preloadCaptionFonts } from "./caption-layout.js";
import { createCropEditor } from "./crop.js";
import { formatCoord, parseExif, resolveLocationLabel } from "./exif.js";
import {
  clamp,
  clearMarkCache,
  drawMarks,
  drawUpright,
  freshEdits,
  hasPlainText,
  loadStickers,
  markBox,
  registerMarkFonts,
  renderDatePreview,
  renderFrame,
  renderMarkPreview,
  slotEdits,
} from "./render.js";

registerMarkFonts(fontCatalog);

const el = (id) => document.getElementById(id);
const dialog = el("editor"),
  work = el("work");
const ctx = work.getContext("2d");
dialog.oncontextmenu = (event) => {
  if (
    !event.target.closest(
      'input[type="text"], input:not([type]), textarea, [contenteditable="true"]',
    )
  )
    event.preventDefault();
};
const ranges = {
  brightness: [60, 140, 100],
  contrast: [50, 160, 100],
  highlights: [-100, 100, 0],
  shadows: [-100, 100, 0],
  level: [-45, 45, 0],
  perspectiveX: [-100, 100, 0],
  perspectiveY: [-100, 100, 0],
};
let editingFrame, photo, photoExif, photoLocation, edits, options, commit, tool, selected, colorView, rendered, baseRendered, scheduled;
let gesture, comparePress;
let position = null,
  tilt = "level",
  photoMotion;
let tone = "brightness",
  history = [],
  step = 0,
  dialDrag,
  wheelTimer,
  coastFrame;
const fingers = new Map();
const tickSpacing = 8;
// Leave a quiet interval between ticks instead of extending an active vibration.
const dialTick = { normal: 6, detent: 12, rest: 14 };
let nextTickAt = 0;

function notifyDraft() {
  document.dispatchEvent(new Event("receipt-draft-change"));
}

export function getEditorDraft() {
  if (!dialog.open || !editingFrame) return null;
  return {
    frame: editingFrame,
    state: {
      edits: JSON.parse(JSON.stringify(edits)),
      tool,
      position,
      tone,
      tilt,
      selected,
      colorView: comparePress?.previous ?? colorView,
      caption: el("caption").value,
    },
  };
}

export function openEditor(frame, settings, title, onDone, draft) {
  editingFrame = frame;
  photo = frame.photo;
  // JSON is sufficient for normalized crop, numbers and text; also works on LAN HTTP.
  edits = slotEdits(photo, JSON.parse(JSON.stringify(frame.edits)), settings.slotRatio);
  options = settings;
  commit = onDone;
  tone = ["brightness", "contrast", "highlights", "shadows"].includes(draft?.tone)
    ? draft.tone
    : "brightness";
  tilt = ["level", "perspectiveX", "perspectiveY"].includes(draft?.tilt) ? draft.tilt : "level";
  history = [JSON.stringify(edits)];
  if (draft?.edits) {
    const restored = JSON.stringify(draft.edits);
    edits = JSON.parse(restored);
    if (restored !== history[0]) history.push(restored);
  }
  step = history.length - 1;
  historyButtons();
  nextTickAt = 0;
  colorView = draft?.colorView === true;
  selected = Number.isInteger(draft?.selected)
    ? clamp(draft.selected, -1, edits.marks.length - 1)
    : edits.marks.length - 1;
  rendered = null;
  baseRendered = null;
  photoExif = { date: null, gps: null };
  photoLocation = null;
  const activeFrame = frame;
  if (activeFrame.file) {
    // A photo from a save slot is a re-encoded copy whose EXIF was stored beside it.
    const metadata = activeFrame.exif
      ? Promise.resolve(activeFrame.exif)
      : parseExif(activeFrame.file);
    metadata.then((exif) => {
      if (editingFrame !== activeFrame) return;
      photoExif = exif;
      if (exif.gps) {
        resolveLocationLabel(exif.gps.lat, exif.gps.lon).then((label) => {
          if (editingFrame !== activeFrame) return;
          photoLocation = label;
          syncLocationButton();
        });
      }
      syncLocationButton();
    });
  }
  el("edit-title").textContent = title;
  el("caption").value = draft?.caption ?? "";
  const cropBtn = dialog.querySelector('[data-position="crop"]');
  const cropLabel = settings.slotRatio ? "칸 맞춤" : "자르기";
  cropBtn.setAttribute("aria-label", cropLabel);
  cropBtn.title = cropLabel;
  dialog.showModal();
  syncVisualViewport();
  let initialTool = "position";
  let initialPosition = "crop";
  if (draft) {
    if (["position", "tone", "marks"].includes(draft.tool)) initialTool = draft.tool;
    initialPosition = ["crop", "tilt"].includes(draft.position) ? draft.position : null;
  }
  setTool(initialTool, false, initialPosition);
  notifyDraft();
}

function syncVisualViewport() {
  const vv = window.visualViewport;
  if (!vv) return;
  dialog.style.setProperty("--vv-top", vv.offsetTop + "px");
  dialog.style.setProperty("--vv-height", vv.height + "px");
  positionMarkFontMenu();
}
if (window.visualViewport) {
  window.visualViewport.addEventListener("resize", () => {
    if (dialog.open) syncVisualViewport();
  });
  window.visualViewport.addEventListener("scroll", () => {
    if (dialog.open) syncVisualViewport();
  });
}
window.addEventListener("resize", () => {
  if (dialog.open) positionMarkFontMenu();
});

const cropStage = el("crop-stage");
const scene = work.parentElement;
let sceneMotion, guideMotion, departure;
const crop = createCropEditor(cropStage, { changed: invalidate, repaint: schedulePaint, record });

function clearSceneMotion() {
  sceneMotion?.cancel();
  guideMotion?.cancel();
  departure?.remove();
  sceneMotion = guideMotion = departure = null;
}

// Keep the previous guide and its bitmap together while the actual editor
// switches tools immediately. The temporary layer never receives input.
function copyCropView(bounds, frame) {
  const copy = cropStage.cloneNode(true);
  copy.removeAttribute("id");
  copy.removeAttribute("hidden");
  copy.setAttribute("aria-hidden", "true");
  copy.inert = true;
  copy.classList.add("crop-departure");
  for (const child of copy.querySelectorAll("[id]")) child.removeAttribute("id");
  copy.querySelector("canvas").getContext("2d").drawImage(el("crop-photo"), 0, 0);
  const stage = scene.parentElement.getBoundingClientRect();
  Object.assign(copy.style, {
    left: bounds.left - stage.left + "px",
    top: bounds.top - stage.top + "px",
    width: bounds.width + "px",
    height: bounds.height + "px",
  });
  Object.assign(copy.querySelector(".crop-frame").style, {
    left: frame.left - bounds.left + "px",
    top: frame.top - bounds.top + "px",
    width: frame.width + "px",
    height: frame.height + "px",
    opacity: getComputedStyle(el("crop-frame")).opacity,
  });
  scene.after(copy);
  return copy;
}

// Align the same print rectangle in both views, independently of changes in
// toolbar height. This outer transform can also run during a quarter turn.
function transitionScene(before, guides) {
  const after = (guides ? el("crop-frame") : work).getBoundingClientRect();
  if (!after.width || !after.height) return clearSceneMotion();
  if (
    !guides &&
    !departure &&
    ["x", "y", "width", "height"].every((key) => Math.abs(before[key] - after[key]) < 0.5)
  )
    return;
  const bounds = scene.getBoundingClientRect();
  function pose(layer, from, to) {
    const layerBox = layer.getBoundingClientRect();
    layer.style.transformOrigin = `${from.x - layerBox.x}px ${from.y - layerBox.y}px`;
    const shift = `translate(${to.x - from.x}px, ${to.y - from.y}px)`;
    return `${shift} scale(${to.width / from.width}, ${to.height / from.height})`;
  }
  const start = { transform: pose(scene, after, before) };
  const end = { transform: "none" };
  if (guides && !departure) {
    start.clipPath =
      "inset(" +
      [
        after.top - bounds.top,
        bounds.right - after.right,
        bounds.bottom - after.bottom,
        after.left - bounds.left,
      ]
        .map((n) => Math.max(0, n) + "px")
        .join(" ") +
      ")";
    end.clipPath = "inset(0px)";
  }
  const timing = { duration: 310, easing: "cubic-bezier(.25,.1,.25,1)" };
  sceneMotion = scene.animate([start, end], timing);
  if (guides && !departure)
    guideMotion = el("crop-frame").animate([{ opacity: 0 }, { opacity: 1 }], timing);
  if (departure) {
    const ghost = departure;
    const motion = ghost.animate(
      [
        { transform: "none", opacity: 1 },
        { transform: pose(ghost, before, after), opacity: 0 },
      ],
      timing,
    );
    motion.onfinish = () => {
      ghost.remove();
      if (departure === ghost) departure = null;
    };
  }
}

function invalidate() {
  rendered = null;
  baseRendered = null;
  schedulePaint();
}

function invalidateMarks() {
  rendered = null;
  schedulePaint();
}

function schedulePaint() {
  if (!scheduled)
    scheduled = requestAnimationFrame(() => {
      scheduled = 0;
      if (dialog.open) paint();
    });
}

function setTool(
  value,
  animate = true,
  nextPosition = value === tool ? position : value === "position" ? "crop" : null,
) {
  endDial();
  position = nextPosition;
  const guides = value === "position" && position !== null;
  const wasGuided = !cropStage.hidden;
  const move =
    animate &&
    (wasGuided || guides || value !== tool) &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const before = move && (wasGuided ? el("crop-frame") : work).getBoundingClientRect();
  const oldBounds = move && wasGuided && cropStage.getBoundingClientRect();
  const snapshot =
    oldBounds && before.width && before.height ? copyCropView(oldBounds, before) : null;
  clearSceneMotion();
  departure = snapshot;
  photoMotion?.animation.cancel();
  photoMotion = null;
  tool = value;
  crop.close();
  gesture = null;
  fingers.clear();
  for (const button of dialog.querySelectorAll("[data-tool]")) {
    button.setAttribute("aria-pressed", button.dataset.tool === tool);
    el(button.dataset.tool + "-ui").hidden = button.dataset.tool !== tool;
  }
  work.hidden = guides;
  cropStage.hidden = !guides;
  if (guides) crop.open(photo, edits, position, options.slotRatio);
  updatePositionMenu();
  updateDial();
  updateMarks();
  paint();
  if (before && before.width && before.height) transitionScene(before, guides);
}

function exactFrame() {
  if (!rendered || rendered.color !== colorView) {
    rendered = { canvas: renderFrame(photo, edits, options, colorView).canvas, color: colorView };
  }
  return rendered.canvas;
}

function baseFrame() {
  if (!baseRendered || baseRendered.color !== colorView) {
    baseRendered = {
      canvas: renderFrame(photo, { ...edits, marks: [] }, options, colorView).canvas,
      color: colorView,
    };
  }
  return baseRendered.canvas;
}

function paint() {
  try {
    el("edit-error").textContent = "";
    el("save").disabled = false;
    compare.classList.toggle("showing-original", colorView);
    compare.textContent = colorView ? "출력 보기" : "원본 보기";
    if (!cropStage.hidden) {
      crop.paint(
        colorView,
        options.horizontal,
        exactFrame,
        position === "tilt" && Boolean(dialDrag || wheelTimer || coastFrame),
      );
      return;
    }
    const base = baseFrame();
    work.width = options.horizontal ? base.height : base.width;
    work.height = options.horizontal ? base.width : base.height;
    drawUpright(ctx, base, options.horizontal, 0, 0, work.width, work.height);
    if (edits.marks.length) drawMarks(ctx, edits.marks, work.width, work.height, !colorView);
    if (tool === "marks" && edits.marks[selected]) {
      const mark = edits.marks[selected];
      const b = markBox(ctx, mark, work.width, work.height);
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      ctx.save();
      ctx.translate(cx, cy);
      if (mark.angle) ctx.rotate((mark.angle * Math.PI) / 180);
      ctx.strokeStyle = "#3a8a65";
      ctx.lineWidth = 2;
      ctx.strokeRect(-b.w / 2, -b.h / 2, b.w, b.h);
      ctx.beginPath();
      ctx.arc(b.w / 2, b.h / 2, 9, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = "#2b6c4d";
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(b.w / 2, b.h / 2, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = "#2b6c4d";
      ctx.fill();
      ctx.restore();
    }
  } catch {
    el("edit-error").textContent = "이 영역을 표시할 수 없습니다. 자르기 범위를 조정하세요.";
    el("save").disabled = true;
  }
}

function historyButtons() {
  el("back-edit").disabled = step === 0;
  el("forward-edit").disabled = step === history.length - 1;
}
function record() {
  if (!dialog.open) return;
  const state = JSON.stringify(edits);
  if (state === history[step]) return;
  history.splice(step + 1);
  history.push(state);
  step++;
  historyButtons();
  notifyDraft();
}
function restore(delta) {
  step = clamp(step + delta, 0, history.length - 1);
  edits = JSON.parse(history[step]);
  selected = Math.min(selected, edits.marks.length - 1);
  if (selected < 0 && edits.marks.length) selected = edits.marks.length - 1;
  rendered = null;
  baseRendered = null;
  setTool(tool);
  historyButtons();
}
el("back-edit").onclick = () => restore(-1);
el("forward-edit").onclick = () => restore(1);
for (const event of ["click", "change", "pointerup", "pointercancel"]) {
  dialog.addEventListener(event, () => {
    if (!coastFrame) record();
  });
}
// Tool selection, unapplied lettering and the original-view toggle are part
// of the open dialog even when the raster itself has not changed.
dialog.addEventListener("click", notifyDraft);
dialog.addEventListener("input", notifyDraft);

function updatePositionMenu() {
  for (const button of dialog.querySelectorAll("[data-tilt]"))
    button.setAttribute("aria-pressed", button.dataset.tilt === tilt);
  for (const button of dialog.querySelectorAll("[data-position]")) {
    const active = button.dataset.position === position;
    button.setAttribute("aria-pressed", active);
    const lockedCrop = options.slotRatio && button.dataset.position === "crop";
    el(button.getAttribute("aria-controls")).hidden = !active || lockedCrop;
  }
}
for (const button of dialog.querySelectorAll("[data-position]")) {
  button.onclick = () => {
    position = position === button.dataset.position ? null : button.dataset.position;
    setTool("position");
  };
}
for (const button of dialog.querySelectorAll("[data-tilt]")) {
  button.onclick = () => {
    endDial();
    tilt = button.dataset.tilt;
    updatePositionMenu();
    updateDial();
  };
}

function transformPhoto(rotate) {
  const keepPosition = position;
  const target = keepPosition ? cropStage : work;
  // Capture the last displayed pose on rapid taps, then animate the newly
  // committed bitmap from that pose. Save and Undo always see the actual edit.
  const oldPose = getComputedStyle(target).transform;
  const previous = photoMotion;
  const progress = previous?.animation.effect.getComputedTiming().progress;
  const beforeW = target.clientWidth;
  const b = edits.box;
  const hx = edits.perspectiveX || 0,
    vy = edits.perspectiveY || 0;
  if (rotate) {
    edits.turns = ((edits.turns || 0) + 1) % 4;
    if (options.slotRatio) {
      // Keep zoom relative to a full-slot view across turns. Fitting the
      // rotated rectangle inside itself would zoom in on every quarter turn.
      const span = Math.max(b.w, b.h);
      edits.box = {
        x: 1 - b.y - b.h / 2 - span / 2,
        y: b.x + b.w / 2 - span / 2,
        w: span,
        h: span,
      };
      edits = slotEdits(photo, edits, options.slotRatio);
    } else {
      edits.box = { x: Math.max(0, 1 - b.y - b.h), y: b.x, w: b.h, h: b.w };
    }
    [edits.perspectiveX, edits.perspectiveY] = [-vy, hx];
    for (const mark of edits.marks) {
      [mark.x, mark.y] = [1 - mark.y, mark.x];
      if (mark.angle) {
        let a = (mark.angle + 90) % 360;
        if (a > 180) a -= 360;
        mark.angle = a;
      }
    }
  } else {
    edits.flipped = !edits.flipped;
    edits.turns = (4 - (edits.turns || 0)) % 4;
    edits.level = -(edits.level || 0);
    edits.perspectiveX = -hx;
    edits.box = { ...b, x: Math.max(0, 1 - b.x - b.w) };
    for (const mark of edits.marks) {
      mark.x = 1 - mark.x;
      if (mark.angle) mark.angle = -mark.angle;
    }
  }
  rendered = null;
  baseRendered = null;
  setTool("position", false, keepPosition);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let pose = oldPose === "none" ? "" : oldPose + " ";
  let angle = rotate ? -90 : -180;
  let scale = beforeW / Math.max(1, rotate ? target.clientHeight : target.clientWidth);
  // Keep the unwrapped angle across repeated taps so a third clockwise turn
  // continues clockwise even when the pending motion exceeds a half turn.
  if (progress != null && previous.rotate === rotate && !previous.pose) {
    angle += previous.angle * (1 - progress);
    scale *= 1 + (previous.scale - 1) * (1 - progress);
    pose = "";
  }
  const transform = (a, s) =>
    (rotate ? "rotate(" : "perspective(1000px) rotateY(") + a + "deg) scale(" + s + ")";
  const animation = target.animate(
    [{ transform: pose + transform(angle, scale) }, { transform: transform(0, 1) }],
    { duration: rotate ? 320 : 360, easing: "cubic-bezier(.38,0,.22,1)" },
  );
  photoMotion = { animation, rotate, angle, scale, pose };
}
el("rotate-photo").onclick = () => transformPhoto(true);
el("flip-photo").onclick = () => transformPhoto(false);

function dialKey() {
  return tool === "position" ? tilt : tone;
}
function tickValue() {
  return dialKey() === "level" ? 0.1 : 1;
}
function precision() {
  return dialKey() === "level" ? 0.01 : tool === "position" ? 0.1 : 1;
}
function updateDial() {
  const visible = tool === "tone" || (tool === "position" && position === "tilt");
  el("dial-panel").hidden = !visible;
  if (!visible) return;
  const id = dialKey(),
    leveling = id === "level";
  const dial = el("dial"),
    step = tickValue();
  const [low, high] = ranges[id];
  dial.min = low;
  dial.max = high;
  dial.step = precision();
  const value = edits[id] || 0;
  dial.value = value;
  const format = (v) =>
    leveling ? v.toFixed(2) + "°" : (tool === "position" ? v.toFixed(1) : v) + "%";
  const edge = value === low ? "최소 " : value === high ? "최대 " : "";
  const readout = edge + format(value);
  const labelEl =
    tool === "position"
      ? dialog.querySelector('[data-tilt="' + id + '"]')
      : dialog.querySelector('[data-tone="' + id + '"]');
  const label = labelEl?.getAttribute("aria-label") || labelEl?.textContent?.trim() || id;
  const readoutButton = el("tone-value");
  readoutButton.textContent = readout;
  readoutButton.setAttribute(
    "aria-label",
    label + " " + readout + " · 기본값 " + format(ranges[id][2]) + "로 초기화",
  );
  el("tone-value").classList.toggle("at-limit", Boolean(edge));
  el("dial-min").textContent = "최소 " + low + (leveling ? "°" : "%");
  el("dial-max").textContent = "최대 " + high + (leveling ? "°" : "%");
  el("dial-min").classList.toggle("at-limit", value === low);
  el("dial-max").classList.toggle("at-limit", value === high);
  const track = el("dial-track");
  // Only paint the stretch of ruler that can be seen, even at 0.01° per tick.
  const half = Math.ceil(el("ruler").clientWidth / (2 * tickSpacing)) + 6;
  const index = (value - low) / step;
  const first = Math.max(0, Math.floor((index - half) / 5) * 5);
  const last = Math.min(Math.round((high - low) / step), Math.ceil((index + half) / 5) * 5);
  track.style.width = (last - first) * tickSpacing + "px";
  track.style.transform = "translateX(" + ((first - index) * tickSpacing - 2) + "px)";
  dial.setAttribute("aria-valuetext", readout);
  dial.setAttribute("aria-label", label);
  for (const button of dialog.querySelectorAll("[data-tone]"))
    button.setAttribute("aria-pressed", button.dataset.tone === id);
}
const MARK_FONT_LIST = fontCatalog
  .filter((f) => !f.bitmap)
  .map((f) => ({ id: f.id, label: f.label, family: f.family }));

const markFontTrigger = el("mark-font-trigger");
const markFontCurrent = el("mark-font-current");
const markFontMenu = el("mark-font-menu");

if (markFontMenu) {
  markFontMenu.replaceChildren(
    ...MARK_FONT_LIST.map((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.role = "option";
      btn.className = "mark-font-option";
      btn.dataset.fontOption = item.id;
      btn.style.fontFamily = item.family;
      const name = document.createElement("span");
      name.textContent = item.label;
      btn.append(name);
      if (item.badge) {
        const b = document.createElement("span");
        b.className = "mark-font-badge";
        b.textContent = item.badge;
        btn.append(b);
      }
      btn.onclick = () => {
        const mark = edits.marks[selected];
        if (!mark) return;
        mark.font = item.id;
        ensureMarkFontLoaded(item.id);
        closeMarkFontMenu();
        updateMarks();
        invalidateMarks();
        record();
      };
      return btn;
    }),
  );
}

function closeMarkFontMenu() {
  if (!markFontMenu || markFontMenu.hidden) return;
  markFontMenu.hidden = true;
  markFontTrigger?.setAttribute("aria-expanded", "false");
}

function positionMarkFontMenu() {
  if (!markFontMenu || !markFontTrigger || markFontMenu.hidden || !dialog.open) return;
  const rect = markFontTrigger.getBoundingClientRect();
  const vv = window.visualViewport;
  const viewTop = vv ? vv.offsetTop : 0;
  const viewHeight = vv ? vv.height : window.innerHeight;
  const viewBottom = viewTop + viewHeight;
  const menuW = Math.max(220, rect.width);
  const left = clamp(rect.right - menuW, 10, window.innerWidth - menuW - 10);
  markFontMenu.style.width = menuW + "px";
  markFontMenu.style.left = left + "px";
  const spaceBelow = viewBottom - rect.bottom - 12;
  const spaceAbove = rect.top - viewTop - 12;
  if (spaceBelow >= 220 || spaceBelow >= spaceAbove) {
    markFontMenu.style.top = Math.round(rect.bottom + 6) + "px";
    markFontMenu.style.bottom = "";
    markFontMenu.style.maxHeight = Math.min(360, Math.max(120, Math.floor(spaceBelow))) + "px";
  } else {
    markFontMenu.style.top = "";
    markFontMenu.style.bottom = Math.max(8, Math.round(window.innerHeight - rect.top + 6)) + "px";
    markFontMenu.style.maxHeight = Math.min(360, Math.max(120, Math.floor(spaceAbove))) + "px";
  }
}

function openMarkFontMenu() {
  if (!markFontMenu || !markFontTrigger) return;
  preloadCaptionFonts();
  const active = document.activeElement;
  if (active && dialog.contains(active) && active.matches("input, textarea")) {
    active.blur();
  }
  const activeFont = edits.marks[selected]?.font || "neo";
  for (const opt of markFontMenu.querySelectorAll("[data-font-option]")) {
    opt.setAttribute("aria-selected", opt.dataset.fontOption === activeFont);
  }
  markFontMenu.hidden = false;
  markFontTrigger.setAttribute("aria-expanded", "true");
  positionMarkFontMenu();
  const cur = markFontMenu.querySelector('[aria-selected="true"]');
  cur?.scrollIntoView({ block: "nearest" });
}

if (markFontTrigger) {
  markFontTrigger.onclick = (e) => {
    e.stopPropagation();
    if (markFontMenu.hidden) openMarkFontMenu();
    else closeMarkFontMenu();
  };
}
dialog.addEventListener("click", (e) => {
  if (!markFontMenu?.hidden && !markFontMenu.contains(e.target) && !markFontTrigger?.contains(e.target)) {
    closeMarkFontMenu();
  }
  if (
    !badgeShapeMenu?.hidden &&
    !badgeShapeMenu.contains(e.target) &&
    !markBadgeBtn?.contains(e.target)
  ) {
    closeBadgeShapeMenu();
  }
});

function ensureMarkFontLoaded(fontId) {
  if (fontId === "film7") {
    clearMarkCache();
    return;
  }
  const item = fontCatalog.find((f) => f.id === fontId);
  if (!item || !document.fonts?.load) return;
  const weight = item.weights?.includes(700) ? "700" : "400";
  document.fonts
    .load(`${weight} 24px ${item.family}`)
    .then(() => {
      clearMarkCache();
      if (dialog.open) invalidateMarks();
    })
    .catch(() => {});
}

const stickerGrid = el("sticker-grid");
loadStickers().then((list) => {
  if (!stickerGrid) return;
  stickerGrid.replaceChildren(
    ...list.map((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.title = item.label;
      btn.setAttribute("aria-label", item.label);
      const img = document.createElement("img");
      img.src = item.file;
      img.alt = item.label;
      img.loading = "lazy";
      btn.append(img);
      btn.onclick = () => {
        closeAllSheets();
        addMark({ kind: "sticker", sticker: item.id, size: 0.2, outline: "white", angle: 0 });
      };
      return btn;
    }),
  );
});

document.addEventListener("stickers-updated", () => {
  if (dialog.open && edits?.marks.some((m) => m.kind === "sticker")) invalidateMarks();
});

const markBadgeBtn = el("mark-badge-btn");
const badgeShapeMenu = el("badge-shape-menu");
function closeBadgeShapeMenu() {
  if (badgeShapeMenu) badgeShapeMenu.hidden = true;
  markBadgeBtn?.setAttribute("aria-expanded", "false");
}
function openBadgeShapeMenu(anchor) {
  if (!badgeShapeMenu || !anchor) return;
  closeMarkFontMenu();
  const rect = anchor.getBoundingClientRect();
  badgeShapeMenu.hidden = false;
  markBadgeBtn?.setAttribute("aria-expanded", "true");
  const mw = badgeShapeMenu.offsetWidth || 320;
  const mh = badgeShapeMenu.offsetHeight || 62;
  const left = clamp(rect.left + rect.width / 2 - mw / 2, 10, window.innerWidth - mw - 10);
  const top = rect.top - mh - 8 >= 10 ? rect.top - mh - 8 : rect.bottom + 8;
  badgeShapeMenu.style.left = left + "px";
  badgeShapeMenu.style.top = top + "px";
  const m = edits.marks[selected];
  const cur =
    m?.badgeShape && m.badgeShape !== "none"
      ? m.badgeShape
      : m?.outline === "badge" || m?.style === "badge"
        ? "pill"
        : "none";
  for (const btn of badgeShapeMenu.querySelectorAll("[data-badge-shape]")) {
    btn.setAttribute("aria-pressed", btn.dataset.badgeShape === cur);
  }
}
if (markBadgeBtn) {
  markBadgeBtn.onclick = (e) => {
    e.stopPropagation();
    const mark = edits.marks[selected];
    if (!mark || mark.kind === "sticker" || mark.kind === "date") return;
    if (badgeShapeMenu.hidden) openBadgeShapeMenu(markBadgeBtn);
    else closeBadgeShapeMenu();
  };
}
if (badgeShapeMenu) {
  for (const btn of badgeShapeMenu.querySelectorAll("[data-badge-shape]")) {
    btn.onclick = (e) => {
      e.stopPropagation();
      const mark = edits.marks[selected];
      if (!mark) return;
      const shape = btn.dataset.badgeShape;
      mark.badgeShape = shape;
      if (mark.outline === "badge") mark.outline = "none";
      if (shape === "outlineBubble" && (mark.tone == null || mark.tone >= 128)) {
        mark.tone = 0;
      }
      for (const b of badgeShapeMenu.querySelectorAll("[data-badge-shape]")) {
        b.setAttribute("aria-pressed", b === btn);
      }
      updateMarks();
      invalidateMarks();
      record();
    };
  }
}

function closeAllSheets() {
  for (const id of ["sticker-sheet", "text-sheet", "date-sheet"]) {
    const s = el(id);
    if (s) s.hidden = true;
  }
  closeMarkFontMenu();
  closeBadgeShapeMenu();
}

for (const btn of dialog.querySelectorAll("[data-close-sheet]")) {
  btn.onclick = () => closeAllSheets();
}
for (const sheet of dialog.querySelectorAll(".mark-sheet")) {
  sheet.onclick = (e) => {
    if (e.target === sheet) closeAllSheets();
  };
}

let composerEditingIndex = -1;
let composerAlign = "center";

function syncComposerAlign() {
  for (const btn of dialog.querySelectorAll("[data-composer-align]")) {
    btn.setAttribute("aria-pressed", btn.dataset.composerAlign === composerAlign);
  }
  el("caption").style.textAlign = composerAlign;
}
for (const btn of dialog.querySelectorAll("[data-composer-align]")) {
  btn.onclick = () => {
    composerAlign = btn.dataset.composerAlign;
    syncComposerAlign();
  };
}

function syncLocationButton() {
  if (!el("date-sheet")?.hidden && photoLocation) {
    el("loc-source-note").textContent = `사진 GPS 위치(${photoLocation})를 불러왔습니다.`;
    if (!el("loc-input").value) el("loc-input").value = photoLocation;
    if (stampTab === "location") renderLocStyleCards();
  }
}

el("open-sticker-picker").onclick = () => {
  closeAllSheets();
  el("sticker-sheet").hidden = false;
};

function openTextComposer(editIndex = -1) {
  closeAllSheets();
  composerEditingIndex = editIndex;
  const existing = editIndex >= 0 ? edits.marks[editIndex] : null;
  el("text-sheet-title").textContent = existing ? "글자 수정" : "글자 · 이모지";
  el("add-text").textContent = existing ? "적용" : "추가";
  el("caption").value = existing ? existing.text || "" : "";
  composerAlign = existing?.align || "center";
  syncComposerAlign();
  el("text-sheet").hidden = false;
  requestAnimationFrame(() => el("caption").focus());
}

el("open-text-composer").onclick = () => openTextComposer(-1);
el("edit-mark-text").onclick = () => {
  const mark = edits.marks[selected];
  if (!mark || mark.kind === "sticker") return;
  if (mark.kind === "date") openDatePicker(selected);
  else openTextComposer(selected);
};

function currentDateParts() {
  if (photoExif?.date) return { ...photoExif.date, fromExif: true };
  const now = new Date();
  return {
    y: now.getFullYear(),
    m: now.getMonth() + 1,
    d: now.getDate(),
    hh: now.getHours(),
    mm: now.getMinutes(),
    fromExif: false,
  };
}

const DATE_STYLES = [
  { id: "classic", format: "classic", style: "film", tone: 255, outline: "black", sub: "필름 클래식" },
  { id: "full", format: "full", style: "film", tone: 255, outline: "black", sub: "필름 4자리" },
  { id: "badge", format: "dot", style: "badge", tone: 255, outline: "badge", sub: "라벨 스탬프" },
  { id: "plain", format: "dot", style: "plain", tone: 0, outline: "white", sub: "미니멀" },
];
const LOC_STYLES = [
  { id: "pinBadge", prefix: "📍 ", outline: "badge", badgeShape: "pill", tone: 255, sub: "핀 라벨" },
  { id: "bubble", prefix: "📍 ", outline: "badge", badgeShape: "bubbleLeft", tone: 0, sub: "말풍선" },
  { id: "minimal", prefix: "📍 ", outline: "white", badgeShape: "pill", tone: 0, sub: "미니멀" },
  { id: "coord", prefix: "", outline: "badge", badgeShape: "pill", tone: 255, coordOnly: true, sub: "좌표" },
];
let stampTab = "date";
let dateEditingIndex = -1;
let dateStyleChoice = "classic";
let locStyleChoice = "pinBadge";

function setStampTab(next) {
  stampTab = next;
  for (const btn of dialog.querySelectorAll("[data-stamp-tab]")) {
    btn.setAttribute("aria-pressed", btn.dataset.stampTab === stampTab);
  }
  el("stamp-panel-date").hidden = stampTab !== "date";
  el("stamp-panel-location").hidden = stampTab !== "location";
  if (stampTab === "location") renderLocStyleCards();
  else renderDateStyleCards();
}
for (const btn of dialog.querySelectorAll("[data-stamp-tab]")) {
  btn.onclick = () => setStampTab(btn.dataset.stampTab);
}

function renderDateStyleCards() {
  const dateVal = el("date-picker-input").value;
  const showTime = el("date-show-time").checked;
  const timeVal = el("date-time-input").value || "00:00";
  el("date-time-field").hidden = !showTime;
  el("date-style-grid").replaceChildren(
    ...DATE_STYLES.map((opt) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mark-date-preset";
      btn.setAttribute("aria-pressed", opt.id === dateStyleChoice);
      const preview = renderDatePreview(
        {
          kind: "date",
          date: dateVal,
          time: timeVal,
          showTime,
          format: opt.format,
          style: opt.style,
          tone: opt.tone,
          outline: opt.outline,
        },
        220,
        54,
      );
      const span = document.createElement("span");
      span.textContent = opt.sub;
      btn.append(preview, span);
      btn.onclick = () => {
        dateStyleChoice = opt.id;
        renderDateStyleCards();
      };
      return btn;
    }),
  );
}

function renderLocStyleCards() {
  const raw = el("loc-input").value.trim() || "서울 · 성수동";
  const coordStr = photoExif?.gps ? formatCoord(photoExif.gps.lat, photoExif.gps.lon) : null;
  const styles = coordStr
    ? LOC_STYLES
    : [
        ...LOC_STYLES.slice(0, 3),
        { id: "cloud", prefix: "📍 ", outline: "badge", badgeShape: "cloud", tone: 0, sub: "구름 말풍선" },
      ];
  if (!styles.some((s) => s.id === locStyleChoice)) locStyleChoice = styles[0].id;
  el("loc-style-grid").replaceChildren(
    ...styles.map((opt) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mark-date-preset";
      btn.setAttribute("aria-pressed", opt.id === locStyleChoice);
      const text = opt.coordOnly && coordStr ? coordStr : opt.prefix + raw;
      const preview = renderMarkPreview(
        {
          kind: "text",
          text,
          outline: opt.outline,
          badgeShape: opt.badgeShape,
          tone: opt.tone,
          font: "neo",
          align: "center",
        },
        220,
        54,
      );
      const span = document.createElement("span");
      span.textContent = opt.sub;
      btn.append(preview, span);
      btn.onclick = () => {
        locStyleChoice = opt.id;
        renderLocStyleCards();
      };
      return btn;
    }),
  );
}

el("date-picker-input").oninput = renderDateStyleCards;
el("date-show-time").onchange = renderDateStyleCards;
el("date-time-input").oninput = renderDateStyleCards;
el("loc-input").oninput = renderLocStyleCards;

const locCurrentBtn = el("loc-current-btn");
if (locCurrentBtn) {
  locCurrentBtn.hidden = !navigator.geolocation;
  locCurrentBtn.onclick = () => {
    if (!navigator.geolocation) return;
    locCurrentBtn.disabled = true;
    locCurrentBtn.textContent = "확인 중…";
    el("loc-source-note").textContent = "현재 위치를 확인하고 있습니다…";
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude: lat, longitude: lon } = pos.coords;
        if (photoExif) photoExif.gps = { lat, lon };
        const label = await resolveLocationLabel(lat, lon);
        photoLocation = label;
        el("loc-input").value = label;
        el("loc-source-note").textContent = `현재 위치(${label})를 불러왔습니다.`;
        renderLocStyleCards();
        locCurrentBtn.disabled = false;
        locCurrentBtn.textContent = "현재 위치";
      },
      () => {
        el("loc-source-note").textContent =
          "현재 위치를 가져올 수 없습니다. 브라우저 위치 권한을 확인하거나 직접 입력하세요.";
        locCurrentBtn.disabled = false;
        locCurrentBtn.textContent = "현재 위치";
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 },
    );
  };
}

function openDatePicker(editIndex = -1) {
  closeAllSheets();
  dateEditingIndex = editIndex;
  const existing = editIndex >= 0 ? edits.marks[editIndex] : null;
  el("date-sheet-title").textContent = existing ? "날짜 수정" : "날짜 · 위치";
  el("apply-date").textContent = existing ? "적용" : "추가";
  el("stamp-tabs").hidden = Boolean(existing);
  const dt = currentDateParts();
  const defDate = `${dt.y}-${String(dt.m).padStart(2, "0")}-${String(dt.d).padStart(2, "0")}`;
  const defTime =
    dt.hh !== null && dt.mm !== null
      ? `${String(dt.hh).padStart(2, "0")}:${String(dt.mm).padStart(2, "0")}`
      : "12:00";
  el("date-source-note").textContent = existing
    ? "날짜와 표시 스타일을 변경할 수 있습니다."
    : dt.fromExif
      ? "사진 촬영 날짜(EXIF)를 자동으로 불러왔습니다."
      : "촬영 날짜 정보 없음 · 오늘 날짜를 표시합니다.";
  el("loc-source-note").textContent = photoLocation
    ? `사진 GPS 위치(${photoLocation})를 불러왔습니다.`
    : "사진에 GPS 정보가 없거나 브라우저에서 가려졌습니다. 직접 입력할 수 있습니다.";
  el("date-picker-input").value = existing?.date || defDate;
  el("date-show-time").checked = Boolean(existing?.showTime);
  el("date-time-input").value = existing?.time || defTime;
  el("loc-input").value = photoLocation || "";
  dateStyleChoice = existing
    ? existing.style === "badge"
      ? "badge"
      : existing.style === "plain"
        ? "plain"
        : existing.format === "full"
          ? "full"
          : "classic"
    : "classic";
  setStampTab("date");
  el("date-sheet").hidden = false;
}

el("open-date-picker").onclick = () => openDatePicker(-1);

el("apply-date").onclick = () => {
  if (stampTab === "location" && dateEditingIndex < 0) {
    const raw = el("loc-input").value.trim();
    const coordStr = photoExif?.gps ? formatCoord(photoExif.gps.lat, photoExif.gps.lon) : null;
    const allStyles = [
      ...LOC_STYLES,
      { id: "cloud", prefix: "📍 ", outline: "badge", badgeShape: "cloud", tone: 0 },
    ];
    const opt = allStyles.find((s) => s.id === locStyleChoice) || LOC_STYLES[0];
    const text = opt.coordOnly && coordStr ? coordStr : raw ? opt.prefix + raw : "";
    if (!text) {
      el("loc-input").focus();
      return;
    }
    closeAllSheets();
    addMark({
      kind: "text",
      text,
      x: 0.28,
      y: 0.12,
      size: 0.075,
      tone: opt.tone,
      outline: opt.outline,
      badgeShape: opt.badgeShape,
      font: "neo",
      align: "center",
      angle: 0,
    });
    return;
  }
  const chosen = DATE_STYLES.find((s) => s.id === dateStyleChoice) || DATE_STYLES[0];
  const date = el("date-picker-input").value;
  const showTime = el("date-show-time").checked;
  const time = el("date-time-input").value || "12:00";
  if (!date) return;
  closeAllSheets();
  if (dateEditingIndex >= 0 && edits.marks[dateEditingIndex]) {
    const target = edits.marks[dateEditingIndex];
    target.date = date;
    target.showTime = showTime;
    target.time = time;
    target.showLocation = false;
    target.location = "";
    target.format = chosen.format;
    target.style = chosen.style;
    target.tone = chosen.tone;
    target.outline = chosen.outline;
    selected = dateEditingIndex;
    dateEditingIndex = -1;
    updateMarks();
    invalidateMarks();
    record();
    return;
  }
  addMark({
    kind: "date",
    date,
    time,
    showTime,
    format: chosen.format,
    style: chosen.style,
    x: 0.75,
    y: 0.9,
    size: chosen.style === "film" ? 0.068 : 0.075,
    tone: chosen.tone,
    outline: chosen.outline,
    angle: 0,
  });
};

// Long-press tooltip for icon-only buttons so mobile users can inspect labels without triggering actions.
const markTooltip = el("mark-tooltip");
let tooltipTimer = 0;
let tooltipShown = false;
let tooltipStart = null;
function hideTooltip() {
  clearTimeout(tooltipTimer);
  tooltipTimer = 0;
  if (markTooltip) markTooltip.hidden = true;
}
for (const btn of dialog.querySelectorAll(
  ".tool-icon-btn, .mark-icon-btn, .mark-align-group button, .mark-swatches button",
)) {
  btn.addEventListener("pointerdown", (e) => {
    const label = btn.getAttribute("aria-label") || btn.getAttribute("title");
    if (btn.disabled || !label) return;
    tooltipShown = false;
    tooltipStart = { x: e.clientX, y: e.clientY };
    clearTimeout(tooltipTimer);
    tooltipTimer = setTimeout(() => {
      tooltipShown = true;
      const r = btn.getBoundingClientRect();
      markTooltip.textContent = label;
      markTooltip.style.left = clamp(r.left + r.width / 2, 48, window.innerWidth - 48) + "px";
      markTooltip.style.top = Math.max(36, r.top - 8) + "px";
      markTooltip.hidden = false;
    }, 380);
  });
  btn.addEventListener("pointermove", (e) => {
    if (!tooltipStart) return;
    if (Math.hypot(e.clientX - tooltipStart.x, e.clientY - tooltipStart.y) > 10) {
      hideTooltip();
    }
  });
  btn.addEventListener("pointerup", () => hideTooltip());
  btn.addEventListener("pointercancel", () => hideTooltip());
  btn.addEventListener("pointerleave", () => hideTooltip());
  btn.addEventListener(
    "click",
    (e) => {
      if (tooltipShown) {
        e.preventDefault();
        e.stopImmediatePropagation();
        tooltipShown = false;
      }
    },
    true,
  );
}

function updateMarks() {
  const mark = edits.marks[selected];
  el("mark-settings").dataset.empty = String(!mark);
  el("mark-empty-hint").hidden = Boolean(mark);
  el("mark-controls").hidden = !mark;
  if (!mark) {
    closeMarkFontMenu();
    return;
  }
  const isSticker = mark.kind === "sticker";
  const isDate = mark.kind === "date";
  const isPlainText = !isSticker && !isDate && hasPlainText(mark.text);
  const canTone = isDate || isPlainText;
  const canEdit = !isSticker;

  const hasBadge =
    !isSticker &&
    !isDate &&
    ((mark.badgeShape && mark.badgeShape !== "none") ||
      mark.outline === "badge" ||
      mark.style === "badge");
  if (markBadgeBtn) {
    markBadgeBtn.disabled = isSticker || isDate;
    markBadgeBtn.setAttribute("aria-pressed", Boolean(hasBadge));
  }
  const outline =
    mark.outline === "badge" ? "none" : (mark.outline ?? (isDate ? "black" : hasBadge ? "none" : "white"));
  for (const btn of dialog.querySelectorAll("[data-mark-outline]")) {
    btn.setAttribute("aria-pressed", btn.dataset.markOutline === outline);
  }

  const textRow = el("mark-text-row");
  textRow.classList.toggle("is-disabled", !canEdit);
  textRow.inert = !canEdit;

  const swatchesEl = textRow.querySelector(".mark-swatches");
  const alignEl = el("mark-align-group");
  swatchesEl.classList.toggle("mark-sub-disabled", !canTone);
  swatchesEl.inert = !canTone;
  alignEl.classList.toggle("mark-sub-disabled", !isPlainText);
  alignEl.inert = !isPlainText;
  markFontTrigger.classList.toggle("mark-sub-disabled", !isPlainText);
  markFontTrigger.disabled = !isPlainText;

  if (canTone) {
    const tone =
      typeof mark.tone === "number"
        ? mark.tone
        : mark.style === "light" || outline === "badge"
          ? 255
          : 0;
    for (const btn of dialog.querySelectorAll("[data-mark-tone]")) {
      btn.setAttribute("aria-pressed", Number(btn.dataset.markTone) === tone);
    }
  }
  if (isPlainText) {
    const align = mark.align || "center";
    for (const btn of dialog.querySelectorAll("[data-mark-align]")) {
      btn.setAttribute("aria-pressed", btn.dataset.markAlign === align);
    }
    const fontItem =
      MARK_FONT_LIST.find((f) => f.id === (mark.font || "neo")) || MARK_FONT_LIST[0];
    markFontCurrent.textContent = fontItem.label;
    markFontTrigger.style.fontFamily = fontItem.family;
  } else {
    markFontCurrent.textContent = isDate ? "7-SEG" : "글꼴";
    markFontTrigger.style.fontFamily = "";
  }

  const atTop = selected >= edits.marks.length - 1;
  const atBottom = selected <= 0;
  el("mark-front").disabled = atTop;
  el("mark-forward").disabled = atTop;
  el("mark-backward").disabled = atBottom;
  el("mark-back").disabled = atBottom;
}

function addMark(spec) {
  let x = spec.x ?? 0.5,
    y = spec.y ?? 0.5;
  if (spec.x == null && spec.y == null) {
    for (let tries = 0; tries < 6; tries++) {
      if (!edits.marks.some((m) => Math.hypot(m.x - x, m.y - y) < 0.04)) break;
      x = clamp(x + 0.05, 0.15, 0.85);
      y = clamp(y + 0.05, 0.15, 0.85);
    }
  }
  edits.marks.push({ size: 0.16, angle: 0, ...spec, x, y });
  selected = edits.marks.length - 1;
  if (spec.font) ensureMarkFontLoaded(spec.font);
  updateMarks();
  invalidateMarks();
  record();
}

for (const button of dialog.querySelectorAll("[data-tool]"))
  button.onclick = () => {
    closeAllSheets();
    setTool(button.dataset.tool);
  };

function commitTextInput() {
  const text = el("caption").value.replace(/\r\n/g, "\n").trim();
  if (!text) return;
  closeAllSheets();
  if (composerEditingIndex >= 0 && edits.marks[composerEditingIndex]) {
    const target = edits.marks[composerEditingIndex];
    target.text = text;
    target.align = composerAlign;
    selected = composerEditingIndex;
    composerEditingIndex = -1;
    updateMarks();
    invalidateMarks();
    record();
    return;
  }
  const plain = hasPlainText(text);
  addMark({
    kind: "text",
    text,
    size: plain ? 0.12 : 0.18,
    tone: 0,
    outline: plain ? "white" : "double",
    font: "neo",
    align: composerAlign,
    angle: 0,
  });
}
el("add-text").onclick = commitTextInput;
el("caption").onkeydown = (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    commitTextInput();
  }
};

for (const btn of dialog.querySelectorAll("[data-quick-emoji]")) {
  btn.onclick = () => {
    const input = el("caption");
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    input.value = input.value.slice(0, start) + btn.dataset.quickEmoji + input.value.slice(end);
    const pos = start + btn.dataset.quickEmoji.length;
    input.setSelectionRange(pos, pos);
    input.focus();
  };
}

el("mark-front").onclick = () => {
  if (selected < 0 || selected >= edits.marks.length - 1) return;
  const [item] = edits.marks.splice(selected, 1);
  edits.marks.push(item);
  selected = edits.marks.length - 1;
  updateMarks();
  invalidateMarks();
  record();
};

el("mark-forward").onclick = () => {
  if (selected < 0 || selected >= edits.marks.length - 1) return;
  const [item] = edits.marks.splice(selected, 1);
  selected++;
  edits.marks.splice(selected, 0, item);
  updateMarks();
  invalidateMarks();
  record();
};

el("mark-backward").onclick = () => {
  if (selected <= 0) return;
  const [item] = edits.marks.splice(selected, 1);
  selected--;
  edits.marks.splice(selected, 0, item);
  updateMarks();
  invalidateMarks();
  record();
};

el("mark-back").onclick = () => {
  if (selected <= 0) return;
  const [item] = edits.marks.splice(selected, 1);
  edits.marks.unshift(item);
  selected = 0;
  updateMarks();
  invalidateMarks();
  record();
};

el("duplicate-mark").onclick = () => {
  const src = edits.marks[selected];
  if (!src) return;
  const copy = { ...src, x: clamp(src.x + 0.05, 0.08, 0.92), y: clamp(src.y + 0.05, 0.08, 0.92) };
  edits.marks.push(copy);
  selected = edits.marks.length - 1;
  updateMarks();
  invalidateMarks();
  record();
};

el("remove-mark").onclick = () => {
  if (selected < 0) return;
  edits.marks.splice(selected, 1);
  selected = Math.min(selected, edits.marks.length - 1);
  updateMarks();
  invalidateMarks();
  record();
};

for (const btn of dialog.querySelectorAll("[data-mark-outline]")) {
  btn.onclick = () => {
    const mark = edits.marks[selected];
    if (!mark) return;
    mark.outline = btn.dataset.markOutline;
    if (mark.kind !== "date") delete mark.style;
    updateMarks();
    invalidateMarks();
  };
}

for (const btn of dialog.querySelectorAll("[data-mark-tone]")) {
  btn.onclick = () => {
    const mark = edits.marks[selected];
    if (!mark) return;
    mark.tone = Number(btn.dataset.markTone);
    if (mark.kind !== "date") delete mark.style;
    updateMarks();
    invalidateMarks();
  };
}

for (const btn of dialog.querySelectorAll("[data-mark-align]")) {
  btn.onclick = () => {
    const mark = edits.marks[selected];
    if (!mark) return;
    mark.align = btn.dataset.markAlign;
    updateMarks();
    invalidateMarks();
  };
}
for (const button of dialog.querySelectorAll("[data-tone]")) {
  button.onclick = () => {
    endDial();
    tone = button.dataset.tone;
    updateDial();
  };
}
function pulse(duration) {
  try {
    return typeof navigator.vibrate === "function" && navigator.vibrate(duration);
  } catch {
    return false;
  }
}
function setDialValue(value, haptic) {
  const id = dialKey();
  const [low, high, neutral] = ranges[id];
  const steps = 1 / precision();
  value = clamp(Math.round(value * steps) / steps, low, high);
  if (value === (edits[id] || 0)) return;
  if (haptic) {
    const now = performance.now();
    const detent = value === neutral || value === low || value === high;
    if (detent || now >= nextTickAt) {
      const duration = detent ? dialTick.detent : dialTick.normal;
      pulse(duration);
      nextTickAt = now + duration + dialTick.rest;
    }
  }
  edits[id] = value;
  updateDial();
  invalidate();
}
const dial = el("dial"),
  ruler = el("ruler");
new ResizeObserver(() => {
  if (dialog.open) updateDial();
}).observe(ruler);
function endDial(commitChange = true) {
  const pending = dialDrag || wheelTimer || coastFrame;
  if (dialDrag && ruler.hasPointerCapture(dialDrag.id)) ruler.releasePointerCapture(dialDrag.id);
  dialDrag = null;
  clearTimeout(wheelTimer);
  wheelTimer = 0;
  cancelAnimationFrame(coastFrame);
  coastFrame = 0;
  if (pending && commitChange) {
    record();
    schedulePaint();
  }
}
// A new interaction takes ownership immediately, including Undo or a value reset.
dialog.addEventListener(
  "pointerdown",
  () => {
    if (coastFrame || wheelTimer) endDial();
  },
  true,
);
dialog.addEventListener(
  "click",
  (e) => {
    if (!ruler.contains(e.target) && (coastFrame || wheelTimer)) endDial();
  },
  true,
);

el("tone-value").onclick = () => {
  endDial();
  setDialValue(ranges[dialKey()][2], false);
};
ruler.onpointerdown = (e) => {
  if (!e.isPrimary || e.button !== 0) return;
  endDial();
  e.preventDefault();
  dial.focus({ preventScroll: true });
  ruler.setPointerCapture(e.pointerId);
  dialDrag = {
    id: e.pointerId,
    x: e.clientX,
    value: edits[dialKey()] || 0,
    samples: [{ x: e.clientX, t: e.timeStamp }],
  };
};
ruler.onpointermove = (e) => {
  if (!dialDrag || e.pointerId !== dialDrag.id) return;
  const drag = dialDrag;
  const value = drag.value + ((drag.x - e.clientX) * tickValue()) / tickSpacing;
  setDialValue(value, e.pointerType !== "mouse");
  drag.samples.push({ x: e.clientX, t: e.timeStamp });
  while (drag.samples.length > 2 && e.timeStamp - drag.samples[0].t > 90) drag.samples.shift();
  const [low, high] = ranges[dialKey()];
  if (value < low || value > high) {
    drag.x = e.clientX;
    drag.value = edits[dialKey()];
  }
};
ruler.onpointerup = (e) => {
  if (!dialDrag || e.pointerId !== dialDrag.id) return;
  const samples = dialDrag.samples,
    first = samples[0],
    last = samples[samples.length - 1];
  dialDrag = null;
  const distance = first.x - last.x;
  const velocity = clamp(distance / Math.max(12, e.timeStamp - first.t), -2.2, 2.2);
  if (
    Math.abs(distance) < 14 ||
    Math.abs(velocity) < 0.18 ||
    e.timeStamp - last.t > 75 ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    schedulePaint();
    return;
  }
  const initial = edits[dialKey()] || 0,
    start = performance.now(),
    step = tickValue();
  const [low, high] = ranges[dialKey()];
  function coast(now) {
    const decay = Math.exp(-(now - start) / 140);
    const value = initial + (velocity * 140 * (1 - decay) * step) / tickSpacing;
    setDialValue(value, e.pointerType !== "mouse");
    if (Math.abs(velocity) * decay < 0.018 || value <= low || value >= high) endDial();
    else coastFrame = requestAnimationFrame(coast);
  }
  coastFrame = requestAnimationFrame(coast);
};
ruler.onpointercancel = ruler.onlostpointercapture = () => {
  if (dialDrag) endDial();
};
dial.oninput = () => {
  endDial();
  setDialValue(Number(dial.value), true);
};
dial.onkeydown = () => {
  if (coastFrame || wheelTimer) endDial();
};
ruler.onwheel = (e) => {
  e.preventDefault();
  if (coastFrame || dialDrag) endDial();
  setDialValue((edits[dialKey()] || 0) - Math.sign(e.deltaY || e.deltaX) * tickValue(), false);
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(() => endDial(), 180);
};
el("reset").onclick = () => {
  edits = slotEdits(photo, freshEdits(), options.slotRatio);
  selected = -1;
  rendered = null;
  baseRendered = null;
  setTool(tool);
};
el("cancel").onclick = () => {
  endDial(false);
  dialog.close();
};
el("save").onclick = () => {
  endDial();
  dialog.close();
  commit(edits);
};
dialog.addEventListener("cancel", (e) => {
  const openOverlay =
    !markFontMenu?.hidden ||
    !el("sticker-sheet")?.hidden ||
    !el("text-sheet")?.hidden ||
    !el("date-sheet")?.hidden;
  if (openOverlay) {
    e.preventDefault();
    closeAllSheets();
  }
});
dialog.onclose = () => {
  if (dialog.open) return;
  closeAllSheets();
  clearSceneMotion();
  photoMotion?.animation.cancel();
  endDial(false);
  crop.close();
  cancelAnimationFrame(scheduled);
  scheduled = 0;
  gesture = null;
  fingers.clear();
  rendered = null;
  baseRendered = null;
  editingFrame = null;
  photo = null;
  photoExif = null;
  photoLocation = null;
  commit = null;
  comparePress = null;
  notifyDraft();
};

const compare = el("compare");
// Cancel the native long-press recognizer before it attempts a callout.
// Pointer events below still handle both short taps and press-and-hold.
compare.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });
compare.onpointerdown = (e) => {
  if (e.button !== 0 || !e.isPrimary || comparePress) return;
  e.preventDefault();
  comparePress = { id: e.pointerId, start: e.timeStamp, previous: colorView };
  compare.setPointerCapture(e.pointerId);
  colorView = !colorView;
  paint();
};
compare.onpointerup = (e) => {
  if (comparePress?.id !== e.pointerId) return;
  if (e.timeStamp - comparePress.start >= 300) cancelCompare();
  else comparePress = null;
};
function cancelCompare() {
  if (!comparePress) return;
  colorView = comparePress.previous;
  comparePress = null;
  if (dialog.open) paint();
}
compare.onpointercancel = compare.onlostpointercapture = (e) => {
  if (comparePress?.id === e.pointerId) cancelCompare();
};
window.addEventListener("blur", cancelCompare);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) cancelCompare();
});
compare.onclick = (e) => {
  if (!e.pointerType && e.detail === 0 && !comparePress) {
    colorView = !colorView;
    paint();
  }
};

function point(e) {
  const r = work.getBoundingClientRect();
  return {
    x: clamp((e.clientX - r.left) / r.width, 0, 1),
    y: clamp((e.clientY - r.top) / r.height, 0, 1),
  };
}
function snapMarkAngle(deg) {
  let a = ((deg + 180) % 360 + 360) % 360 - 180;
  for (const target of [-180, -90, 0, 90, 180]) {
    if (Math.abs(a - target) <= 4) return target === -180 ? 180 : target;
  }
  return Math.round(a);
}

function pinchPair() {
  const [a, b] = [...fingers.values()];
  const rect = work.getBoundingClientRect();
  const dx = (b.x - a.x) * rect.width,
    dy = (b.y - a.y) * rect.height;
  return {
    mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.max(1, Math.hypot(dx, dy)),
    angle: (Math.atan2(dy, dx) * 180) / Math.PI,
  };
}

work.onpointerdown = (e) => {
  if (e.button !== 0 || tool !== "marks" || fingers.size >= 2) return;
  const p = point(e),
    rect = work.getBoundingClientRect();
  work.setPointerCapture(e.pointerId);
  fingers.set(e.pointerId, p);
  if (fingers.size > 1) {
    if (edits.marks[selected]) {
      const mark = edits.marks[selected];
      const pair = pinchPair();
      gesture = {
        type: "pinch-mark",
        size: mark.size,
        angle: mark.angle || 0,
        x: mark.x,
        y: mark.y,
        mid: pair.mid,
        distance: pair.distance,
        startAngle: pair.angle,
      };
    }
    return;
  }
  const sx = (18 / rect.width) * work.width,
    sy = (18 / rect.height) * work.height;
  const hits = [];
  let handleHit = null;
  for (let i = edits.marks.length - 1; i >= 0; i--) {
    const mark = edits.marks[i],
      box = markBox(ctx, mark, work.width, work.height);
    const cx = box.x + box.w / 2,
      cy = box.y + box.h / 2;
    const rad = -((mark.angle || 0) * Math.PI) / 180;
    const rawDx = p.x * work.width - cx,
      rawDy = p.y * work.height - cy;
    const lx = rawDx * Math.cos(rad) - rawDy * Math.sin(rad);
    const ly = rawDx * Math.sin(rad) + rawDy * Math.cos(rad);
    if (i === selected && Math.abs(lx - box.w / 2) < sx && Math.abs(ly - box.h / 2) < sy) {
      handleHit = { i, cx, cy, mark };
      break;
    }
    if (
      lx >= -box.w / 2 - sx / 2 &&
      lx <= box.w / 2 + sx / 2 &&
      ly >= -box.h / 2 - sy / 2 &&
      ly <= box.h / 2 + sy / 2
    ) {
      hits.push({ i, cx, cy, mark });
    }
  }
  if (handleHit) {
    const { cx, cy, mark } = handleHit;
    const dx = p.x * work.width - cx,
      dy = p.y * work.height - cy;
    gesture = {
      type: "transform",
      cx,
      cy,
      startDist: Math.max(8, Math.hypot(dx, dy)),
      startPtrAngle: (Math.atan2(dy, dx) * 180) / Math.PI,
      size: mark.size,
      angle: mark.angle || 0,
    };
    return;
  }
  if (hits.length) {
    const chosen = hits.find((h) => h.i === selected) || hits[0];
    const wasSelected = chosen.i === selected;
    selected = chosen.i;
    gesture = {
      type: "mark",
      p,
      moved: false,
      wasSelected,
      hits: hits.map((h) => h.i),
      x: chosen.cx / work.width,
      y: chosen.cy / work.height,
    };
    updateMarks();
    paint();
    return;
  }
  if (selected >= 0) {
    selected = -1;
    updateMarks();
    paint();
  }
};

work.onpointermove = (e) => {
  if (!gesture || !fingers.has(e.pointerId)) return;
  const p = point(e);
  fingers.set(e.pointerId, p);
  const g = gesture;
  if (g.type === "pinch-mark") {
    if (fingers.size !== 2) return;
    const pair = pinchPair(),
      mark = edits.marks[selected];
    if (!mark) return;
    mark.size = clamp((g.size * pair.distance) / g.distance, 0.04, 0.6);
    mark.angle = snapMarkAngle(g.angle + (pair.angle - g.startAngle));
    mark.x = clamp(g.x + pair.mid.x - g.mid.x, 0, 1);
    mark.y = clamp(g.y + pair.mid.y - g.mid.y, 0, 1);
    invalidateMarks();
    return;
  }
  if (g.type === "transform") {
    const mark = edits.marks[selected];
    if (!mark) return;
    const dx = p.x * work.width - g.cx,
      dy = p.y * work.height - g.cy;
    const dist = Math.max(8, Math.hypot(dx, dy));
    const ptrAngle = (Math.atan2(dy, dx) * 180) / Math.PI;
    mark.size = clamp((g.size * dist) / g.startDist, 0.04, 0.6);
    mark.angle = snapMarkAngle(g.angle + (ptrAngle - g.startPtrAngle));
    invalidateMarks();
    return;
  }
  const dx = p.x - g.p.x,
    dy = p.y - g.p.y;
  if (Math.hypot(dx * work.width, dy * work.height) > 4) g.moved = true;
  if (g.type === "mark" && edits.marks[selected]) {
    Object.assign(edits.marks[selected], { x: clamp(g.x + dx, 0, 1), y: clamp(g.y + dy, 0, 1) });
    invalidateMarks();
  }
};

work.onpointerup = work.onpointercancel = (e) => {
  if (!fingers.delete(e.pointerId)) return;
  if (gesture?.type === "mark" && !gesture.moved && gesture.wasSelected && gesture.hits.length > 1) {
    const pos = gesture.hits.indexOf(selected);
    selected = gesture.hits[(pos + 1) % gesture.hits.length];
    updateMarks();
    paint();
  }
  gesture = null;
};
