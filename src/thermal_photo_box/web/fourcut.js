import { renderFrame } from "./render.js";
import { paperAction as pillAction, paperPill as pillGroup } from "./instant-paper.js";
import {
  FOURCUT_CATEGORIES,
  FOURCUT_LAYOUTS,
  FOURCUT_THEMES,
  fourcutGeometry,
  loadFrameManifest,
  renderFourcutSheet,
  renderThemeThumbnail,
} from "./fourcut-frames.js";

function button(label, action) {
  const control = document.createElement("button");
  control.type = "button";
  control.textContent = label;
  control.onclick = action;
  return control;
}

export function createFourcut({
  panel,
  readPhoto,
  edit,
  editFooter,
  dispose,
  onChange,
  onImport,
  profile,
}) {
  const photos = Array(4).fill(null);
  const cached = new WeakMap();
  let layout = FOURCUT_LAYOUTS[0];
  let theme = FOURCUT_THEMES[0];
  let category = "all";
  let footer = null;
  let importing = false;
  let target = 0;
  let active = false;
  let lastResult = null;
  let swapAbort = null;
  let toastTimer = 0;

  panel.setAttribute("aria-labelledby", "frame-heading");
  panel.innerHTML = `
    <div class="fourcut-section">
      <div class="fourcut-head">
        <h2 id="frame-heading">레이아웃</h2>
      </div>
      <div class="fourcut-choices" role="group" aria-label="네컷 레이아웃"></div>
    </div>

    <div class="fourcut-section">
      <div class="fourcut-head">
        <h3>프레임 테마</h3>
        <div class="fourcut-cats" role="tablist" aria-label="프레임 분류"></div>
      </div>
      <div class="fourcut-themes" role="group" aria-label="프레임 선택"></div>
    </div>

    <input id="fourcut-files" type="file" accept="image/*" multiple hidden>
    <p class="fourcut-message" id="fourcut-import-message" role="status"></p>`;

  const node = (selector) => panel.querySelector(selector);
  const choices = node(".fourcut-choices");
  const catsEl = node(".fourcut-cats");
  const themesEl = node(".fourcut-themes");
  const message = node("#fourcut-import-message");
  const picker = node("#fourcut-files");

  function showToast(text, { sticky = false } = {}) {
    clearTimeout(toastTimer);
    toastTimer = 0;
    message.textContent = text || "";
    if (text && !sticky) {
      toastTimer = setTimeout(() => {
        message.textContent = "";
      }, 4200);
    }
  }

  function hasFooterContent() {
    return Boolean(footer && (footer.caption?.trim() || footer.spaceMm > 0));
  }

  function swapSlots(a, b) {
    if (a === b || a < 0 || b < 0 || a >= 4 || b >= 4) return;
    const tmp = photos[a];
    photos[a] = photos[b];
    photos[b] = tmp;
    showToast("");
    syncControls();
    onChange();
  }

  function choose(index) {
    if (importing || !active) return;
    target = index;
    const emptyCount = photos.filter((p) => !p).length;
    // If only 1 empty slot remains (or replacing a specific slot), disable multiple so mobile pickers cap at 1.
    picker.multiple = !photos[index] && emptyCount > 1;
    picker.value = "";
    picker.click();
  }

  function removeSlot(index) {
    const frame = photos[index];
    if (!frame || importing) return;
    dispose(frame);
    photos[index] = null;
    showToast("");
    syncControls();
    onChange();
  }

  function openSlot(index, draft) {
    if (importing || !active) return;
    const frame = photos[index];
    if (!frame) return choose(index);
    const geo = fourcutGeometry(layout, theme, profile().width, 0);
    edit(
      frame,
      geo.settings,
      index + 1 + "번 칸 편집",
      (edits) => {
        frame.edits = edits;
        cached.delete(frame);
        onChange();
      },
      draft,
    );
  }

  function openFourcutFooter(draft) {
    if (importing || !active) return;
    editFooter(footer, draft);
  }

  function removeFourcutFooter() {
    if (importing || !footer) return;
    footer = null;
    onChange();
  }

  function renderThemeCards() {
    themesEl.replaceChildren();
    const list =
      category === "all"
        ? FOURCUT_THEMES
        : FOURCUT_THEMES.filter((item) => item.category === category);
    for (const item of list) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "fourcut-theme-card";
      card.dataset.theme = item.id;
      card.setAttribute("aria-pressed", String(item.id === theme.id));
      const thumb = document.createElement("canvas");
      thumb.className = "fourcut-theme-thumb";
      thumb.setAttribute("aria-hidden", "true");
      renderThemeThumbnail(item, thumb);
      const label = document.createElement("span");
      label.className = "fourcut-theme-name";
      label.textContent = item.name;
      card.append(thumb, label);
      card.onclick = () => {
        if (importing || item === theme) return;
        theme = item;
        syncControls();
        onChange();
      };
      themesEl.append(card);
    }
  }

  function syncControls() {
    choices.querySelectorAll("button").forEach((choice) => {
      choice.disabled = importing;
      choice.setAttribute("aria-pressed", String(choice.dataset.layout === layout.id));
    });
    catsEl.querySelectorAll("button").forEach((tab) => {
      tab.setAttribute("aria-selected", String(tab.dataset.cat === category));
    });
    themesEl.querySelectorAll("button").forEach((card) => {
      card.disabled = importing;
      card.setAttribute("aria-pressed", String(card.dataset.theme === theme.id));
    });
  }

  for (const candidate of FOURCUT_LAYOUTS) {
    const choice = button(candidate.name, () => {
      if (importing || candidate === layout) return;
      layout = candidate;
      showToast("");
      syncControls();
      onChange();
    });
    choice.dataset.layout = candidate.id;
    const icon = document.createElement("span");
    icon.className = "fourcut-layout-icon " + candidate.id;
    icon.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 4; i++) icon.append(document.createElement("i"));
    choice.prepend(icon);
    choices.append(choice);
  }

  function renderCategoryTabs() {
    catsEl.replaceChildren();
    for (const cat of FOURCUT_CATEGORIES) {
      const count =
        cat.id === "all"
          ? FOURCUT_THEMES.length
          : FOURCUT_THEMES.filter((item) => item.category === cat.id).length;
      const tab = document.createElement("button");
      tab.type = "button";
      tab.role = "tab";
      tab.dataset.cat = cat.id;
      tab.setAttribute("aria-selected", String(cat.id === category));
      const label = document.createElement("span");
      label.textContent = cat.label;
      const badge = document.createElement("span");
      badge.className = "fourcut-cat-count";
      badge.textContent = String(count);
      tab.append(label, badge);
      tab.onclick = () => {
        if (category === cat.id) return;
        category = cat.id;
        renderThemeCards();
        syncControls();
      };
      catsEl.append(tab);
    }
  }
  renderCategoryTabs();
  renderThemeCards();

  loadFrameManifest().then(() => {
    renderCategoryTabs();
    renderThemeCards();
    syncControls();
  });

  function clearAll() {
    if (importing || !photos.some(Boolean)) return;
    for (let i = 0; i < 4; i++) {
      if (photos[i]) {
        dispose(photos[i]);
        photos[i] = null;
      }
    }
    showToast("");
    syncControls();
    onChange();
  }

  picker.onchange = async () => {
    const files = Array.from(picker.files);
    picker.value = "";
    if (!files.length || importing || !active) return;
    const destinations = photos[target]
      ? [target]
      : photos.map((_, i) => (target + i) % photos.length).filter((index) => !photos[index]);
    importing = true;
    syncControls();
    onChange();
    showToast("사진을 여는 중…", { sticky: true });
    let added = 0;
    let failed = 0;
    for (const file of files) {
      if (added === destinations.length) break;
      try {
        const frame = await readPhoto(file);
        const index = destinations[added++];
        if (photos[index]) dispose(photos[index]);
        photos[index] = frame;
        await onImport();
      } catch {
        failed++;
      }
    }
    importing = false;
    const unused = files.length - added - failed;
    const notices = [];
    if (failed) notices.push(failed + "장의 사진을 열 수 없습니다.");
    if (unused) notices.push("최대 4장까지만 들어가 " + unused + "장은 제외했습니다.");
    showToast(notices.join(" "));
    syncControls();
    onChange();
  };

  function getSlotBits(frame, settings) {
    const key = `${layout.id}|${settings.width}|${settings.slotRatio.toFixed(4)}`;
    let slot = cached.get(frame);
    if (!slot || slot.key !== key || slot.edits !== frame.edits) {
      const rendered = renderFrame(frame.photo, frame.edits, settings);
      slot = { key, edits: frame.edits, bits: rendered.bits };
      cached.set(frame, slot);
    }
    return slot.bits;
  }

  async function proof() {
    const device = profile();
    const result = await renderFourcutSheet({
      layout,
      theme,
      profile: device,
      photos,
      renderSlot: getSlotBits,
      footer,
    });
    lastResult = result;
    return { bits: result.bits, rows: result.rows };
  }

  function bodyProof() {
    if (!lastResult) return null;
    const rowBytes = profile().width / 8;
    const rows = Math.min(lastResult.rows, lastResult.bodyRows);
    return { bits: lastResult.bits.subarray(0, rows * rowBytes), rows };
  }

  // Long-press drag-to-swap gesture unified with instant-paper.js.
  function attachLongPressSwap(group, slotEls) {
    swapAbort?.abort();
    swapAbort = new AbortController();
    const { signal } = swapAbort;
    let press = null;
    let dragging = null;
    let hoverIndex = -1;

    function clearDrag() {
      if (press) clearTimeout(press.timer);
      press = null;
      if (dragging) {
        dragging.el.classList.remove("instant-moving", "is-dragging");
        dragging = null;
      }
      if (hoverIndex >= 0) {
        slotEls[hoverIndex]?.classList.remove("is-drop-target");
        hoverIndex = -1;
      }
    }

    function hitTest(clientX, clientY) {
      for (let i = 0; i < slotEls.length; i++) {
        const r = slotEls[i].getBoundingClientRect();
        if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
          return i;
        }
      }
      return -1;
    }

    function startPress(index, x, y, id) {
      clearDrag();
      if (!photos[index] || importing) return;
      press = {
        index,
        x,
        y,
        id,
        timer: setTimeout(() => {
          if (!press || !slotEls[index]?.isConnected) return;
          dragging = { index, el: slotEls[index] };
          dragging.el.classList.add("instant-moving", "is-dragging");
        }, 420),
      };
    }

    function movePress(x, y, id) {
      if (!press || press.id !== id) return;
      if (!dragging) {
        if (Math.hypot(x - press.x, y - press.y) > 8) clearDrag();
        return;
      }
      const next = hitTest(x, y);
      if (next !== hoverIndex) {
        if (hoverIndex >= 0) slotEls[hoverIndex]?.classList.remove("is-drop-target");
        hoverIndex = next !== dragging.index ? next : -1;
        if (hoverIndex >= 0) slotEls[hoverIndex]?.classList.add("is-drop-target");
      }
    }

    function endPress(id) {
      if (!press || press.id !== id) return;
      const from = dragging?.index ?? -1;
      const to = hoverIndex;
      clearDrag();
      if (from >= 0 && to >= 0 && from !== to) swapSlots(from, to);
    }

    slotEls.forEach((cellEl, index) => {
      const hit = cellEl.querySelector(".fourcut-slot-hit");
      if (!hit) return;
      hit.addEventListener("pointerdown", (e) => {
        if (e.pointerType !== "touch" && e.button === 0) {
          startPress(index, e.clientX, e.clientY, e.pointerId);
        }
      });
      hit.addEventListener(
        "touchstart",
        (e) => {
          if (e.touches.length !== 1) return clearDrag();
          const t = e.changedTouches[0];
          startPress(index, t.clientX, t.clientY, t.identifier);
        },
        { passive: true },
      );
    });

    const onPointerMove = (e) => {
      if (e.pointerType !== "touch") movePress(e.clientX, e.clientY, e.pointerId);
    };
    const onPointerUp = (e) => {
      if (e.pointerType !== "touch") endPress(e.pointerId);
    };
    const onTouchMove = (e) => {
      if (!press) return;
      if (e.touches.length !== 1) return clearDrag();
      const t = e.touches[0];
      if (dragging && e.cancelable) e.preventDefault();
      movePress(t.clientX, t.clientY, t.identifier);
    };
    const onTouchEnd = (e) => {
      if (!press) return;
      endPress(e.changedTouches[0].identifier);
    };

    group.addEventListener(
      "contextmenu",
      (e) => {
        if (e.target.closest(".fourcut-slot-hit")) e.preventDefault();
      },
      { signal },
    );
    window.addEventListener("pointermove", onPointerMove, { signal });
    window.addEventListener("pointerup", onPointerUp, { signal });
    window.addEventListener("pointercancel", clearDrag, { signal });
    group.addEventListener("touchmove", onTouchMove, { passive: false, signal });
    group.addEventListener("touchend", onTouchEnd, { signal });
    group.addEventListener("touchcancel", clearDrag, { signal });
  }

  function mountSlots(wrapper) {
    wrapper.classList.add("fourcut-sheet", "instant-sheet");
    const group = document.createElement("div");
    group.className = "fourcut-overlay";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", layout.name + " 사진 칸");
    const width = profile().width;
    const geo = lastResult?.geo || fourcutGeometry(layout, theme, width, 0);
    const { cells, slotWidth, slotHeight, rows } = geo;
    const slotEls = [];

    cells.forEach(({ x, y }, index) => {
      const filled = Boolean(photos[index]);
      const cellEl = document.createElement("div");
      cellEl.className = "fourcut-slot-wrap " + (filled ? "filled" : "empty");
      cellEl.dataset.slot = String(index);
      cellEl.style.left = (100 * x) / width + "%";
      cellEl.style.top = (100 * y) / rows + "%";
      cellEl.style.width = (100 * slotWidth) / width + "%";
      cellEl.style.height = (100 * slotHeight) / rows + "%";

      if (filled) {
        const hit = document.createElement("div");
        hit.className = "fourcut-slot-hit";
        hit.title = "길게 눌러 다른 칸과 자리 바꾸기";
        cellEl.append(hit);

        const actions = pillGroup(
          "fourcut-slot-actions",
          `${index + 1}번 칸 편집 및 삭제`,
          pillAction("edit", "edit", `${index + 1}번 칸 편집`, () => openSlot(index)),
          pillAction("delete", "delete", `${index + 1}번 칸 삭제`, () => removeSlot(index)),
        );
        cellEl.append(actions);
      } else {
        const addBtn = pillAction(
          "insert",
          "insert",
          `${index + 1}번 칸 사진 추가`,
          () => choose(index),
          layout.columns === 1 ? "사진 추가" : "",
        );
        const actions = pillGroup("fourcut-slot-actions", `${index + 1}번 칸 사진 추가`, addBtn);
        cellEl.append(actions);
      }

      slotEls.push(cellEl);
      group.append(cellEl);
    });

    // Bottom footer caption entry point on the receipt itself, unified with instant mode.
    const hasFooter = hasFooterContent();
    const footerPill = hasFooter
      ? pillGroup(
          "fourcut-footer-pill instant-footer-actions",
          "하단 문구 편집 및 삭제",
          pillAction("edit-footer", "editFooter", "하단 문구 편집", () => openFourcutFooter()),
          pillAction("delete-footer", "delete", "하단 문구 삭제", () => removeFourcutFooter()),
        )
      : pillGroup(
          "fourcut-footer-pill fourcut-footer-empty instant-boundary",
          "하단 문구 추가",
          pillAction("footer", "footer", "하단 문구 추가", () => openFourcutFooter(), "문구 추가"),
        );

    if (hasFooter) {
      const side = footer?.caption?.trim() && footer.align === "right" ? "left" : "right";
      footerPill.dataset.side = side;
      footerPill.style.top = ((geo.captionZoneY + geo.captionZoneH / 2) / rows) * 100 + "%";
    } else {
      footerPill.style.top = "100%";
    }
    group.append(footerPill);

    attachLongPressSwap(group, slotEls);
    wrapper.append(group);

    const syncOverlayLayout = () => {
      if (!wrapper.isConnected) return;
      const rect = wrapper.getBoundingClientRect();
      if (!rect.width) return;
      wrapper.classList.toggle("instant-compact", rect.width / layout.columns < 150);
      if (hasFooter && footerPill.isConnected) {
        const area = wrapper.closest(".receipt-section")?.getBoundingClientRect();
        const pillW = footerPill.getBoundingClientRect().width;
        if (area && pillW) {
          const side = footerPill.dataset.side === "left" ? -1 : 1;
          const half = pillW / 2;
          const minX = area.left + 4 + half;
          const maxX = area.right - 4 - half;
          const aimX = (side < 0 ? rect.left : rect.right) + side * half;
          const clampedX = Math.max(minX, Math.min(maxX, aimX));
          footerPill.style.left = clampedX - rect.left + "px";
        }
      }
    };
    requestAnimationFrame(syncOverlayLayout);
    const ro = new ResizeObserver(syncOverlayLayout);
    ro.observe(wrapper);
    swapAbort.signal.addEventListener("abort", () => ro.disconnect(), { once: true });
  }

  syncControls();
  return {
    get ready() {
      return !importing && photos.every(Boolean);
    },
    get hasPhotos() {
      return !importing && photos.some(Boolean);
    },
    clearAll,
    get status() {
      if (importing) return "사진을 여는 중…";
      const empty = photos.filter((photo) => !photo).length;
      return empty
        ? "빈 칸 " + empty + "개에 사진을 넣어 주세요."
        : "사진을 길게 눌러 순서를 바꿀 수 있습니다.";
    },
    get layoutSelected() {
      return true;
    },
    proof,
    bodyProof,
    mountSlots,
    setFooter(nextFooter) {
      footer = nextFooter && (nextFooter.caption?.trim() || nextFooter.spaceMm > 0) ? nextFooter : null;
      onChange();
    },
    getFooter() {
      return footer;
    },
    snapshot() {
      return {
        layout: layout.id,
        theme: theme.id,
        footer,
        photos: photos.slice(),
      };
    },
    restore(draft) {
      layout = FOURCUT_LAYOUTS.find((item) => item.id === draft.layout) ?? FOURCUT_LAYOUTS[0];
      theme = FOURCUT_THEMES.find((item) => item.id === draft.theme) ?? FOURCUT_THEMES[0];
      if (draft.footer) {
        footer = draft.footer;
      } else if (draft.title?.trim()) {
        // Migrate legacy plain title to unified footer format.
        footer = { caption: draft.title.trim(), font: "galmuri", sizeMm: 3.5, spaceMm: 0, position: 50 };
      } else {
        footer = null;
      }
      photos.splice(0, photos.length, ...draft.photos);
      syncControls();
    },
    openSlot,
    openFooter: openFourcutFooter,
    setActive(value) {
      active = value;
      panel.hidden = !active;
    },
  };
}
