"""Accounts, sessions and one-time password setup links for the web service.

Run as a command on the server to create the first administrator, or to recover one:

    python3 -m thermal_photo_box.accounts --state-dir DIR --public-origin URL create-admin NAME
    python3 -m thermal_photo_box.accounts --state-dir DIR --public-origin URL reset NAME
"""
import argparse
from contextlib import contextmanager
import hashlib
import hmac
import os
from pathlib import Path
import re
import secrets
import sqlite3
import threading
import time
import unicodedata

ROLES = ("admin", "family")
SESSION_SECONDS = 90 * 24 * 3600
LINK_SECONDS = 72 * 3600
TOUCH_SECONDS = 3600
PASSWORD_MIN = 10
PASSWORD_MAX = 128
SCRYPT_LOG_N, SCRYPT_R, SCRYPT_P = 14, 8, 1

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL,
    password TEXT,
    disabled INTEGER NOT NULL DEFAULT 0,
    created REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    created REAL NOT NULL,
    last_used REAL NOT NULL,
    user_agent TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS setup_links (
    user_id TEXT PRIMARY KEY REFERENCES users(id),
    token_hash TEXT NOT NULL UNIQUE,
    expires REAL NOT NULL
);
"""


class AccountError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def normalize_username(value):
    if not isinstance(value, str):
        return ""
    return unicodedata.normalize("NFC", value).strip().lower()


def check_username(value):
    name = normalize_username(value)
    if not re.fullmatch(r"[0-9a-z가-힣_.-]{2,20}", name):
        raise AccountError(400, "아이디는 2~20자의 한글·영문·숫자와 _ . - 만 쓸 수 있습니다.")
    return name


def check_password(value):
    if not isinstance(value, str) or not PASSWORD_MIN <= len(value) <= PASSWORD_MAX:
        raise AccountError(400, f"비밀번호는 {PASSWORD_MIN}자 이상 {PASSWORD_MAX}자 이하여야 합니다.")
    return value


def token_hash(token):
    return hashlib.sha256(token.encode("utf-8", "replace")).hexdigest()


# One derivation takes about 16 MiB and most of a second on the Pi, so they run one at
# a time and only a few requests may wait for their turn.
_derive_lock = threading.Lock()
_derive_queue = threading.BoundedSemaphore(6)


def _derive(password, salt, log_n, r, p):
    if not _derive_queue.acquire(blocking=False):
        raise AccountError(429, "요청이 많습니다. 잠시 후 다시 시도하세요.")
    try:
        with _derive_lock:
            return hashlib.scrypt(unicodedata.normalize("NFC", password).encode("utf-8", "replace"),
                                  salt=salt, n=1 << log_n, r=r, p=p, maxmem=1 << 26, dklen=32)
    finally:
        _derive_queue.release()


def hash_password(password):
    salt = secrets.token_bytes(16)
    digest = _derive(password, salt, SCRYPT_LOG_N, SCRYPT_R, SCRYPT_P)
    return f"scrypt${SCRYPT_LOG_N}${SCRYPT_R}${SCRYPT_P}${salt.hex()}${digest.hex()}"


def verify_password(password, stored):
    _, log_n, r, p, salt, digest = stored.split("$")
    actual = _derive(password, bytes.fromhex(salt), int(log_n), int(r), int(p))
    return hmac.compare_digest(actual, bytes.fromhex(digest))


class Throttle:
    """Sliding-window attempt limits. An attempt counts before its password is checked."""

    WINDOW = 15 * 60
    PER_ACCOUNT = 5
    PER_ADDRESS = 20

    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.lock = threading.Lock()
        self.attempts = {}

    def _recent(self, key, now):
        recent = [t for t in self.attempts.get(key, ()) if now - t < self.WINDOW]
        if recent:
            self.attempts[key] = recent
        else:
            self.attempts.pop(key, None)
        return recent

    def attempt(self, address, username):
        with self.lock:
            now = self.clock()
            if len(self.attempts) > 1024:
                for key in list(self.attempts):
                    self._recent(key, now)
            if (len(self._recent((address, username), now)) >= self.PER_ACCOUNT
                    or len(self._recent((address,), now)) >= self.PER_ADDRESS):
                raise AccountError(429, "로그인 시도가 너무 많습니다. 15분 뒤 다시 시도하세요.")
            for key in ((address, username), (address,)):
                self.attempts.setdefault(key, []).append(now)

    def succeeded(self, address, username):
        with self.lock:
            self.attempts.pop((address, username), None)
            if self.attempts.get((address,)):
                self.attempts[(address,)].pop()


class Accounts:
    def __init__(self, state_dir, clock=time.time):
        directory = Path(state_dir)
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.path = directory / "accounts.sqlite3"
        self.clock = clock
        self.lock = threading.RLock()
        self.throttle = Throttle()
        with self._db() as db:
            db.executescript(SCHEMA)
        os.chmod(self.path, 0o600)
        self._dummy = None

    @contextmanager
    def _db(self):
        # A connection per operation lets the account command run beside the service.
        with self.lock:
            db = sqlite3.connect(self.path, timeout=10)
            db.row_factory = sqlite3.Row
            try:
                with db:
                    yield db
            finally:
                db.close()

    # Sessions

    def _new_session(self, db, user_id, user_agent):
        token = secrets.token_urlsafe(32)
        now = self.clock()
        db.execute("DELETE FROM sessions WHERE last_used < ?", (now - SESSION_SECONDS,))
        db.execute("INSERT INTO sessions VALUES (?, ?, ?, ?, ?)",
                   (token_hash(token), user_id, now, now, (user_agent or "")[:200]))
        return token

    def session_user(self, token):
        if not token:
            return None
        digest = token_hash(token)
        now = self.clock()
        with self._db() as db:
            row = db.execute(
                "SELECT u.id, u.username, u.role, s.last_used FROM sessions s "
                "JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND u.disabled = 0",
                (digest,)).fetchone()
            if row is None or now - row["last_used"] > SESSION_SECONDS:
                return None
            if now - row["last_used"] > TOUCH_SECONDS:
                db.execute("UPDATE sessions SET last_used = ? WHERE token_hash = ?", (now, digest))
        return {"id": row["id"], "username": row["username"], "role": row["role"]}

    def logout(self, token):
        with self._db() as db:
            db.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash(token),))

    def login(self, username, password, address, user_agent):
        name = normalize_username(username)[:40]
        failed = AccountError(401, "아이디 또는 비밀번호가 맞지 않습니다.")
        self.throttle.attempt(address, name)
        if not isinstance(password, str) or not 0 < len(password) <= PASSWORD_MAX:
            raise failed
        with self._db() as db:
            row = db.execute("SELECT * FROM users WHERE username = ?", (name,)).fetchone()
        usable = row is not None and row["password"] and not row["disabled"]
        if not usable and self._dummy is None:
            self._dummy = hash_password(secrets.token_urlsafe(16))
        # Unknown accounts cost the same derivation, so timing does not list user names.
        matched = verify_password(password, row["password"] if usable else self._dummy)
        if not (usable and matched):
            raise failed
        with self._db() as db:
            current = db.execute("SELECT password, disabled FROM users WHERE id = ?",
                                 (row["id"],)).fetchone()
            # A reset or block may have happened while the password was being checked.
            if current["disabled"] or current["password"] != row["password"]:
                raise failed
            token = self._new_session(db, row["id"], user_agent)
        self.throttle.succeeded(address, name)
        return token

    # Setup links

    def _new_link(self, db, user_id):
        token = secrets.token_urlsafe(32)
        db.execute("INSERT OR REPLACE INTO setup_links VALUES (?, ?, ?)",
                   (user_id, token_hash(token), self.clock() + LINK_SECONDS))
        return token

    def _link_user(self, db, code):
        if not isinstance(code, str) or not 0 < len(code) <= 100:
            return None
        return db.execute(
            "SELECT u.id, u.username FROM setup_links l JOIN users u ON u.id = l.user_id "
            "WHERE l.token_hash = ? AND l.expires > ? AND u.disabled = 0",
            (token_hash(code), self.clock())).fetchone()

    def _invalid_link(self):
        return AccountError(404, "이미 사용했거나 만료된 링크입니다. 관리자에게 새 링크를 요청하세요.")

    def link_username(self, code):
        with self._db() as db:
            row = self._link_user(db, code)
        if row is None:
            raise self._invalid_link()
        return row["username"]

    def complete_setup(self, code, password, user_agent):
        self.link_username(code)  # Reject bad codes before the costly derivation.
        stored = hash_password(check_password(password))
        with self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            row = self._link_user(db, code)
            if row is None:
                raise self._invalid_link()
            db.execute("DELETE FROM setup_links WHERE user_id = ?", (row["id"],))
            db.execute("UPDATE users SET password = ? WHERE id = ?", (stored, row["id"]))
            db.execute("DELETE FROM sessions WHERE user_id = ?", (row["id"],))
            return self._new_session(db, row["id"], user_agent)

    # Administration

    def list_users(self):
        with self._db() as db:
            rows = db.execute(
                "SELECT u.*, l.expires FROM users u LEFT JOIN setup_links l ON l.user_id = u.id "
                "ORDER BY u.created").fetchall()
        now = self.clock()
        return [{
            "id": row["id"], "username": row["username"], "role": row["role"],
            "status": "disabled" if row["disabled"] else "active" if row["password"] else "pending",
            "linkValid": bool(row["expires"] and row["expires"] > now),
        } for row in rows]

    def create_user(self, username, role="family"):
        name = check_username(username)
        if role not in ROLES:
            raise AccountError(400, "알 수 없는 역할입니다.")
        user_id = secrets.token_hex(8)
        with self._db() as db:
            try:
                db.execute("INSERT INTO users VALUES (?, ?, ?, NULL, 0, ?)",
                           (user_id, name, role, self.clock()))
            except sqlite3.IntegrityError:
                raise AccountError(409, "이미 있는 아이디입니다.") from None
            return user_id, self._new_link(db, user_id)

    def _managed(self, db, user_id, allow_admin):
        row = db.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        if row is None:
            raise AccountError(404, "계정을 찾을 수 없습니다.")
        if row["role"] == "admin" and not allow_admin:
            raise AccountError(403, "관리자 계정은 서버에서만 바꿀 수 있습니다.")
        return row

    def reset(self, user_id, allow_admin=False):
        """Forget the password and every login at once, and issue a new setup link."""
        with self._db() as db:
            if self._managed(db, user_id, allow_admin)["disabled"]:
                raise AccountError(409, "비활성화한 계정은 먼저 다시 활성화하세요.")
            db.execute("UPDATE users SET password = NULL WHERE id = ?", (user_id,))
            db.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
            return self._new_link(db, user_id)

    def set_disabled(self, user_id, disabled, allow_admin=False):
        with self._db() as db:
            self._managed(db, user_id, allow_admin)
            db.execute("UPDATE users SET disabled = ? WHERE id = ?", (int(disabled), user_id))
            if disabled:
                db.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
                db.execute("DELETE FROM setup_links WHERE user_id = ?", (user_id,))

    def find(self, username):
        with self._db() as db:
            row = db.execute("SELECT id FROM users WHERE username = ?",
                             (normalize_username(username),)).fetchone()
        return row["id"] if row else None


def setup_url(public_origin, code):
    # The code sits in the fragment: browsers and link previews never send it in a request.
    return f"{public_origin}/setup#{code}"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--state-dir", required=True)
    parser.add_argument("--public-origin", required=True)
    parser.add_argument("command", choices=("create-admin", "reset"))
    parser.add_argument("username")
    args = parser.parse_args(argv)
    os.umask(0o077)
    accounts = Accounts(args.state_dir)
    try:
        if args.command == "create-admin":
            _, code = accounts.create_user(args.username, "admin")
        else:
            user_id = accounts.find(args.username)
            if user_id is None:
                raise AccountError(404, "계정을 찾을 수 없습니다.")
            code = accounts.reset(user_id, allow_admin=True)
    except AccountError as error:
        parser.exit(1, error.message + "\n")
    print("72시간 안에 한 번만 쓸 수 있는 비밀번호 설정 링크입니다. 본인만 열어야 합니다.")
    print(setup_url(args.public_origin.rstrip("/"), code))


if __name__ == "__main__":
    main()
