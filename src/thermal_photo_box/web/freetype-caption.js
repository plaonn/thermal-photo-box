import FreeTypeInit from "./freetype.js";

// Actual bundled WOFF2 weights on disk (fonts without 700 use 1-dot faux bold).
const bundledWeights = {
  // Bitmap / pixel-grid fonts
  galmuri: [400, 700],
  galmuri9: [400],
  galmuri14: [400],
  dalmoori: [400],
  mulmaru: [400],
  maruminya: [400],
  neodgm: [400],
  // Vector fonts
  neo: [300, 400, 700, 800],
  plex: [300, 400, 700],
  dodum: [400],
  serif: [400, 700, 800],
  gowun: [400, 700],
  hand: [400],
  barunpen: [400, 700],
  pen: [400],
  brush: [400],
  story: [400],
  retro: [400],
  mono: [400, 700],
};

// Match the visual size-adjust overrides from caption-fonts.css.
const fontScale = {
  pen: 1.2,
  brush: 1.22,
};

export function registerFreeTypeFont(id, weights) {
  bundledWeights[id] = weights;
}

let ftPromise = null;
const FREETYPE_HEAP_LIMIT = 128 * 1024 * 1024;
const faceCache = new Map();
const widthCutoffCache = new Map();
const glyphCache = new Map();

// Exact 1D squared Euclidean Distance Transform (Felzenszwalb & Huttenlocher).
function edt1d(f, n, out, v, z) {
  let k = 0;
  v[0] = 0;
  z[0] = -1e18;
  z[1] = 1e18;
  for (let q = 1; q < n; q++) {
    let s;
    while (true) {
      const r = v[k];
      s = (f[q] + q * q - (f[r] + r * r)) / (2 * (q - r));
      if (s <= z[k]) k--;
      else break;
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = 1e18;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const r = v[k];
    const d = q - r;
    out[q] = d * d + f[r];
  }
}

function distanceToBackground(mask, w, h) {
  const inf = 1e12;
  const maxDim = Math.max(w, h);
  const v = new Int32Array(maxDim);
  const z = new Float64Array(maxDim + 1);
  const f = new Float64Array(maxDim);
  const d = new Float64Array(maxDim);
  const tmp = new Float64Array(w * h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      f[y] = mask[y * w + x] ? inf : 0;
    }
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) tmp[y * w + x] = d[y];
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) f[x] = tmp[row + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) out[row + x] = Math.sqrt(d[x]);
  }
  return out;
}

const SKELETON_SCALE = 6;
const CALIBRATION_CPS = [..."아느누가나한쿸"].map((c) => c.codePointAt(0));

function extractGlyphSkeleton(g, scaledPx) {
  const bmp = g.bitmap;
  if (!bmp || !bmp.imagedata || !bmp.width || !bmp.rows) return null;
  const ss = SKELETON_SCALE;
  const dotLeft = Math.floor(g.bitmap_left / ss) - 1;
  const dotRight = Math.ceil((g.bitmap_left + bmp.width) / ss) + 1;
  const dotTop = Math.ceil(g.bitmap_top / ss) + 1;
  const dotBottom = Math.floor((g.bitmap_top - bmp.rows) / ss) - 1;
  const dotW = dotRight - dotLeft;
  const dotH = dotTop - dotBottom;
  const hiW = dotW * ss;
  const hiH = dotH * ss;
  const ox = g.bitmap_left - dotLeft * ss;
  const oy = dotTop * ss - g.bitmap_top;
  const mask = new Uint8Array(hiW * hiH);
  const data = bmp.imagedata.data;
  const bw = bmp.width;
  const bh = bmp.rows;
  for (let by = 0; by < bh; by++) {
    const dstRow = (oy + by) * hiW + ox;
    const srcRow = by * bw;
    for (let bx = 0; bx < bw; bx++) {
      if (data[(srcRow + bx) * 4 + 3] >= 128) mask[dstRow + bx] = 1;
    }
  }
  const distance = distanceToBackground(mask, hiW, hiH);
  const skeleton = mask.slice();
  thinGlyph(skeleton, hiW, hiH);
  preserveCompactSkeletonBranches(mask, skeleton, hiW, distance, scaledPx);
  return { dotW, dotH, dotLeft, dotTop, hiW, mask: skeleton, outline: mask, distance };
}

// Zhang–Suen thinning removes a layer in two passes, marking deletions
// before mutating the mask so each pass preserves connectivity.
function thinGlyph(mask, width, height) {
  const deletions = new Int32Array(mask.length);
  let changed;
  do {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      let count = 0;
      for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
          const i = y * width + x;
          if (!mask[i]) continue;
          const n = mask[i - width];
          const ne = mask[i - width + 1];
          const e = mask[i + 1];
          const se = mask[i + width + 1];
          const south = mask[i + width];
          const sw = mask[i + width - 1];
          const w = mask[i - 1];
          const nw = mask[i - width - 1];
          const neighbors = n + ne + e + se + south + sw + w + nw;
          if (neighbors < 2 || neighbors > 6) continue;
          const transitions =
            (1 - n) * ne +
            (1 - ne) * e +
            (1 - e) * se +
            (1 - se) * south +
            (1 - south) * sw +
            (1 - sw) * w +
            (1 - w) * nw +
            (1 - nw) * n;
          if (transitions !== 1) continue;
          const protectedCorner =
            pass === 0
              ? (n && e && south) || (e && south && w)
              : (n && e && w) || (n && south && w);
          if (!protectedCorner) deletions[count++] = i;
        }
      }
      for (let j = 0; j < count; j++) mask[deletions[j]] = 0;
      changed ||= count > 0;
    }
  } while (changed);
}

const medialNeighborCoordinates = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
];
const medialNeighborLinks = medialNeighborCoordinates.map(([x, y]) =>
  medialNeighborCoordinates.reduce(
    (mask, [a, b], i) => (Math.max(Math.abs(x - a), Math.abs(y - b)) <= 1 ? mask | (1 << i) : mask),
    0,
  ),
);
const medialRemovals = Uint8Array.from({ length: 256 }, (_, pattern) => {
  // Keep endpoints and pixels surrounded by foreground in all cardinal directions.
  if (!pattern || !(pattern & (pattern - 1)) || (pattern & 0x55) === 0x55) return 0;
  let reached = pattern & -pattern;
  let frontier = reached;
  while (frontier) {
    const node = frontier & -frontier;
    frontier ^= node;
    const newNodes = medialNeighborLinks[Math.log2(node)] & pattern & ~reached;
    reached |= newNodes;
    frontier |= newNodes;
  }
  return Number(reached === pattern);
});
function thinMedialComponent(mask, width, pixels, distance, anchors) {
  const offsets = medialNeighborCoordinates.map(([x, y]) => x + y * width);
  const ranked = pixels.map((pixel) => ({
    pixel,
    neighbors: offsets.reduce((count, offset) => count + (mask[pixel + offset] ?? 0), 0),
  }));
  ranked.sort(
    (a, b) =>
      distance[a.pixel] - distance[b.pixel] || b.neighbors - a.neighbors || a.pixel - b.pixel,
  );
  for (const { pixel } of ranked) {
    let pattern = 0;
    for (let i = 0; i < offsets.length; i++) if (mask[pixel + offsets[i]]) pattern |= 1 << i;
    if (medialRemovals[pattern] && !anchors.has(pixel)) mask[pixel] = 0;
  }
}
// Retain anchors just inside tight convex tips. The distance-ordered pass
// can then trace a branch to the tip without including boundary pixels.
function compactCornerAnchors(mask, width, pixels, distance, extent) {
  const r = Math.max(SKELETON_SCALE, Math.round(extent / 6));
  const local = [];
  for (let y = -r; y <= r; y++)
    for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r) local.push([x, y]);
  const candidates = [];
  for (const pixel of pixels) {
    if (distance[pixel] > 1) continue;
    let count = 0,
      sx = 0,
      sy = 0;
    for (const [x, y] of local) {
      if (mask[pixel + x + y * width]) {
        count++;
        sx += x;
        sy += y;
      }
    }
    if (count > local.length * 0.45) continue;
    const length = Math.hypot(sx, sy);
    if (!length) continue;
    const x = pixel % width,
      y = Math.floor(pixel / width);
    const dx = sx / length,
      dy = sy / length;
    let anchor = null;
    let best = -Infinity;
    for (let oy = -r; oy <= r; oy++)
      for (let ox = -r; ox <= r; ox++) {
        const depth = ox * dx + oy * dy;
        const lateral = ox * dy - oy * dx;
        const j = pixel + ox + oy * width;
        if (depth < r / 3 || depth > (5 * r) / 6 || Math.abs(lateral) > r / 4 || !mask[j]) continue;
        const score = distance[j] - Math.abs(depth - (2 * r) / 3) * 0.6 - Math.abs(lateral);
        if (score > best) {
          best = score;
          anchor = j;
        }
      }
    if (anchor !== null) candidates.push({ x, y, count, anchor });
  }
  candidates.sort((a, b) => a.count - b.count);
  const chosen = [];
  // A one-dot neighborhood covers more of a very small component, so
  // allow more variation between its strongest corner samples.
  const cornerTolerance = 0.03 + (Math.max(0, r * 6 - extent) / extent) * 0.06;
  for (const c of candidates) {
    if (c.count > candidates[0].count + local.length * cornerTolerance) break;
    if (chosen.every((p) => Math.hypot(c.x - p.x, c.y - p.y) > extent * 0.375)) chosen.push(c);
  }
  return new Set(chosen.map((c) => c.anchor));
}

function preserveCompactSkeletonBranches(outline, skeleton, hiW, distances, scaledPx) {
  if (!scaledPx) return;
  const ss = SKELETON_SCALE;
  const limit = 0.32 * scaledPx * ss;
  const neighbors = [-hiW - 1, -hiW, 1 - hiW, -1, 1, hiW - 1, hiW, hiW + 1];
  const seen = new Uint8Array(outline.length);
  const component = new Uint8Array(outline.length);
  for (let seed = 0; seed < outline.length; seed++) {
    if (!outline[seed] || seen[seed]) continue;
    const pixels = [seed];
    seen[seed] = 1;
    let left = seed % hiW;
    let top = Math.floor(seed / hiW);
    let right = left;
    let bottom = top;
    for (let i = 0; i < pixels.length; i++) {
      const pixel = pixels[i];
      const x = pixel % hiW;
      const y = Math.floor(pixel / hiW);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      for (const offset of neighbors) {
        const next = pixel + offset;
        if (outline[next] && !seen[next]) {
          seen[next] = 1;
          pixels.push(next);
        }
      }
    }
    const width = right - left + 1;
    const height = bottom - top + 1;
    // Only revisit compact shapes, where the connectivity-preserving pass
    // can erase a meaningful branch toward a pointed boundary.
    if (
      Math.max(width, height) > limit ||
      Math.min(width, height) < Math.max(width, height) / 2 ||
      pixels.length < (width * height) / 2
    )
      continue;
    for (const pixel of pixels) component[pixel] = 1;
    const anchors = compactCornerAnchors(
      component,
      hiW,
      pixels,
      distances,
      Math.max(width, height),
    );
    if (anchors.size) {
      thinMedialComponent(component, hiW, pixels, distances, anchors);
      for (const pixel of pixels) skeleton[pixel] = component[pixel];
    }
    for (const pixel of pixels) component[pixel] = 0;
  }
}

function findWidthValleyCutoff(widths, anchor, anchorWeight) {
  let cutoff = anchor;
  if (!widths.length) return cutoff;
  let bestScore = Infinity;
  const sigma = 0.1;
  const twoSigmaSq = 2 * sigma * sigma;
  for (let step = 15; step <= 85; step++) {
    const candidate = step / 100;
    let density = 0;
    for (const w of widths) {
      const diff = Math.abs((((w - candidate) % 1) + 1.5) % 1 - 0.5);
      density += Math.exp(-(diff * diff) / twoSigmaSq);
    }
    const score = density / widths.length + anchorWeight * Math.abs(candidate - anchor);
    if (score < bestScore) {
      bestScore = score;
      cutoff = candidate;
    }
  }
  return cutoff;
}

function getFontWidthCutoff(ft, face, fontId, scaledPx) {
  const key = `${fontId}-${face.actualWeight}-${scaledPx}`;
  if (widthCutoffCache.has(key)) return widthCutoffCache.get(key);
  ft.SetFont(face.family, face.style);
  ft.SetPixelSize(0, scaledPx * SKELETON_SCALE);
  const glyphs = ft.LoadGlyphs(CALIBRATION_CPS, ft.FT_LOAD_RENDER | ft.FT_LOAD_NO_HINTING);
  const widths = [];
  for (const g of glyphs.values()) {
    if (g.glyph_index === 0) continue;
    const info = extractGlyphSkeleton(g, scaledPx);
    if (!info) continue;
    const { chains, links } = traceSkeleton(info.mask, info.hiW);
    for (const chain of chains) {
      const { points } = measureStroke(chain, links, info.outline, info.hiW, info.distance);
      for (const point of points) {
        if (point.cap) continue;
        const width = point.width / SKELETON_SCALE;
        if (width >= 0.45) widths.push(width);
      }
    }
  }

  // Place the rounding boundary in the lowest-density valley of fractional
  // measured stroke widths (mod 1) so typical strokes avoid the cutoff.
  const cutoff = findWidthValleyCutoff(widths, 0.5, 0.03);
  widthCutoffCache.set(key, cutoff);
  return cutoff;
}

// Trace open branches and closed loops separately, so no width measurement
// or tangent ever runs from one arm of a junction into a different arm.
function traceSkeleton(mask, rowWidth) {
  const links = new Map();
  const cardinal = [-rowWidth, 1, rowWidth, -1];
  const diagonal = cardinal.map((first, i) => [first, cardinal[(i + 1) % 4]]);
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const adjacent = cardinal.map((offset) => i + offset).filter((neighbor) => mask[neighbor]);
    for (const [a, b] of diagonal) {
      if (mask[i + a + b] && !mask[i + a] && !mask[i + b]) adjacent.push(i + a + b);
    }
    links.set(i, adjacent);
  }

  const chains = [];
  const visited = new Set();
  const edge = (a, b) => Math.min(a, b) * mask.length + Math.max(a, b);
  function walk(start, next) {
    const points = [start];
    let previous = start;
    while (!visited.has(edge(previous, next))) {
      visited.add(edge(previous, next));
      points.push(next);
      const adjacent = links.get(next);
      if (adjacent.length !== 2 || next === start) break;
      const following = adjacent[0] === previous ? adjacent[1] : adjacent[0];
      previous = next;
      next = following;
    }
    return points;
  }

  for (const [i, adjacent] of links) {
    if (!adjacent.length) chains.push([i]);
    if (adjacent.length !== 2) {
      for (const next of adjacent) {
        if (!visited.has(edge(i, next))) chains.push(walk(i, next));
      }
    }
  }
  for (const [i, adjacent] of links) {
    for (const next of adjacent) {
      if (!visited.has(edge(i, next))) chains.push(walk(i, next));
    }
  }
  return { chains, links };
}

function outlineDepth(outline, rowWidth, x, y, dx, dy) {
  const height = outline.length / rowWidth;
  for (let depth = 0.5; ; depth += 0.5) {
    const column = Math.floor(x + dx * depth);
    const row = Math.floor(y + dy * depth);
    if (
      column < 0 ||
      column >= rowWidth ||
      row < 0 ||
      row >= height ||
      !outline[row * rowWidth + column]
    )
      return depth - 0.25;
  }
}

function measureStroke(chain, links, outline, rowWidth, distance) {
  const points = chain.map((i) => ({ x: (i % rowWidth) + 0.5, y: Math.floor(i / rowWidth) + 0.5 }));
  const last = points.length - 1;
  const startDegree = links.get(chain[0]).length;
  const endDegree = links.get(chain[last]).length;
  const closed = last > 1 && chain[0] === chain[last] && startDegree === 2;
  // Stay far enough down each arm for its outline to separate from the junction.
  const firstClean = startDegree > 2 ? Math.ceil(distance[chain[0]] * 1.5) : 0;
  const lastClean = endDegree > 2 ? last - Math.ceil(distance[chain[last]] * 1.5) : last;
  const tangentSpan = Math.max(1, Math.round(SKELETON_SCALE / 2));
  const sample = (i) =>
    points[closed ? ((i % last) + last) % last : Math.max(0, Math.min(last, i))];

  const measured = points.map(({ x, y }, i) => {
    const a = sample(i - tangentSpan);
    const b = sample(i + tangentSpan);
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const tx = length ? (b.x - a.x) / length : 1;
    const ty = length ? (b.y - a.y) / length : 0;
    const forward = outlineDepth(outline, rowWidth, x, y, -ty, tx);
    const backward = outlineDepth(outline, rowWidth, x, y, ty, -tx);
    const diameter = 2 * distance[chain[i]];
    // At a tight turn a normal can follow the adjacent stroke instead of
    // crossing this one. Reject those boundary pairs using the local radius.
    const validPair = forward + backward <= diameter + SKELETON_SCALE / 3;
    return {
      x,
      y,
      tx,
      ty,
      width: validPair ? forward + backward : diameter,
    };
  });

  const shortest =
    firstClean > lastClean
      ? measured.reduce((width, point) => Math.min(width, point.width), Infinity)
      : 0;
  const centerline = measured.map(({ x, y }, i) => {
    const width = shortest || measured[Math.max(firstClean, Math.min(lastClean, i))].width;
    return { x, y, width };
  });
  const ends = [];
  const cleanSpan = lastClean - firstClean;
  if (startDegree > 2) {
    ends.push({
      node: chain[0],
      side: 0,
      points: centerline.slice(),
      clean: cleanSpan >= 0 ? firstClean : 0,
      cleanSpan,
    });
  }
  if (endDegree > 2) {
    ends.push({
      node: chain[last],
      side: 1,
      points: centerline.slice().reverse(),
      clean: cleanSpan >= 0 ? last - lastClean : 0,
      cleanSpan,
    });
  }

  // Extend the end by its measured radius along the skeleton tangent.
  function cap(i, sign) {
    const { tx, ty } = measured[i];
    const { x, y, width } = centerline[i];
    const depth = width / 2;
    return {
      x: x + sign * tx * depth,
      y: y + sign * ty * depth,
      width,
      cap: true,
    };
  }
  const end = endDegree <= 1 ? cap(last, 1) : null;
  if (startDegree <= 1) centerline.unshift(cap(0, -1));
  if (end) centerline.push(end);
  return { points: centerline, ends };
}

function alignStrokeJunctions(strokes) {
  const junctions = new Map();
  for (const { ends } of strokes) {
    for (const end of ends) {
      if (!junctions.has(end.node)) junctions.set(end.node, []);
      junctions.get(end.node).push(end);
    }
  }
  for (const ends of junctions.values()) {
    const original = ends[0].points[0];
    let xx = 0;
    let xy = 0;
    let yy = 0;
    let bx = 0;
    let by = 0;
    for (const { points, clean, cleanSpan } of ends) {
      if (cleanSpan < SKELETON_SCALE) continue;
      const a = points[clean];
      const b = points[clean + SKELETON_SCALE];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const length = Math.hypot(dx, dy);
      if (length < SKELETON_SCALE / 2) continue;
      const nx = -dy / length;
      const ny = dx / length;
      const offset = nx * (a.x - original.x) + ny * (a.y - original.y);
      xx += nx * nx;
      xy += nx * ny;
      yy += ny * ny;
      bx += nx * offset;
      by += ny * offset;
    }
    const determinant = xx * yy - xy * xy;
    if (determinant < 0.25) continue;
    // Meet at the best intersection of the incoming centerlines. The thinned
    // junction is a connectivity hint and can be biased toward the wider arm.
    const dx = (yy * bx - xy * by) / determinant;
    const dy = (xx * by - xy * bx) / determinant;
    if (Math.hypot(dx, dy) > SKELETON_SCALE) continue;
    const x = original.x + dx;
    const y = original.y + dy;
    for (const { points, clean } of ends) {
      const anchor = points[clean];
      for (let i = 0; i < clean; i++) {
        const t = i / clean;
        points[i].x = x + (anchor.x - x) * t;
        points[i].y = y + (anchor.y - y) * t;
      }
      points[0].x = x;
      points[0].y = y;
    }
  }
}

function interpolateStrokePoint(a, b, t) {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    width: a.width + (b.width - a.width) * t,
  };
}

function strokeTangents(points, closed) {
  if (points.length <= 2) {
    const a = points[0];
    const b = points.at(-1);
    const angle = Math.atan2(a.y - b.y, b.x - a.x);
    return points.map(() => angle);
  }
  const chain = closed ? points.slice(0, -1) : points;
  const extended = closed ? [...chain, ...chain, ...chain] : chain;
  const lengths = [0];
  for (let i = 1; i < extended.length; i++) {
    const a = extended[i - 1];
    const b = extended[i];
    lengths.push(lengths[i - 1] + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const window = Math.min(1.5 * SKELETON_SCALE, lengths.at(-1) / (closed ? 12 : 4));
  const start = closed ? chain.length : 0;
  let left = 0;
  let right = start;
  const at = (a, b, position) => {
    const range = lengths[b] - lengths[a];
    return interpolateStrokePoint(
      extended[a],
      extended[b],
      range ? (position - lengths[a]) / range : 0,
    );
  };
  return points.map((_, i) => {
    const distance = lengths[start + i];
    const low = Math.max(0, distance - window);
    const high = Math.min(lengths.at(-1), distance + window);
    while (left + 1 < extended.length - 1 && lengths[left + 1] < low) left++;
    while (right < extended.length - 1 && lengths[right] < high) right++;
    const a = at(left, left + 1, low);
    const b = at(Math.max(0, right - 1), right, high);
    return Math.atan2(a.y - b.y, b.x - a.x);
  });
}

function mergeBriefTurns(partitions, closed) {
  const length = ({ points }) => {
    let sum = 0;
    for (let i = 1; i < points.length; i++) {
      sum += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    }
    return sum;
  };
  // A sub-dot excursion that returns to its preceding angle is usually a
  // threshold recrossing on the supersampled skeleton's pixel stair.
  while (partitions.length >= 3) {
    const n = partitions.length;
    let shortest = SKELETON_SCALE / 2;
    let index = -1;
    for (let i = closed ? 0 : 1; i < n - (closed ? 0 : 1); i++) {
      const before = partitions[(i + n - 1) % n];
      const after = partitions[(i + 1) % n];
      if (before.angle !== after.angle) continue;
      const excursion = length(partitions[i]);
      if (excursion < shortest) {
        index = i;
        shortest = excursion;
      }
    }
    if (index < 0) break;
    if (closed && (index === 0 || index === n - 1)) {
      const rotate = (index + n - 1) % n;
      partitions.push(...partitions.splice(0, rotate));
      index = 1;
    }
    const [before, turn, after] = partitions.slice(index - 1, index + 2);
    const points = [...before.points, ...turn.points.slice(1), ...after.points.slice(1)];
    partitions.splice(index - 1, 3, { angle: before.angle, points });
  }
  return partitions;
}

function partitionStroke(points, closed) {
  const angleUnit = Math.PI / 4;
  const direction = (band) => (((band % 4) + 4) % 4) * 45;
  const tangents = strokeTangents(points, closed);
  let previousAngle = tangents[0] / angleUnit;
  let band = Math.floor(previousAngle + 0.5);
  const partitions = [{ angle: direction(band), points: [points[0]] }];
  for (let i = 1; i < points.length; i++) {
    const angle = tangents[i] / angleUnit;
    const unwrapped = angle + 8 * Math.round((previousAngle - angle) / 8);
    const nextBand = Math.floor(unwrapped + 0.5);
    const increment = Math.sign(nextBand - band);
    while (band !== nextBand) {
      const threshold = band + 0.5 * increment;
      const t = Math.max(0, Math.min(1, (threshold - previousAngle) / (unwrapped - previousAngle)));
      const vertex =
        t === 0
          ? points[i - 1]
          : t === 1
            ? points[i]
            : { ...interpolateStrokePoint(points[i - 1], points[i], t), dots: points[i - 1].dots };
      const prev = partitions.at(-1).points;
      if (prev.at(-1) !== vertex) prev.push(vertex);
      band += increment;
      partitions.push({ angle: direction(band), points: [vertex] });
    }
    const current = partitions.at(-1).points;
    if (current.at(-1) !== points[i]) current.push(points[i]);
    previousAngle = unwrapped;
  }
  if (closed && partitions.length > 1 && partitions[0].angle === partitions.at(-1).angle) {
    const first = partitions[0].points;
    const last = partitions.pop().points;
    partitions[0].points = [...last.slice(0, -1), ...first];
  }
  return mergeBriefTurns(partitions, closed);
}

const strokeAxes = {
  0: [1, 0, 0, 1],
  45: [0.5, -0.5, 1, 1],
  90: [0, 1, 1, 0],
  135: [0.5, 0.5, -1, 1],
};

function locateStrokePosition(angle, along, normal) {
  if (angle === 0) return [along, normal];
  if (angle === 90) return [normal, along];
  const slope = angle === 45 ? -1 : 1;
  return [along - (slope * normal) / 2, slope * along + normal / 2];
}

function addStrokeCuts(cuts, a, b, phase) {
  const low = Math.min(a, b);
  const high = Math.max(a, b);
  for (let boundary = Math.floor(low - phase) + 1 + phase; boundary < high; boundary++) {
    cuts.push((boundary - a) / (b - a));
  }
}

function coalesceStrokeProjections(samples, backwards) {
  const result = [];
  const epsilon = 1e-8;
  const start = samples[0].along;
  const end = samples.at(-1).along;
  for (let i = 0; i < samples.length; ) {
    let j = i + 1;
    while (j < samples.length && Math.abs(samples[j].along - samples[i].along) < epsilon) j++;
    const first = samples[i];
    const last = samples[j - 1];
    const dots = (backwards ? first : last).dots;
    if (i === 0) result.push({ ...first, dots });
    else if (j === samples.length) result.push({ ...last, dots });
    else if (first.along > start + epsilon && first.along < end - epsilon) {
      result.push({
        along: first.along,
        normal: (first.normal + last.normal) / 2,
        width: (first.width + last.width) / 2,
        dots,
      });
    }
    i = j;
  }
  return result;
}

function addBandCuts(cuts, a, b, origin, step, count) {
  const low = Math.min(a, b);
  const high = Math.max(a, b);
  if (high - low < 1e-12) return;
  const first = Math.max(1, Math.floor((low - origin) / step) + 1);
  const last = Math.min(count - 1, Math.ceil((high - origin) / step) - 1);
  for (let k = first; k <= last; k++) {
    const boundary = origin + k * step;
    if (boundary > low && boundary < high) cuts.push((boundary - a) / (b - a));
  }
}

function shiftStrokePartition({ angle, points }) {
  const [ux, uy, vx, vy] = strokeAxes[angle];
  const projected = points.map((point) => {
    const x = point.x / SKELETON_SCALE - 0.5;
    const y = point.y / SKELETON_SCALE - 0.5;
    return {
      along: ux * x + uy * y,
      normal: vx * x + vy * y,
      width: point.width / SKELETON_SCALE,
      dots: point.dots,
    };
  });
  const backwards = projected[0].along > projected.at(-1).along;
  if (backwards) projected.reverse();
  // Keep the actual shared endpoint when a pixel step changes only the normal
  // coordinate at the first or last projected position.
  const samples = coalesceStrokeProjections(projected, backwards);
  const end = samples.at(-1).along;
  const runs = [];
  let start = samples[0];
  for (const next of samples.slice(1)) {
    if (next.along <= start.along) continue;
    const length = next.along - start.along;
    // The angular partition owns exactly its projected start/end interval.
    // Ignore subpixel backtracking that goes beyond that interval.
    const limit = Math.min(1, (end - start.along) / length);
    if (limit <= 0) break;
    const dots = backwards ? next.dots : start.dots;
    const segment = {
      u0: start.along,
      u1: start.along + length * limit,
      v0: start.normal,
      v1: start.normal + (next.normal - start.normal) * limit,
      w0: start.width,
      w1: start.width + (next.width - start.width) * limit,
    };
    const currentRun = runs.at(-1);
    if (currentRun?.dots === dots) currentRun.segments.push(segment);
    else runs.push({ dots, segments: [segment] });
    if (limit < 1) break;
    start = next;
  }

  // Divide each constant-width run in continuous coordinates so the skeleton's
  // normal span within each zone stays within 1 dot (±0.5 dot). Dot-grid
  // discretization is deferred entirely to the final rasterization stage.
  const strips = [];
  for (const { dots, segments } of runs) {
    let minV = Infinity;
    let maxV = -Infinity;
    for (const seg of segments) {
      if (seg.v0 < minV) minV = seg.v0;
      if (seg.v1 < minV) minV = seg.v1;
      if (seg.v0 > maxV) maxV = seg.v0;
      if (seg.v1 > maxV) maxV = seg.v1;
    }
    const span = maxV - minV;
    const zoneCount = Math.max(1, Math.ceil(span - 1e-9));
    const step = zoneCount > 1 ? span / zoneCount : 1;
    const runStrips = [];
    for (const seg of segments) {
      const cuts = [0, 1];
      if (zoneCount > 1) addBandCuts(cuts, seg.v0, seg.v1, minV, step, zoneCount);
      cuts.sort((a, b) => a - b);
      const length = seg.u1 - seg.u0;
      for (let i = 1; i < cuts.length; i++) {
        const lo = cuts[i - 1];
        const hi = cuts[i];
        if (hi - lo < 1e-9) continue;
        const middle = (lo + hi) / 2;
        const normal = seg.v0 + (seg.v1 - seg.v0) * middle;
        const zone =
          zoneCount === 1
            ? 0
            : Math.max(0, Math.min(zoneCount - 1, Math.floor((normal - minV) / step)));
        const from = seg.u0 + length * lo;
        const to = seg.u0 + length * hi;
        const widthAtStart = seg.w0 + (seg.w1 - seg.w0) * lo;
        const widthAtEnd = seg.w0 + (seg.w1 - seg.w0) * hi;
        const minWidth = Math.min(widthAtStart, widthAtEnd);
        const maxWidth = Math.max(widthAtStart, widthAtEnd);
        const prev = runStrips.at(-1);
        if (prev?.zone === zone) {
          prev.to = to;
          prev.normalMoment += normal * (to - from);
          prev.maxWidth = Math.max(prev.maxWidth, maxWidth);
          prev.minWidth = Math.min(prev.minWidth, minWidth);
        } else {
          runStrips.push({
            angle,
            from,
            to,
            zone,
            dots,
            minWidth,
            maxWidth,
            normalMoment: normal * (to - from),
          });
        }
      }
    }
    for (const strip of runStrips) {
      const line = strip.normalMoment / (strip.to - strip.from);
      strips.push({
        angle: strip.angle,
        from: strip.from,
        to: strip.to,
        line,
        sourceNormal: line,
        dots: strip.dots,
        minWidth: strip.minWidth,
        maxWidth: strip.maxWidth,
        near: line - strip.dots / 2,
        far: line + strip.dots / 2,
      });
    }
  }
  if (angle === 45 || angle === 135) {
    for (let i = 1; i < strips.length; i++) {
      const before = strips[i - 1];
      const after = strips[i];
      const near = Math.max(before.near, after.near);
      const far = Math.min(before.far, after.far);
      if (before.line !== after.line && near <= far) {
        after.contacts = [locateStrokePosition(angle, after.from, (near + far) / 2)];
      }
    }
  }
  return strips;
}

function buildStrokeStrips(points) {
  const closed =
    points.length > 1 &&
    Math.hypot(points[0].x - points.at(-1).x, points[0].y - points.at(-1).y) < 0.5;
  const partitions = partitionStroke(points, closed);
  const components = partitions.map(shiftStrokePartition);
  function reaches({ angle, from, to, near, far }, x, y) {
    const [ux, uy, vx, vy] = strokeAxes[angle];
    const u = ux * x + uy * y;
    const v = vx * x + vy * y;
    const tolerance = 1e-8;
    return (
      u >= from - tolerance && u <= to + tolerance && v >= near - tolerance && v <= far + tolerance
    );
  }
  for (let i = closed ? 0 : 1; i < components.length; i++) {
    const j = (i + components.length - 1) % components.length;
    if (i === j) continue;
    const vertex = partitions[i].points[0];
    const x = vertex.x / SKELETON_SCALE - 0.5;
    const y = vertex.y / SKELETON_SCALE - 0.5;
    const next = components[i].find((strip) => reaches(strip, x, y));
    if (next && components[j].some((strip) => reaches(strip, x, y))) {
      (next.contacts ??= []).push([x, y]);
    }
  }
  const strips = components.flat();
  if (strips.length) return strips;
  const point = points[Math.floor(points.length / 2)];
  const x = point.x / SKELETON_SCALE - 0.5;
  const y = point.y / SKELETON_SCALE - 0.5;
  const width = point.width / SKELETON_SCALE;
  const { dots } = point;
  return [
    {
      angle: 0,
      from: x - 0.5,
      to: x + 0.5,
      near: y - dots / 2,
      far: y + dots / 2,
      line: y,
      sourceNormal: y,
      dots,
      minWidth: width,
      maxWidth: width,
    },
  ];
}

function strokeStripBounds({ angle, from, to, near, far }) {
  const corners = [
    locateStrokePosition(angle, from, near),
    locateStrokePosition(angle, to, near),
    locateStrokePosition(angle, from, far),
    locateStrokePosition(angle, to, far),
  ];
  return {
    left: Math.floor(Math.min(...corners.map(([x]) => x)) + 0.5),
    right: Math.ceil(Math.max(...corners.map(([x]) => x)) - 0.5),
    top: Math.floor(Math.min(...corners.map(([, y]) => y)) + 0.5),
    bottom: Math.ceil(Math.max(...corners.map(([, y]) => y)) - 0.5),
  };
}

const strokeSampleSize = 8;
const strokeSampleBits = new Uint8Array(256);
for (let i = 1; i < strokeSampleBits.length; i++) {
  strokeSampleBits[i] = strokeSampleBits[i >> 1] + (i & 1);
}

function discretizeStripForRaster(strip) {
  const { angle, from, to, line, dots } = strip;
  const phase = dots % 2 === 0 ? 0.5 : 0;
  const snapped = Math.floor(line - phase + 0.5) + phase;
  return {
    angle,
    from,
    to,
    near: snapped - dots / 2,
    far: snapped + dots / 2,
    contacts: strip.contacts,
  };
}

function rasterizeStrokeStrips(strips, origins) {
  const { left, top, w, h } = origins;
  const detail = strokeSampleSize;
  const coverage = new Uint8Array(w * h * detail);
  const centers = new Uint8Array(w * h);
  const contacts = new Uint8Array(w * h);
  // Discretize each continuous strip onto its nearest integer dot lanes here
  // in the final raster stage, then measure their union via subpixel coverage.
  for (const rawStrip of strips) {
    const strip = discretizeStripForRaster(rawStrip);
    const { angle, from, to, near, far } = strip;
    const [ux, uy, vx, vy] = strokeAxes[angle];
    const box = strokeStripBounds(strip);
    for (const [cx, cy] of strip.contacts ?? []) {
      const x = Math.floor(cx + 0.5) - left;
      const y = Math.floor(cy + 0.5) - top;
      if (x >= 0 && x < w && y >= 0 && y < h) contacts[y * w + x] = 1;
    }
    for (let y = Math.max(top, box.top); y <= Math.min(top + h - 1, box.bottom); y++) {
      for (let x = Math.max(left, box.left); x <= Math.min(left + w - 1, box.right); x++) {
        const index = (y - top) * w + x - left;
        const centerU = ux * x + uy * y;
        const centerV = vx * x + vy * y;
        if (centerU >= from && centerU < to && centerV >= near && centerV < far) centers[index] = 1;
        for (let sy = 0; sy < detail; sy++) {
          const dy = (sy + 0.5) / detail - 0.5;
          const rowU = centerU + uy * dy;
          const rowV = centerV + vy * dy;
          let row = coverage[index * detail + sy];
          for (let sx = 0; sx < detail; sx++) {
            const dx = (sx + 0.5) / detail - 0.5;
            const u = rowU + ux * dx;
            const v = rowV + vx * dx;
            if (u >= from && u < to && v >= near && v < far) row |= 1 << sx;
          }
          coverage[index * detail + sy] = row;
        }
      }
    }
  }
  const on = new Uint8Array(w * h);
  const half = (detail * detail) / 2;
  for (let i = 0; i < on.length; i++) {
    let covered = 0;
    for (let y = 0; y < detail; y++) covered += strokeSampleBits[coverage[i * detail + y]];
    on[i] =
      covered > half || (covered === half && centers[i]) || (covered > 0 && contacts[i]) ? 1 : 0;
  }
  return on;
}

function quantizeStrokeWidth(width, cutoff) {
  return Math.max(1, Math.floor(width - cutoff) + 1);
}

function quantizeStrokeWidths(points, cutoff) {
  const ss = SKELETON_SCALE;
  const result = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const cuts = [0, 1];
    addStrokeCuts(cuts, a.width / ss, b.width / ss, cutoff);
    cuts.sort((a, b) => a - b);
    for (let j = 1; j < cuts.length; j++) {
      const lo = cuts[j - 1];
      const hi = cuts[j];
      const middle = (lo + hi) / 2;
      const width = a.width + (b.width - a.width) * middle;
      const dots = quantizeStrokeWidth(width / ss, cutoff);
      // The integer width belongs to the outgoing interval.
      result.push({ ...(lo === 0 ? a : interpolateStrokePoint(a, b, lo)), dots });
    }
  }
  const last = points.at(-1);
  result.push({ ...last, dots: quantizeStrokeWidth(last.width / ss, cutoff) });

  // Collapse sub-dot width dips/spikes that immediately return to the same
  // integer width on both sides so a single stroke stays visually uniform.
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    let i = 0;
    while (i < result.length - 1) {
      let j = i + 1;
      let runLen = 0;
      while (j < result.length - 1 && result[j].dots === result[i].dots) {
        runLen += Math.hypot(result[j].x - result[j - 1].x, result[j].y - result[j - 1].y);
        j++;
      }
      runLen += Math.hypot(result[j].x - result[j - 1].x, result[j].y - result[j - 1].y);
      if (
        i > 0 &&
        j < result.length - 1 &&
        result[i - 1].dots === result[j].dots &&
        runLen < SKELETON_SCALE
      ) {
        const surrounding = result[i - 1].dots;
        for (let k = i; k < j; k++) result[k].dots = surrounding;
        changed = true;
      }
      i = j;
    }
    if (!changed) break;
  }
  return result;
}

function junctionArmDirection({ points, clean }) {
  const origin = points[0];
  const targetDistance = Math.max(2 * SKELETON_SCALE, clean + SKELETON_SCALE);
  let traveled = 0;
  let sample = points.at(-1);
  for (let i = 1; i < points.length; i++) {
    traveled += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    if (traveled >= targetDistance) {
      sample = points[i];
      break;
    }
  }
  const dx = sample.x - origin.x;
  const dy = sample.y - origin.y;
  const length = Math.hypot(dx, dy);
  return length > 1e-6 ? [dx / length, dy / length] : null;
}

// Reconnect branches that pass straight through a T- or X-junction so a single
// logical stroke (e.g. the horizontal bar of 'ㅜ' or a diagonal of 'X') is not
// split into independently shifted fragments.
function mergeCollinearJunctionStrokes(strokes) {
  const junctions = new Map();
  strokes.forEach(({ ends }, strokeIndex) => {
    for (const end of ends) {
      if (!junctions.has(end.node)) junctions.set(end.node, []);
      junctions.get(end.node).push({ strokeIndex, side: end.side, end });
    }
  });

  const maxCos = -Math.cos(Math.PI / 6); // <= 30 deg bend across junction
  const linkKey = (strokeIndex, side) => strokeIndex * 2 + side;
  const links = new Map();

  for (const arms of junctions.values()) {
    const directed = arms
      .map((arm) => ({ ...arm, dir: junctionArmDirection(arm.end) }))
      .filter((arm) => arm.dir);
    const pairs = [];
    for (let i = 0; i < directed.length; i++) {
      for (let j = i + 1; j < directed.length; j++) {
        const a = directed[i];
        const b = directed[j];
        if (a.strokeIndex === b.strokeIndex) continue;
        const dot = a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1];
        if (dot <= maxCos) pairs.push({ a, b, dot });
      }
    }
    pairs.sort((p, q) => p.dot - q.dot);
    const used = new Set();
    for (const { a, b } of pairs) {
      const ka = linkKey(a.strokeIndex, a.side);
      const kb = linkKey(b.strokeIndex, b.side);
      if (used.has(ka) || used.has(kb) || links.has(ka) || links.has(kb)) continue;
      used.add(ka);
      used.add(kb);
      links.set(ka, { strokeIndex: b.strokeIndex, side: b.side });
      links.set(kb, { strokeIndex: a.strokeIndex, side: a.side });
    }
  }

  const visited = new Uint8Array(strokes.length);
  const merged = [];

  function appendChain(startStroke, enterSide) {
    const combined = [];
    let current = startStroke;
    let side = enterSide;
    while (true) {
      visited[current] = 1;
      const pts = side === 0 ? strokes[current].points : strokes[current].points.slice().reverse();
      if (!combined.length) {
        for (const p of pts) combined.push({ ...p });
      } else {
        const join = combined.at(-1);
        join.width = (join.width + pts[0].width) / 2;
        for (let i = 1; i < pts.length; i++) combined.push({ ...pts[i] });
      }
      const exitSide = 1 - side;
      const next = links.get(linkKey(current, exitSide));
      if (!next) break;
      if (visited[next.strokeIndex]) break;
      current = next.strokeIndex;
      side = next.side;
    }
    merged.push({ points: combined });
  }

  // Walk open chains first (starting from an unpaired endpoint).
  for (let i = 0; i < strokes.length; i++) {
    if (visited[i]) continue;
    const hasStart = links.has(linkKey(i, 0));
    const hasEnd = links.has(linkKey(i, 1));
    if (!hasStart) appendChain(i, 0);
    else if (!hasEnd) appendChain(i, 1);
  }
  // Walk any remaining closed cycles formed by merged strokes.
  for (let i = 0; i < strokes.length; i++) {
    if (!visited[i]) appendChain(i, 0);
  }
  return merged;
}

function buildGlyphStrokeModel(info, cutoff) {
  const { dotW, dotH, dotLeft, dotTop, hiW, mask, outline, distance } = info;
  const { chains, links } = traceSkeleton(mask, hiW);
  const rawStrokes = chains.map((chain) => measureStroke(chain, links, outline, hiW, distance));
  alignStrokeJunctions(rawStrokes);
  const strokes = mergeCollinearJunctionStrokes(rawStrokes);
  const widths = [];
  for (const { points } of strokes) {
    for (const point of points) {
      if (point.cap) continue;
      const width = point.width / SKELETON_SCALE;
      if (width >= 0.45) widths.push(width);
    }
  }
  const glyphCutoff = findWidthValleyCutoff(widths, cutoff, 0.35);
  return {
    dotW,
    dotH,
    dotLeft,
    dotTop,
    strokes: strokes.map(({ points }) => quantizeStrokeWidths(points, glyphCutoff)),
  };
}

function renderGlyphStrokeModel({ dotW, dotH, dotLeft, dotTop, strokes }) {
  const strips = strokes.flatMap(buildStrokeStrips);
  let left = 0;
  let right = dotW;
  let top = 0;
  let bottom = dotH;
  for (const strip of strips) {
    const box = strokeStripBounds(discretizeStripForRaster(strip));
    left = Math.min(left, box.left);
    right = Math.max(right, box.right + 1);
    top = Math.min(top, box.top);
    bottom = Math.max(bottom, box.bottom + 1);
  }
  const w = right - left;
  const h = bottom - top;
  const on = rasterizeStrokeStrips(strips, { left, top, w, h });
  return { w, h, left: dotLeft + left, top: dotTop - top, on };
}

function applyBlueWhiteSkeletonBarrier(info, rendered) {
  const { dotW, dotH, dotLeft, dotTop, hiW, outline } = info;
  const { w, h, left, top, on } = rendered;
  if (!on || !w || !h || !outline) return rendered;

  const ss = SKELETON_SCALE; // 6
  const hiH = dotH * ss;
  // 1. Detect sandwiched white space (holes, jamo gaps, concave bays) on 6x hi-res outline.
  const hasH = new Uint8Array(hiW * hiH);
  for (let y = 0; y < hiH; y++) {
    const row = y * hiW;
    let first = -1;
    let last = -1;
    for (let x = 0; x < hiW; x++) {
      if (outline[row + x]) {
        if (first < 0) first = x;
        last = x;
      }
    }
    if (first >= 0 && last > first) {
      for (let x = first + 1; x < last; x++) {
        if (!outline[row + x]) hasH[row + x] = 1;
      }
    }
  }
  const sandHi = new Uint8Array(hiW * hiH);
  for (let x = 0; x < hiW; x++) {
    let first = -1;
    let last = -1;
    for (let y = 0; y < hiH; y++) {
      if (outline[y * hiW + x]) {
        if (first < 0) first = y;
        last = y;
      }
    }
    for (let y = 0; y < hiH; y++) {
      const idx = y * hiW + x;
      if (outline[idx]) continue;
      if (hasH[idx] || (first >= 0 && y > first && y < last)) sandHi[idx] = 1;
    }
  }

  // 2. Downsample sandwiched white space to 2x grid (3x3 block per cell) & thin to 1px Blue Skeleton.
  const w2 = dotW * 2;
  const h2 = dotH * 2;
  const blue2x = new Uint8Array(w2 * h2);
  for (let y2 = 0; y2 < h2; y2++) {
    const yStart = y2 * 3;
    for (let x2 = 0; x2 < w2; x2++) {
      const xStart = x2 * 3;
      let hit = 0;
      for (let dy = 0; dy < 3 && !hit; dy++) {
        const row = (yStart + dy) * hiW + xStart;
        if (sandHi[row] || sandHi[row + 1] || sandHi[row + 2]) hit = 1;
      }
      blue2x[y2 * w2 + x2] = hit;
    }
  }
  thinGlyph(blue2x, w2, h2);

  // 3. Carve merged/bloated pixels on the Blue White-Skeleton barrier while preserving intact 1px strokes.
  const leftOff = left - dotLeft;
  const topOff = dotTop - top;
  const invCell = 1 / (ss * ss);
  for (let dy = 0; dy < dotH; dy++) {
    const py = dy - topOff;
    if (py < 0 || py >= h) continue;
    for (let dx = 0; dx < dotW; dx++) {
      const px = dx - leftOff;
      if (px < 0 || px >= w) continue;
      const pIdx = py * w + px;
      if (!on[pIdx]) continue;

      // Check if any of the 2x2 subcells in blue2x has a 1px Blue Skeleton pixel.
      const bRow0 = (dy * 2) * w2 + dx * 2;
      const bRow1 = bRow0 + w2;
      if (!blue2x[bRow0] && !blue2x[bRow0 + 1] && !blue2x[bRow1] && !blue2x[bRow1 + 1]) continue;

      let fgCnt = 0;
      let sandCnt = 0;
      const y0 = dy * ss;
      const x0 = dx * ss;
      for (let sy = 0; sy < ss; sy++) {
        const row = (y0 + sy) * hiW + x0;
        for (let sx = 0; sx < ss; sx++) {
          if (outline[row + sx]) fgCnt++;
          if (sandHi[row + sx]) sandCnt++;
        }
      }
      const cov = fgCnt * invCell;
      const sandCov = sandCnt * invCell;
      if (cov >= 0.36 || sandCov < 0.30) continue;

      // Connectivity guard: only carve if clearly empty in vector (<0.18) or inside a merged/thick region (>=4 8-neighbors).
      let nb8 = 0;
      for (let ny = Math.max(0, py - 1); ny <= Math.min(h - 1, py + 1); ny++) {
        for (let nx = Math.max(0, px - 1); nx <= Math.min(w - 1, px + 1); nx++) {
          if ((nx !== px || ny !== py) && on[ny * w + nx]) nb8++;
        }
      }
      if (cov < 0.18 || nb8 >= 4) {
        on[pIdx] = 0;
      }
    }
  }
  return rendered;
}

function rasterizeGlyphSkeleton(g, cutoff, scaledPx) {
  const adv = Math.round(g.advance.x / (64 * SKELETON_SCALE));
  const glyphIndex = g.glyph_index;
  const info = extractGlyphSkeleton(g, scaledPx);
  if (!info) return { glyphIndex, adv, w: 0, h: 0, left: 0, top: 0, on: null };
  const rendered = renderGlyphStrokeModel(buildGlyphStrokeModel(info, cutoff));
  return { glyphIndex, adv, ...applyBlueWhiteSkeletonBarrier(info, rendered) };
}

function pickBundledWeight(fontId, weight) {
  const available = bundledWeights[fontId] ?? [400];
  if (available.includes(weight)) return weight;
  return available.reduce(
    (best, w) => (Math.abs(w - weight) < Math.abs(best - weight) ? w : best),
    400,
  );
}

function createFreeType() {
  return FreeTypeInit({ locateFile: () => "/freetype.wasm?v=2" });
}

export async function ensureFreeTypeFont(fontId, weight) {
  const actualWeight = pickBundledWeight(fontId, weight);
  const key = `${fontId}-${actualWeight}`;
  if (faceCache.has(key)) return faceCache.get(key);
  const promise = (async () => {
    const resp = await fetch(`/caption-${fontId}-${actualWeight}.woff2?v=5`);
    if (!resp.ok) throw new Error(`Font fetch failed: ${key}`);
    const bytes = new Uint8Array(await resp.arrayBuffer());
    const engine = (ftPromise ??= createFreeType());
    let ft = await engine;
    let faces = ft.LoadFontFromBytes(bytes);
    // Decoded WOFF2 faces can fill the bundled WASM heap. Keep existing
    // faces on their original engine and load new faces on a fresh one.
    if (!faces?.length && ft.HEAPU8.byteLength >= FREETYPE_HEAP_LIMIT) {
      if (ftPromise === engine) ftPromise = createFreeType();
      ft = await ftPromise;
      faces = ft.LoadFontFromBytes(bytes);
    }
    if (!faces?.length) throw new Error(`FreeType could not load ${key}`);
    return { ft, family: faces[0].family_name, style: faces[0].style_name, actualWeight };
  })();
  faceCache.set(key, promise);
  try {
    return await promise;
  } catch (err) {
    faceCache.delete(key);
    throw err;
  }
}

export function getLoadedFreeTypeFace(fontId, weight) {
  const actualWeight = pickBundledWeight(fontId, weight);
  const key = `${fontId}-${actualWeight}`;
  const entry = faceCache.get(key);
  return entry && entry._resolved ? entry._resolved : null;
}

export async function resolveFreeTypeFace(fontId, weight) {
  const actualWeight = pickBundledWeight(fontId, weight);
  const key = `${fontId}-${actualWeight}`;
  const face = await ensureFreeTypeFont(fontId, weight);
  const entry = faceCache.get(key);
  if (entry) entry._resolved = face;
  return face;
}

const isEmojiCluster = (ch) =>
  ch.length > 2 || /\p{Extended_Pictographic}/u.test(ch) || ch.includes("\uFE0F");

export function clearFreeTypeGlyphCache() {
  glyphCache.clear();
}

export function renderLineFreeType({
  text,
  clusters,
  fontId,
  bitmap = false,
  weight,
  sizePx,
  align,
  mode = "mono",
  width,
  lineRows,
  baseline,
  inset,
  bits,
  offset,
  stride,
  ctx,
  dither,
  captionEdits,
}) {
  const face = getLoadedFreeTypeFace(fontId, weight);
  if (!face) return false;
  const { ft } = face;

  const fauxBold = weight >= 700 && face.actualWeight < 700;
  const scaledPx = Math.max(1, Math.round(sizePx * (fontScale[fontId] ?? 1)));
  // Pixel-grid bitmap fonts always use crisp 1-bit MONO mode without hinting
  // so FreeType's autohinter never shifts hand-aligned pixel outlines.
  const isBitmap = Boolean(bitmap);
  const effectiveMode = isBitmap ? "mono" : mode;
  const isSkeleton = effectiveMode === "skeleton";
  const isLight = effectiveMode === "light";

  const codeSet = new Set();
  for (const ch of clusters) {
    if (!isEmojiCluster(ch)) {
      const cp = ch.codePointAt(0);
      if (cp !== undefined && ch === String.fromCodePoint(cp)) codeSet.add(cp);
    }
  }

  let glyphs = new Map();
  let widthCutoff = 0;
  if (isSkeleton) {
    widthCutoff = getFontWidthCutoff(ft, face, fontId, scaledPx);
    if (glyphCache.size >= 4000) glyphCache.clear();
    const missing = [...codeSet].filter(
      (cp) => !glyphCache.has(`${fontId}-${face.actualWeight}-${scaledPx}-${cp}`),
    );
    if (missing.length) {
      ft.SetFont(face.family, face.style);
      ft.SetPixelSize(0, scaledPx * SKELETON_SCALE);
      glyphs = ft.LoadGlyphs(missing, ft.FT_LOAD_RENDER | ft.FT_LOAD_NO_HINTING);
    } else {
      ft.SetFont(face.family, face.style);
      ft.SetPixelSize(0, scaledPx * SKELETON_SCALE);
    }
  } else {
    ft.SetFont(face.family, face.style);
    ft.SetPixelSize(0, scaledPx);
    const loadFlags = isLight
      ? ft.FT_LOAD_RENDER | ft.FT_LOAD_TARGET_LIGHT
      : ft.FT_LOAD_RENDER |
        ft.FT_LOAD_TARGET_MONO |
        ft.FT_LOAD_MONOCHROME |
        (isBitmap ? ft.FT_LOAD_NO_HINTING : 0);
    glyphs = codeSet.size ? ft.LoadGlyphs([...codeSet], loadFlags) : new Map();
  }

  // Compute cluster runs with exact FreeType advances + kerning.
  const runs = [];
  let totalW = 0;
  let prevIdx = 0;
  for (const ch of clusters) {
    const cp = !isEmojiCluster(ch) ? ch.codePointAt(0) : undefined;
    const singleCp = cp !== undefined && ch === String.fromCodePoint(cp);
    if (isSkeleton && singleCp) {
      const cacheKey = `${fontId}-${face.actualWeight}-${scaledPx}-${cp}`;
      let cached = glyphCache.get(cacheKey);
      if (!cached) {
        const g = glyphs.get(cp);
        if (g && g.glyph_index !== 0) {
          cached = rasterizeGlyphSkeleton(g, widthCutoff, scaledPx);
          glyphCache.set(cacheKey, cached);
        }
      }
      if (cached && cached.glyphIndex !== 0) {
        let kern = 0;
        if (prevIdx) {
          const kv = ft.GetKerning(prevIdx, cached.glyphIndex, 0);
          kern = kv ? Math.round((kv.x >> 6) / SKELETON_SCALE) : 0;
        }
        totalW += kern;
        const adv = cached.adv + (fauxBold ? 1 : 0);
        runs.push({ kind: "skeleton", glyph: cached, x: totalW, adv });
        totalW += adv;
        prevIdx = cached.glyphIndex;
        continue;
      }
    } else if (!isSkeleton && singleCp) {
      const glyph = glyphs.get(cp);
      if (glyph && glyph.glyph_index !== 0) {
        let kern = 0;
        if (prevIdx) {
          const kv = ft.GetKerning(prevIdx, glyph.glyph_index, 0);
          kern = kv ? kv.x >> 6 : 0;
        }
        totalW += kern;
        const adv = (glyph.advance.x >> 6) + (fauxBold ? 1 : 0);
        runs.push({ kind: "ft", glyph, x: totalW, adv });
        totalW += adv;
        prevIdx = glyph.glyph_index;
        continue;
      }
    }
    const adv = Math.round(ctx.measureText(ch).width);
    runs.push({ kind: "fallback", ch, x: totalW, adv });
    totalW += adv;
    prevIdx = 0;
  }

  const startX =
    align === "left"
      ? inset
      : align === "right"
        ? Math.round(width - inset - totalW)
        : Math.round((width - totalW) / 2);

  // 1. Stamp crisp 1-bit bitmaps directly into packed bits.
  let hasFallback = false;
  for (const run of runs) {
    if (run.kind === "fallback") {
      hasFallback = true;
      continue;
    }
    if (run.kind === "skeleton") {
      const { w: bw, h: bh, left, top, on } = run.glyph;
      if (!on || !bw || !bh) continue;
      const gx = startX + run.x + left;
      const gy = baseline - top;
      for (let by = 0; by < bh; by++) {
        const py = gy + by;
        if (py < 0 || py >= lineRows) continue;
        const rowOff = offset + py * stride;
        const srcRow = by * bw;
        for (let bx = 0; bx < bw; bx++) {
          if (on[srcRow + bx]) {
            const px = gx + bx;
            if (px >= 0 && px < width) bits[rowOff + (px >> 3)] |= 128 >> (px & 7);
            if (fauxBold && px + 1 >= 0 && px + 1 < width) {
              bits[rowOff + ((px + 1) >> 3)] |= 128 >> ((px + 1) & 7);
            }
          }
        }
      }
      continue;
    }
    const { glyph } = run;
    const bmp = glyph.bitmap;
    if (!bmp || !bmp.imagedata || !bmp.width || !bmp.rows) continue;
    const gx = startX + run.x + glyph.bitmap_left;
    const gy = baseline - glyph.bitmap_top;
    const data = bmp.imagedata.data;
    const bw = bmp.width;
    const bh = bmp.rows;
    for (let by = 0; by < bh; by++) {
      const py = gy + by;
      if (py < 0 || py >= lineRows) continue;
      const rowOff = offset + py * stride;
      for (let bx = 0; bx < bw; bx++) {
        const a = data[(by * bw + bx) * 4 + 3];
        let on = a > 127;
        if (isLight && !on && a >= 72) {
          // Preserve thin strokes (serifs / pen lines) at local alpha ridges
          // so vertical-only light hinting doesn't break delicate glyphs.
          const l = bx > 0 ? data[(by * bw + bx - 1) * 4 + 3] : 0;
          const r = bx + 1 < bw ? data[(by * bw + bx + 1) * 4 + 3] : 0;
          const u = by > 0 ? data[((by - 1) * bw + bx) * 4 + 3] : 0;
          const d = by + 1 < bh ? data[((by + 1) * bw + bx) * 4 + 3] : 0;
          const hRidge = a >= l && a >= r && l <= 127 && r <= 127;
          const vRidge = a >= u && a >= d && u <= 127 && d <= 127;
          on = hRidge || vRidge;
        }
        if (on) {
          const px = gx + bx;
          if (px >= 0 && px < width) bits[rowOff + (px >> 3)] |= 128 >> (px & 7);
          if (fauxBold && px + 1 >= 0 && px + 1 < width) {
            bits[rowOff + ((px + 1) >> 3)] |= 128 >> ((px + 1) & 7);
          }
        }
      }
    }
  }

  // 2. Composite color emojis / missing symbols via photo JJN + blue-noise dither.
  if (hasFallback) {
    ctx.textAlign = "left";
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, width, lineRows);
    ctx.fillStyle = "black";
    for (const run of runs) {
      if (run.kind === "fallback") ctx.fillText(run.ch, startX + run.x, baseline);
    }
    const lineBits = dither(ctx.getImageData(0, 0, width, lineRows), captionEdits);
    for (let p = 0; p < width * lineRows; p++) {
      if (lineBits[p >> 3] & (128 >> (p & 7))) bits[offset + (p >> 3)] |= 128 >> (p & 7);
    }
  }
  return true;
}
