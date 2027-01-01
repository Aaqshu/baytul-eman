#!/usr/bin/env python3
"""
WhatsApp Status Studio — Standalone & Embeddable Media Clipper.

Can be run completely standalone:
    python3 studio.py
Or imported inside another Python HTTP app (like Baytul-Eman):
    from studio import StatusStudioEngine, handle_studio_get, handle_studio_post

Features:
  - Cut exact [start, end] segments from any audio (MP3/M4A/WAV/OGG/WMA) or video (MP4/MOV/WEBM/MKV)
  - Generate vertical 9:16 WhatsApp Status MP4 videos from audio with live animated waveform
  - Generate trimmed MP4 video clips or MP3 audio snippets
  - Auto-expiring clip storage (default 24h TTL) to keep disk usage clean
  - Build wa.me/<number> WhatsApp share links for any international mobile number
"""

import json
import mimetypes
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

STUDIO_DIR = Path(__file__).resolve().parent
STUDIO_PUBLIC_DIR = STUDIO_DIR / "public"

ALLOWED_INPUT_EXTS = {
    "mp3", "m4a", "wav", "ogg", "aac", "flac", "wma",
    "mp4", "mov", "webm", "mkv", "avi", "m4v", "3gp",
}
VIDEO_EXTS = {"mp4", "mov", "webm", "mkv", "avi", "m4v", "3gp"}
MAX_CLIP_DURATION = 120.0
MAX_SOURCE_BYTES = 200 * 1024 * 1024  # 200 MB
CLIP_TTL_SECONDS = 24 * 3600  # auto-clean clips older than 24h


def _find_font_path() -> str:
    candidates = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        "/System/Library/Fonts/Helvetica.ttc",
        "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    ]
    for p in candidates:
        if os.path.exists(p):
            return p
    return ""


def _escape_drawtext(text: str) -> str:
    # Escape characters meaningful to ffmpeg drawtext filter
    s = (text or "").replace("\r", " ").replace("\n", " ").strip()
    s = s.replace("\\", "\\\\").replace(":", "\\:").replace("'", "\\'").replace("%", "\\%")
    return s[:90]


def _clean_mobile(mobile: str) -> str:
    digits = re.sub(r"\D+", "", mobile or "")
    return digits[:15]


def _safe_clip_id(raw: str) -> str:
    return raw if re.match(r"^[a-f0-9]{12,24}$", raw or "") else ""


def _format_mmss(sec: float) -> str:
    s = max(0, int(round(sec)))
    m, r = divmod(s, 60)
    return f"{m}:{r:02d}"


class StatusStudioEngine:
    """Thread-safe media trimmer & WhatsApp Status video generator."""

    def __init__(self, data_dir: Path = None) -> None:
        self.data_dir = Path(data_dir) if data_dir else (STUDIO_DIR / "data")
        self.sources_dir = self.data_dir / "sources"
        self.clips_dir = self.data_dir / "clips"
        self.sources_dir.mkdir(parents=True, exist_ok=True)
        self.clips_dir.mkdir(parents=True, exist_ok=True)
        self.meta_file = self.clips_dir / "index.json"
        self._lock = threading.Lock()
        self._clips = self._load_meta()
        self.cleanup_expired()

    def _load_meta(self) -> dict:
        if not self.meta_file.exists():
            return {}
        try:
            return json.loads(self.meta_file.read_text(encoding="utf-8"))
        except Exception:
            return {}

    def _save_meta(self) -> None:
        tmp = self.meta_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._clips, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(str(tmp), str(self.meta_file))

    def has_ffmpeg(self) -> bool:
        return bool(shutil.which("ffmpeg"))

    def cleanup_expired(self) -> None:
        now = time.time()
        with self._lock:
            removed = []
            for cid, info in list(self._clips.items()):
                if now - info.get("createdTs", 0) > CLIP_TTL_SECONDS:
                    fp = self.clips_dir / info.get("filename", "")
                    if fp.exists():
                        fp.unlink(missing_ok=True)
                    removed.append(cid)
            for cid in removed:
                self._clips.pop(cid, None)
            if removed:
                self._save_meta()
        # Clean stale uploaded sources older than 6h
        for fp in self.sources_dir.glob("*"):
            try:
                if fp.is_file() and (now - fp.stat().st_mtime) > 6 * 3600:
                    fp.unlink(missing_ok=True)
            except Exception:
                pass

    def probe_duration(self, source: str) -> float:
        ffprobe = shutil.which("ffprobe")
        if not ffprobe:
            return 0.0
        try:
            out = subprocess.check_output(
                [
                    ffprobe, "-v", "error", "-show_entries", "format=duration",
                    "-of", "default=noprint_wrappers=1:nokey=1", source,
                ],
                stderr=subprocess.DEVNULL,
                timeout=15,
            )
            val = float(out.decode("utf-8", errors="ignore").strip() or 0.0)
            return max(0.0, val)
        except Exception:
            return 0.0

    def has_video_stream(self, source: str) -> bool:
        ffprobe = shutil.which("ffprobe")
        if not ffprobe:
            ext = source.rsplit(".", 1)[-1].lower() if "." in source else ""
            return ext in VIDEO_EXTS
        try:
            out = subprocess.check_output(
                [
                    ffprobe, "-v", "error", "-select_streams", "v:0",
                    "-show_entries", "stream=codec_type",
                    "-of", "default=noprint_wrappers=1:nokey=1", source,
                ],
                stderr=subprocess.DEVNULL,
                timeout=15,
            )
            return b"video" in out
        except Exception:
            return False

    def save_uploaded_source(self, filename: str, stream, content_length: int) -> dict:
        if content_length <= 0:
            raise ValueError("Uploaded file is empty.")
        if content_length > MAX_SOURCE_BYTES:
            raise ValueError("File exceeds maximum allowed size (200 MB).")
        ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
        if ext not in ALLOWED_INPUT_EXTS:
            raise ValueError(f"Unsupported format '.{ext}'. Use MP3, M4A, WAV, OGG, WMA, MP4, MOV, WEBM, or MKV.")

        source_id = secrets.token_hex(8)
        safe_name = re.sub(r"[^\w.\- ()]+", "_", Path(filename).name).strip() or f"media.{ext}"
        stored_name = f"{source_id}.{ext}"
        dest = self.sources_dir / stored_name

        remaining = content_length
        with dest.open("wb") as fh:
            while remaining > 0:
                chunk = stream.read(min(65536, remaining))
                if not chunk:
                    break
                fh.write(chunk)
                remaining -= len(chunk)

        size_bytes = dest.stat().st_size
        duration = self.probe_duration(str(dest))
        is_video = self.has_video_stream(str(dest))
        return {
            "sourceId": source_id,
            "filename": safe_name,
            "ext": ext,
            "sizeBytes": size_bytes,
            "duration": duration,
            "isVideo": is_video,
            "previewUrl": f"/api/status-studio/sources/{stored_name}",
        }

    def get_source_path(self, stored_name: str):
        if not re.match(r"^[a-f0-9]{16}\.[a-z0-9]{2,5}$", stored_name or ""):
            return None
        p = (self.sources_dir / stored_name).resolve()
        if not str(p).startswith(str(self.sources_dir.resolve())) or not p.exists():
            return None
        return p

    def create_clip(
        self,
        source: str,
        start_sec: float,
        end_sec: float,
        mode: str = "status_video",
        title: str = "Baytul-Eman",
        subtitle: str = "Life for souls",
        fade: bool = True,
        source_is_video: bool = False,
        base_url: str = "",
        mobile: str = "",
        caption: str = "",
    ) -> dict:
        ffmpeg_bin = shutil.which("ffmpeg")
        if not ffmpeg_bin:
            raise RuntimeError("ffmpeg is not installed on this server.")

        start = max(0.0, float(start_sec or 0.0))
        end = float(end_sec or (start + 30.0))
        duration = end - start
        if duration < 1.0:
            raise ValueError("Selection must be at least 1 second long.")
        if duration > MAX_CLIP_DURATION:
            raise ValueError(f"Selection cannot exceed {int(MAX_CLIP_DURATION)} seconds (recommended: 30s for WhatsApp Status).")

        mode = (mode or "status_video").strip().lower()
        if mode not in {"status_video", "audio_mp3", "video_clip"}:
            mode = "status_video"

        self.cleanup_expired()
        clip_id = secrets.token_hex(8)
        out_ext = "mp3" if mode == "audio_mp3" else "mp4"
        out_filename = f"{clip_id}.{out_ext}"
        out_path = self.clips_dir / out_filename
        is_http = source.startswith(("http://", "https://"))

        cmd = [ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error"]
        http_opts = ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5"] if is_http else []

        fade_dur = min(1.0, duration / 6.0)
        fade_out_start = max(0.0, duration - fade_dur)
        af_parts = []
        if fade:
            af_parts.append(f"afade=t=in:st=0:d={fade_dur:.2f}")
            af_parts.append(f"afade=t=out:st={fade_out_start:.2f}:d={fade_dur:.2f}")
        af_str = ",".join(af_parts) if af_parts else "anull"

        if mode == "audio_mp3":
            cmd += http_opts + [
                "-ss", f"{start:.3f}",
                "-t", f"{duration:.3f}",
                "-i", source,
                "-vn",
                "-af", af_str,
                "-codec:a", "libmp3lame",
                "-b:a", "128k",
                "-ar", "44100",
                str(out_path),
            ]
        elif mode == "video_clip" and source_is_video:
            # Trim video cleanly (vertical crop option handled by status_video; keep original aspect here)
            vf = "scale='min(1280,iw)':-2:force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2"
            cmd += http_opts + [
                "-ss", f"{start:.3f}",
                "-t", f"{duration:.3f}",
                "-i", source,
                "-vf", vf,
                "-af", af_str,
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "128k", "-ar", "44100",
                "-movflags", "+faststart",
                str(out_path),
            ]
        elif mode == "status_video" and source_is_video:
            # Vertical 9:16 WhatsApp Status video from video source (fit nicely over blurred bg)
            font_path = _find_font_path()
            fc = (
                f"[0:v]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,boxblur=20:5[bg];"
                f"[0:v]scale=720:1280:force_original_aspect_ratio=decrease[fg];"
                f"[bg][fg]overlay=(W-w)/2:(H-h)/2[vout]"
            )
            if font_path and title:
                et = _escape_drawtext(title)
                es = _escape_drawtext(subtitle)
                fc = fc.replace(
                    "[vout]",
                    f",drawtext=fontfile='{font_path}':text='{et}':fontcolor=0xF6D58E:fontsize=34:x=(w-text_w)/2:y=110:shadowcolor=black@0.6:shadowx=2:shadowy=2"
                    + (
                        f",drawtext=fontfile='{font_path}':text='{es}':fontcolor=0xD6E8DF:fontsize=22:x=(w-text_w)/2:y=160:shadowcolor=black@0.5:shadowx=1:shadowy=1"
                        if es else ""
                    )
                    + "[vout]",
                )
            cmd += http_opts + [
                "-ss", f"{start:.3f}",
                "-t", f"{duration:.3f}",
                "-i", source,
                "-filter_complex", fc,
                "-map", "[vout]",
                "-map", "0:a?",
                "-af", af_str,
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "128k", "-ar", "44100",
                "-movflags", "+faststart",
                str(out_path),
            ]
        else:
            # Generate stunning vertical 9:16 WhatsApp Status MP4 video from AUDIO with waveform!
            font_path = _find_font_path()
            bg_src = f"color=c=0x0A1F18:s=720x1280:r=25:d={duration:.3f}"
            draw_layers = ""
            if font_path:
                et = _escape_drawtext(title or "Baytul-Eman")
                es = _escape_drawtext(subtitle or "Life for souls")
                draw_layers = (
                    f",drawtext=fontfile='{font_path}':text='{et}':fontcolor=0xF6D58E:fontsize=40:"
                    f"x=(w-text_w)/2:y=380:shadowcolor=black@0.55:shadowx=2:shadowy=2"
                )
                if es:
                    draw_layers += (
                        f",drawtext=fontfile='{font_path}':text='{es}':fontcolor=0x8CE3C0:fontsize=24:"
                        f"x=(w-text_w)/2:y=440"
                    )
                draw_layers += (
                    f",drawtext=fontfile='{font_path}':text='{_format_mmss(start)} - {_format_mmss(end)}':"
                    f"fontcolor=0x9EB3AA:fontsize=20:x=(w-text_w)/2:y=920"
                )
            fc = (
                f"[1:a]aformat=channel_layouts=mono,showwaves=s=600x200:mode=cline:colors=0xF6D58E|0x22C58B:rate=25[wave];"
                f"[0:v]drawbox=x=36:y=36:w=648:h=1208:color=0xE4B65C@0.32:t=2{draw_layers}[bg];"
                f"[bg][wave]overlay=(W-w)/2:620:format=auto[vout]"
            )
            cmd += [
                "-f", "lavfi", "-i", bg_src,
            ] + http_opts + [
                "-ss", f"{start:.3f}",
                "-t", f"{duration:.3f}",
                "-i", source,
                "-filter_complex", fc,
                "-map", "[vout]",
                "-map", "1:a:0",
                "-af", af_str,
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "128k", "-ar", "44100",
                "-shortest",
                "-movflags", "+faststart",
                str(out_path),
            ]

        try:
            subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=180)
        except subprocess.CalledProcessError as e:
            out_path.unlink(missing_ok=True)
            err_msg = (e.stderr or b"").decode("utf-8", errors="ignore").strip()
            raise RuntimeError(f"Failed to cut clip: {err_msg[:260] or 'media processing error'}")
        except subprocess.TimeoutExpired:
            out_path.unlink(missing_ok=True)
            raise RuntimeError("Clip rendering timed out. Try a shorter duration (15s–30s).")

        size_bytes = out_path.stat().st_size if out_path.exists() else 0
        clip_path_url = f"/api/status-studio/clips/{out_filename}"
        full_clip_url = f"{base_url.rstrip('/')}{clip_path_url}" if base_url else clip_path_url

        meta = {
            "id": clip_id,
            "filename": out_filename,
            "ext": out_ext,
            "mode": mode,
            "title": (title or "Status Clip")[:120],
            "subtitle": (subtitle or "")[:100],
            "startSec": round(start, 2),
            "endSec": round(end, 2),
            "duration": round(duration, 2),
            "sizeBytes": size_bytes,
            "mimeType": "audio/mpeg" if out_ext == "mp3" else "video/mp4",
            "url": clip_path_url,
            "shareUrl": full_clip_url,
            "createdTs": time.time(),
        }

        with self._lock:
            self._clips[clip_id] = meta
            self._save_meta()

        wa_info = self.build_whatsapp_share_url(mobile, caption, meta["title"], full_clip_url)
        meta["whatsappUrl"] = wa_info["whatsappUrl"]
        meta["shareText"] = wa_info["shareText"]
        return meta

    def build_whatsapp_share_url(self, mobile: str, caption: str, title: str, clip_url: str) -> dict:
        digits = _clean_mobile(mobile)
        parts = []
        if caption and caption.strip():
            parts.append(caption.strip())
        elif title:
            parts.append(f"*{title}*")
        if clip_url:
            parts.append(clip_url)
        text = "\n\n".join(parts)
        encoded = urllib.parse.quote(text)
        wa_url = f"https://wa.me/{digits}?text={encoded}" if digits else f"https://wa.me/?text={encoded}"
        return {"whatsappUrl": wa_url, "mobileDigits": digits, "shareText": text}

    def list_clips(self) -> list:
        self.cleanup_expired()
        with self._lock:
            items = list(self._clips.values())
        items.sort(key=lambda x: x.get("createdTs", 0), reverse=True)
        return items[:25]

    def get_clip_file(self, filename: str):
        m = re.match(r"^([a-f0-9]{16})\.(mp4|mp3)$", filename or "")
        if not m:
            return None, ""
        p = (self.clips_dir / filename).resolve()
        if not str(p).startswith(str(self.clips_dir.resolve())) or not p.exists():
            return None, ""
        ctype = "audio/mpeg" if m.group(2) == "mp3" else "video/mp4"
        return p, ctype

    def delete_clip(self, clip_id: str) -> bool:
        cid = _safe_clip_id(clip_id)
        if not cid:
            return False
        with self._lock:
            info = self._clips.pop(cid, None)
            if not info:
                return False
            fp = self.clips_dir / info.get("filename", "")
            if fp.exists():
                fp.unlink(missing_ok=True)
            self._save_meta()
            return True


def serve_range_file(handler: BaseHTTPRequestHandler, file_path: Path, content_type: str, download: bool = False) -> None:
    file_size = file_path.stat().st_size
    start = 0
    end = file_size - 1
    status = 200
    range_hdr = handler.headers.get("Range")
    if range_hdr and not download:
        m = re.match(r"bytes=(\d*)-(\d*)", range_hdr)
        if m:
            if m.group(1):
                start = int(m.group(1))
            if m.group(2):
                end = min(file_size - 1, int(m.group(2)))
            if start <= end < file_size:
                status = 206
    length = end - start + 1
    handler.send_response(status)
    handler.send_header("Content-Type", content_type)
    disp = f'attachment; filename="{file_path.name}"' if download else "inline"
    handler.send_header("Content-Disposition", disp)
    handler.send_header("Accept-Ranges", "bytes")
    handler.send_header("Content-Length", str(length))
    if status == 206:
        handler.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
    handler.end_headers()
    try:
        with file_path.open("rb") as fh:
            fh.seek(start)
            left = length
            while left > 0:
                chunk = fh.read(min(65536, left))
                if not chunk:
                    break
                handler.wfile.write(chunk)
                left -= len(chunk)
    except (BrokenPipeError, ConnectionResetError, OSError):
        pass


def serve_studio_static(handler: BaseHTTPRequestHandler, rel_path: str) -> None:
    clean = (rel_path or "").split("?", 1)[0].lstrip("/")
    if not clean:
        clean = "index.html"
    target = (STUDIO_PUBLIC_DIR / clean).resolve()
    if not str(target).startswith(str(STUDIO_PUBLIC_DIR.resolve())) or not target.exists() or target.is_dir():
        target = STUDIO_PUBLIC_DIR / "index.html"
    ctype, _ = mimetypes.guess_type(str(target))
    if not ctype:
        ctype = "application/octet-stream"
    data = target.read_bytes()
    handler.send_response(200)
    handler.send_header(
        "Content-Type",
        f"{ctype}; charset=utf-8" if ctype.startswith(("text/", "application/javascript", "application/json", "image/svg")) else ctype,
    )
    handler.send_header("Content-Length", str(len(data)))
    handler.send_header("Cache-Control", "no-cache")
    handler.end_headers()
    handler.wfile.write(data)


# ====================================================================== Standalone Server
class StandaloneStudioHandler(BaseHTTPRequestHandler):
    engine = None

    def send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _base_url(self) -> str:
        proto = self.headers.get("X-Forwarded-Proto") or "http"
        host = self.headers.get("Host") or "127.0.0.1:8090"
        return f"{proto}://{host}"

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)
        if path == "/api/status-studio/status":
            self.send_json(200, {
                "ok": True,
                "standalone": True,
                "ffmpeg": self.engine.has_ffmpeg(),
                "maxClipSec": MAX_CLIP_DURATION,
                "maxSourceBytes": MAX_SOURCE_BYTES,
                "clips": self.engine.list_clips(),
            })
        elif path.startswith("/api/status-studio/sources/"):
            name = path.rsplit("/", 1)[-1]
            p = self.engine.get_source_path(name)
            if not p:
                self.send_json(404, {"error": "Source not found."})
                return
            ctype = mimetypes.guess_type(str(p))[0] or "application/octet-stream"
            serve_range_file(self, p, ctype, download=False)
        elif path.startswith("/api/status-studio/clips/"):
            name = path.rsplit("/", 1)[-1]
            p, ctype = self.engine.get_clip_file(name)
            if not p:
                self.send_json(404, {"error": "Clip not found or expired."})
                return
            serve_range_file(self, p, ctype, download=(qs.get("download", ["0"])[0] == "1"))
        elif path.startswith("/status-studio"):
            rel = path[len("/status-studio"):]
            serve_studio_static(self, rel)
        else:
            serve_studio_static(self, path)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        try:
            if path == "/api/status-studio/upload":
                filename = urllib.parse.unquote(self.headers.get("X-Source-Filename") or "media.mp3")
                length = int(self.headers.get("Content-Length") or "0")
                res = self.engine.save_uploaded_source(filename, self.rfile, length)
                self.send_json(201, res)
            elif path == "/api/status-studio/cut":
                length = int(self.headers.get("Content-Length") or "0")
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
                src_id = (body.get("sourceId") or "").strip()
                src_ext = (body.get("sourceExt") or "").strip().lower()
                src_url = (body.get("sourceUrl") or "").strip()
                source_is_video = bool(body.get("isVideo"))
                if src_id and src_ext:
                    p = self.engine.get_source_path(f"{src_id}.{src_ext}")
                    if not p:
                        raise ValueError("Uploaded source file expired. Please upload again.")
                    source = str(p)
                    source_is_video = self.engine.has_video_stream(source)
                elif src_url.startswith(("http://", "https://")):
                    source = src_url
                else:
                    raise ValueError("Please upload an audio/video file or paste a valid URL.")
                clip = self.engine.create_clip(
                    source=source,
                    start_sec=float(body.get("startSec") or 0),
                    end_sec=float(body.get("endSec") or 30),
                    mode=body.get("mode") or "status_video",
                    title=body.get("title") or "Status Clip",
                    subtitle=body.get("subtitle") or "",
                    fade=bool(body.get("fade", True)),
                    source_is_video=source_is_video,
                    base_url=self._base_url(),
                    mobile=body.get("mobile") or "",
                    caption=body.get("caption") or "",
                )
                self.send_json(201, {"clip": clip})
            elif path == "/api/status-studio/whatsapp":
                length = int(self.headers.get("Content-Length") or "0")
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
                res = self.engine.build_whatsapp_share_url(
                    body.get("mobile") or "",
                    body.get("caption") or "",
                    body.get("title") or "",
                    body.get("clipUrl") or "",
                )
                self.send_json(200, res)
            else:
                self.send_json(404, {"error": "Not found."})
        except ValueError as e:
            self.send_json(400, {"error": str(e)})
        except Exception as e:
            self.send_json(500, {"error": str(e)})

    def do_DELETE(self) -> None:
        m = re.match(r"^/api/status-studio/clips/([a-f0-9]+)$", urllib.parse.urlparse(self.path).path)
        if not m:
            self.send_json(404, {"error": "Not found."})
            return
        ok = self.engine.delete_clip(m.group(1))
        self.send_json(200 if ok else 404, {"ok": ok})


def main() -> None:
    port = int(os.environ.get("STUDIO_PORT", "8090"))
    host = os.environ.get("STUDIO_HOST", "127.0.0.1")
    StandaloneStudioHandler.engine = StatusStudioEngine()
    srv = ThreadingHTTPServer((host, port), StandaloneStudioHandler)
    print("=" * 56)
    print("  WhatsApp Status Studio (Standalone)")
    print(f"  URL    : http://{host}:{port}")
    print(f"  ffmpeg : {'YES' if StandaloneStudioHandler.engine.has_ffmpeg() else 'NOT FOUND (install ffmpeg)'}")
    print("=" * 56)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping WhatsApp Status Studio...")
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
