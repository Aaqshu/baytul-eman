#!/usr/bin/env python3
"""
Baytuleman Audio — Zero-dependency Python 3 + SQLite Media Player Server.
Features:
  - Recursive Google Drive API v3 sync for shared folders (MP3 / WMA / M4A / WAV / OGG)
  - Direct or Range-proxied audio streaming
  - Google Sign-In ID token verification + SQLite user & session management
  - Per-user playlists, favorites, and playback resume state in SQLite
  - Pre-seeded folder hierarchy for "byans" (1h8mV4z1P4g6dpgitqcvyN5pS9NZGwT2o)
"""

import collections
import datetime
import hashlib
import hmac
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = BASE_DIR / "public"

AUDIO_EXTENSIONS = {"mp3", "wma", "m4a", "wav", "ogg", "aac", "flac"}
PLAYABLE_EXTENSIONS = {"mp3", "m4a", "wav", "ogg", "aac", "flac"}
SESSION_COOKIE = "baytuleman_session"
ADMIN_SESSION_COOKIE = "baytuleman_admin_session"
SESSION_TTL_DAYS = 30
ADMIN_SESSION_TTL_HOURS = 12
DRIVE_API_BASE = "https://www.googleapis.com/drive/v3"

# Verified structure from https://drive.google.com/drive/folders/1h8mV4z1P4g6dpgitqcvyN5pS9NZGwT2o
SEEDED_ROOT_ID = "1h8mV4z1P4g6dpgitqcvyN5pS9NZGwT2o"
SEEDED_FOLDERS = [
    (SEEDED_ROOT_ID, "byans", None, "byans", 0),
    ("1cseX3i6EkWRxkvvGAa5IscSZO6A4Ql_r", "Maarif_ul_Sulook(2011)", SEEDED_ROOT_ID, "Maarif_ul_Sulook(2011)", 1),
    ("1jdu-6ECH9QbvfzKzMMnotuR2mQi8vnys", "Madarij_ul_Sulook(2012)", SEEDED_ROOT_ID, "Madarij_ul_Sulook(2012)", 1),
    ("136Lxf_Hh85kGYl2CixvQMacmTUTVW2Nj", "Maqamat_e_Sulook(2012)", SEEDED_ROOT_ID, "Maqamat_e_Sulook(2012)", 1),
    (
        "1Gy9xbPkABwlT9oL5Tt8rNC2zIEcxmPxB",
        "peer faqeer zulfiqar ahmad naqshbandi",
        SEEDED_ROOT_ID,
        "peer faqeer zulfiqar ahmad naqshbandi",
        1,
    ),
    (
        "1sAvCRHSDdww6GZwsA9vllO1Kdn2oWiFW",
        "Haj-Umra",
        "1Gy9xbPkABwlT9oL5Tt8rNC2zIEcxmPxB",
        "peer faqeer zulfiqar ahmad naqshbandi / Haj-Umra",
        2,
    ),
    (
        "1linmbAmmU3jkBdrEpQq-9jH42mFm6Oqy",
        "ZIYARAT-E-MADINA",
        "1sAvCRHSDdww6GZwsA9vllO1Kdn2oWiFW",
        "peer faqeer zulfiqar ahmad naqshbandi / Haj-Umra / ZIYARAT-E-MADINA",
        3,
    ),
    ("14ju3b4Smt5kedtaVpL_XBrFK2CO8qHbD", "RAMAZAN-QURAAN", SEEDED_ROOT_ID, "RAMAZAN-QURAAN", 1),
]
SEEDED_TRACKS = [
    (
        "1Zyd9Q-Wm8rkOI2MhvkdAWM4UlUBcqQRg",
        "Talbeena.mp3",
        "Talbeena",
        SEEDED_ROOT_ID,
        "byans",
        "audio/mpeg",
        "mp3",
        17406362,
        "2024-08-13T00:00:00.000Z",
        1,
        "https://drive.google.com/file/d/1Zyd9Q-Wm8rkOI2MhvkdAWM4UlUBcqQRg/view",
    ),
]


def load_dotenv(path: Path) -> None:
    if not path.exists():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


load_dotenv(BASE_DIR / ".env")

PORT = int(os.environ.get("PORT", "8000"))
HOST = os.environ.get("HOST", "127.0.0.1")
SQLITE_PATH = Path(os.environ.get("SQLITE_PATH", str(BASE_DIR / "data" / "baytuleman.db")))
if not SQLITE_PATH.is_absolute():
    SQLITE_PATH = BASE_DIR / SQLITE_PATH
DRIVE_FOLDER_ID = os.environ.get("GOOGLE_DRIVE_FOLDER_ID", SEEDED_ROOT_ID).strip()
DRIVE_API_KEY = os.environ.get("GOOGLE_DRIVE_API_KEY", "").strip()
GOOGLE_CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
STREAM_MODE = os.environ.get("STREAM_MODE", "proxy").strip().lower()
COOKIE_SECURE = os.environ.get("COOKIE_SECURE", "false").strip().lower() == "true"
ADMIN_EMAILS = {e.strip().lower() for e in os.environ.get("ADMIN_EMAILS", "aaquibdata@gmail.com").split(",") if e.strip()}
ADMIN_USERNAME = os.environ.get("ADMIN_USERNAME", "").strip()
ADMIN_PASSWORD_HASH = os.environ.get("ADMIN_PASSWORD_HASH", "").strip()
ADMIN_PASSWORD_RAW = os.environ.get("ADMIN_PASSWORD", "")

if not ADMIN_PASSWORD_HASH and ADMIN_PASSWORD_RAW:
    _salt = secrets.token_hex(16)
    _dk = hashlib.pbkdf2_hmac("sha256", ADMIN_PASSWORD_RAW.encode("utf-8"), _salt.encode("utf-8"), 200000).hex()
    ADMIN_PASSWORD_HASH = f"pbkdf2_sha256$200000${_salt}${_dk}"

SYNC_LOCK = threading.Lock()


def verify_admin_credentials(username: str, password: str) -> bool:
    if not ADMIN_USERNAME or not ADMIN_PASSWORD_HASH:
        return False
    user_ok = hmac.compare_digest((username or "").strip().lower(), ADMIN_USERNAME.lower())
    try:
        algo, iters_s, salt, expected_hex = ADMIN_PASSWORD_HASH.split("$", 3)
        if algo != "pbkdf2_sha256":
            return False
        actual_hex = hashlib.pbkdf2_hmac(
            "sha256", (password or "").encode("utf-8"), salt.encode("utf-8"), int(iters_s)
        ).hex()
        pass_ok = hmac.compare_digest(actual_hex, expected_hex)
    except Exception:
        pass_ok = False
    return user_ok and pass_ok


class LiveBroadcastHub:
    """Thread-safe in-memory relay for live microphone audio broadcasts."""

    def __init__(self) -> None:
        self._cond = threading.Condition()
        self.is_live = False
        self.stream_id = ""
        self.title = ""
        self.speaker = ""
        self.mime_type = "audio/webm"
        self.started_at = ""
        self.init_chunk = b""
        self.chunks = collections.deque(maxlen=60)
        self.latest_seq = -1
        self.chunks_received = 0
        self.bytes_sent = 0
        self.listeners = 0

    def start(self, title: str, speaker: str, mime_type: str) -> dict:
        clean_mime = (mime_type or "audio/webm").split(";")[0].strip().lower()
        if clean_mime not in {"audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/aac"}:
            clean_mime = "audio/webm"
        with self._cond:
            self.is_live = True
            self.stream_id = secrets.token_hex(8)
            self.title = (title or "Live Bayan").strip()[:120]
            self.speaker = (speaker or "Baytul-Eman").strip()[:100]
            self.mime_type = clean_mime
            self.started_at = utc_now()
            self.init_chunk = b""
            self.chunks.clear()
            self.latest_seq = -1
            self.chunks_received = 0
            self.bytes_sent = 0
            self._cond.notify_all()
            return self.status_locked()

    def push_chunk(self, stream_id: str, seq: int, data: bytes) -> dict:
        with self._cond:
            if not self.is_live or stream_id != self.stream_id:
                raise ValueError("No active broadcast matching this stream ID.")
            if seq == 0 or not self.init_chunk:
                self.init_chunk = data
            else:
                self.chunks.append((seq, data))
            self.latest_seq = seq
            self.chunks_received += 1
            self.bytes_sent += len(data)
            self._cond.notify_all()
            return {
                "ok": True,
                "seq": seq,
                "listeners": self.listeners,
                "chunksReceived": self.chunks_received,
                "bytesSent": self.bytes_sent,
            }

    def stop(self) -> dict:
        with self._cond:
            self.is_live = False
            self.init_chunk = b""
            self.chunks.clear()
            self._cond.notify_all()
            return self.status_locked()

    def status_locked(self) -> dict:
        return {
            "isLive": self.is_live,
            "streamId": self.stream_id if self.is_live else "",
            "title": self.title if self.is_live else "",
            "speaker": self.speaker if self.is_live else "",
            "mimeType": self.mime_type if self.is_live else "",
            "startedAt": self.started_at if self.is_live else "",
            "latestSeq": self.latest_seq if self.is_live else -1,
            "chunksReceived": self.chunks_received if self.is_live else 0,
            "bytesSent": self.bytes_sent if self.is_live else 0,
            "listeners": self.listeners if self.is_live else 0,
        }

    def status(self) -> dict:
        with self._cond:
            return self.status_locked()

    def stream_to(self, handler: BaseHTTPRequestHandler) -> None:
        with self._cond:
            if not self.is_live:
                handler.send_json(404, {"error": "No live broadcast is currently active."})
                return
            stream_id = self.stream_id
            mime = self.mime_type
            # Wait briefly for init_chunk if broadcast just started
            deadline = time.monotonic() + 5.0
            while self.is_live and self.stream_id == stream_id and not self.init_chunk and time.monotonic() < deadline:
                self._cond.wait(timeout=0.5)
            if not self.is_live or self.stream_id != stream_id or not self.init_chunk:
                handler.send_json(503, {"error": "Live stream is starting up. Please try again in a moment."})
                return
            init_data = self.init_chunk
            # Start from the newest buffered chunk for ultra-low latency
            last_seq = 0
            initial_tail = []
            if self.chunks:
                seq_last, data_last = self.chunks[-1]
                initial_tail.append((seq_last, data_last))
                last_seq = seq_last
            self.listeners += 1

        try:
            handler.send_response(200)
            handler.send_header("Content-Type", mime)
            handler.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
            handler.send_header("Pragma", "no-cache")
            handler.send_header("X-Accel-Buffering", "no")
            handler.send_header("Connection", "close")
            handler.end_headers()

            handler.wfile.write(init_data)
            for _, chunk in initial_tail:
                handler.wfile.write(chunk)
            handler.wfile.flush()

            while True:
                pending = []
                with self._cond:
                    if not self.is_live or self.stream_id != stream_id:
                        break
                    for seq, data in self.chunks:
                        if seq > last_seq:
                            pending.append((seq, data))
                    if not pending:
                        self._cond.wait(timeout=2.0)
                        if not self.is_live or self.stream_id != stream_id:
                            break
                        for seq, data in self.chunks:
                            if seq > last_seq:
                                pending.append((seq, data))
                for seq, data in pending:
                    handler.wfile.write(data)
                    last_seq = seq
                if pending:
                    handler.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            with self._cond:
                self.listeners = max(0, self.listeners - 1)


LIVE_HUB = LiveBroadcastHub()


def utc_now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def clean_title(filename: str) -> str:
    stem = re.sub(r"\.[^.]+$", "", filename).strip()
    # Replace underscores with spaces, normalize multiple spaces
    stem = stem.replace("_", " ")
    stem = re.sub(r"\s+", " ", stem).strip()
    # Tidy common leading numbering like "002.Ramadhan" -> "002. Ramadhan"
    stem = re.sub(r"^(\d{1,3})\.(?=[A-Za-z])", r"\1. ", stem)
    return stem or filename


def is_local_request(handler: BaseHTTPRequestHandler) -> bool:
    client_ip = handler.client_address[0] if handler.client_address else ""
    return client_ip in {"127.0.0.1", "::1"}


def get_db() -> sqlite3.Connection:
    SQLITE_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(SQLITE_PATH), timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_db() -> None:
    conn = get_db()
    try:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                google_sub TEXT UNIQUE NOT NULL,
                email TEXT NOT NULL,
                name TEXT NOT NULL,
                picture_url TEXT,
                role TEXT NOT NULL DEFAULT 'user',
                created_at TEXT NOT NULL,
                last_login_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                expires_at TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS folders (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                parent_id TEXT,
                path TEXT NOT NULL,
                depth INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tracks (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                title TEXT NOT NULL,
                folder_id TEXT NOT NULL,
                folder_path TEXT NOT NULL,
                mime_type TEXT,
                ext TEXT NOT NULL,
                size_bytes INTEGER NOT NULL DEFAULT 0,
                modified_time TEXT,
                is_playable INTEGER NOT NULL DEFAULT 1,
                web_view_link TEXT,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS playlists (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS playlist_tracks (
                playlist_id INTEGER NOT NULL,
                track_id TEXT NOT NULL,
                position INTEGER NOT NULL DEFAULT 0,
                added_at TEXT NOT NULL,
                PRIMARY KEY (playlist_id, track_id),
                FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
                FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS favorites (
                user_id INTEGER NOT NULL,
                track_id TEXT NOT NULL,
                created_at TEXT NOT NULL,
                PRIMARY KEY (user_id, track_id),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS playback_state (
                user_id INTEGER NOT NULL,
                track_id TEXT NOT NULL,
                position_sec REAL NOT NULL DEFAULT 0,
                duration_sec REAL NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (user_id, track_id),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS sync_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS admin_sessions (
                token TEXT PRIMARY KEY,
                username TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            """
        )

        # Seed real folder hierarchy from "byans" if DB is empty
        folder_count = conn.execute("SELECT COUNT(*) FROM folders").fetchone()[0]
        if folder_count == 0 and DRIVE_FOLDER_ID == SEEDED_ROOT_ID:
            now = utc_now()
            conn.executemany(
                "INSERT OR IGNORE INTO folders (id, name, parent_id, path, depth, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                [(fid, name, pid, path, depth, now) for (fid, name, pid, path, depth) in SEEDED_FOLDERS],
            )
            conn.executemany(
                """
                INSERT OR IGNORE INTO tracks
                    (id, name, title, folder_id, folder_path, mime_type, ext, size_bytes, modified_time, is_playable, web_view_link, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [t + (now,) for t in SEEDED_TRACKS],
            )
            conn.execute(
                "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('sync_status', 'seeded')"
            )
        conn.commit()
    finally:
        conn.close()


def drive_api_get_json(url: str) -> dict:
    ctx = ssl.create_default_context()
    req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "BaytulemanAudio/1.0"})
    with urllib.request.urlopen(req, timeout=25, context=ctx) as resp:
        return json.loads(resp.read().decode("utf-8"))


def list_drive_children(folder_id: str, api_key: str) -> list:
    items = []
    page_token = None
    query = f"'{folder_id}' in parents and trashed = false"
    fields = "nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink)"
    while True:
        params = {
            "q": query,
            "fields": fields,
            "pageSize": "1000",
            "supportsAllDrives": "true",
            "includeItemsFromAllDrives": "true",
            "key": api_key,
        }
        if page_token:
            params["pageToken"] = page_token
        url = f"{DRIVE_API_BASE}/files?{urllib.parse.urlencode(params)}"
        data = drive_api_get_json(url)
        items.extend(data.get("files", []))
        page_token = data.get("nextPageToken")
        if not page_token:
            break
    return items


def sync_google_drive() -> dict:
    if not DRIVE_API_KEY:
        raise ValueError("GOOGLE_DRIVE_API_KEY is not configured yet. Add it to .env and restart the server.")
    if not DRIVE_FOLDER_ID:
        raise ValueError("GOOGLE_DRIVE_FOLDER_ID is not configured.")

    if not SYNC_LOCK.acquire(blocking=False):
        raise RuntimeError("A Google Drive sync is already in progress. Please wait a few seconds.")

    try:
        # Fetch root folder name
        root_params = urllib.parse.urlencode(
            {"fields": "id,name,mimeType", "supportsAllDrives": "true", "key": DRIVE_API_KEY}
        )
        root_meta = drive_api_get_json(f"{DRIVE_API_BASE}/files/{urllib.parse.quote(DRIVE_FOLDER_ID)}?{root_params}")
        root_name = root_meta.get("name") or "byans"

        now = utc_now()
        folders_out = [(DRIVE_FOLDER_ID, root_name, None, root_name, 0, now)]
        tracks_out = []
        archives_out = []
        queue = [(DRIVE_FOLDER_ID, None, 0)]
        seen_folders = {DRIVE_FOLDER_ID}

        while queue:
            current_id, parent_path, depth = queue.pop(0)
            children = list_drive_children(current_id, DRIVE_API_KEY)
            for item in children:
                item_id = item.get("id", "")
                name = item.get("name", "Untitled")
                mime = item.get("mimeType", "")
                if not item_id:
                    continue

                if mime == "application/vnd.google-apps.folder":
                    if item_id in seen_folders:
                        continue
                    seen_folders.add(item_id)
                    folder_path = f"{parent_path} / {name}" if parent_path else name
                    folders_out.append((item_id, name, current_id, folder_path, depth + 1, now))
                    queue.append((item_id, folder_path, depth + 1))
                else:
                    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
                    if ext in AUDIO_EXTENSIONS or mime.startswith("audio/"):
                        if not ext:
                            ext = "mp3" if "mpeg" in mime else "audio"
                        is_playable = 1 if ext in PLAYABLE_EXTENSIONS else 0
                        size_bytes = int(item.get("size") or 0)
                        modified_time = item.get("modifiedTime") or ""
                        web_view = item.get("webViewLink") or f"https://drive.google.com/file/d/{item_id}/view"
                        tracks_out.append(
                            (
                                item_id,
                                name,
                                clean_title(name),
                                current_id,
                                parent_path or root_name,
                                mime,
                                ext,
                                size_bytes,
                                modified_time,
                                is_playable,
                                web_view,
                                now,
                            )
                        )
                    elif ext == "zip":
                        archives_out.append(
                            {
                                "id": item_id,
                                "name": name,
                                "sizeBytes": int(item.get("size") or 0),
                                "webViewLink": item.get("webViewLink") or f"https://drive.google.com/file/d/{item_id}/view",
                            }
                        )

        conn = get_db()
        try:
            conn.execute("BEGIN")
            # Preserve existing playlists/favorites by upserting tracks and pruning only stale tracks
            live_track_ids = {t[0] for t in tracks_out}
            existing_ids = {r[0] for r in conn.execute("SELECT id FROM tracks").fetchall()}
            stale_ids = existing_ids - live_track_ids
            if stale_ids:
                placeholders = ",".join("?" for _ in stale_ids)
                conn.execute(f"DELETE FROM tracks WHERE id IN ({placeholders})", tuple(stale_ids))

            conn.execute("DELETE FROM folders")
            conn.executemany(
                "INSERT INTO folders (id, name, parent_id, path, depth, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                folders_out,
            )
            conn.executemany(
                """
                INSERT INTO tracks
                    (id, name, title, folder_id, folder_path, mime_type, ext, size_bytes, modified_time, is_playable, web_view_link, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name=excluded.name,
                    title=excluded.title,
                    folder_id=excluded.folder_id,
                    folder_path=excluded.folder_path,
                    mime_type=excluded.mime_type,
                    ext=excluded.ext,
                    size_bytes=excluded.size_bytes,
                    modified_time=excluded.modified_time,
                    is_playable=excluded.is_playable,
                    web_view_link=excluded.web_view_link,
                    updated_at=excluded.updated_at
                """,
                tracks_out,
            )
            meta_items = [
                ("last_sync", now),
                ("sync_status", "synced"),
                ("root_name", root_name),
                ("archives_json", json.dumps(archives_out)),
            ]
            conn.executemany(
                "INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)", meta_items
            )
            conn.commit()
        finally:
            conn.close()

        mp3_count = sum(1 for t in tracks_out if t[6] == "mp3")
        wma_count = sum(1 for t in tracks_out if t[6] == "wma")
        return {
            "ok": True,
            "rootName": root_name,
            "folderCount": max(0, len(folders_out) - 1),
            "trackCount": len(tracks_out),
            "playableCount": sum(1 for t in tracks_out if t[9] == 1),
            "mp3Count": mp3_count,
            "wmaCount": wma_count,
            "archiveCount": len(archives_out),
            "lastSync": now,
        }
    finally:
        SYNC_LOCK.release()


def verify_google_id_token(id_token: str) -> dict:
    if not GOOGLE_CLIENT_ID:
        raise ValueError("GOOGLE_CLIENT_ID is not configured on the server.")
    url = f"https://oauth2.googleapis.com/tokeninfo?{urllib.parse.urlencode({'id_token': id_token})}"
    info = drive_api_get_json(url)
    if info.get("aud") != GOOGLE_CLIENT_ID:
        raise ValueError("Google token audience does not match GOOGLE_CLIENT_ID.")
    if str(info.get("email_verified", "")).lower() != "true":
        raise ValueError("Google account email is not verified.")
    sub = info.get("sub")
    email = info.get("email")
    if not sub or not email:
        raise ValueError("Google token missing required identity fields.")
    return {
        "sub": sub,
        "email": email,
        "name": info.get("name") or email.split("@")[0],
        "picture": info.get("picture") or "",
    }


def collection_display_name(folder_path: str) -> str:
    leaf = (folder_path or "").split(" / ")[-1].strip()
    if not leaf or leaf.lower() == "byans":
        return "Baytul-Eman"
    return leaf


def serialize_track(row: sqlite3.Row, favorite_ids=None, progress_map=None) -> dict:
    tid = row["id"]
    ext = row["ext"]
    is_playable = bool(row["is_playable"])
    stream_url = ""
    if is_playable and DRIVE_API_KEY:
        if STREAM_MODE == "direct":
            stream_url = f"{DRIVE_API_BASE}/files/{urllib.parse.quote(tid)}?alt=media&key={urllib.parse.quote(DRIVE_API_KEY)}"
        else:
            stream_url = f"/api/stream/{urllib.parse.quote(tid)}"
    download_url = f"/api/download/{urllib.parse.quote(tid)}"
    item = {
        "id": tid,
        "name": row["name"],
        "title": row["title"],
        "folderId": row["folder_id"],
        "collection": collection_display_name(row["folder_path"]),
        "mimeType": row["mime_type"] or "",
        "ext": ext,
        "sizeBytes": row["size_bytes"] or 0,
        "modifiedTime": row["modified_time"] or "",
        "isPlayable": is_playable,
        "streamUrl": stream_url,
        "downloadUrl": download_url,
        "isFavorite": tid in favorite_ids if favorite_ids is not None else False,
    }
    if progress_map and tid in progress_map:
        item["progress"] = progress_map[tid]
    return item


class BaytulemanHandler(BaseHTTPRequestHandler):
    server_version = "BaytulemanAudio/1.0"

    def log_message(self, fmt: str, *args) -> None:
        sys.stderr.write(f"[{self.log_date_time_string()}] {self.address_string()} {fmt % args}\n")

    def send_json(self, status: int, payload: dict, extra_headers: list = None) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for k, v in extra_headers:
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0:
            return {}
        if length > 1024 * 1024:
            raise ValueError("Request body too large.")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def get_cookie_value(self, cookie_name: str) -> str:
        raw_cookie = self.headers.get("Cookie", "")
        if not raw_cookie:
            return ""
        # Parse manually because Google Identity Services sets a JSON `g_state` cookie
        # that causes Python 3.9's http.cookies.SimpleCookie to silently stop parsing.
        prefix = f"{cookie_name}="
        for part in raw_cookie.split(";"):
            item = part.strip()
            if item.startswith(prefix):
                return item[len(prefix):].strip().strip('"')
        return ""

    def get_session_token(self) -> str:
        auth_hdr = self.headers.get("Authorization", "")
        if auth_hdr.startswith("Bearer "):
            tok = auth_hdr[7:].strip()
            if tok:
                return tok
        return self.get_cookie_value(SESSION_COOKIE)

    def get_admin_session_token(self) -> str:
        return self.get_cookie_value(ADMIN_SESSION_COOKIE)

    def get_current_admin(self):
        token = self.get_admin_session_token()
        if not token:
            return None
        conn = get_db()
        try:
            row = conn.execute(
                "SELECT username, expires_at FROM admin_sessions WHERE token = ?", (token,)
            ).fetchone()
            if not row:
                return None
            if row["expires_at"] < utc_now():
                conn.execute("DELETE FROM admin_sessions WHERE token = ?", (token,))
                conn.commit()
                return None
            return {"username": row["username"]}
        finally:
            conn.close()

    def build_cookie_header(self, name: str, token: str, max_age: int) -> tuple:
        parts = [f"{name}={token}", "Path=/", "HttpOnly", "SameSite=Lax", f"Max-Age={max_age}"]
        if COOKIE_SECURE:
            parts.append("Secure")
        return ("Set-Cookie", "; ".join(parts))

    def require_admin(self):
        admin = self.get_current_admin()
        if not admin:
            self.send_json(401, {"error": "Admin login required.", "code": "ADMIN_REQUIRED"})
            return None
        return admin

    def get_current_user(self):
        token = self.get_session_token()
        if not token:
            return None
        conn = get_db()
        try:
            row = conn.execute(
                """
                SELECT u.id, u.email, u.name, u.picture_url, u.role, u.created_at, s.expires_at
                FROM sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token = ?
                """,
                (token,),
            ).fetchone()
            if not row:
                return None
            if row["expires_at"] < utc_now():
                conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
                conn.commit()
                return None
            return {
                "id": row["id"],
                "email": row["email"],
                "name": row["name"],
                "picture": row["picture_url"] or "",
                "role": row["role"],
                "createdAt": row["created_at"],
            }
        finally:
            conn.close()

    def build_session_cookie_header(self, token: str, max_age: int) -> tuple:
        parts = [f"{SESSION_COOKIE}={token}", "Path=/", "HttpOnly", "SameSite=Lax", f"Max-Age={max_age}"]
        if COOKIE_SECURE:
            parts.append("Secure")
        return ("Set-Cookie", "; ".join(parts))

    def require_user(self):
        user = self.get_current_user()
        if not user:
            self.send_json(401, {"error": "Please sign in with Google to create or manage playlists.", "code": "AUTH_REQUIRED"})
            return None
        return user

    # ------------------------------------------------------------------ HTTP verbs
    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if path == "/api/health":
            self.send_json(200, {"ok": True, "time": utc_now()})
        elif path == "/api/config":
            self.handle_get_config()
        elif path == "/api/library":
            self.handle_get_library(qs)
        elif path == "/api/auth/me":
            self.send_json(200, {"user": self.get_current_user()})
        elif path == "/api/admin/me":
            admin = self.get_current_admin()
            self.send_json(200, {"isAdmin": bool(admin), "username": admin["username"] if admin else ""})
        elif path == "/api/live/status":
            self.send_json(200, LIVE_HUB.status())
        elif path == "/api/live/stream":
            LIVE_HUB.stream_to(self)
        elif path == "/api/playlists":
            self.handle_get_playlists()
        elif re.match(r"^/api/playlists/(\d+)$", path):
            pid = int(path.rsplit("/", 1)[-1])
            self.handle_get_playlist_detail(pid)
        elif path == "/api/favorites":
            self.handle_get_favorites()
        elif path == "/api/recent":
            self.handle_get_recent()
        elif path.startswith("/api/stream/"):
            file_id = urllib.parse.unquote(path[len("/api/stream/"):])
            self.handle_stream_proxy(file_id, as_download=False)
        elif path.startswith("/api/download/"):
            file_id = urllib.parse.unquote(path[len("/api/download/"):])
            self.handle_stream_proxy(file_id, as_download=True)
        elif path.startswith("/api/"):
            self.send_json(404, {"error": "API endpoint not found."})
        else:
            self.serve_static(path)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        try:
            if path == "/api/drive/sync":
                self.handle_drive_sync()
            elif path == "/api/auth/google":
                self.handle_google_login()
            elif path == "/api/auth/logout":
                self.handle_logout()
            elif path == "/api/admin/login":
                self.handle_admin_login()
            elif path == "/api/admin/logout":
                self.handle_admin_logout()
            elif path == "/api/admin/live/start":
                self.handle_live_start()
            elif path == "/api/admin/live/chunk":
                self.handle_live_chunk()
            elif path == "/api/admin/live/stop":
                self.handle_live_stop()
            elif path == "/api/playlists":
                self.handle_create_playlist()
            elif re.match(r"^/api/playlists/(\d+)/tracks$", path):
                pid = int(path.split("/")[3])
                self.handle_add_track_to_playlist(pid)
            elif path == "/api/favorites/toggle":
                self.handle_toggle_favorite()
            elif path == "/api/progress":
                self.handle_save_progress()
            else:
                self.send_json(404, {"error": "API endpoint not found."})
        except ValueError as e:
            self.send_json(400, {"error": str(e)})
        except urllib.error.HTTPError as e:
            detail = ""
            try:
                err_body = json.loads(e.read().decode("utf-8"))
                detail = err_body.get("error", {}).get("message", "") or str(err_body)
            except Exception:
                detail = e.reason
            self.send_json(502, {"error": f"Google API error ({e.code}): {detail}"})
        except Exception as e:
            self.log_message("ERROR %s: %s", path, e)
            self.send_json(500, {"error": str(e)})

    def do_PATCH(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        m = re.match(r"^/api/playlists/(\d+)$", parsed.path)
        if not m:
            self.send_json(404, {"error": "API endpoint not found."})
            return
        try:
            self.handle_update_playlist(int(m.group(1)))
        except ValueError as e:
            self.send_json(400, {"error": str(e)})

    def do_DELETE(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        m_track = re.match(r"^/api/playlists/(\d+)/tracks/(.+)$", parsed.path)
        m_pl = re.match(r"^/api/playlists/(\d+)$", parsed.path)
        if m_track:
            self.handle_remove_track_from_playlist(int(m_track.group(1)), urllib.parse.unquote(m_track.group(2)))
        elif m_pl:
            self.handle_delete_playlist(int(m_pl.group(1)))
        else:
            self.send_json(404, {"error": "API endpoint not found."})

    # ------------------------------------------------------------------ Handlers
    def handle_get_config(self) -> None:
        conn = get_db()
        try:
            meta = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM sync_meta").fetchall()}
            track_total = conn.execute("SELECT COUNT(*) FROM tracks").fetchone()[0]
            playable_total = conn.execute("SELECT COUNT(*) FROM tracks WHERE is_playable = 1").fetchone()[0]
            wma_total = conn.execute("SELECT COUNT(*) FROM tracks WHERE ext = 'wma'").fetchone()[0]
            folder_total = conn.execute("SELECT COUNT(*) FROM folders WHERE parent_id IS NOT NULL").fetchone()[0]
            user_total = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
            playlist_total = conn.execute("SELECT COUNT(*) FROM playlists").fetchone()[0]
        finally:
            conn.close()

        archives = []
        if meta.get("archives_json"):
            try:
                archives = json.loads(meta["archives_json"])
            except Exception:
                archives = []

        self.send_json(
            200,
            {
                "appName": "Baytul-Eman",
                "tagline": "Life for souls",
                "hasApiKey": bool(DRIVE_API_KEY),
                "hasGoogleClientId": bool(GOOGLE_CLIENT_ID),
                "googleClientId": GOOGLE_CLIENT_ID,
                "streamMode": STREAM_MODE,
                "counts": {
                    "folders": folder_total,
                    "tracks": track_total,
                    "playable": playable_total,
                    "wma": wma_total,
                    "users": user_total,
                    "playlists": playlist_total,
                },
            },
        )

    def handle_get_library(self, qs: dict) -> None:
        user = self.get_current_user()
        folder_filter = (qs.get("folderId", [""])[0] or "").strip()
        q = (qs.get("q", [""])[0] or "").strip().lower()
        fmt = (qs.get("format", ["all"])[0] or "all").strip().lower()
        sort = (qs.get("sort", ["name"])[0] or "name").strip().lower()

        conn = get_db()
        try:
            folders_rows = conn.execute(
                "SELECT id, name, parent_id, path, depth FROM folders ORDER BY depth ASC, LOWER(name) ASC"
            ).fetchall()

            # Build recursive folder membership counts
            children_map = {}
            folder_lookup = {}
            for f in folders_rows:
                folder_lookup[f["id"]] = dict(f)
                children_map.setdefault(f["parent_id"], []).append(f["id"])

            def collect_descendants(fid: str) -> set:
                res = {fid}
                for child in children_map.get(fid, []):
                    res.update(collect_descendants(child))
                return res

            all_track_rows = conn.execute("SELECT * FROM tracks").fetchall()
            direct_counts = {}
            for tr in all_track_rows:
                direct_counts[tr["folder_id"]] = direct_counts.get(tr["folder_id"], 0) + 1

            folders_out = []
            for f in folders_rows:
                desc = collect_descendants(f["id"])
                display_name = "Baytul-Eman" if f["parent_id"] is None and f["name"].lower() == "byans" else f["name"]
                folders_out.append(
                    {
                        "id": f["id"],
                        "name": display_name,
                        "parentId": f["parent_id"],
                        "depth": f["depth"],
                        "directCount": direct_counts.get(f["id"], 0),
                        "totalCount": sum(direct_counts.get(d, 0) for d in desc),
                    }
                )

            favorite_ids = set()
            progress_map = {}
            if user:
                favorite_ids = {
                    r[0] for r in conn.execute("SELECT track_id FROM favorites WHERE user_id = ?", (user["id"],)).fetchall()
                }
                for pr in conn.execute(
                    "SELECT track_id, position_sec, duration_sec, updated_at FROM playback_state WHERE user_id = ?",
                    (user["id"],),
                ).fetchall():
                    progress_map[pr["track_id"]] = {
                        "position": pr["position_sec"],
                        "duration": pr["duration_sec"],
                        "updatedAt": pr["updated_at"],
                    }

            allowed_folders = collect_descendants(folder_filter) if folder_filter else None
            filtered = []
            for tr in all_track_rows:
                if allowed_folders is not None and tr["folder_id"] not in allowed_folders:
                    continue
                if fmt == "mp3" and tr["ext"] != "mp3":
                    continue
                elif fmt == "wma" and tr["ext"] != "wma":
                    continue
                elif fmt == "playable" and not tr["is_playable"]:
                    continue
                if q:
                    haystack = f"{tr['title']} {tr['name']} {tr['folder_path']}".lower()
                    if q not in haystack:
                        continue
                filtered.append(serialize_track(tr, favorite_ids, progress_map))

            if sort == "newest":
                filtered.sort(key=lambda x: x["modifiedTime"] or "", reverse=True)
            elif sort == "size":
                filtered.sort(key=lambda x: x["sizeBytes"], reverse=True)
            elif sort == "folder":
                filtered.sort(key=lambda x: (x["collection"].lower(), x["title"].lower()))
            else:
                filtered.sort(key=lambda x: x["title"].lower())

            self.send_json(200, {"folders": folders_out, "tracks": filtered})
        finally:
            conn.close()

    def handle_drive_sync(self) -> None:
        result = sync_google_drive()
        self.send_json(200, result)

    def handle_stream_proxy(self, file_id: str, as_download: bool = False) -> None:
        if not DRIVE_API_KEY:
            self.send_json(503, {"error": "Audio service is temporarily unavailable."})
            return
        if not re.match(r"^[A-Za-z0-9_-]{10,}$", file_id):
            self.send_json(400, {"error": "Invalid audio track ID."})
            return

        download_name = ""
        if as_download:
            conn = get_db()
            try:
                row = conn.execute("SELECT name FROM tracks WHERE id = ?", (file_id,)).fetchone()
                if row and row["name"]:
                    download_name = re.sub(r'[^\w.\- ()]+', "_", row["name"]).strip()
            finally:
                conn.close()

        url = f"{DRIVE_API_BASE}/files/{urllib.parse.quote(file_id)}?alt=media&key={urllib.parse.quote(DRIVE_API_KEY)}"
        headers = {"User-Agent": "BaytulEman/1.0"}
        range_hdr = self.headers.get("Range")
        if range_hdr and not as_download:
            headers["Range"] = range_hdr

        req = urllib.request.Request(url, headers=headers)
        ctx = ssl.create_default_context()
        try:
            upstream = urllib.request.urlopen(req, timeout=30, context=ctx)
        except urllib.error.HTTPError as e:
            self.send_json(e.code, {"error": "Unable to load audio right now. Please try again."})
            return
        except Exception:
            self.send_json(502, {"error": "Unable to reach audio service right now. Please try again."})
            return

        try:
            self.send_response(upstream.status)
            ct = upstream.headers.get("Content-Type", "audio/mpeg")
            self.send_header("Content-Type", "application/octet-stream" if as_download else ct)
            if as_download and download_name:
                self.send_header("Content-Disposition", f'attachment; filename="{download_name}"')
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Cache-Control", "public, max-age=3600")
            for hdr in ("Content-Length", "Content-Range"):
                val = upstream.headers.get(hdr)
                if val:
                    self.send_header(hdr, val)
            self.end_headers()
            while True:
                chunk = upstream.read(65536)
                if not chunk:
                    break
                self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            upstream.close()

    def handle_google_login(self) -> None:
        body = self.read_json_body()
        credential = (body.get("credential") or "").strip()
        if not credential:
            raise ValueError("Missing Google Sign-In credential.")
        profile = verify_google_id_token(credential)
        now = utc_now()
        role = "admin" if profile["email"].lower() in ADMIN_EMAILS else "user"

        conn = get_db()
        try:
            existing = conn.execute("SELECT id FROM users WHERE google_sub = ?", (profile["sub"],)).fetchone()
            if existing:
                user_id = existing["id"]
                conn.execute(
                    "UPDATE users SET email = ?, name = ?, picture_url = ?, role = ?, last_login_at = ? WHERE id = ?",
                    (profile["email"], profile["name"], profile["picture"], role, now, user_id),
                )
            else:
                cur = conn.execute(
                    "INSERT INTO users (google_sub, email, name, picture_url, role, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (profile["sub"], profile["email"], profile["name"], profile["picture"], role, now, now),
                )
                user_id = cur.lastrowid

            token = secrets.token_urlsafe(32)
            expires_at = (
                datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=SESSION_TTL_DAYS)
            ).isoformat(timespec="seconds").replace("+00:00", "Z")
            conn.execute(
                "INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
                (token, user_id, expires_at, now),
            )
            conn.commit()
        finally:
            conn.close()

        cookie_hdr = self.build_session_cookie_header(token, SESSION_TTL_DAYS * 86400)
        self.send_json(
            200,
            {
                "user": {
                    "id": user_id,
                    "email": profile["email"],
                    "name": profile["name"],
                    "picture": profile["picture"],
                    "role": role,
                }
            },
            extra_headers=[cookie_hdr],
        )

    def handle_logout(self) -> None:
        token = self.get_session_token()
        if token:
            conn = get_db()
            try:
                conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
                conn.commit()
            finally:
                conn.close()
        cookie_hdr = self.build_session_cookie_header("", 0)
        self.send_json(200, {"ok": True}, extra_headers=[cookie_hdr])

    def handle_admin_login(self) -> None:
        body = self.read_json_body()
        username = (body.get("username") or "").strip()
        password = body.get("password") or ""
        if not verify_admin_credentials(username, password):
            self.send_json(401, {"error": "Invalid admin username or password."})
            return
        now = utc_now()
        token = secrets.token_urlsafe(32)
        expires_at = (
            datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=ADMIN_SESSION_TTL_HOURS)
        ).isoformat(timespec="seconds").replace("+00:00", "Z")
        conn = get_db()
        try:
            conn.execute(
                "INSERT INTO admin_sessions (token, username, expires_at, created_at) VALUES (?, ?, ?, ?)",
                (token, ADMIN_USERNAME, expires_at, now),
            )
            conn.commit()
        finally:
            conn.close()
        cookie_hdr = self.build_cookie_header(ADMIN_SESSION_COOKIE, token, ADMIN_SESSION_TTL_HOURS * 3600)
        self.send_json(200, {"isAdmin": True, "username": ADMIN_USERNAME}, extra_headers=[cookie_hdr])

    def handle_admin_logout(self) -> None:
        token = self.get_admin_session_token()
        if token:
            conn = get_db()
            try:
                conn.execute("DELETE FROM admin_sessions WHERE token = ?", (token,))
                conn.commit()
            finally:
                conn.close()
        cookie_hdr = self.build_cookie_header(ADMIN_SESSION_COOKIE, "", 0)
        self.send_json(200, {"ok": True}, extra_headers=[cookie_hdr])

    def handle_live_start(self) -> None:
        if not self.require_admin():
            return
        body = self.read_json_body()
        title = (body.get("title") or "Live Bayan").strip()
        speaker = (body.get("speaker") or "Baytul-Eman").strip()
        mime_type = (body.get("mimeType") or "audio/webm").strip()
        status = LIVE_HUB.start(title, speaker, mime_type)
        self.send_json(200, status)

    def handle_live_chunk(self) -> None:
        if not self.require_admin():
            return
        stream_id = (self.headers.get("X-Stream-Id") or "").strip()
        try:
            seq = int(self.headers.get("X-Chunk-Seq") or "-1")
        except ValueError:
            raise ValueError("Invalid chunk sequence number.")
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0 or length > 2 * 1024 * 1024:
            raise ValueError("Invalid audio chunk size.")
        data = self.rfile.read(length)
        result = LIVE_HUB.push_chunk(stream_id, seq, data)
        self.send_json(200, result)

    def handle_live_stop(self) -> None:
        if not self.require_admin():
            return
        self.send_json(200, LIVE_HUB.stop())

    def handle_get_playlists(self) -> None:
        user = self.require_user()
        if not user:
            return
        conn = get_db()
        try:
            rows = conn.execute(
                """
                SELECT p.id, p.name, p.description, p.created_at, p.updated_at,
                       COUNT(pt.track_id) AS track_count
                FROM playlists p
                LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
                WHERE p.user_id = ?
                GROUP BY p.id
                ORDER BY p.updated_at DESC
                """,
                (user["id"],),
            ).fetchall()
            out = []
            for r in rows:
                tids = [
                    x[0]
                    for x in conn.execute(
                        "SELECT track_id FROM playlist_tracks WHERE playlist_id = ? ORDER BY position ASC, added_at ASC",
                        (r["id"],),
                    ).fetchall()
                ]
                out.append(
                    {
                        "id": r["id"],
                        "name": r["name"],
                        "description": r["description"],
                        "trackCount": r["track_count"],
                        "trackIds": tids,
                        "createdAt": r["created_at"],
                        "updatedAt": r["updated_at"],
                    }
                )
            self.send_json(200, {"playlists": out})
        finally:
            conn.close()

    def handle_get_playlist_detail(self, playlist_id: int) -> None:
        user = self.require_user()
        if not user:
            return
        conn = get_db()
        try:
            pl = conn.execute(
                "SELECT id, name, description, created_at, updated_at FROM playlists WHERE id = ? AND user_id = ?",
                (playlist_id, user["id"]),
            ).fetchone()
            if not pl:
                self.send_json(404, {"error": "Playlist not found."})
                return
            fav_ids = {
                r[0] for r in conn.execute("SELECT track_id FROM favorites WHERE user_id = ?", (user["id"],)).fetchall()
            }
            rows = conn.execute(
                """
                SELECT t.*
                FROM playlist_tracks pt
                JOIN tracks t ON t.id = pt.track_id
                WHERE pt.playlist_id = ?
                ORDER BY pt.position ASC, pt.added_at ASC
                """,
                (playlist_id,),
            ).fetchall()
            self.send_json(
                200,
                {
                    "playlist": {
                        "id": pl["id"],
                        "name": pl["name"],
                        "description": pl["description"],
                        "createdAt": pl["created_at"],
                        "updatedAt": pl["updated_at"],
                        "tracks": [serialize_track(r, fav_ids) for r in rows],
                    }
                },
            )
        finally:
            conn.close()

    def handle_create_playlist(self) -> None:
        user = self.require_user()
        if not user:
            return
        body = self.read_json_body()
        name = (body.get("name") or "").strip()[:100]
        description = (body.get("description") or "").strip()[:300]
        if not name:
            raise ValueError("Playlist name is required.")
        now = utc_now()
        conn = get_db()
        try:
            cur = conn.execute(
                "INSERT INTO playlists (user_id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                (user["id"], name, description, now, now),
            )
            conn.commit()
            self.send_json(
                201,
                {
                    "playlist": {
                        "id": cur.lastrowid,
                        "name": name,
                        "description": description,
                        "trackCount": 0,
                        "trackIds": [],
                        "createdAt": now,
                        "updatedAt": now,
                    }
                },
            )
        finally:
            conn.close()

    def handle_update_playlist(self, playlist_id: int) -> None:
        user = self.require_user()
        if not user:
            return
        body = self.read_json_body()
        name = (body.get("name") or "").strip()[:100]
        description = (body.get("description") or "").strip()[:300]
        if not name:
            raise ValueError("Playlist name is required.")
        now = utc_now()
        conn = get_db()
        try:
            cur = conn.execute(
                "UPDATE playlists SET name = ?, description = ?, updated_at = ? WHERE id = ? AND user_id = ?",
                (name, description, now, playlist_id, user["id"]),
            )
            conn.commit()
            if cur.rowcount == 0:
                self.send_json(404, {"error": "Playlist not found."})
                return
            self.send_json(200, {"ok": True, "id": playlist_id, "name": name, "description": description})
        finally:
            conn.close()

    def handle_delete_playlist(self, playlist_id: int) -> None:
        user = self.require_user()
        if not user:
            return
        conn = get_db()
        try:
            cur = conn.execute("DELETE FROM playlists WHERE id = ? AND user_id = ?", (playlist_id, user["id"]))
            conn.commit()
            if cur.rowcount == 0:
                self.send_json(404, {"error": "Playlist not found."})
                return
            self.send_json(200, {"ok": True})
        finally:
            conn.close()

    def handle_add_track_to_playlist(self, playlist_id: int) -> None:
        user = self.require_user()
        if not user:
            return
        body = self.read_json_body()
        track_id = (body.get("trackId") or "").strip()
        if not track_id:
            raise ValueError("trackId is required.")
        now = utc_now()
        conn = get_db()
        try:
            pl = conn.execute(
                "SELECT id FROM playlists WHERE id = ? AND user_id = ?", (playlist_id, user["id"])
            ).fetchone()
            if not pl:
                self.send_json(404, {"error": "Playlist not found."})
                return
            tr = conn.execute("SELECT id FROM tracks WHERE id = ?", (track_id,)).fetchone()
            if not tr:
                self.send_json(404, {"error": "Track not found in library."})
                return
            max_pos = conn.execute(
                "SELECT COALESCE(MAX(position), 0) FROM playlist_tracks WHERE playlist_id = ?", (playlist_id,)
            ).fetchone()[0]
            conn.execute(
                "INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES (?, ?, ?, ?)",
                (playlist_id, track_id, max_pos + 1, now),
            )
            conn.execute("UPDATE playlists SET updated_at = ? WHERE id = ?", (now, playlist_id))
            conn.commit()
            self.send_json(200, {"ok": True})
        finally:
            conn.close()

    def handle_remove_track_from_playlist(self, playlist_id: int, track_id: str) -> None:
        user = self.require_user()
        if not user:
            return
        conn = get_db()
        try:
            pl = conn.execute(
                "SELECT id FROM playlists WHERE id = ? AND user_id = ?", (playlist_id, user["id"])
            ).fetchone()
            if not pl:
                self.send_json(404, {"error": "Playlist not found."})
                return
            conn.execute(
                "DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?", (playlist_id, track_id)
            )
            conn.execute("UPDATE playlists SET updated_at = ? WHERE id = ?", (utc_now(), playlist_id))
            conn.commit()
            self.send_json(200, {"ok": True})
        finally:
            conn.close()

    def handle_get_favorites(self) -> None:
        user = self.require_user()
        if not user:
            return
        conn = get_db()
        try:
            rows = conn.execute(
                """
                SELECT t.*
                FROM favorites f
                JOIN tracks t ON t.id = f.track_id
                WHERE f.user_id = ?
                ORDER BY f.created_at DESC
                """,
                (user["id"],),
            ).fetchall()
            fav_ids = {r["id"] for r in rows}
            self.send_json(200, {"tracks": [serialize_track(r, fav_ids) for r in rows]})
        finally:
            conn.close()

    def handle_toggle_favorite(self) -> None:
        user = self.require_user()
        if not user:
            return
        body = self.read_json_body()
        track_id = (body.get("trackId") or "").strip()
        if not track_id:
            raise ValueError("trackId is required.")
        conn = get_db()
        try:
            tr = conn.execute("SELECT id FROM tracks WHERE id = ?", (track_id,)).fetchone()
            if not tr:
                self.send_json(404, {"error": "Track not found."})
                return
            existing = conn.execute(
                "SELECT 1 FROM favorites WHERE user_id = ? AND track_id = ?", (user["id"], track_id)
            ).fetchone()
            if existing:
                conn.execute("DELETE FROM favorites WHERE user_id = ? AND track_id = ?", (user["id"], track_id))
                is_fav = False
            else:
                conn.execute(
                    "INSERT INTO favorites (user_id, track_id, created_at) VALUES (?, ?, ?)",
                    (user["id"], track_id, utc_now()),
                )
                is_fav = True
            conn.commit()
            self.send_json(200, {"trackId": track_id, "isFavorite": is_fav})
        finally:
            conn.close()

    def handle_get_recent(self) -> None:
        user = self.require_user()
        if not user:
            return
        conn = get_db()
        try:
            fav_ids = {
                r[0] for r in conn.execute("SELECT track_id FROM favorites WHERE user_id = ?", (user["id"],)).fetchall()
            }
            rows = conn.execute(
                """
                SELECT t.*, ps.position_sec, ps.duration_sec, ps.updated_at AS played_at
                FROM playback_state ps
                JOIN tracks t ON t.id = ps.track_id
                WHERE ps.user_id = ?
                ORDER BY ps.updated_at DESC
                LIMIT 30
                """,
                (user["id"],),
            ).fetchall()
            out = []
            for r in rows:
                item = serialize_track(r, fav_ids)
                item["progress"] = {
                    "position": r["position_sec"],
                    "duration": r["duration_sec"],
                    "updatedAt": r["played_at"],
                }
                out.append(item)
            self.send_json(200, {"tracks": out})
        finally:
            conn.close()

    def handle_save_progress(self) -> None:
        user = self.get_current_user()
        if not user:
            self.send_json(200, {"ok": False, "guest": True})
            return
        body = self.read_json_body()
        track_id = (body.get("trackId") or "").strip()
        position = max(0.0, float(body.get("position") or 0.0))
        duration = max(0.0, float(body.get("duration") or 0.0))
        if not track_id:
            raise ValueError("trackId is required.")
        conn = get_db()
        try:
            tr = conn.execute("SELECT id FROM tracks WHERE id = ?", (track_id,)).fetchone()
            if not tr:
                self.send_json(200, {"ok": False})
                return
            conn.execute(
                """
                INSERT INTO playback_state (user_id, track_id, position_sec, duration_sec, updated_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(user_id, track_id) DO UPDATE SET
                    position_sec=excluded.position_sec,
                    duration_sec=excluded.duration_sec,
                    updated_at=excluded.updated_at
                """,
                (user["id"], track_id, position, duration, utc_now()),
            )
            conn.commit()
            self.send_json(200, {"ok": True})
        finally:
            conn.close()

    def serve_static(self, req_path: str) -> None:
        clean = req_path.split("?", 1)[0].lstrip("/")
        if not clean:
            clean = "index.html"
        target = (PUBLIC_DIR / clean).resolve()
        if not str(target).startswith(str(PUBLIC_DIR.resolve())):
            self.send_json(403, {"error": "Forbidden"})
            return
        if not target.exists() or target.is_dir():
            # SPA fallback
            target = PUBLIC_DIR / "index.html"
        if not target.exists():
            self.send_json(404, {"error": "Frontend files missing."})
            return
        ctype, _ = mimetypes.guess_type(str(target))
        if not ctype:
            ctype = "application/octet-stream"
        data = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", f"{ctype}; charset=utf-8" if ctype.startswith(("text/", "application/javascript", "application/json", "image/svg")) else ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache" if target.suffix in {".html", ".js", ".css"} else "public, max-age=300")
        self.end_headers()
        self.wfile.write(data)


def main() -> None:
    init_db()
    server = ThreadingHTTPServer((HOST, PORT), BaytulemanHandler)
    print("=" * 60)
    print("  Baytul-Eman — Life for souls")
    print(f"  Local URL   : http://{HOST}:{PORT}")
    print(f"  Drive Folder: {DRIVE_FOLDER_ID}")
    print(f"  API Key Set : {'YES' if DRIVE_API_KEY else 'NO (add GOOGLE_DRIVE_API_KEY to .env)'}")
    print(f"  Google Auth : {'YES' if GOOGLE_CLIENT_ID else 'NO (add GOOGLE_CLIENT_ID to .env)'}")
    print(f"  Admin Login : {'YES (' + ADMIN_USERNAME + ')' if ADMIN_USERNAME and ADMIN_PASSWORD_HASH else 'NO (add ADMIN_USERNAME/ADMIN_PASSWORD_HASH to .env)'}")
    print(f"  SQLite DB   : {SQLITE_PATH}")
    print(f"  Stream Mode : {STREAM_MODE}")
    print("=" * 60)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
