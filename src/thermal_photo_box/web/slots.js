// Save slots kept on the server for each account.
import { parseExif } from "./exif.js";
import { ensureSession, request } from "./session.js";

const el = (id) => document.getElementById(id);
const LONG_EDGE = 2048;
const KEEP_JPEG_BYTES = 2 * 1024 * 1024;
const MAX_PHOTOS = 24;
const MAX_BYTES = 20 * 1024 * 1024;
const MODES = { instant: "즉석사진", fourcut: "네컷사진" };
const dates = new Intl.DateTimeFormat("ko-KR", {
  month: "long",
  day: "numeric",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
});

function button(label, action) {
  const control = document.createElement("button");
  control.type = "button";
  control.textContent = label;
  control.onclick = action;
  return control;
}

function jpeg(canvas, quality) {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(Error("사진을 변환할 수 없습니다."))),
      "image/jpeg",
      quality,
    ),
  );
}

function whiteCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.imageSmoothingQuality = "high";
  return [canvas, context];
}

// Edits use positions relative to the photo, so a smaller copy keeps them intact.
async function slotPhoto({ file, photo }) {
  const scale = Math.min(1, LONG_EDGE / Math.max(photo.naturalWidth, photo.naturalHeight));
  if (scale === 1 && file.type === "image/jpeg" && file.size <= KEEP_JPEG_BYTES) return file;
  const [canvas, context] = whiteCanvas(
    Math.max(1, Math.round(photo.naturalWidth * scale)),
    Math.max(1, Math.round(photo.naturalHeight * scale)),
  );
  context.drawImage(photo, 0, 0, canvas.width, canvas.height);
  try {
    return await jpeg(canvas, 0.85);
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function thumbnail(frames) {
  const size = 192;
  const [canvas, context] = whiteCanvas(size, size);
  const shown = frames.slice(0, 4);
  const columns = shown.length > 1 ? 2 : 1;
  const rows = shown.length > 2 ? 2 : 1;
  const width = size / columns;
  const height = size / rows;
  shown.forEach(({ photo }, index) => {
    const scale = Math.max(width / photo.naturalWidth, height / photo.naturalHeight);
    const sw = width / scale;
    const sh = height / scale;
    context.drawImage(
      photo,
      (photo.naturalWidth - sw) / 2,
      (photo.naturalHeight - sh) / 2,
      sw,
      sh,
      (index % columns) * width,
      Math.floor(index / columns) * height,
      width - (columns > 1 ? 1 : 0),
      height - (rows > 1 ? 1 : 0),
    );
  });
  return jpeg(canvas, 0.8);
}

async function buildUpload({ state, frames }, progress) {
  if (frames.size > MAX_PHOTOS)
    throw Error(`슬롯 하나에는 사진을 ${MAX_PHOTOS}장까지 저장할 수 있습니다.`);
  const photos = [];
  const blobs = [];
  for (const [id, frame] of frames) {
    progress(`사진 준비 중 ${photos.length + 1}/${frames.size}`);
    // The smaller copy drops EXIF, so the capture date and place travel beside it.
    const exif = frame.exif ?? (await parseExif(frame.file));
    const blob = await slotPhoto(frame);
    photos.push({ id, size: blob.size, exif });
    blobs.push(blob);
  }
  const thumb = await thumbnail([...frames.values()]);
  const manifest = new TextEncoder().encode(
    JSON.stringify({ state, photos, thumbSize: thumb.size }),
  );
  const length = new DataView(new ArrayBuffer(4));
  length.setUint32(0, manifest.length);
  const body = new Blob([length, manifest, thumb, ...blobs], {
    type: "application/octet-stream",
  });
  if (body.size > MAX_BYTES)
    throw Error("슬롯 하나의 용량 한도 20MB를 넘습니다. 사진 수를 줄여 주세요.");
  return body;
}

export function createSlots({ capture, apply, hasWork, setBusy }) {
  const dialog = el("slot-dialog");
  const list = el("slot-list");
  const status = el("slot-status");
  const create = el("slot-create");
  let slots = [];
  let limit = 0;
  let working = false;

  function sync() {
    const saveable = hasWork();
    create.disabled = working || !saveable || slots.length >= limit;
    el("slot-close").disabled = working;
    for (const control of list.querySelectorAll("button"))
      control.disabled = working || (control.dataset.needsWork === "true" && !saveable);
  }

  async function run(action) {
    if (working || !setBusy(true)) return;
    working = true;
    sync();
    status.textContent = "";
    try {
      await ensureSession();
      await action();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      working = false;
      setBusy(false);
      sync();
    }
  }

  async function refresh() {
    ({ slots, limit } = await (await request("/api/slots")).json());
    el("slot-count").textContent = `${slots.length} / ${limit}개 사용`;
    el("slot-empty").hidden = slots.length > 0;
    list.replaceChildren(...slots.map(row));
    sync();
  }

  function describe(slot) {
    return dates.format(slot.savedAt);
  }

  function row(slot) {
    const item = document.createElement("li");
    const image = document.createElement("img");
    image.src = `/api/slots/${slot.id}/thumb?saved=${slot.savedAt}`;
    image.alt = "";
    const text = document.createElement("div");
    const time = document.createElement("strong");
    time.textContent = describe(slot);
    const detail = document.createElement("span");
    detail.textContent = `${MODES[slot.mode]} · 사진 ${slot.photoCount}장`;
    text.append(time, detail);
    const actions = document.createElement("div");
    actions.className = "slot-actions";
    const overwrite = button("덮어쓰기", () => {
      if (!confirm(`${describe(slot)}에 저장한 슬롯을 지금 작업으로 덮어쓸까요?`)) return;
      save(slot.id);
    });
    overwrite.dataset.needsWork = "true";
    actions.append(
      button("불러오기", () => open(slot)),
      overwrite,
      button("삭제", () => {
        if (!confirm(`${describe(slot)}에 저장한 슬롯을 삭제할까요? 되돌릴 수 없습니다.`)) return;
        run(async () => {
          await request(`/api/slots/${slot.id}`, { method: "DELETE" });
          await refresh();
          status.textContent = "삭제했습니다.";
        });
      }),
    );
    item.append(image, text, actions);
    return item;
  }

  function save(id) {
    return run(async () => {
      const body = await buildUpload(await capture(), (text) => (status.textContent = text));
      status.textContent = "서버에 저장하는 중…";
      // Preparing photos takes a while, so check the login again just before sending.
      await ensureSession();
      await request(id ? `/api/slots/${id}` : "/api/slots", {
        method: id ? "PUT" : "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body,
      });
      await refresh();
      status.textContent = "저장했습니다.";
    });
  }

  function open(slot) {
    if (
      hasWork() &&
      !confirm("지금 편집 중인 작업 대신 이 슬롯을 불러올까요? 저장하지 않은 작업은 사라집니다.")
    )
      return;
    run(async () => {
      status.textContent = "불러오는 중…";
      const { state, photos } = await (await request(`/api/slots/${slot.id}`)).json();
      const files = new Map();
      for (const { id, exif } of photos) {
        status.textContent = `사진 불러오는 중 ${files.size + 1}/${photos.length}`;
        const response = await request(`/api/slots/${slot.id}/photos/${id}`);
        files.set(id, { blob: await response.blob(), exif });
      }
      await apply(state, files);
      dialog.close();
    });
  }

  create.onclick = () => save();
  el("slot-close").onclick = () => dialog.close();
  dialog.addEventListener("cancel", (event) => {
    if (working) event.preventDefault();
  });
  el("slot-open").onclick = () => {
    list.replaceChildren();
    slots = [];
    el("slot-count").textContent = "";
    el("slot-empty").hidden = true;
    status.textContent = "";
    sync();
    dialog.showModal();
    run(refresh);
  };
}
