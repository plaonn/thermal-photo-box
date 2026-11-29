// Editing controls are siblings of the raster strips. None contribute print dots.
const icons = {
  edit: "M4 16.5V20h3.5L19 8.5 15.5 5 4 16.5Zm9.5-9.5 3.5 3.5M16 4.5l1-1a1.5 1.5 0 0 1 2.1 0l1.4 1.4a1.5 1.5 0 0 1 0 2.1l-1 1",
  delete: "M4 6h16M9 6V3.5h6V6M6 6l1 14h10l1-14M10 10v6m4-6v6",
  insert:
    "M13 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-6M3 16l5-5 4 4 2-2 6 6M18.5 2.5v7m-3.5-3.5h7",
  footer: "M3 6h18M3 12h14M3 18h9",
  editFooter: "M3 5h10M3 10h7M3 15h4m3 2 8.2-8.2 2.6 2.6-8.2 8.2-3.2.6.6-3.2Zm6.8-6.8 2.6 2.6",
  previous: "m6 14 6-6 6 6",
  next: "m6 10 6 6 6-6",
  drag: "m9 6 3-3 3 3m-3-3v6m-3 9 3 3 3-3m-3 3v-6M6 12h12",
};
export function paperAction(id, icon, name, run, label) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.paperAction = id;
  button.setAttribute("aria-label", name);
  button.title = name;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", icons[icon]);
  svg.append(path);
  const face = document.createElement("span");
  face.className = "instant-face";
  face.append(svg);
  if (label) {
    const text = document.createElement("span");
    text.textContent = label;
    face.append(text);
  }
  button.append(face);
  button.onclick = (event) => {
    event.stopPropagation();
    run(event);
  };
  return button;
}
export function paperPill(className, label, ...buttons) {
  const node = document.createElement("div");
  node.className = "instant-pill " + className;
  node.setAttribute("role", "group");
  node.setAttribute("aria-label", label);
  node.append(...buttons);
  return node;
}
const action = paperAction;
const group = paperPill;

export function createInstantPaper({
  paper,
  edit,
  remove,
  move,
  footer,
  removeFooter,
  insert,
  chooseFirst,
}) {
  const entries = new Map();
  const sheetEntries = new WeakMap();
  let moving, resume, press, drag, dropMark;
  let layoutRequest,
    dragRequest,
    swallowClick = false;

  function setMoving(entry) {
    if (moving) {
      moving.tools.hidden = true;
      moving.photoActions.hidden = false;
      moving.sheet.classList.remove("instant-moving");
      moving.hit.setAttribute("aria-pressed", "false");
    }
    moving = entry;
    scheduleLayout();
    if (!entry) return;
    entry.tools.hidden = false;
    entry.photoActions.hidden = true;
    entry.sheet.classList.add("instant-moving");
    entry.hit.setAttribute("aria-pressed", "true");
  }
  function reorder(entry, delta) {
    if (!delta || entry.index + delta < 0 || entry.index + delta >= entries.size) return;
    resume = entry.frame;
    move(entry.frame, delta);
  }
  function clearGesture() {
    if (press) clearTimeout(press.timer);
    press = null;
    cancelAnimationFrame(dragRequest);
    dragRequest = 0;
    if (drag) {
      drag.entry.sheet.style.removeProperty("transform");
      drag.entry.sheet.classList.remove("instant-dragging");
      dropMark?.removeAttribute("data-drop-edge");
      dropMark = null;
      drag = null;
    }
  }
  function beginDrag(entry, y) {
    // Store document coordinates before translating the complete photo + caption sheet.
    const items = Array.from(entries.values(), (item) => {
      const rect = item.sheet.getBoundingClientRect();
      return { item, rect, middle: (rect.top + rect.bottom) / 2 + window.scrollY };
    });
    const origin = items[entry.index].rect;
    drag = {
      entry,
      items,
      start: y + window.scrollY,
      y,
      delta: 0,
      traveled: false,
      minOffset: items[0].rect.top - origin.top,
      maxOffset: items.at(-1).rect.bottom - origin.bottom,
    };
  }
  function paintDrag() {
    dragRequest = 0;
    if (!drag?.traveled) return;
    const { entry, y, items } = drag;
    const gutter = Math.min(72, window.innerHeight / 6);
    const edge = y < gutter ? y - gutter : Math.max(0, y - (window.innerHeight - gutter));
    const before = window.scrollY;
    if (edge) window.scrollBy(0, Math.sign(edge) * Math.min(20, Math.ceil(Math.abs(edge) / 4)));
    const documentY = y + window.scrollY;
    const offset = Math.max(drag.minOffset, Math.min(drag.maxOffset, documentY - drag.start));
    entry.sheet.style.transform = `translateY(${offset}px)`;
    const destination = items.reduce((position, { item, middle }) => {
      if (item.index < entry.index && documentY < middle) return Math.min(position, item.index);
      if (item.index > entry.index && documentY >= middle) return Math.max(position, item.index);
      return position;
    }, entry.index);
    drag.delta = destination - entry.index;
    const mark = drag.delta ? items[destination].item.sheet : null;
    if (dropMark !== mark) {
      dropMark?.removeAttribute("data-drop-edge");
      dropMark = mark;
      if (mark) mark.dataset.dropEdge = drag.delta > 0 ? "after" : "before";
    }
    if (window.scrollY !== before) dragRequest = requestAnimationFrame(paintDrag);
  }
  function start(target, x, y, id) {
    clearGesture();
    const entry = sheetEntries.get(target.closest(".proof-sheet"));
    if (!entry?.tools) return;
    if (target.closest("[data-paper-action=drag]")) {
      beginDrag(entry, y);
      press = { x, y, id };
      return;
    }
    if (!target.closest(".instant-photo-hit")) return;
    press = { x, y, id };
    press.timer = setTimeout(() => {
      if (!press || !entry.sheet.isConnected || paper.inert) return;
      setMoving(entry);
      swallowClick = true;
      beginDrag(entry, y);
    }, 470);
  }
  function track(x, y, id) {
    if (!press || press.id !== id) return;
    const traveled = Math.hypot(x - press.x, y - press.y);
    if (!drag) {
      if (traveled > 8) clearGesture();
      return;
    }
    drag.y = y;
    if (!drag.traveled && traveled > 5) {
      drag.traveled = true;
      drag.entry.sheet.classList.add("instant-dragging");
      swallowClick = true;
    }
    if (drag.traveled && !dragRequest) dragRequest = requestAnimationFrame(paintDrag);
  }
  function finish(id) {
    if (!press || press.id !== id) return;
    if (drag?.traveled) {
      cancelAnimationFrame(dragRequest);
      paintDrag();
    }
    const finished = drag;
    clearGesture();
    if (finished?.delta) reorder(finished.entry, finished.delta);
  }

  document.addEventListener(
    "pointerdown",
    (event) => {
      swallowClick = false;
      if (moving && !moving.tools.contains(event.target)) setMoving(null);
    },
    true,
  );
  document.addEventListener(
    "click",
    (event) => {
      if (swallowClick && event.detail) {
        event.preventDefault();
        event.stopImmediatePropagation();
        swallowClick = false;
      }
    },
    true,
  );
  document.addEventListener("focusin", (event) => {
    if (moving && event.target !== moving.hit && !moving.tools.contains(event.target)) {
      setMoving(null);
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !moving || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    clearGesture();
    const hit = moving.hit;
    setMoving(null);
    hit.focus({ preventScroll: true });
  });
  paper.addEventListener("contextmenu", (event) => {
    if (!paper.closest("dialog") && event.target.closest(".instant-sheet")) event.preventDefault();
  });
  paper.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch" && event.button === 0)
      start(event.target, event.clientX, event.clientY, event.pointerId);
  });
  window.addEventListener("pointermove", (event) => {
    if (event.pointerType !== "touch") track(event.clientX, event.clientY, event.pointerId);
  });
  window.addEventListener("pointerup", (event) => {
    if (event.pointerType !== "touch") finish(event.pointerId);
  });
  window.addEventListener("pointercancel", (event) => {
    if (event.pointerType !== "touch") clearGesture();
  });
  // Allow regular scrolling and pinch zoom until a stationary long press arms a drag.
  paper.addEventListener(
    "touchstart",
    (event) => {
      if (event.touches.length !== 1) return clearGesture();
      const touch = event.changedTouches[0];
      start(event.target, touch.clientX, touch.clientY, touch.identifier);
    },
    { passive: true },
  );
  paper.addEventListener(
    "touchmove",
    (event) => {
      if (event.touches.length !== 1) return clearGesture();
      const touch = event.touches[0];
      if (drag && event.cancelable) event.preventDefault();
      track(touch.clientX, touch.clientY, touch.identifier);
    },
    { passive: false },
  );
  paper.addEventListener("touchend", (event) => {
    const touch = event.changedTouches[0];
    finish(touch.identifier);
  });
  paper.addEventListener("touchcancel", clearGesture);
  window.addEventListener("blur", clearGesture);

  // Place editing controls over the roll or on the surrounding desk. The
  // raster sheets themselves always keep exactly their printed dimensions.
  function layout() {
    layoutRequest = 0;
    if (!entries.size || !paper.isConnected || paper.closest("dialog") || drag?.traveled) return;
    const area = paper.closest(".receipt-section").getBoundingClientRect();
    const roll = paper.getBoundingClientRect();
    const compact = paper.querySelector(".instant-sheet")?.getBoundingClientRect().width < 170;
    for (const { sheet } of entries.values()) sheet.classList.toggle("instant-compact", compact);
    const occupied = new Map();
    const band = (y) => Math.floor((y - roll.top) / 64);
    function reserve(rect) {
      for (let i = band(rect.top); i <= band(rect.bottom); i++) {
        if (!occupied.has(i)) occupied.set(i, []);
        occupied.get(i).push(rect);
      }
    }
    function obstacles(top, bottom) {
      const result = new Set();
      for (let i = band(top - 3); i <= band(bottom + 3); i++) {
        for (const box of occupied.get(i) ?? []) {
          if (top < box.bottom + 3 && bottom > box.top - 3) result.add(box);
        }
      }
      return result;
    }

    const controls = [];
    for (const entry of entries.values()) {
      const { sheet, photoRatio, footerInk, footerActions } = entry;
      const rect = sheet.getBoundingClientRect();
      const center = rect.left + rect.width / 2;
      const photoHeight = rect.height * photoRatio;
      const footerTop = rect.top + photoHeight;
      const footerHeight = rect.height - photoHeight;
      if (footerInk)
        reserve({
          left: rect.left + footerInk.left * rect.width,
          right: rect.left + footerInk.right * rect.width,
          top: footerTop + footerInk.top * footerHeight,
          bottom: footerTop + footerInk.bottom * footerHeight,
        });
      function add(node, x, y, side) {
        if (node) controls.push({ node, rect, x, y, side, size: node.getBoundingClientRect() });
      }
      add(entry.before, center, rect.top);
      add(
        entry.photoActions.hidden ? entry.tools : entry.photoActions,
        center,
        rect.top + photoHeight / 2,
      );
      if (footerActions) {
        const left = footerActions.dataset.side === "left";
        add(
          footerActions,
          left ? rect.left : rect.right,
          footerTop + footerHeight / 2,
          left ? -1 : 1,
        );
      }
      if (entry.after) {
        const next = sheet.nextElementSibling;
        add(
          entry.after,
          center,
          next ? (rect.bottom + next.getBoundingClientRect().top) / 2 : rect.bottom,
        );
      }
    }

    let lowest = roll.bottom;
    for (const { node, rect, x, y, side, size } of controls) {
      const w = size.width / 2,
        h = size.height / 2;
      const left = area.left + 4 + w,
        right = area.right - 4 - w;
      const clampX = (v) => Math.max(left, Math.min(right, v));
      const aimX = clampX(x + (side ?? 0) * w);
      const aimY = Math.max(roll.top + h, y);
      const candidates = new Set([
        aimX,
        ...(side === -1 ? [left] : side === 1 ? [right] : [left, right]),
      ]);
      for (const box of obstacles(aimY - h, aimY + h)) {
        if (side !== 1) candidates.add(clampX(box.left - w - 3));
        if (side !== -1) candidates.add(clampX(box.right + w + 3));
      }
      // Start at the anchor. Slide sideways or above/below nearby controls
      // and caption ink, choosing the smallest displacement on a crowded roll.
      let best,
        bestCost = Infinity;
      for (const cx of candidates) {
        if ((side === 1 && cx < aimX) || (side === -1 && cx > aimX)) continue;
        for (const direction of [-1, 1]) {
          let cy = aimY;
          while (cy - h >= roll.top - 0.01) {
            let freeY = cy;
            for (const box of obstacles(cy - h, cy + h)) {
              if (cx - w >= box.right + 3 || cx + w <= box.left - 3) continue;
              freeY =
                direction < 0
                  ? Math.min(freeY, box.top - h - 3)
                  : Math.max(freeY, box.bottom + h + 3);
            }
            if (Math.abs(freeY - cy) < 0.01) {
              const cost =
                Math.abs(cx - aimX) * 0.65 + Math.abs(cy - y) + Math.max(0, cy + h - roll.bottom);
              if (cost < bestCost) {
                bestCost = cost;
                best = { x: cx, y: cy };
              }
              break;
            }
            cy = freeY;
          }
        }
        if (!bestCost) break;
      }
      node.style.left = best.x - rect.left + "px";
      node.style.top = best.y - rect.top + "px";
      reserve({ left: best.x - w, right: best.x + w, top: best.y - h, bottom: best.y + h });
      lowest = Math.max(lowest, best.y + h);
    }
    paper.parentElement.style.setProperty(
      "--control-overhang",
      Math.ceil(lowest - roll.bottom) + "px",
    );
  }
  function scheduleLayout() {
    if (!layoutRequest) layoutRequest = requestAnimationFrame(layout);
  }
  new ResizeObserver(scheduleLayout).observe(paper);
  function mount(sheet, { frame, index, count, photoRows, footerRows, footerInk }) {
    sheet.classList.add("instant-sheet");
    const name = index + 1 + "번 사진";
    const entry = {
      frame,
      sheet,
      index,
      footerInk,
      photoRatio: photoRows / (photoRows + footerRows),
    };
    entries.set(frame, entry);
    sheetEntries.set(sheet, entry);
    const runMove = (delta) => reorder(entry, delta);
    if (index === 0) {
      entry.before = group(
        "instant-boundary",
        "첫 사진 앞에 추가",
        action("insert", "insert", "첫 사진 앞에 사진 추가", () => insert(null), "사진 추가"),
      );
      entry.before.dataset.edge = "before";
      sheet.append(entry.before);
    }
    if (count > 1) {
      const hit = document.createElement("button");
      hit.type = "button";
      hit.className = "instant-photo-hit";
      hit.setAttribute("aria-label", name + " 위치 이동");
      hit.title = "길게 눌러 사진 위치 이동";
      hit.setAttribute("aria-pressed", "false");
      hit.style.height = entry.photoRatio * 100 + "%";
      hit.onclick = (event) => {
        if (event.detail !== 0) return;
        setMoving(entry);
        entry.handle.focus({ preventScroll: true });
      };
      const handle = action("drag", "drag", name + " 끌어서 위치 이동", () => {}, "이동");
      const up = action("previous", "previous", name + " 한 칸 앞으로", () => runMove(-1));
      const down = action("next", "next", name + " 한 칸 뒤로", () => runMove(1));
      up.disabled = index === 0;
      down.disabled = index === count - 1;
      entry.hit = hit;
      entry.handle = handle;
      entry.tools = group("instant-move-tools", name + " 위치 이동", up, handle, down);
      entry.tools.style.top = entry.photoRatio * 50 + "%";
      entry.tools.hidden = true;
      sheet.append(hit, entry.tools);
      sheet.onkeydown = (event) => {
        const delta = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
        if (!delta || !(event.altKey || event.target === handle)) return;
        event.preventDefault();
        runMove(delta);
      };
    }
    entry.photoActions = group(
      "instant-photo-actions",
      name + " 편집 및 삭제",
      action("edit", "edit", name + " 편집", () => edit(frame)),
      action("delete", "delete", name + " 삭제", () => remove(frame)),
    );
    entry.photoActions.style.top = entry.photoRatio * 50 + "%";
    sheet.append(entry.photoActions);
    if (footerRows) {
      entry.footerActions = group(
        "instant-footer-actions",
        name + " 문구·여백 도구",
        action("insert", "insert", name + " 다음에 사진 추가", () => insert(frame)),
        action("edit-footer", "editFooter", name + " 문구·여백 편집", () => footer(frame)),
        action("delete-footer", "delete", name + " 문구·여백 삭제", () => removeFooter(frame)),
      );
      entry.footerActions.dataset.side =
        frame.footer?.caption?.trim() && frame.footer.align === "right" ? "left" : "right";
      entry.footerActions.style.top = (1 + entry.photoRatio) * 50 + "%";
      sheet.append(entry.footerActions);
    } else {
      entry.after = group(
        "instant-boundary",
        name + " 다음에 추가",
        action("insert", "insert", name + " 다음에 사진 추가", () => insert(frame), "사진 추가"),
        action(
          "footer",
          "footer",
          name + " 다음에 문구·여백 추가",
          () => footer(frame),
          "문구/여백 추가",
        ),
      );
      entry.after.dataset.edge = "after";
    }
    if (entry.after) sheet.append(entry.after);
    if (resume === frame) {
      if (entry.tools) setMoving(entry);
      resume = null;
    }
    scheduleLayout();
  }
  function mountEmpty(sheet) {
    sheet.classList.add("instant-sheet");
    const add = action("insert", "insert", "사진 추가", chooseFirst, "사진 추가");
    add.classList.add("instant-add-first");
    const actions = group("instant-photo-actions", "사진 추가", add);
    actions.style.top = "50%";
    sheet.append(actions);
  }
  return {
    mount,
    mountEmpty,
    reset() {
      clearGesture();
      setMoving(null);
      entries.clear();
      paper.parentElement.style.removeProperty("--control-overhang");
    },
    focus(frame, part = "photo") {
      const entry = entries.get(frame);
      const actions = entry?.[part + "Actions"] ?? entry?.[part] ?? entry?.photoActions;
      const selector =
        part === "footer" && entry?.footerActions ? '[data-paper-action="edit-footer"]' : "button";
      const node = moving && entry === moving ? entry.handle : actions?.querySelector(selector);
      if (!node || !paper.contains(node)) return;
      node.focus({ preventScroll: true });
      const rect = node.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight)
        node.scrollIntoView({ block: "nearest" });
    },
  };
}
