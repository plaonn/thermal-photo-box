// Export final 576px 1-bit thermal receipts as lossless PNGs with a tEXt marker,
// and detect saved receipt PNGs on re-import for 1:1 lossless reprinting.

const MARKER_KEY = "thermal-photo-box";
const MARKER_VAL = "v1";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeTextChunk(keyword, value) {
  const enc = new TextEncoder();
  const keyBytes = enc.encode(keyword);
  const valBytes = enc.encode(value);
  const dataLen = keyBytes.length + 1 + valBytes.length;
  const chunk = new Uint8Array(12 + dataLen);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, dataLen, false);
  chunk.set([0x74, 0x45, 0x58, 0x74], 4); // "tEXt"
  chunk.set(keyBytes, 8);
  chunk[8 + keyBytes.length] = 0;
  chunk.set(valBytes, 9 + keyBytes.length);
  const crc = crc32(chunk.subarray(4, 8 + dataLen));
  view.setUint32(8 + dataLen, crc, false);
  return chunk;
}

function injectTextChunk(pngBytes, keyword, value) {
  // Insert tEXt chunk right before the trailing IEND chunk (12 bytes).
  if (pngBytes.length < 24) return pngBytes;
  let offset = 8;
  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  while (offset + 12 <= pngBytes.length) {
    const len = view.getUint32(offset, false);
    const type = String.fromCharCode(
      pngBytes[offset + 4],
      pngBytes[offset + 5],
      pngBytes[offset + 6],
      pngBytes[offset + 7],
    );
    if (type === "IEND") {
      const textChunk = makeTextChunk(keyword, value);
      const out = new Uint8Array(pngBytes.length + textChunk.length);
      out.set(pngBytes.subarray(0, offset), 0);
      out.set(textChunk, offset);
      out.set(pngBytes.subarray(offset), offset + textChunk.length);
      return out;
    }
    offset += 12 + len;
  }
  return pngBytes;
}

export async function hasReceiptMarker(file) {
  if (!file || (file.type && file.type !== "image/png" && !file.name?.toLowerCase().endsWith(".png"))) {
    return false;
  }
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    if (buf.length < 24 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
      return false;
    }
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const dec = new TextDecoder();
    let offset = 8;
    while (offset + 12 <= buf.length) {
      const len = view.getUint32(offset, false);
      if (offset + 12 + len > buf.length) break;
      const type = String.fromCharCode(
        buf[offset + 4],
        buf[offset + 5],
        buf[offset + 6],
        buf[offset + 7],
      );
      if (type === "tEXt") {
        const text = dec.decode(buf.subarray(offset + 8, offset + 8 + len));
        if (text === `${MARKER_KEY}\0${MARKER_VAL}`) return true;
      }
      if (type === "IEND") break;
      offset += 12 + len;
    }
  } catch {
    return false;
  }
  return false;
}

// Extract exact 1-bit packed raster if the image is a 576px saved receipt PNG (or pure 0/255 1-bit).
export async function detectPassthroughRaster(file, photo, width = 576) {
  if (!photo || photo.naturalWidth !== width || photo.naturalHeight < 1) return null;
  const marked = await hasReceiptMarker(file);
  if (!marked && file?.type !== "image/png") return null;

  const h = photo.naturalHeight;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, h);
  ctx.drawImage(photo, 0, 0, width, h);
  const data = ctx.getImageData(0, 0, width, h).data;

  if (!marked) {
    // Verify strict 1-bit monochrome (only pure black 0 or pure white 255 pixels).
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2];
      if (!((r === 0 && g === 0 && b === 0) || (r === 255 && g === 255 && b === 255))) {
        return null;
      }
    }
  }

  const rowBytes = width / 8;
  const bits = new Uint8Array(rowBytes * h);
  for (let p = 0; p < width * h; p++) {
    const i = p * 4;
    if (data[i] < 128) bits[p >> 3] |= 128 >> (p & 7);
  }
  return { bits, rows: h };
}

export function buildReceiptFilename(mode) {
  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
    "-",
    String(now.getHours()).padStart(2, "0"),
    String(now.getMinutes()).padStart(2, "0"),
    String(now.getSeconds()).padStart(2, "0"),
  ].join("");
  const prefix = mode === "fourcut" ? "fourcut" : "receipt";
  return `${prefix}-${stamp}.png`;
}

export async function encodeReceiptPng(renderedProofs, gapsBefore, width) {
  const rowBytes = width / 8;
  let totalRows = 0;
  renderedProofs.forEach((proof, i) => {
    totalRows += (gapsBefore[i] || 0) + proof.rows;
  });
  if (totalRows <= 0) throw Error("저장할 영수증 내용이 없습니다.");

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = totalRows;
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(width, totalRows);
  const out = image.data;
  out.fill(255);

  let rowOffset = 0;
  renderedProofs.forEach((proof, idx) => {
    rowOffset += gapsBefore[idx] || 0;
    const bits = proof.bits;
    for (let y = 0; y < proof.rows; y++) {
      const srcRow = y * rowBytes;
      const dstRow = (rowOffset + y) * width;
      for (let x = 0; x < width; x++) {
        if (bits[srcRow + (x >> 3)] & (128 >> (x & 7))) {
          const p = (dstRow + x) * 4;
          out[p] = 0;
          out[p + 1] = 0;
          out[p + 2] = 0;
        }
      }
    }
    rowOffset += proof.rows;
  });
  ctx.putImageData(image, 0, 0);

  const rawBlob = await new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(Error("PNG 생성 실패"))), "image/png");
  });
  const rawBytes = new Uint8Array(await rawBlob.arrayBuffer());
  const markedBytes = injectTextChunk(rawBytes, MARKER_KEY, MARKER_VAL);
  return new Blob([markedBytes], { type: "image/png" });
}

// Blank paper around the 576-dot image as the finished receipt is viewed. Jobs are
// printed rotated 180 degrees, so these are the XP-80T test receipt C values turned
// around (docs/experiments-xp80t.md). A rotated print has not been measured.
export const RECEIPT_MARGINS_MM = { left: 4, right: 3, top: 4, bottom: 13 };

// Turns packed 1-bit rows by 180 degrees: reverse the byte order and each byte's bits.
export function rotateRaster(bytes) {
  const rotated = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    let value = bytes[bytes.length - 1 - i];
    value = ((value & 0xf0) >> 4) | ((value & 0x0f) << 4);
    value = ((value & 0xcc) >> 2) | ((value & 0x33) << 2);
    rotated[i] = ((value & 0xaa) >> 1) | ((value & 0x55) << 1);
  }
  return rotated;
}

export function canShareFiles() {
  if (typeof navigator.share !== "function" || typeof navigator.canShare !== "function") {
    return false;
  }
  try {
    const probe = new File([new Uint8Array([0])], "probe.png", { type: "image/png" });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}
