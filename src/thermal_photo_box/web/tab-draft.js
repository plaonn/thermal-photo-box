// The manifest belongs to one tab. Duplicating a tab copies its manifest, while
// both copies can safely read the same immutable photo originals.
const manifestKey = "receipt-studio.draft.v1";
const cookieKey = "receipt_studio_session_" + (location.port || "default");
const graceMs = 30 * 24 * 60 * 60 * 1000;
const knownSources = new Set();
let connection;
let maintenanceStarted = false;
let lastManifest;
let saving;

export function newSourceId() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) =>
    n.toString(16).padStart(8, "0"),
  ).join("");
}

function sessionGeneration() {
  function read() {
    return document.cookie
      .split("; ")
      .find((item) => item.startsWith(cookieKey + "="))
      ?.slice(cookieKey.length + 1);
  }
  try {
    const current = read();
    if (current) return current;
    document.cookie = cookieKey + "=" + newSourceId() + "; Path=/; SameSite=Lax";
    return read() || null;
  } catch {
    return null;
  }
}

function database() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const request = indexedDB.open("receipt-studio-drafts", 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore("photos").createIndex("generation", "generation");
        db.createObjectStore("sessions");
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          connection = null;
          knownSources.clear();
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch((error) => {
      connection = null;
      throw error;
    });
  }
  return connection;
}

function completed(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error("사진 저장소 작업이 중단되었습니다."));
  });
}

// Closing and discarding a tab are indistinguishable to its page. Never age out
// a live browser session. Once its session cookie is gone, leave restored tabs
// a grace period to reclaim their originals before collecting the old generation.
async function collectPreviousSessions(generation) {
  if (!generation || maintenanceStarted) return;
  maintenanceStarted = true;
  const db = await database();
  const tx = db.transaction(["sessions", "photos"], "readwrite");
  const sessions = tx.objectStore("sessions");
  const photos = tx.objectStore("photos");
  const now = Date.now();
  sessions.put(0, generation);
  const cursor = sessions.openCursor();
  cursor.onsuccess = () => {
    const row = cursor.result;
    if (!row) return;
    if (row.key !== generation) {
      if (!row.value) row.update(now);
      else if (now - row.value > graceMs) {
        const keys = photos.index("generation").openKeyCursor(row.key);
        keys.onsuccess = () => {
          const key = keys.result;
          if (key) {
            photos.delete(key.primaryKey);
            key.continue();
          }
        };
        row.delete();
      }
    }
    row.continue();
  };
  await completed(tx);
}

async function restore() {
  const raw = sessionStorage.getItem(manifestKey);
  const generation = sessionGeneration();
  let result = null;
  if (raw !== null) {
    const { version, state, ids } = JSON.parse(raw);
    if (version !== 1 || !state || !Array.isArray(ids) || ids.some((id) => typeof id !== "string"))
      throw new Error("탭의 작업 정보를 읽을 수 없습니다.");
    const sources = new Map();
    if (ids.length) {
      const db = await database();
      const tx = db.transaction("photos", "readwrite");
      const photos = tx.objectStore("photos");
      for (const id of ids) {
        const read = photos.get(id);
        read.onsuccess = () => {
          const entry = read.result;
          if (!(entry?.blob instanceof Blob)) return;
          sources.set(id, entry.blob);
          if (generation && entry.generation !== generation)
            photos.put({ generation, blob: entry.blob }, id);
        };
      }
      await completed(tx);
      if (sources.size !== ids.length)
        throw new Error("탭에서 복구할 원본 사진을 찾을 수 없습니다.");
      for (const id of ids) knownSources.add(id);
    }
    lastManifest = raw;
    result = { state, sources };
  }
  // A blocked or quota-limited cleanup must not prevent returning the draft.
  void collectPreviousSessions(generation).catch(() => {});
  return result;
}

function commit(raw) {
  if (raw === lastManifest) return;
  sessionStorage.setItem(manifestKey, raw);
  lastManifest = raw;
}

async function save(state, sources) {
  const entries = Array.from(sources);
  if (entries.some(([id, blob]) => typeof id !== "string" || !(blob instanceof Blob)))
    throw new Error("저장할 원본 사진을 확인할 수 없습니다.");
  const raw = JSON.stringify({ version: 1, state, ids: entries.map(([id]) => id) });
  // Once originals are durable, most edits only change a small tab-local string.
  if (!saving && entries.every(([id]) => knownSources.has(id))) {
    commit(raw);
    return;
  }
  const previous = saving;
  const write = async () => {
    if (previous) await previous.catch(() => {});
    const additions = entries.filter(([id]) => !knownSources.has(id));
    if (additions.length) {
      const generation = sessionGeneration() || "cookies-unavailable";
      const db = await database();
      const tx = db.transaction(["photos", "sessions"], "readwrite");
      const photos = tx.objectStore("photos");
      tx.objectStore("sessions").put(0, generation);
      for (const [id, blob] of additions) photos.add({ generation, blob }, id);
      await completed(tx);
      for (const [id] of additions) knownSources.add(id);
    }
    commit(raw);
  };
  const current = (saving = write());
  try {
    await current;
  } finally {
    if (saving === current) saving = null;
  }
}

// Forget this browser's drafts, for sign-out on a shared device.
async function clear() {
  await saving?.catch(() => {});
  sessionStorage.removeItem(manifestKey);
  lastManifest = undefined;
  const db = await connection?.catch(() => null);
  db?.close();
  connection = null;
  knownSources.clear();
  await new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase("receipt-studio-drafts");
    request.onsuccess = request.onblocked = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

export const tabDraft = { restore, save, clear };
