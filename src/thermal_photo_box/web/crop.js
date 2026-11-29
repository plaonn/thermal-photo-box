import { clamp, drawMarks, drawPhoto, drawUpright, orientedSize } from "./render.js";

// All interaction geometry is in stage CSS pixels. The saved box is always
// normalized to the oriented photo, independent of display size or print direction.
export function createCropEditor(stage, { changed, repaint, record }) {
  const canvas = stage.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const frame = stage.querySelector("#crop-frame");
  const pointers = new Map();
  let photo, size, edits, view, gesture, settleTimer, wheelActive, mode, slotRatio;
  let stageWidth, stageHeight, inset, fitMotion, heldFrame, edgeFrame, lastProof;

  function fit(animate = false, fromFrame = null) {
    stageWidth = stage.clientWidth;
    stageHeight = stage.clientHeight;
    inset = Math.min(20, Math.min(stageWidth, stageHeight) * 0.08);
    const padding = inset * 1.5;
    const b = edits.box;
    const scale = Math.min(
      (stageWidth - 2 * padding) / (size.w * b.w),
      (stageHeight - 2 * padding) / (size.h * b.h),
    );
    const w = size.w * scale,
      h = size.h * scale;
    const target = {
      x: stageWidth / 2 - (b.x + b.w / 2) * w,
      y: stageHeight / 2 - (b.y + b.h / 2) * h,
      w,
      h,
    };
    fitMotion = null;
    const current = fromFrame || (view && screenBox(b));
    const toFrame = screenBox(b, target);
    const moving =
      current && ["x", "y", "w", "h"].some((key) => Math.abs(current[key] - toFrame[key]) > 0.5);
    if (animate && moving && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      fitMotion = {
        from: view,
        target,
        fromFrame,
        toFrame,
        frame: fromFrame,
        start: performance.now(),
      };
      repaint();
    } else view = target;
  }

  function advanceFit() {
    if (!fitMotion) return;
    const { from, target, start, fromFrame, toFrame } = fitMotion;
    const t = Math.min(1, (performance.now() - start) / 370);
    const remaining = (1 - t) ** 3;
    view = { ...target };
    if (fromFrame) fitMotion.frame = { ...toFrame };
    for (const key of ["x", "y", "w", "h"]) {
      view[key] += (from[key] - target[key]) * remaining;
      if (fromFrame) fitMotion.frame[key] += (fromFrame[key] - toFrame[key]) * remaining;
    }
    if (t < 1) repaint();
    else fitMotion = null;
  }

  function screenBox(b, v = view) {
    return { x: v.x + b.x * v.w, y: v.y + b.y * v.h, w: b.w * v.w, h: b.h * v.h };
  }

  function visibleFrame() {
    return heldFrame || fitMotion?.frame || screenBox(edits.box);
  }

  function pauseFit() {
    if (fitMotion?.frame) heldFrame = fitMotion.frame;
    fitMotion = null;
  }

  function controls() {
    const b = edits.box;
    const original = !edits.freeCrop && (edits.originalRatio ?? Math.abs(b.w - b.h) < 1e-8);
    const ratio = (size.w * b.w) / (size.h * b.h);
    document.querySelector("#full").setAttribute("aria-pressed", original);
    document.querySelector("#free-crop").setAttribute("aria-pressed", Boolean(edits.freeCrop));
    for (const button of document.querySelectorAll("[data-ratio]"))
      button.setAttribute(
        "aria-pressed",
        !original && !edits.freeCrop && Math.abs(Number(button.dataset.ratio) - ratio) < 0.0001,
      );
    stage.classList.toggle("free", Boolean(edits.freeCrop));
  }

  function finish() {
    clearTimeout(settleTimer);
    wheelActive = false;
    if (!photo) return;
    fit(true, heldFrame);
    heldFrame = null;
    controls();
    record();
    repaint();
  }

  function stopInteraction() {
    clearTimeout(settleTimer);
    cancelAnimationFrame(edgeFrame);
    fitMotion = null;
    heldFrame = null;
    wheelActive = false;
    gesture = null;
    for (const id of pointers.keys())
      if (stage.hasPointerCapture(id)) stage.releasePointerCapture(id);
    pointers.clear();
    stage.style.cursor = "";
  }
  function close() {
    stopInteraction();
    view = null;
    lastProof = null;
    photo = null;
  }
  function setMode(value) {
    stopInteraction();
    mode = value;
    stage.classList.toggle("cropping", mode === "crop");
    frame.classList.toggle("resizable", mode === "crop");
    stage.classList.toggle("level-guide", mode === "tilt");
    if (photo) {
      fit();
      controls();
      repaint();
    }
  }
  function open(source, draft, value, ratio) {
    close();
    photo = source;
    edits = draft;
    slotRatio = ratio;
    size = orientedSize(photo, edits);
    setMode(value);
  }

  function preset(ratio, freeCrop) {
    if (!photo || slotRatio) return;
    const before = visibleFrame();
    stopInteraction();
    const b = edits.box;
    if (!freeCrop) {
      // Change the aspect around the existing composition and keep its area where possible.
      const rel = ratio ? (ratio * size.h) / size.w : 1;
      const w = Math.min(1, rel, Math.sqrt(b.w * b.h * rel)),
        h = w / rel;
      edits.originalRatio = ratio === null;
      edits.box = {
        x: clamp(b.x + (b.w - w) / 2, 0, 1 - w),
        y: clamp(b.y + (b.h - h) / 2, 0, 1 - h),
        w,
        h,
      };
    }
    edits.freeCrop = freeCrop;
    fit(true, before);
    controls();
    changed();
  }
  document.querySelector("#full").onclick = () => preset(null, false);
  document.querySelector("#free-crop").onclick = () => preset(null, true);
  for (const button of document.querySelectorAll("[data-ratio]"))
    button.onclick = () => preset(Number(button.dataset.ratio), false);

  function paint(sourceView, horizontal, exactFrame, leveling) {
    if (stageWidth !== stage.clientWidth || stageHeight !== stage.clientHeight) {
      // Captured pointer coordinates from before a screen rotation no longer
      // describe this stage. Keep the current edit and fit the new viewport.
      if (gesture || wheelActive) record();
      stopInteraction();
      fit();
    }
    advanceFit();
    const perspective = edits.perspectiveX || edits.perspectiveY;
    const moving = leveling || gesture || wheelActive || fitMotion;
    const dpr = Math.min(window.devicePixelRatio || 1, perspective && moving ? 1 : 2);
    const w = Math.round(stageWidth * dpr),
      h = Math.round(stageHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.setTransform(w / stageWidth, 0, 0, h / stageHeight, 0, 0);
    ctx.clearRect(0, 0, stageWidth, stageHeight);
    // Only rasterize the visible part, including at deep crop zoom.
    const overhang = edits.level || perspective;
    const left = overhang ? 0 : Math.max(0, view.x),
      top = overhang ? 0 : Math.max(0, view.y);
    const wVisible = overhang ? stageWidth : Math.min(stageWidth, view.x + view.w) - left;
    const hVisible = overhang ? stageHeight : Math.min(stageHeight, view.y + view.h) - top;
    if (wVisible > 0 && hVisible > 0) {
      const visible = {
        x: (left - view.x) / view.w,
        y: (top - view.y) / view.h,
        w: wVisible / view.w,
        h: hVisible / view.h,
      };
      drawPhoto(ctx, photo, edits, visible, left, top, wVisible, hVisible);
    }
    const box = visibleFrame();
    Object.assign(frame.style, {
      left: box.x + "px",
      top: box.y + "px",
      width: box.w + "px",
      height: box.h + "px",
    });
    if (!gesture && !wheelActive && !leveling && !fitMotion) {
      const proof = exactFrame();
      drawUpright(ctx, proof, horizontal, box.x, box.y, box.w, box.h);
      lastProof = {
        canvas: proof,
        box: { ...edits.box },
        scale: view.w,
        sourceView,
        level: edits.level,
        perspectiveX: edits.perspectiveX,
        perspectiveY: edits.perspectiveY,
      };
      return;
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.x, box.y, box.w, box.h);
    ctx.clip();
    // Keep already-rendered detail at its previous scale or smaller. The exposed
    // part of a wider crop and any newly magnified detail come from the source.
    if (fitMotion?.fromFrame) {
      // Reuse both proofs at their own photo coordinates as the mask changes.
      // The normalized edit already contains the final ratio for Save and Undo.
      if (lastProof?.sourceView === sourceView) {
        const old = screenBox(lastProof.box);
        drawUpright(ctx, lastProof.canvas, horizontal, old.x, old.y, old.w, old.h);
      }
      const target = screenBox(edits.box);
      drawUpright(ctx, exactFrame(), horizontal, target.x, target.y, target.w, target.h);
    } else if (
      lastProof &&
      !edits.marks.length &&
      lastProof.sourceView === sourceView &&
      !leveling &&
      lastProof.level === edits.level &&
      lastProof.perspectiveX === edits.perspectiveX &&
      lastProof.perspectiveY === edits.perspectiveY &&
      view.w <= lastProof.scale * 1.001
    ) {
      const old = screenBox(lastProof.box);
      drawUpright(ctx, lastProof.canvas, horizontal, old.x, old.y, old.w, old.h);
    } else if (edits.marks.length) {
      ctx.translate(box.x, box.y);
      drawMarks(ctx, edits.marks, box.w, box.h);
    }
    ctx.restore();
  }

  new ResizeObserver(() => {
    if (photo) repaint();
  }).observe(stage);

  function point(e) {
    const r = stage.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) * stageWidth) / r.width,
      y: ((e.clientY - r.top) * stageHeight) / r.height,
    };
  }
  function pair() {
    const [a, b] = pointers.values();
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    };
  }
  function start(type, p, corner) {
    // A handle can catch a ratio transition mid-flight. Start its resize at
    // the visible corner, while a tap alone leaves the requested ratio intact.
    let b = { ...edits.box };
    if (type === "resize" && heldFrame) {
      b = {
        x: (heldFrame.x - view.x) / view.w,
        y: (heldFrame.y - view.y) / view.h,
        w: heldFrame.w / view.w,
        h: heldFrame.h / view.h,
      };
    }
    return { type, p, corner, view: { ...view }, b, frame: screenBox(b) };
  }
  function movePhoto(g, p, zoom) {
    const { b, frame, view: old } = g;
    const minimum = Math.max(b.w, b.h);
    const scale = clamp(zoom, minimum, Math.max(minimum, Math.min(size.w * b.w, size.h * b.h)));
    const w = old.w * scale,
      h = old.h * scale;
    const bw = Math.min(1, b.w / scale),
      bh = Math.min(1, b.h / scale);
    const x = clamp((g.p.x - old.x) / old.w - (p.x - frame.x) / w, 0, 1 - bw);
    const y = clamp((g.p.y - old.y) / old.h - (p.y - frame.y) / h, 0, 1 - bh);
    edits.box = { x, y, w: bw, h: bh };
    view = { x: frame.x - x * w, y: frame.y - y * h, w, h };
    changed();
  }

  // Keep the opposite side anchored. At the safety margin a held handle zooms
  // the photo out, revealing more source pixels even on a narrow touch screen.
  function resize(g, p, now) {
    const { b, corner, frame: f } = g;
    const west = corner.includes("w"),
      east = corner.includes("e");
    const north = corner.includes("n"),
      south = corner.includes("s");
    const dx = p.x - g.p.x,
      dy = p.y - g.p.y;
    if (
      !edits.freeCrop &&
      Math.max(west || east ? Math.abs(dx) : 0, north || south ? Math.abs(dy) : 0) < 3
    )
      return;

    heldFrame = null;
    const anchorX = west ? b.x + b.w : east ? b.x : b.x + b.w / 2;
    const anchorY = north ? b.y + b.h : south ? b.y : b.y + b.h / 2;
    const ax = g.view.x + anchorX * g.view.w,
      ay = g.view.y + anchorY * g.view.h;
    const px = f.x + (east ? f.w : 0) + dx,
      py = f.y + (south ? f.h : 0) + dy;
    const tx = clamp(px, inset, stageWidth - inset),
      ty = clamp(py, inset, stageHeight - inset);
    const pushX = west ? Math.max(0, tx - px) : east ? Math.max(0, px - tx) : 0;
    const pushY = north ? Math.max(0, ty - py) : south ? Math.max(0, py - ty) : 0;
    // Stop zooming when the held side reaches the source boundary.
    let floor = 1;
    if (pushX)
      floor = Math.min(floor, Math.abs(tx - ax) / ((west ? anchorX : 1 - anchorX) * view.w));
    if (pushY)
      floor = Math.min(floor, Math.abs(ty - ay) / ((north ? anchorY : 1 - anchorY) * view.h));
    if (floor < 1 - 1e-6) {
      const dt = Math.min(40, Math.max(0, now - (g.time ?? now)));
      const factor = Math.max(
        floor,
        Math.exp(-dt * 0.00125 * Math.min(1, Math.max(pushX, pushY) / inset)),
      );
      const w = view.w * factor,
        h = view.h * factor;
      view = { x: ax - anchorX * w, y: ay - anchorY * h, w, h };
      edgeFrame = requestAnimationFrame((time) => {
        if (gesture === g) resize(g, p, time);
      });
    }
    g.time = now;
    if (slotRatio) {
      // Project the dragged handle onto its allowed axis or corner diagonal.
      // The opposite handle stays fixed and the slot retains its aspect ratio.
      const xAxis = west ? -b.w * view.w : east ? b.w * view.w : 0;
      const yAxis = north ? -b.h * view.h : south ? b.h * view.h : 0;
      const requested = ((tx - ax) * xAxis + (ty - ay) * yAxis) / (xAxis ** 2 + yAxis ** 2);
      const roomX = west ? anchorX : east ? 1 - anchorX : 2 * Math.min(anchorX, 1 - anchorX);
      const roomY = north ? anchorY : south ? 1 - anchorY : 2 * Math.min(anchorY, 1 - anchorY);
      const limit = Math.min(roomX / b.w, roomY / b.h);
      const minimum = Math.min(limit, Math.max(1 / (size.w * b.w), 1 / (size.h * b.h)));
      const scale = clamp(requested, minimum, limit);
      const w = b.w * scale,
        h = b.h * scale;
      edits.box = {
        x: clamp(anchorX - (west ? w : east ? 0 : w / 2), 0, 1 - w),
        y: clamp(anchorY - (north ? h : south ? 0 : h / 2), 0, 1 - h),
        w,
        h,
      };
      changed();
      return;
    }
    let left = b.x,
      right = b.x + b.w,
      top = b.y,
      bottom = b.y + b.h;
    const sx = (tx - view.x) / view.w,
      sy = (ty - view.y) / view.h;
    if (west) left = clamp(sx, 0, right - 1 / size.w);
    if (east) right = clamp(sx, left + 1 / size.w, 1);
    if (north) top = clamp(sy, 0, bottom - 1 / size.h);
    if (south) bottom = clamp(sy, top + 1 / size.h, 1);
    if (!edits.freeCrop) {
      edits.freeCrop = true;
      controls();
    }
    edits.box = { x: left, y: top, w: right - left, h: bottom - top };
    changed();
  }

  function handleAt(p, f, touch) {
    const margin = touch ? 20 : 10;
    if (
      p.x < f.x - margin ||
      p.x > f.x + f.w + margin ||
      p.y < f.y - margin ||
      p.y > f.y + f.h + margin
    )
      return "";
    const left = Math.abs(p.x - f.x),
      right = Math.abs(p.x - f.x - f.w);
    const top = Math.abs(p.y - f.y),
      bottom = Math.abs(p.y - f.y - f.h);
    const side =
      Math.min(left, right) <= Math.min(margin, f.w / 3) ? (left < right ? "w" : "e") : "";
    const end =
      Math.min(top, bottom) <= Math.min(margin, f.h / 3) ? (top < bottom ? "n" : "s") : "";
    return end + side;
  }
  stage.onpointerdown = (e) => {
    if (mode !== "crop" || e.button !== 0 || pointers.size >= 2) return;
    const p = point(e),
      f = visibleFrame();
    const corner = handleAt(p, f, e.pointerType !== "mouse");
    const inside = p.x >= f.x && p.x <= f.x + f.w && p.y >= f.y && p.y <= f.y + f.h;
    if (!pointers.size && !corner && !inside) return;
    e.preventDefault();
    pauseFit();
    clearTimeout(settleTimer);
    wheelActive = false;
    cancelAnimationFrame(edgeFrame);
    pointers.set(e.pointerId, p);
    stage.setPointerCapture(e.pointerId);
    gesture =
      pointers.size === 2 ? start("pinch", pair()) : start(corner ? "resize" : "pan", p, corner);
  };
  stage.onpointermove = (e) => {
    if (!photo || mode !== "crop") return;
    const p = point(e);
    if (!gesture || !pointers.has(e.pointerId)) {
      if (e.pointerType === "mouse") {
        const edge = handleAt(p, visibleFrame(), false);
        stage.style.cursor =
          {
            n: "ns-resize",
            s: "ns-resize",
            e: "ew-resize",
            w: "ew-resize",
            ne: "nesw-resize",
            sw: "nesw-resize",
            nw: "nwse-resize",
            se: "nwse-resize",
          }[edge] || "";
      }
      return;
    }
    pointers.set(e.pointerId, p);
    if (gesture.type === "pinch") {
      const mid = pair();
      movePhoto(gesture, mid, (mid.distance / gesture.p.distance) ** 0.72);
    } else if (gesture.type === "pan") movePhoto(gesture, p, 1);
    else {
      cancelAnimationFrame(edgeFrame);
      resize(gesture, p, performance.now());
    }
  };
  stage.onpointerup = stage.onpointercancel = (e) => {
    if (!pointers.delete(e.pointerId)) return;
    cancelAnimationFrame(edgeFrame);
    if (pointers.size) gesture = start("pan", pointers.values().next().value);
    else {
      gesture = null;
      finish();
    }
  };
  stage.onwheel = (e) => {
    if (mode !== "crop") return;
    e.preventDefault();
    if (gesture) return;
    pauseFit();
    wheelActive = true;
    const p = point(e);
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? stageHeight : 1);
    movePhoto(start("wheel", p), p, Math.exp(-clamp(delta, -100, 100) * 0.002));
    clearTimeout(settleTimer);
    settleTimer = setTimeout(finish, 160);
  };
  return { open, close, setMode, paint };
}
