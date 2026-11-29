// Pure-JS EXIF parser for capture date (DateTimeOriginal) and GPS coordinates.
// Supports JPEG (with multi-APP/padding), WebP (EXIF chunk), and HEIC/HEIF (Exif\0\0 box).

function readAscii(view, offset, count) {
  let out = "";
  for (let i = 0; i < count && offset + i < view.byteLength; i++) {
    const code = view.getUint8(offset + i);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out.trim();
}

function readRational(view, offset, le, signed = false) {
  if (offset + 8 > view.byteLength) return NaN;
  const num = signed ? view.getInt32(offset, le) : view.getUint32(offset, le);
  const den = signed ? view.getInt32(offset + 4, le) : view.getUint32(offset + 4, le);
  return den ? num / den : 0;
}

function parseIfd(view, tiffStart, ifdOffset, le) {
  const start = tiffStart + ifdOffset;
  if (start < 0 || start + 2 > view.byteLength) return new Map();
  const count = view.getUint16(start, le);
  if (count > 256) return new Map();
  const tags = new Map();
  for (let i = 0; i < count; i++) {
    const entry = start + 2 + i * 12;
    if (entry + 12 > view.byteLength) break;
    const tag = view.getUint16(entry, le);
    const type = view.getUint16(entry + 2, le);
    const num = view.getUint32(entry + 4, le);
    const valOffset = entry + 8;
    const sizes = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
    const total = (sizes[type] || 1) * num;
    const dataPos = total > 4 ? tiffStart + view.getUint32(valOffset, le) : valOffset;
    tags.set(tag, { type, num, dataPos });
  }
  return tags;
}

function parseExifDate(str) {
  const m = /^(\d{4}):(\d{2}):(\d{2})(?:\s+(\d{2}):(\d{2}))?/.exec(str || "");
  if (!m) return null;
  return {
    y: Number(m[1]),
    m: Number(m[2]),
    d: Number(m[3]),
    hh: m[4] ? Number(m[4]) : null,
    mm: m[5] ? Number(m[5]) : null,
  };
}

function parseDms(view, entry, ref, le) {
  if (!entry || (entry.type !== 5 && entry.type !== 10) || entry.num < 3) return null;
  const signed = entry.type === 10;
  const deg = readRational(view, entry.dataPos, le, signed);
  const min = readRational(view, entry.dataPos + 8, le, signed);
  const sec = readRational(view, entry.dataPos + 16, le, signed);
  if (!Number.isFinite(deg) || !Number.isFinite(min) || !Number.isFinite(sec)) return null;
  let val = Math.abs(deg) + min / 60 + sec / 3600;
  if (deg < 0 || ref === "S" || ref === "W") val = -val;
  return val;
}

function parseTiffBlock(view, tiffStart) {
  const result = { date: null, gps: null };
  if (tiffStart < 0 || tiffStart + 8 > view.byteLength) return result;
  const endian = readAscii(view, tiffStart, 2);
  const le = endian === "II";
  if (!le && endian !== "MM") return result;
  if (view.getUint16(tiffStart + 2, le) !== 42) return result;
  const ifd0Offset = view.getUint32(tiffStart + 4, le);
  const ifd0 = parseIfd(view, tiffStart, ifd0Offset, le);

  let exifIfd = null;
  const exifPtr = ifd0.get(0x8769);
  if (exifPtr && exifPtr.dataPos + 4 <= view.byteLength) {
    exifIfd = parseIfd(view, tiffStart, view.getUint32(exifPtr.dataPos, le), le);
    const dtEntry = exifIfd.get(0x9003) || exifIfd.get(0x9004);
    if (dtEntry) result.date = parseExifDate(readAscii(view, dtEntry.dataPos, dtEntry.num));
  }
  if (!result.date && ifd0.get(0x0132)) {
    const dtEntry = ifd0.get(0x0132);
    result.date = parseExifDate(readAscii(view, dtEntry.dataPos, dtEntry.num));
  }

  const gpsPtr = ifd0.get(0x8825) || exifIfd?.get(0x8825);
  if (gpsPtr && gpsPtr.dataPos + 4 <= view.byteLength) {
    const gpsIfd = parseIfd(view, tiffStart, view.getUint32(gpsPtr.dataPos, le), le);
    const latRef = gpsIfd.get(1)
      ? readAscii(view, gpsIfd.get(1).dataPos, gpsIfd.get(1).num).toUpperCase()
      : "N";
    const lonRef = gpsIfd.get(3)
      ? readAscii(view, gpsIfd.get(3).dataPos, gpsIfd.get(3).num).toUpperCase()
      : "E";
    const lat = parseDms(view, gpsIfd.get(2), latRef, le);
    const lon = parseDms(view, gpsIfd.get(4), lonRef, le);
    if (
      lat !== null &&
      lon !== null &&
      Math.abs(lat) <= 90 &&
      Math.abs(lon) <= 180 &&
      (lat !== 0 || lon !== 0)
    ) {
      result.gps = { lat, lon };
    }
  }
  return result;
}

function findTiffInBuffer(view) {
  // Fast path: JPEG APP1 Exif segments (handling 0xFF padding bytes)
  if (view.byteLength >= 12 && view.getUint16(0, false) === 0xffd8) {
    let pos = 2;
    while (pos + 4 <= view.byteLength) {
      while (pos < view.byteLength && view.getUint8(pos) !== 0xff) pos++;
      while (pos < view.byteLength && view.getUint8(pos) === 0xff) pos++;
      if (pos >= view.byteLength) break;
      const marker = view.getUint8(pos++);
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (pos + 2 > view.byteLength) break;
      const segLen = view.getUint16(pos, false);
      if (
        marker === 0xe1 &&
        pos + 8 <= view.byteLength &&
        readAscii(view, pos + 2, 6) === "Exif"
      ) {
        return pos + 8;
      }
      if (segLen < 2) break;
      pos += segLen;
    }
  }
  // Fallback for HEIC/HEIF/WebP/PNG or non-standard JPEG: scan for "Exif\0\0" + TIFF header
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  for (let i = 0; i + 14 < bytes.length; i++) {
    if (
      bytes[i] === 0x45 &&
      bytes[i + 1] === 0x78 &&
      bytes[i + 2] === 0x69 &&
      bytes[i + 3] === 0x66 &&
      bytes[i + 4] === 0x00 &&
      bytes[i + 5] === 0x00
    ) {
      const t = i + 6;
      const isII = bytes[t] === 0x49 && bytes[t + 1] === 0x49 && bytes[t + 2] === 0x2a && bytes[t + 3] === 0x00;
      const isMM = bytes[t] === 0x4d && bytes[t + 1] === 0x4d && bytes[t + 2] === 0x00 && bytes[t + 3] === 0x2a;
      if (isII || isMM) return t;
    }
  }
  return -1;
}

export async function parseExif(file) {
  const empty = { date: null, gps: null };
  if (!file || typeof file.slice !== "function") return empty;
  try {
    // Read up to 512 KB head (covers large Samsung/iPhone JPEG & HEIC metadata headers)
    const headBuf = await file.slice(0, 524288).arrayBuffer();
    const headView = new DataView(headBuf);
    let tiffStart = findTiffInBuffer(headView);
    if (tiffStart >= 0) return parseTiffBlock(headView, tiffStart);
    // Some HEIC/WebP files store EXIF near the end of the file
    if (file.size > 524288) {
      const tailStart = Math.max(0, file.size - 262144);
      const tailBuf = await file.slice(tailStart).arrayBuffer();
      const tailView = new DataView(tailBuf);
      tiffStart = findTiffInBuffer(tailView);
      if (tiffStart >= 0) return parseTiffBlock(tailView, tiffStart);
    }
  } catch {
    return empty;
  }
  return empty;
}

export function formatCoord(lat, lon) {
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(4)}°${ns} ${Math.abs(lon).toFixed(4)}°${ew}`;
}

export async function resolveLocationLabel(lat, lon) {
  const fallback = formatCoord(lat, lon);
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(
      `/api/reverse-geocode?lat=${encodeURIComponent(lat.toFixed(5))}&lon=${encodeURIComponent(lon.toFixed(5))}`,
      { signal: controller.signal },
    );
    clearTimeout(timer);
    if (!res.ok) return fallback;
    const data = await res.json();
    return data?.label || fallback;
  } catch {
    return fallback;
  }
}
