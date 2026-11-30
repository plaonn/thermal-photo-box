"""Per-account saved editor states: state.json, photo JPEGs and a thumbnail."""
import json
from pathlib import Path
import re
import secrets
import shutil
import struct
import threading
import time

MAX_SLOTS = 10
MAX_PHOTOS = 24
MAX_SLOT_BYTES = 20 * 1024 * 1024
MAX_MANIFEST_BYTES = 1024 * 1024
MAX_TOTAL_BYTES = 500 * 1024 * 1024
MIN_FREE_BYTES = 500 * 1024 * 1024
MAX_UPLOAD_BYTES = 4 + MAX_MANIFEST_BYTES + MAX_SLOT_BYTES

SLOT_ID = r"[0-9a-f]{16}"
PHOTO_ID = r"[0-9a-f]{32}"


class SlotError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def _invalid():
    return SlotError(400, "저장할 작업 형식이 올바르지 않습니다.")


def parse_upload(body):
    """Split an upload into (state, photo list, files). Layout: u32 length, manifest, blobs."""
    if len(body) < 4:
        raise _invalid()
    (length,) = struct.unpack(">I", body[:4])
    if length > MAX_MANIFEST_BYTES or 4 + length > len(body):
        raise _invalid()
    try:
        manifest = json.loads(body[4:4 + length].decode("utf-8"))
        state, photos, thumb_size = manifest["state"], manifest["photos"], manifest["thumbSize"]
        referenced = {record["sourceId"] for record in state["instant"]}
        referenced |= {record["sourceId"] for record in state["fourcut"]["photos"] if record}
        entries = [(p["id"], p["size"], p.get("exif")) for p in photos]
        if (state["version"] != 1 or state["mode"] not in ("instant", "fourcut")
                or len(state["fourcut"]["photos"]) != 4):
            raise _invalid()
    except (ValueError, KeyError, TypeError, AttributeError, RecursionError):
        raise _invalid() from None
    if len(entries) > MAX_PHOTOS:
        raise SlotError(413, f"슬롯 하나에는 사진을 {MAX_PHOTOS}장까지 저장할 수 있습니다.")
    ids = [name for name, _, _ in entries]
    if (len(set(ids)) != len(ids) or set(ids) != referenced
            or not all(isinstance(name, str) and re.fullmatch(PHOTO_ID, name) for name in ids)):
        raise _invalid()
    sizes = [thumb_size] + [size for _, size, _ in entries]
    if not all(type(size) is int and size > 0 for size in sizes):
        raise _invalid()
    if sum(sizes) != len(body) - 4 - length:
        raise _invalid()
    if sum(sizes) + length > MAX_SLOT_BYTES:
        raise SlotError(413, "슬롯 하나의 용량 한도 20MB를 넘습니다. 사진 수를 줄여 주세요.")
    files, offset = {}, 4 + length
    for name, size in zip(["thumb"] + ids, sizes):
        data = body[offset:offset + size]
        if not data.startswith(b"\xff\xd8\xff"):
            raise _invalid()
        files[f"{name}.jpg"] = data
        offset += size
    return state, [{"id": name, "exif": exif} for name, _, exif in entries], files


def _size(directory):
    return sum(path.stat().st_size for path in directory.rglob("*") if path.is_file())


class SlotStore:
    def __init__(self, state_dir):
        self.root = Path(state_dir) / "slots"
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.lock = threading.Lock()
        self._recover()

    def _recover(self):
        """Finish or undo a save that was interrupted."""
        for old in self.root.glob("*/.old-*"):
            target = old.with_name(old.name[len(".old-"):])
            if target.exists():
                shutil.rmtree(old)
            else:
                old.rename(target)
        for partial in self.root.glob("*/.tmp-*"):
            shutil.rmtree(partial)

    def _slot(self, user_id, slot_id):
        directory = self.root / user_id / slot_id
        if not re.fullmatch(SLOT_ID, slot_id) or not directory.is_dir():
            raise SlotError(404, "슬롯을 찾을 수 없습니다.")
        return directory

    def _slots(self, user_id):
        home = self.root / user_id
        if not home.is_dir():
            return []
        return [d for d in home.iterdir() if d.is_dir() and re.fullmatch(SLOT_ID, d.name)]

    def list(self, user_id):
        with self.lock:
            entries = [{"id": d.name, **json.loads((d / "meta.json").read_text("utf-8"))}
                       for d in self._slots(user_id)]
        return sorted(entries, key=lambda entry: entry["savedAt"], reverse=True)

    def save(self, user_id, body, slot_id=None):
        state, photos, files = parse_upload(body)
        document = json.dumps({"state": state, "photos": photos}, ensure_ascii=False)
        files["state.json"] = document.encode("utf-8", "replace")
        meta = {"savedAt": int(time.time() * 1000), "mode": state["mode"],
                "photoCount": len(photos)}
        files["meta.json"] = json.dumps(meta).encode()
        size = sum(len(data) for data in files.values())
        with self.lock:
            replaced = 0
            if slot_id is None:
                if len(self._slots(user_id)) >= MAX_SLOTS:
                    raise SlotError(409, f"슬롯 {MAX_SLOTS}개가 모두 찼습니다. 덮어쓰거나 삭제하세요.")
                slot_id = secrets.token_hex(8)
            else:
                replaced = _size(self._slot(user_id, slot_id))
            if _size(self.root) - replaced + size > MAX_TOTAL_BYTES:
                raise SlotError(507, "서버의 슬롯 저장 공간이 가득 찼습니다.")
            # The old copy stays until the new one is in place, so both need room.
            if shutil.disk_usage(self.root).free - size < MIN_FREE_BYTES:
                raise SlotError(507, "서버의 디스크 여유 공간이 부족합니다.")
            home = self.root / user_id
            home.mkdir(mode=0o700, exist_ok=True)
            partial = home / f".tmp-{slot_id}"
            target = home / slot_id
            old = home / f".old-{slot_id}"
            try:
                partial.mkdir(mode=0o700)
                for name, data in files.items():
                    (partial / name).write_bytes(data)
                if target.exists():
                    target.rename(old)
                try:
                    partial.rename(target)
                except OSError:
                    if old.exists():
                        old.rename(target)
                    raise
            except OSError:
                raise SlotError(500, "슬롯을 저장하지 못했습니다.") from None
            finally:
                shutil.rmtree(partial, ignore_errors=True)
            shutil.rmtree(old, ignore_errors=True)
        return {"id": slot_id, **meta}

    def read(self, user_id, slot_id, name):
        with self.lock:
            path = self._slot(user_id, slot_id) / name
            if not path.is_file():
                raise SlotError(404, "슬롯 파일을 찾을 수 없습니다.")
            return path.read_bytes()

    def delete(self, user_id, slot_id):
        with self.lock:
            shutil.rmtree(self._slot(user_id, slot_id))
