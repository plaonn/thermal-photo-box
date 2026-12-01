import {
  captionFamily,
  editableCaption,
  ensureCaptionFont,
  fontCatalog,
  fontWeights,
  normalizeCaption,
  preloadCaptionFonts,
  renderCaption,
  resolveWeight,
} from "./caption-layout.js";

const minimumCaptionMm = 8;
const defaultProfile = { width: 576, dpi: 203 };
const fontFamily = '"Apple SD Gothic Neo", "Malgun Gothic", system-ui, sans-serif';

function dimensions(footer, profile) {
  const caption = (footer?.caption || "").trim();
  const marginMm = Math.max(0, footer?.marginMm || 0, caption ? minimumCaptionMm : 0);
  const dotsPerMm = profile.dpi / 25.4;
  return { rows: Math.round(marginMm * dotsPerMm), caption, dotsPerMm };
}

function textMetrics(context, text, width, dotsPerMm) {
  const maxWidth = width - 2 * Math.round(2 * dotsPerMm);
  const preferred = Math.round(3.5 * dotsPerMm);
  context.font = `600 ${preferred}px ${fontFamily}`;
  const measured = context.measureText(text).width;
  const size = Math.min(preferred, Math.floor((maxWidth * preferred) / (measured || 1)));
  return { size, maxWidth };
}

const captionMeasure = document.createElement("canvas").getContext("2d");
export function canPrintCaption(caption, profile) {
  const dotsPerMm = profile.dpi / 25.4;
  const { size } = textMetrics(captionMeasure, caption, profile.width, dotsPerMm);
  return size >= Math.round(2.2 * dotsPerMm);
}

function footerCanvas(footer, profile) {
  const { rows, caption, dotsPerMm } = dimensions(footer, profile);
  const canvas = document.createElement("canvas");
  canvas.width = profile.width;
  canvas.height = rows;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, rows);
  if (caption) {
    const { size, maxWidth } = textMetrics(context, caption, canvas.width, dotsPerMm);
    context.font = `600 ${Math.max(1, size)}px ${fontFamily}`;
    context.fillStyle = "black";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(caption, canvas.width / 2, rows / 2, maxWidth);
  }
  return canvas;
}

export function withFooter(photoProof, footer, profile) {
  const { rows: footerRows, caption } = dimensions(footer, profile);
  const rows = photoProof.rows + footerRows;
  if (!footerRows) return { bits: photoProof.bits, rows, footerRows, trailingEmptyRows: 0 };
  const bits = new Uint8Array((profile.width / 8) * rows);
  bits.set(photoProof.bits);
  let trailingEmptyRows = footerRows;
  if (caption) {
    const canvas = footerCanvas(footer, profile);
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, footerRows).data;
    const start = photoProof.bits.length;
    for (let p = 0; p < pixels.length / 4; p++) {
      const i = p * 4;
      if (0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2] < 128) {
        bits[start + (p >> 3)] |= 128 >> (p % 8);
        trailingEmptyRows = footerRows - 1 - Math.floor(p / profile.width);
      }
    }
  }
  return { bits, rows, footerRows, trailingEmptyRows };
}

// Paint the same packed rows that will be appended to the print job. Chunking
// keeps long captions independent of the device's maximum canvas height, and
// reusing fitProof averages adjacent dots for a smooth screen preview.
function paintCaption(block, width, container, fitProof) {
  const pieces = document.createDocumentFragment();
  const visibleWidth = container.getBoundingClientRect().width || width;
  const stride = width / 8;
  for (let y = 0; y < block.rows; y += 2048) {
    const rows = Math.min(2048, block.rows - y);
    const canvas = document.createElement("canvas");
    canvas.style.aspectRatio = width + " / " + rows;
    if (fitProof) {
      const strip = { rows, bits: block.bits.subarray(y * stride, (y + rows) * stride) };
      fitProof(canvas, strip, visibleWidth);
    } else {
      canvas.width = width;
      canvas.height = rows;
      const ctx = canvas.getContext("2d");
      const image = ctx.createImageData(width, rows);
      const start = y * stride;
      for (let i = 0; i < width * rows; i++) {
        const light = block.bits[start + (i >> 3)] & (128 >> (i % 8)) ? 0 : 255;
        const p = i * 4;
        image.data[p] = image.data[p + 1] = image.data[p + 2] = light;
        image.data[p + 3] = 255;
      }
      ctx.putImageData(image, 0, 0);
    }
    pieces.append(canvas);
  }
  container.replaceChildren(pieces);
}

const alignIcons = {
  left: `<svg viewBox="0 0 20 16" aria-hidden="true"><path d="M2 3h16M2 8h11M2 13h14"/></svg>`,
  center: `<svg viewBox="0 0 20 16" aria-hidden="true"><path d="M2 3h16M4.5 8h11M3 13h14"/></svg>`,
  right: `<svg viewBox="0 0 20 16" aria-hidden="true"><path d="M2 3h16M7 8h11M4 13h14"/></svg>`,
};

const weightIcons = {
  300: `<svg viewBox="0 0 20 16" aria-hidden="true"><line x1="3" y1="8" x2="17" y2="8" stroke-width="1.2"/></svg>`,
  400: `<svg viewBox="0 0 20 16" aria-hidden="true"><line x1="3" y1="8" x2="17" y2="8" stroke-width="2.1"/></svg>`,
  700: `<svg viewBox="0 0 20 16" aria-hidden="true"><line x1="3" y1="8" x2="17" y2="8" stroke-width="3.2"/></svg>`,
  800: `<svg viewBox="0 0 20 16" aria-hidden="true"><line x1="3" y1="8" x2="17" y2="8" stroke-width="4.5"/></svg>`,
};

export function createFooterEditor(onChange, paintPhoto, fitProof) {
  const dialog = document.createElement("dialog");
  dialog.id = "instant-footer-editor";
  dialog.setAttribute("aria-labelledby", "footer-editor-title");
  dialog.innerHTML = `
    <form class="footer-workbench">
      <div class="edit-bar footer-bar">
        <button type="button" id="footer-cancel">취소</button>
        <h2 id="footer-editor-title"></h2>
        <button type="submit" id="footer-apply" class="primary">완료</button>
      </div>
      <div class="footer-stage" aria-label="사진 사이의 문구·여백 미리보기">
        <div class="caption-stock"><div class="caption-roll">
          <div class="caption-context before" hidden aria-label="이전 사진들"></div>
          <div class="caption-edge current"><canvas class="caption-photo" aria-label="현재 사진"></canvas></div>
          <div class="caption-block">
            <span class="caption-ink"></span>
            <textarea
              rows="1"
              id="footer-caption"
              class="caption-inline-input"
              placeholder="여기에 문구 입력"
              aria-label="문구"
              spellcheck="false"
            ></textarea>
            <span class="margin-guide top" aria-hidden="true"></span>
            <span class="margin-guide bottom" aria-hidden="true"></span>
            <span class="caption-drag-cue" aria-hidden="true" hidden>↕ 끌어 이동</span>
          </div>
          <div class="caption-paper-gap" aria-hidden="true"></div>
          <div class="caption-context after" hidden aria-label="다음 사진들"></div>
        </div></div>
      </div>
      <div class="footer-controls">
        <section data-footer-panel="space" aria-label="여백">
          <label class="footer-range footer-space-range" for="footer-space"><span>여백 높이</span>
            <input id="footer-space" type="range" min="0" max="80" step="0.5"><output for="footer-space"></output>
          </label>
          <div class="footer-pos-row">
            <span class="footer-pos-label">글 위치</span>
            <div class="footer-pos-stops" role="group" aria-label="글 위치 빠른 맞춤">
              <button type="button" data-pos="0">위</button>
              <button type="button" data-pos="50">가운데</button>
              <button type="button" data-pos="100">아래</button>
            </div>
            <output id="footer-pos-value" aria-live="polite"></output>
          </div>
        </section>
        <section data-footer-panel="text" aria-label="문구 서식" hidden>
          <div class="footer-font-row">
            <span class="footer-font-label" id="footer-font-label">글꼴</span>
            <button
              type="button"
              id="footer-font-trigger"
              class="footer-font-trigger"
              aria-haspopup="listbox"
              aria-expanded="false"
              aria-controls="footer-font-menu"
              aria-labelledby="footer-font-label footer-font-trigger"
            >
              <span class="footer-font-current"></span>
              <span class="footer-font-trigger-badge" aria-hidden="true"></span>
              <span class="footer-font-caret" aria-hidden="true">▾</span>
            </button>
          </div>
          <div class="footer-type-row">
            <fieldset><legend>정렬</legend><div class="footer-segment footer-icons">
              <label title="왼쪽 정렬"><input type="radio" name="footer-align" value="left" aria-label="왼쪽 정렬"><span>${alignIcons.left}</span></label>
              <label title="가운데 정렬"><input type="radio" name="footer-align" value="center" aria-label="가운데 정렬"><span>${alignIcons.center}</span></label>
              <label title="오른쪽 정렬"><input type="radio" name="footer-align" value="right" aria-label="오른쪽 정렬"><span>${alignIcons.right}</span></label>
            </div></fieldset>
            <fieldset><legend>굵기</legend><div class="footer-segment footer-icons footer-weights">
              <label title="가늘게"><input type="radio" name="footer-weight" value="300" aria-label="가늘게"><span>${weightIcons[300]}</span></label>
              <label title="보통"><input type="radio" name="footer-weight" value="400" aria-label="보통"><span>${weightIcons[400]}</span></label>
              <label title="굵게"><input type="radio" name="footer-weight" value="700" aria-label="굵게"><span>${weightIcons[700]}</span></label>
              <label title="아주 굵게"><input type="radio" name="footer-weight" value="800" aria-label="아주 굵게"><span>${weightIcons[800]}</span></label>
            </div></fieldset>
          </div>
          <label class="footer-range" for="footer-size"><span>글자 크기</span>
            <input id="footer-size" type="range" min="2.5" max="60" step="0.5"><output for="footer-size"></output>
          </label>
        </section>
      </div>
      <div class="footer-tools" role="group" aria-label="문구·여백 편집 도구">
        <button type="button" data-footer-tool="text">문구</button>
        <button type="button" data-footer-tool="space">여백</button>
        <button type="button" id="footer-clear">초기화</button>
      </div>
      <p role="status" id="footer-error" hidden></p>
      <div
        id="footer-font-menu"
        class="footer-font-menu"
        role="listbox"
        aria-labelledby="footer-font-label"
        hidden
      ><div class="footer-font-group" role="presentation">비트맵 글꼴</div>${fontCatalog
        .filter((f) => f.bitmap)
        .map(
          (f) =>
            `<button type="button" role="option" data-font="${f.id}" style="font-family: ${f.family.replace(/"/g, "'")}"><span class="font-opt-name">${f.label}</span><span class="font-opt-badge">${f.gridPx}px</span><span class="font-opt-sample" aria-hidden="true">가Aa1</span></button>`,
        )
        .join("")}<div class="footer-font-group is-vector" role="presentation">벡터 글꼴</div>${fontCatalog
        .filter((f) => !f.bitmap)
        .map(
          (f) =>
            `<button type="button" role="option" data-font="${f.id}" style="font-family: ${f.family.replace(/"/g, "'")}"><span class="font-opt-name">${f.label}</span><span class="font-opt-badge is-vector">벡터</span><span class="font-opt-sample" aria-hidden="true">가Aa1</span></button>`,
        )
        .join("")}</div>
    </form>`;
  document.body.append(dialog);
  const get = (selector) => dialog.querySelector(selector);
  const stage = get(".footer-stage");
  const roll = get(".caption-roll");
  const photoCanvas = get(".caption-photo");
  const beforeContext = get(".caption-context.before");
  const afterContext = get(".caption-context.after");
  const paperGap = get(".caption-paper-gap");
  const blockEl = get(".caption-block");
  const dragCue = get(".caption-drag-cue");
  const textarea = get("#footer-caption");
  const apply = get("#footer-apply");
  const status = get("#footer-error");
  const space = get("#footer-space");
  const posValue = get("#footer-pos-value");
  const posButtons = [...dialog.querySelectorAll("[data-pos]")];
  const fontTrigger = get("#footer-font-trigger");
  const fontCurrent = get(".footer-font-current");
  const fontTriggerBadge = get(".footer-font-trigger-badge");
  const fontCaret = get(".footer-font-caret");
  const fontMenu = get("#footer-font-menu");
  const fontOptions = [...fontMenu.querySelectorAll("[data-font]")];
  const textPanel = get('[data-footer-panel="text"]');
  const size = get("#footer-size");
  const blank = normalizeCaption();
  let frame,
    profile,
    draft,
    selectedFont = blank.font,
    committedDraw,
    currentBlock,
    neighbors,
    lastPlacement,
    needsInitialScroll = false,
    dragState,
    version = 0,
    paintRequest = 0,
    scrollFocusRequest = 0,
    refineTimer = 0,
    lastStockWidth = 0;

  function notifyDraft() {
    document.dispatchEvent(new Event("receipt-draft-change"));
  }
  function mmText(mm) {
    return Number(mm.toFixed(1)) + " mm";
  }
  function syncWeightOptions(font, desiredWeight) {
    const allowed = fontWeights[font] ?? [400, 700];
    const resolved = resolveWeight(font, desiredWeight);
    for (const input of dialog.querySelectorAll('[name="footer-weight"]')) {
      const w = Number(input.value);
      input.disabled = !allowed.includes(w);
      input.checked = w === resolved;
    }
    return resolved;
  }
  function syncInlineMetrics(block, fields) {
    if (!profile || !block) return;
    // Use the printable 72 mm inner width (photoCanvas/blockEl), not roll.clientWidth (80 mm),
    // so inline textarea text matches the rendered 1-bit caption size 1:1.
    const width = photoCanvas.clientWidth || blockEl.clientWidth;
    if (!width) return;
    const scale = width / profile.width;
    const dotsPerMm = profile.dpi / 25.4;
    const insetPx = Math.round(2 * dotsPerMm) * scale;
    const sizePx = Math.max(1, Math.round(fields.sizeMm * dotsPerMm)) * scale;
    const linePx = block.lineRows * scale;
    // Even when caption is empty, split spare margin around the placeholder box
    // according to position so surrounding paper margin stays visible.
    const topRows = block.textRows
      ? block.topRows
      : Math.round((block.spareRows * (fields.position ?? 50)) / 100);
    const bottomRows = block.textRows ? block.bottomRows : block.spareRows - topRows;
    blockEl.style.setProperty("--cap-top", topRows * scale + "px");
    blockEl.style.setProperty("--cap-bottom", bottomRows * scale + "px");
    blockEl.style.setProperty("--cap-inset", insetPx + "px");
    blockEl.style.setProperty("--cap-font-size", sizePx + "px");
    blockEl.style.setProperty("--cap-line-height", linePx + "px");
    textarea.style.fontFamily = captionFamily(fields.font);
    textarea.style.fontWeight = String(fields.weight);
    textarea.style.textAlign = fields.align;
    if (dialog.dataset.tool === "text") {
      textarea.style.height = "auto";
      const minTextHeight = Math.max(block.textRows, block.lineRows) * scale;
      textarea.style.height = Math.max(textarea.scrollHeight, minTextHeight) + "px";
    }
  }
  function updateBlockVisibility(block) {
    const tool = dialog.dataset.tool;
    const hasRows = Boolean(block && block.rows > 0);
    const hasText = Boolean(block && block.textRows > 0);
    blockEl.hidden = tool !== "text" && !hasRows;
    blockEl.dataset.empty = String(!hasText);
    const draggable = tool === "space" && hasText && Boolean(block && block.spareRows > 0);
    blockEl.dataset.draggable = String(draggable);
    dragCue.hidden = !draggable;
    if (draggable && block.rows) {
      dragCue.style.top = (block.topRows / block.rows) * 100 + "%";
    }
  }
  function syncFontTrigger(fontId) {
    const item = fontCatalog.find((f) => f.id === fontId) ?? fontCatalog[0];
    selectedFont = item.id;
    fontCurrent.textContent = item.label;
    fontTrigger.dataset.font = item.id;
    fontTrigger.style.fontFamily = item.family;
    fontTriggerBadge.textContent = item.bitmap ? `${item.gridPx}px` : "벡터";
    fontTriggerBadge.classList.toggle("is-vector", !item.bitmap);
    for (const opt of fontOptions) {
      opt.setAttribute("aria-selected", String(opt.dataset.font === item.id));
    }
  }
  function closeFontMenu() {
    if (fontMenu.hidden) return;
    fontMenu.hidden = true;
    fontTrigger.setAttribute("aria-expanded", "false");
    fontCaret.textContent = "▾";
  }
  function positionFontMenu() {
    if (fontMenu.hidden || !dialog.open) return;
    const dialogRect = dialog.getBoundingClientRect();
    const triggerRect = fontTrigger.getBoundingClientRect();
    const spaceAbove = triggerRect.top - dialogRect.top;
    const spaceBelow = dialogRect.bottom - triggerRect.bottom;
    const openBelow = spaceBelow >= spaceAbove;
    if (openBelow) {
      fontMenu.style.top = Math.round(triggerRect.bottom - dialogRect.top + 6) + "px";
      fontMenu.style.bottom = "auto";
      fontMenu.style.maxHeight = Math.max(120, Math.floor(spaceBelow - 18)) + "px";
    } else {
      fontMenu.style.top = "auto";
      fontMenu.style.bottom = Math.max(8, Math.round(dialogRect.bottom - triggerRect.top + 6)) + "px";
      fontMenu.style.maxHeight = Math.max(120, Math.floor(spaceAbove - 18)) + "px";
    }
    fontCaret.textContent = openBelow ? "▴" : "▾";
  }
  function openFontMenu() {
    preloadCaptionFonts();
    if (document.activeElement === textarea) textarea.blur();
    fontMenu.hidden = false;
    fontTrigger.setAttribute("aria-expanded", "true");
    positionFontMenu();
    const active = fontMenu.querySelector('[aria-selected="true"]');
    active?.scrollIntoView({ block: "nearest" });
  }
  function chooseTool(tool) {
    closeFontMenu();
    if (tool !== "text") delete dialog.dataset.editing;
    dialog.dataset.tool = tool;
    for (const button of dialog.querySelectorAll("[data-footer-tool]"))
      button.setAttribute("aria-pressed", String(button.dataset.footerTool === tool));
    for (const panel of dialog.querySelectorAll("[data-footer-panel]"))
      panel.hidden = panel.dataset.footerPanel !== tool;
    updateBlockVisibility(currentBlock);
    if (tool === "text" && currentBlock && draft) syncInlineMetrics(currentBlock, draft);
    if (dialog.open) notifyDraft();
  }
  function readFields() {
    const font = selectedFont;
    const checkedWeight = get('[name="footer-weight"]:checked')?.value ?? draft?.weight ?? 400;
    const weight = syncWeightOptions(font, checkedWeight);
    return {
      ...draft,
      caption: textarea.value,
      sizeMm: size.valueAsNumber,
      weight,
      align: get('[name="footer-align"]:checked').value,
      render: "freetype",
      font,
    };
  }
  function writeFields(value) {
    draft = { ...value };
    textarea.value = value.caption;
    size.value = value.sizeMm;
    space.disabled = true;
    for (const button of posButtons) button.disabled = true;
    syncFontTrigger(value.font);
    syncWeightOptions(selectedFont, value.weight);
    get('[name="footer-align"][value="' + value.align + '"]').checked = true;
  }
  function showValue(input, label) {
    get('output[for="' + input.id + '"]').value = label;
    input.setAttribute("aria-valuetext", label);
  }
  function showSpacing(block, receipt) {
    const mmPerDot = 25.4 / profile.dpi;
    const spareMm = block.spareRows * mmPerDot;
    const totalMm = block.rows * mmPerDot;
    space.max = Math.ceil(Math.max(80, receipt.spaceMm + 20) / 10) * 10;
    space.value = receipt.spaceMm;
    space.disabled = false;
    const heightLabel = block.textRows
      ? `${mmText(spareMm)} (전체 ${mmText(totalMm)})`
      : mmText(totalMm);
    showValue(space, heightLabel);

    const locked = !block.textRows || !block.spareRows;
    const at = Math.round(receipt.position);
    for (const button of posButtons) {
      button.disabled = locked;
      button.setAttribute("aria-pressed", String(!locked && Number(button.dataset.pos) === at));
    }
    const label = { 0: "위", 50: "가운데", 100: "아래" }[at] ?? at + "%";
    posValue.value = !block.textRows ? "문구 없음" : locked ? "여백 없음" : label;
  }
  function revealPlacement(block, caption) {
    const changed =
      !lastPlacement ||
      lastPlacement.spaceMm !== caption.spaceMm ||
      lastPlacement.position !== caption.position;
    lastPlacement = { spaceMm: caption.spaceMm, position: caption.position };
    if (!changed || !block.textRows || stage.scrollHeight <= stage.clientHeight) return;
    const area = stage.getBoundingClientRect();
    const rect = blockEl.getBoundingClientRect();
    const scale = rect.width / profile.width;
    const top = rect.top + block.topRows * scale;
    const inset = Math.min(24, area.height / 8);
    const bottom = top + Math.min(block.textRows * scale, area.height - 2 * inset);
    if (top < area.top + inset) stage.scrollTop += top - area.top - inset;
    else if (bottom > area.bottom - inset) stage.scrollTop += bottom - area.bottom + inset;
  }
  function schedule(fast = false) {
    const ticket = ++version;
    clearTimeout(refineTimer);
    refineTimer = 0;
    const fields = readFields();
    draft = fields;
    notifyDraft();
    committedDraw = null;
    apply.disabled = true;
    status.hidden = true;
    showValue(size, size.value + " mm");
    get("#footer-clear").disabled = Object.keys(blank).every((key) => fields[key] === blank[key]);
    cancelAnimationFrame(paintRequest);
    paintRequest = requestAnimationFrame(async () => {
      const loading = setTimeout(() => {
        if (ticket === version && dialog.open) {
          status.textContent = "글꼴 불러오는 중…";
          status.hidden = false;
        }
      }, 200);
      try {
        await ensureCaptionFont(fields, profile, { always: true });
        if (ticket !== version || !dialog.open) return;
        const next = editableCaption(fields, profile);
        const block = renderCaption(next, profile);
        currentBlock = block;
        showSpacing(block, next);
        // Fast 1-bit paint during continuous slider/drag input; refine with thermal heat model after idle.
        paintCaption(block, profile.width, get(".caption-ink"), fast ? null : fitProof);
        if (fast && fitProof && block.rows > 0) {
          refineTimer = setTimeout(() => {
            if (ticket === version && dialog.open && currentBlock === block) {
              paintCaption(block, profile.width, get(".caption-ink"), fitProof);
            }
          }, 120);
        }
        updateBlockVisibility(block);
        syncInlineMetrics(block, next);
        paperGap.style.paddingTop =
          (100 * neighbors.gapAfter(block.trailingEmptyRows)) / profile.width + "%";
        for (const [side, rows] of [
          ["top", block.topRows],
          ["bottom", block.bottomRows],
        ]) {
          const guide = get(".margin-guide." + side);
          guide.style.height = (block.rows ? (rows / block.rows) * 100 : 0) + "%";
          guide.hidden = !rows;
        }
        if (needsInitialScroll) {
          needsInitialScroll = false;
          const stageRect = stage.getBoundingClientRect();
          const targetRect = blockEl.getBoundingClientRect();
          if (stageRect.height && targetRect.height) {
            stage.scrollTop +=
              targetRect.top + targetRect.height / 2 - (stageRect.top + stageRect.height / 2);
          } else {
            stage.scrollTop = Math.max(0, stage.scrollHeight - stage.clientHeight);
          }
        } else {
          revealPlacement(block, next);
        }
        draft = committedDraw = next;
        status.hidden = true;
        apply.disabled = false;
      } catch {
        if (ticket !== version || !dialog.open) return;
        status.textContent = "문구를 그릴 수 없습니다. 글꼴이나 내용을 다시 선택해 주세요.";
        status.hidden = false;
      } finally {
        clearTimeout(loading);
      }
    });
  }
  const form = get("form");
  form.oninput = ({ target }) => {
    if (target === space) draft.spaceMm = space.valueAsNumber;
    const isRange = target === size || target === space;
    schedule(isRange);
  };
  for (const button of posButtons) {
    button.onclick = () => {
      if (button.disabled) return;
      draft.position = Number(button.dataset.pos);
      schedule();
    };
  }
  fontTrigger.onclick = () => {
    if (fontMenu.hidden) openFontMenu();
    else closeFontMenu();
  };
  for (const opt of fontOptions) {
    opt.onclick = () => {
      syncFontTrigger(opt.dataset.font);
      closeFontMenu();
      schedule();
    };
  }
  textarea.addEventListener("focus", () => {
    dialog.dataset.editing = "true";
    if (currentBlock && draft) syncInlineMetrics(currentBlock, draft);
    scrollEditingIntoView();
  });
  textarea.addEventListener("blur", () => {
    delete dialog.dataset.editing;
  });
  blockEl.addEventListener("click", (event) => {
    if (dialog.dataset.tool !== "text" || event.target === textarea) return;
    dialog.dataset.editing = "true";
    if (currentBlock && draft) syncInlineMetrics(currentBlock, draft);
    textarea.focus();
    scrollEditingIntoView();
  });
  dialog.addEventListener("pointerdown", (event) => {
    if (fontMenu.hidden) return;
    if (fontMenu.contains(event.target) || fontTrigger.contains(event.target)) return;
    closeFontMenu();
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !fontMenu.hidden) {
      event.preventDefault();
      event.stopPropagation();
      closeFontMenu();
      fontTrigger.focus();
    }
  });
  for (const button of dialog.querySelectorAll("[data-footer-tool]"))
    button.onclick = () => chooseTool(button.dataset.footerTool);
  blockEl.addEventListener("pointerdown", (event) => {
    if (
      dialog.dataset.tool !== "space" ||
      !currentBlock ||
      !currentBlock.textRows ||
      !currentBlock.spareRows
    )
      return;
    const width = blockEl.getBoundingClientRect().width;
    if (!width) return;
    event.preventDefault();
    blockEl.setPointerCapture(event.pointerId);
    blockEl.dataset.dragging = "true";
    dragState = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startPos: draft.position,
      sparePx: Math.max(1, currentBlock.spareRows * (width / profile.width)),
    };
  });
  blockEl.addEventListener("pointermove", (event) => {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    event.preventDefault();
    const raw = dragState.startPos + ((event.clientY - dragState.startY) / dragState.sparePx) * 100;
    let next = Math.max(0, Math.min(100, raw));
    if (!event.shiftKey) {
      if (next <= 2) next = 0;
      else if (next >= 98) next = 100;
      else if (Math.abs(next - 50) <= 2) next = 50;
    }
    next = Math.round(next);
    if (next !== Math.round(draft.position)) {
      draft.position = next;
      schedule(true);
    }
  });
  function stopDrag(event) {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    if (blockEl.hasPointerCapture(event.pointerId)) blockEl.releasePointerCapture(event.pointerId);
    delete blockEl.dataset.dragging;
    dragState = null;
  }
  blockEl.addEventListener("pointerup", stopDrag);
  blockEl.addEventListener("pointercancel", stopDrag);

  get("#footer-clear").onclick = () => {
    writeFields(blank);
    schedule();
  };
  get("#footer-cancel").onclick = () => dialog.close();
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!committedDraw || committedDraw !== draft || apply.disabled) return;
    const edited = frame;
    edited.footer = committedDraw;
    dialog.close();
    onChange(edited);
  };
  function paintContextList(container, items) {
    if (!items?.length) {
      container.hidden = true;
      container.replaceChildren();
      return;
    }
    container.hidden = false;
    const frag = document.createDocumentFragment();
    for (const item of items) {
      const wrap = document.createElement("div");
      wrap.className = "caption-context-item";
      paintCaption(item.proof, profile.width, wrap, fitProof);
      frag.append(wrap);
      if (item.gapAfterRows > 0) {
        const gap = document.createElement("div");
        gap.className = "caption-context-gap";
        gap.style.paddingTop = (100 * item.gapAfterRows) / profile.width + "%";
        frag.append(gap);
      }
    }
    container.replaceChildren(frag);
  }
  function paintNeighbors(force = false) {
    if (!frame || !dialog.open || !photoCanvas.clientWidth) return;
    const width = photoCanvas.clientWidth;
    if (!force && width === lastStockWidth) return;
    lastStockWidth = width;
    paintContextList(beforeContext, neighbors?.before);
    paintPhoto(photoCanvas, frame, "bottom");
    paintContextList(afterContext, neighbors?.after);
    if (currentBlock && draft) {
      paintCaption(currentBlock, profile.width, get(".caption-ink"), fitProof);
      syncInlineMetrics(currentBlock, draft);
    }
  }
  new ResizeObserver(() => paintNeighbors(false)).observe(get(".caption-stock"));
  new ResizeObserver(() => positionFontMenu()).observe(dialog);
  function scrollEditingIntoView() {
    if (
      !dialog.open ||
      dialog.dataset.tool !== "text" ||
      (dialog.dataset.editing !== "true" && document.activeElement !== textarea)
    )
      return;
    cancelAnimationFrame(scrollFocusRequest);
    scrollFocusRequest = requestAnimationFrame(() => {
      if (
        !dialog.open ||
        dialog.dataset.tool !== "text" ||
        (dialog.dataset.editing !== "true" && document.activeElement !== textarea)
      )
        return;
      const stageRect = stage.getBoundingClientRect();
      if (!stageRect.height) return;
      const target = textarea.offsetParent ? textarea : blockEl;
      const targetRect = target.getBoundingClientRect();
      const pad = Math.min(16, stageRect.height * 0.15);
      if (targetRect.bottom > stageRect.bottom - pad) {
        stage.scrollTop += targetRect.bottom - (stageRect.bottom - pad);
      } else if (targetRect.top < stageRect.top + pad) {
        stage.scrollTop -= stageRect.top + pad - targetRect.top;
      }
    });
  }
  function fitKeyboard() {
    if (!dialog.open || !window.visualViewport || window.visualViewport.scale > 1.01) return;
    dialog.style.setProperty("--editor-height", window.visualViewport.height + "px");
    dialog.style.setProperty("--editor-top", window.visualViewport.offsetTop + "px");
    scrollEditingIntoView();
    positionFontMenu();
  }
  dialog.onclose = () => {
    if (dialog.open) return;
    version++;
    clearTimeout(refineTimer);
    refineTimer = 0;
    lastStockWidth = 0;
    cancelAnimationFrame(paintRequest);
    cancelAnimationFrame(scrollFocusRequest);
    window.visualViewport?.removeEventListener("resize", fitKeyboard);
    window.visualViewport?.removeEventListener("scroll", fitKeyboard);
    window.removeEventListener("resize", positionFontMenu);
    frame = committedDraw = currentBlock = dragState = null;
    delete blockEl.dataset.dragging;
    delete dialog.dataset.editing;
    closeFontMenu();
    get(".caption-ink").replaceChildren();
    beforeContext.replaceChildren();
    afterContext.replaceChildren();
    photoCanvas.width = photoCanvas.height = 1;
    neighbors = null;
    notifyDraft();
  };
  function open(photoFrame, title, printerProfile = defaultProfile, restored, context) {
    frame = photoFrame;
    profile = printerProfile;
    neighbors = context;
    lastPlacement = null;
    needsInitialScroll = true;
    currentBlock = null;
    dragState = null;
    beforeContext.hidden = !(neighbors?.before?.length);
    afterContext.hidden = !(neighbors?.after?.length);
    paperGap.style.paddingTop = "0";
    get("#footer-editor-title").textContent = title + " · 문구·여백";
    const imageWidthMm = (profile.width * 25.4) / profile.dpi;
    dialog.style.setProperty("--caption-side", ((80 - imageWidthMm) / 160) * 100 + "%");
    writeFields(normalizeCaption(restored?.fields ?? frame.footer, profile));
    const initialTool = restored?.tool === "space" ? "space" : "text";
    chooseTool(initialTool);
    get(".caption-ink").replaceChildren();
    beforeContext.replaceChildren();
    afterContext.replaceChildren();
    delete photoCanvas.dataset.painted;
    dialog.showModal();
    fitKeyboard();
    window.visualViewport?.addEventListener("resize", fitKeyboard);
    window.visualViewport?.addEventListener("scroll", fitKeyboard);
    window.addEventListener("resize", positionFontMenu);
    paintNeighbors(true);
    stage.scrollTop = 0;
    schedule();
  }
  open.getDraft = () =>
    dialog.open ? { frame, state: { fields: readFields(), tool: dialog.dataset.tool } } : null;
  return open;
}
