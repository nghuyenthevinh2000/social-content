"""Local web app for Excel -> viral video structure research -> director prompt per sheet.

Run:
    python3 tools/app/backend/server.py --port 8765

The frontend is served from tools/app/dist (npm run build). During development
use `npm run dev` in tools/app; Vite proxies /api to this server.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
import mimetypes
import multiprocessing
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any, Dict, Optional
from urllib.parse import parse_qs, unquote, urlparse
import uuid

BACKEND_DIR = Path(__file__).resolve().parent
APP_DIR = BACKEND_DIR.parent
WORKSPACE = BACKEND_DIR.parents[2]
sys.path.insert(0, str(WORKSPACE))

from tools.app.backend import blobs  # noqa: E402
from tools.app.backend.telemetry import profiling  # noqa: E402
from tools.app.backend.acp import ACPError  # noqa: E402
from tools.app.backend.brand_assistant import (  # noqa: E402
    get_brand_assistant_chat_job,
    run_brand_assistant_chat,
    run_brand_assistant_hashtags,
    start_brand_assistant_chat_job,
)
from tools.app.backend.db import ro, tx  # noqa: E402
from tools.app.backend.errors import handle_acp_error  # noqa: E402
from tools.app.backend.handler import run_worker  # noqa: E402
from tools.app.backend.media import MEDIA_STORE  # noqa: E402
from tools.app.backend.credits import CREDIT_STORE, RATE_PER_SEC_MICRO, get_rate_per_sec_micro  # noqa: E402
from tools.app.backend.video_engine.edit import extract_reference_url  # noqa: E402
from tools.app.backend.video_engine.jobs import VIDEO_STORE, VIDEO_RUNNER  # noqa: E402
from tools.app.backend.video_engine.templates import (  # noqa: E402
    TEMPLATE_STORE,
    extract_template_from_edit_config,
)
from tools.app.backend.video_engine import get_video_duration  # noqa: E402
import uuid
from tools.app.backend.profiles import PROFILE_STORE, detect_platform, now_iso  # noqa: E402
from tools.app.backend.user_profile import USER_PROFILE_STORE  # noqa: E402
from tools.app.backend.research_engine.research import (  # noqa: E402
    configured_agent,
    create_job,
    parse_workbook,
    RUNS_ROOT,
    STORE,
)

def _default_dist_dir() -> Path:
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS", BACKEND_DIR)) / "dist"
    desktop_dist = BACKEND_DIR.parent / "desktop-app" / "dist"
    if desktop_dist.exists():
        return desktop_dist
    browser_dist = BACKEND_DIR.parent / "browser-app" / "dist"
    if browser_dist.exists():
        return browser_dist
    return desktop_dist

DIST_DIR = _default_dist_dir()
MAX_UPLOAD_BYTES = 25 * 1024 * 1024
if os.name == "nt":
    LOG_PATH = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / "AIBrand" / "logs" / "aibrand.log"
elif sys.platform == "darwin":
    LOG_PATH = Path.home() / "Library" / "Logs" / "AIBrand.log"
else:
    LOG_PATH = Path(os.environ.get("XDG_STATE_HOME", Path.home() / ".local" / "state")) / "aibrand" / "aibrand.log"
_LOG_LOCK = threading.Lock()
_CLAIM_LOCK = threading.Lock()
_CLAIMED_EMAIL_TS: Dict[tuple[str, str], float] = {}
_CLAIMED_LEGACY: set[str] = set()
_HEALTH_LOCK = threading.Lock()
_HEALTH_CACHE: tuple[float, Optional[Dict[str, Any]]] = (0.0, None)


def _log_line(line: str) -> None:
    formatted = f"{datetime.now().isoformat(timespec='seconds')} {line}\n"
    if not getattr(sys, "frozen", False):
        try:
            sys.stderr.write(formatted)
            sys.stderr.flush()
        except Exception:
            pass
    try:
        LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        with _LOG_LOCK, open(LOG_PATH, "a", encoding="utf-8") as handle:
            handle.write(formatted)
    except Exception:
        pass


def _json(handler: BaseHTTPRequestHandler, status: int, payload: Any) -> None:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    handler._cors()
    handler.end_headers()
    handler.wfile.write(body)


def _bool(value: Optional[str], default: bool) -> bool:
    if value is None:
        return default
    return value.lower() in {"1", "true", "yes", "on"}


def _int(value: Optional[str], default: Optional[int], minimum: int = 0, maximum: int = 10000) -> Optional[int]:
    if value is None or value == "":
        return default
    parsed = int(value)
    return max(minimum, min(maximum, parsed))


class Handler(BaseHTTPRequestHandler):
    server_version = "ViralResearch/0.1"

    def handle(self) -> None:
        try:
            super().handle()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass

    def log_message(self, fmt: str, *args: Any) -> None:
        line = f"{self.address_string()} {fmt % args}"
        print(f"[http] {line}")
        _log_line(f"[http] {line}")

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_HEAD(self) -> None:
        self.do_GET()

    def _cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, HEAD, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")

    def _client_id(self) -> str:
        """Per-browser id from the frontend; falls back to the caller's IP. Not authentication."""
        value = self.headers.get("X-Client-Id") or ""
        if re.fullmatch(r"[A-Za-z0-9-]{8,64}", value):
            return value
        return f"ip-{self.client_address[0]}"

    def _user_id(self) -> Optional[str]:
        """Extract authenticated user ID from Authorization Bearer token (JWT payload) or X-User-Id header."""
        auth_hdr = self.headers.get("Authorization") or ""
        email = None
        uid = None
        if auth_hdr.startswith("Bearer "):
            token = auth_hdr.split(" ", 1)[1].strip()
            parts = token.split(".")
            if len(parts) >= 2:
                try:
                    import base64

                    payload = parts[1]
                    payload += "=" * ((4 - len(payload) % 4) % 4)
                    data = json.loads(base64.urlsafe_b64decode(payload.encode("utf-8")))
                    parsed_uid = data.get("user_id") or data.get("sub")
                    if parsed_uid and isinstance(parsed_uid, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", parsed_uid):
                        uid = parsed_uid
                        email = data.get("email")
                except Exception:
                    pass
        if not uid:
            header_uid = self.headers.get("X-User-Id") or ""
            if header_uid and re.fullmatch(r"[A-Za-z0-9_.@-]{1,128}", header_uid):
                uid = header_uid
                email = self.headers.get("X-User-Email") or None
        if not uid:
            qs = parse_qs(urlparse(self.path).query)
            query_uid = (qs.get("uid") or [""])[0]
            if query_uid and re.fullmatch(r"[A-Za-z0-9_.@-]{1,128}", query_uid):
                uid = query_uid

        if uid and email and uid != email:
            now_mono = time.monotonic()
            key = (uid, email)
            with _CLAIM_LOCK:
                last_check = _CLAIMED_EMAIL_TS.get(key, 0.0)
                should_claim_email = (now_mono - last_check) >= 60.0
                if should_claim_email:
                    if len(_CLAIMED_EMAIL_TS) > 4096:
                        _CLAIMED_EMAIL_TS.clear()
                    _CLAIMED_EMAIL_TS[key] = now_mono
            if should_claim_email:
                CREDIT_STORE.claim_email_credits(email, uid)

        if uid and (email and ("hieu" in str(email).lower()) or ("hieu" in (self.headers.get("X-User-Email") or "").lower())):
            with _CLAIM_LOCK:
                should_claim_legacy = uid not in _CLAIMED_LEGACY
                if should_claim_legacy:
                    _CLAIMED_LEGACY.add(uid)
            if should_claim_legacy:
                PROFILE_STORE.claim_legacy_topics(uid)
                STORE.claim_legacy_jobs(uid)

        return uid

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        with profiling.request_scope("GET", parsed.path):
            self._do_GET(parsed)

    def _do_GET(self, parsed: Any) -> None:
        if parsed.path.startswith(("/__/auth", "/__/firebase")):
            self._proxy_firebase_auth(self.command)
            return
        if parsed.path == "/api/health":
            global _HEALTH_CACHE
            now_mono = time.monotonic()
            with _HEALTH_LOCK:
                cached_ts, cached_payload = _HEALTH_CACHE
                if cached_payload is not None and (now_mono - cached_ts) < 30.0:
                    payload = cached_payload
                else:
                    glasser_info = _glasser_status()
                    payload = {
                        "ok": True,
                        "app": "aibrand",
                        "desktop": bool(getattr(sys, "frozen", False)),
                        "transcription": _transcription_status(),
                        "ffmpeg": _ffmpeg_status(),
                        "glasser": glasser_info["ok"],
                        "glasser_details": glasser_info,
                        "agent": _agent_status(),
                    }
                    _HEALTH_CACHE = (now_mono, payload)
            _json(self, 200, payload)
            return
        if parsed.path == "/api/logs":
            logs = ""
            if LOG_PATH.exists():
                try:
                    with _LOG_LOCK, open(LOG_PATH, "rb") as handle:
                        handle.seek(0, os.SEEK_END)
                        size = handle.tell()
                        handle.seek(max(0, size - 65536))
                        logs = handle.read().decode("utf-8", errors="replace")
                except Exception as exc:
                    logs = f"Error reading log file: {exc}"
            _json(self, 200, {
                "path": str(LOG_PATH),
                "logs": logs,
                "os": sys.platform,
                "platform": platform.platform(),
                "python": platform.python_version(),
                "desktop": bool(getattr(sys, "frozen", False)),
            })
            return
        if parsed.path == "/api/sources/topics":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để truy cập thư viện."})
                return
            try:
                query = parse_qs(parsed.query).get("q", [None])[0]
                topics = PROFILE_STORE.list_topics(user_id=user_id, query=query)
                _json(self, 200, {"ok": True, "topics": topics})
            except Exception as exc:
                _json(self, 500, {"error": str(exc)})
            return
        if parsed.path == "/api/jobs":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để xem lịch sử chạy."})
                return
            jobs = STORE.list_jobs(user_id=user_id)
            _json(self, 200, {"ok": True, "jobs": jobs})
            return
        match = re.fullmatch(r"/api/jobs/([a-f0-9]+)", parsed.path)
        if match:
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để xem phân tích."})
                return
            job = STORE.snapshot(match.group(1), user_id=user_id)
            if not job:
                _json(self, 404, {"error": "Không tìm thấy job phân tích hoặc bạn không có quyền truy cập."})
                return
            _json(self, 200, job)
            return
        match = re.fullmatch(r"/api/jobs/([a-f0-9]+)/export", parsed.path)
        if match:
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để xuất dữ liệu."})
                return
            job = STORE.snapshot(match.group(1), user_id=user_id)
            if not job:
                _json(self, 404, {"error": "Không tìm thấy job phân tích hoặc bạn không có quyền truy cập."})
                return
            body = json.dumps(job, ensure_ascii=False, indent=2).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Disposition", f'attachment; filename="viral-research-{job["id"]}.json"')
            self.send_header("Content-Length", str(len(body)))
            self._cors()
            self.end_headers()
            self.wfile.write(body)
            return
        if parsed.path == "/api/media":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để truy cập phương tiện."})
                return
            kind = parse_qs(parsed.query).get("kind", [None])[0]
            _json(self, 200, {"ok": True, "media": MEDIA_STORE.list_media(user_id=user_id, kind=kind)})
            return
        match = re.fullmatch(r"/api/media/([a-zA-Z0-9_-]+)", parsed.path)
        if match:
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            media = MEDIA_STORE.get_media(user_id=user_id, media_id=match.group(1))
            if not media:
                _json(self, 404, {"error": "Không tìm thấy file phương tiện."})
                return
            public_endpoint = os.environ.get("BLOB_PUBLIC_ENDPOINT", "")
            is_internal = not public_endpoint or "localhost" in public_endpoint or "127.0.0.1" in public_endpoint or "rustfs" in public_endpoint
            if not is_internal and "redirect" in parse_qs(parsed.query):
                media_url = blobs.url(media["path"])
                self.send_response(302)
                self.send_header("Location", media_url)
                self.send_header("Cache-Control", "public, max-age=86400")
                self._cors()
                self.end_headers()
                return
            try:
                data = blobs.get(media["path"])
            except Exception:
                _json(self, 404, {"error": "Không tìm thấy file phương tiện trên kho lưu trữ."})
                return
            self.send_response(200)
            self.send_header("Content-Type", media["mime"])
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "public, max-age=86400")
            self._cors()
            self.end_headers()
            self.wfile.write(data)
            return
        if parsed.path == "/api/credits":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để xem số dư credit."})
                return
            bal = CREDIT_STORE.get_balance(user_id=user_id)
            _json(self, 200, {
                "ok": True,
                "balance": bal,
                "balance_usd": round(bal / 1_000_000, 4),
                "rate_per_sec_micro": get_rate_per_sec_micro(),
                "ledger": CREDIT_STORE.get_ledger(user_id=user_id),
            })
            return
        if parsed.path == "/api/costs/summary":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để xem thống kê chi phí."})
                return
            from tools.app.backend.telemetry.cost_control import COST_STORE

            qs = parse_qs(parsed.query)
            try:
                days = max(1, min(365, int(qs.get("days", ["30"])[0])))
            except (TypeError, ValueError):
                days = 30
            summary = COST_STORE.get_user_summary(user_id=user_id, days=days)
            _json(self, 200, {"ok": True, **summary})
            return
        if parsed.path in ("/api/user/profile", "/api/profile"):
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            prof = USER_PROFILE_STORE.get_profile(user_id)
            _json(self, 200, {"ok": True, "profile": prof})
            return
        if parsed.path == "/api/brand-assistant/chat":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            job_id = (parse_qs(parsed.query).get("job_id") or [""])[0].strip()
            job = get_brand_assistant_chat_job(job_id, user_id) if job_id else None
            if not job:
                _json(self, 404, {"error": "Không tìm thấy phiên chat."})
                return
            if job["status"] == "running":
                _json(self, 200, {"ok": True, "status": "running", "job_id": job_id})
            elif job["status"] == "done":
                _json(self, 200, {"ok": True, "status": "done", **job["result"]})
            else:
                _json(self, int(job.get("http_status") or 500), {"error": job.get("error") or "Chat failed."})
            return
        if parsed.path == "/api/notifications":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            from tools.app.backend.notifications import list_notifications

            _json(self, 200, {"ok": True, "notifications": list_notifications(user_id)})
            return
        if parsed.path == "/api/facebook/status":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            with ro() as conn:
                cur = conn.execute("SELECT psid, fb_name, created_at FROM facebook_user_mappings WHERE user_id = %s", (user_id,))
                row = cur.fetchone()
                pending_row = conn.execute(
                    "SELECT 1 FROM account_link_codes WHERE user_id = %s AND expires_at > %s LIMIT 1",
                    (user_id, now_iso()),
                ).fetchone()
                pending_link = pending_row is not None
                if row:
                    _json(
                        self,
                        200,
                        {
                            "ok": True,
                            "linked": True,
                            "psid": row[0],
                            "fb_name": row[1],
                            "linked_at": row[2],
                            "pending_link": pending_link,
                        },
                    )
                else:
                    _json(self, 200, {"ok": True, "linked": False, "pending_link": pending_link})
            return
        if parsed.path == "/api/saved-reels":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            fb_id = self.headers.get("X-Facebook-Id")
            with ro() as conn:
                target_ids = {user_id}
                if fb_id:
                    target_ids.add(fb_id)
                cur = conn.execute(
                    "SELECT psid, user_id FROM facebook_user_mappings WHERE user_id = ANY(%s) OR psid = ANY(%s)",
                    (list(target_ids), list(target_ids)),
                )
                for r in cur.fetchall():
                    if r[0]:
                        target_ids.add(r[0])
                    if r[1]:
                        target_ids.add(r[1])
                cur = conn.execute(
                    "SELECT id, reel_url, original_url, platform, share_type, sender_name, message_text, created_at, "
                    "COALESCE(NULLIF(topic, ''), 'reels từ facebook') "
                    "FROM saved_reels WHERE user_id = ANY(%s) OR sender_psid = ANY(%s) ORDER BY created_at DESC LIMIT 100",
                    (list(target_ids), list(target_ids)),
                )
                reels = [
                    {
                        "id": r[0],
                        "reel_url": r[1],
                        "original_url": r[2],
                        "platform": r[3],
                        "share_type": r[4],
                        "sender_name": r[5],
                        "message_text": r[6],
                        "created_at": r[7],
                        "topic": r[8],
                    }
                    for r in cur.fetchall()
                ]
                _json(self, 200, {"ok": True, "reels": reels})
            return
        if parsed.path == "/api/videos/templates":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để xem danh sách template."})
                return
            _json(self, 200, {"ok": True, "templates": TEMPLATE_STORE.list_templates(user_id=user_id)})
            return
        if parsed.path == "/api/videos":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để xem danh sách video."})
                return
            _json(self, 200, {"ok": True, "jobs": VIDEO_STORE.list_jobs(user_id=user_id)})
            return
        match = re.fullmatch(r"/api/videos/([a-zA-Z0-9_-]+)", parsed.path)
        if match:
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            job = VIDEO_STORE.get_job(user_id=user_id, job_id=match.group(1))
            if not job:
                _json(self, 404, {"error": "Không tìm thấy video job."})
                return
            _json(self, 200, {"ok": True, "job": job})
            return
        match = re.fullmatch(r"/api/videos/([a-zA-Z0-9_-]+)/file", parsed.path)
        if match:
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            job = VIDEO_STORE.get_job(user_id=user_id, job_id=match.group(1))
            if not job or not job.get("video_path"):
                _json(self, 404, {"error": "Video file chưa sẵn sàng hoặc không tồn tại."})
                return
            qs = parse_qs(parsed.query)
            is_download = "download" in qs
            is_proxy = "proxy" in qs
            filename = f"video-{match.group(1)}.mp4" if is_download else None
            public_endpoint = os.environ.get("BLOB_PUBLIC_ENDPOINT", "")
            is_internal = not public_endpoint or "localhost" in public_endpoint or "127.0.0.1" in public_endpoint or "rustfs" in public_endpoint
            if not is_internal and not is_proxy:
                video_url = blobs.url(job["video_path"], ttl=3600, filename=filename)
                self.send_response(302)
                self.send_header("Location", video_url)
                self._cors()
                self.end_headers()
                return
            try:
                data = blobs.get(job["video_path"])
            except Exception:
                _json(self, 404, {"error": "Video file không tồn tại trên kho lưu trữ."})
                return
            total_len = len(data)
            range_hdr = self.headers.get("Range") or ""
            m_range = re.match(r"bytes=(\d+)-(\d*)", range_hdr.strip())
            if m_range and total_len > 0:
                start = int(m_range.group(1))
                end = int(m_range.group(2)) if m_range.group(2) else total_len - 1
                end = min(end, total_len - 1)
                if start >= total_len or start > end:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{total_len}")
                    self._cors()
                    self.end_headers()
                    return
                chunk = data[start : end + 1]
                self.send_response(206)
                self.send_header("Content-Type", "video/mp4")
                self.send_header("Content-Range", f"bytes {start}-{end}/{total_len}")
                self.send_header("Content-Length", str(len(chunk)))
                self.send_header("Accept-Ranges", "bytes")
                self._cors()
                self.end_headers()
                self.wfile.write(chunk)
                return
            self.send_response(200)
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Content-Length", str(total_len))
            if is_download:
                self.send_header("Content-Disposition", f'attachment; filename="video-{match.group(1)}.mp4"')
            self.send_header("Accept-Ranges", "bytes")
            self._cors()
            self.end_headers()
            self.wfile.write(data)
            return
        match = re.fullmatch(r"/api/videos/([a-zA-Z0-9_-]+)/plan", parsed.path)
        if match:
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            job_id = match.group(1)
            job = VIDEO_STORE.get_job(user_id=user_id, job_id=job_id)
            if not job or job.get("job_type") != "edit_plan" or not job.get("video_path"):
                _json(self, 404, {"error": "Kế hoạch chỉnh sửa chưa sẵn sàng hoặc không tồn tại."})
                return
            plan_key = (
                job["video_path"]
                if str(job["video_path"]).endswith(".json")
                else f"videos/{user_id}/{job_id}/edit_config.json"
            )
            try:
                plan = json.loads(blobs.get(plan_key).decode("utf-8"))
            except Exception:
                _json(self, 404, {"error": "Không đọc được kế hoạch chỉnh sửa."})
                return
            _json(self, 200, {"ok": True, "plan": plan})
            return
        self._serve_static(parsed.path)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        with profiling.request_scope("POST", parsed.path):
            self._do_POST(parsed)

    def _do_POST(self, parsed: Any) -> None:
        if parsed.path.startswith(("/__/auth", "/__/firebase")):
            self._proxy_firebase_auth("POST")
            return
        if parsed.path == "/api/facebook/link-code":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            import secrets
            from datetime import datetime, timedelta, timezone
            alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
            code = "".join(secrets.choice(alphabet) for _ in range(6))
            expires_at = (datetime.now(timezone.utc) + timedelta(minutes=15)).isoformat(timespec="seconds")
            with tx() as conn:
                conn.execute("DELETE FROM account_link_codes WHERE user_id = %s", (user_id,))
                conn.execute(
                    "INSERT INTO account_link_codes (code, user_id, expires_at) VALUES (%s, %s, %s)",
                    (code, user_id, expires_at),
                )
            _json(self, 200, {
                "ok": True,
                "code": code,
                "command": f"LINK-{code}",
                "expires_at": expires_at,
                "page_id": os.environ.get("PAGE_ID", "1216806404853891"),
            })
            return
        if parsed.path == "/api/notifications":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
            from tools.app.backend.notifications import upsert_notification

            try:
                notif = upsert_notification(
                    user_id=user_id,
                    topic_slug=str(body.get("topic_slug") or ""),
                    notify_time=str(body.get("notify_time") or ""),
                    topic_name=str(body.get("topic_name") or ""),
                    timezone_offset_min=int(body.get("timezone_offset_min", 420)),
                    enabled=bool(body.get("enabled", True)),
                )
            except ValueError as exc:
                _json(self, 400, {"error": str(exc)})
                return
            _json(self, 200, {"ok": True, "notification": notif})
            return
        if parsed.path == "/api/notifications/delete":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
            notif_id = str(body.get("id") or "").strip()
            if not notif_id:
                _json(self, 400, {"error": "Thiếu id."})
                return
            from tools.app.backend.notifications import delete_notification

            if not delete_notification(user_id, notif_id):
                _json(self, 404, {"error": "Không tìm thấy lịch thông báo."})
                return
            _json(self, 200, {"ok": True})
            return
        if parsed.path == "/api/facebook/unlink":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            with tx() as conn:
                conn.execute("DELETE FROM facebook_user_mappings WHERE user_id = %s", (user_id,))
            _json(self, 200, {"ok": True, "message": "Đã hủy liên kết Facebook Messenger."})
            return
        if parsed.path == "/api/saved-reels":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
            reel_url = (body.get("reel_url") or body.get("url") or "").strip()
            if not reel_url:
                _json(self, 400, {"error": "Thiếu reel_url."})
                return
            platform = (body.get("platform") or detect_platform(reel_url)).strip() or "facebook"
            sender_name = (body.get("sender_name") or body.get("author_name") or body.get("title") or "").strip() or None
            message_text = (body.get("message_text") or body.get("title") or "").strip() or None
            share_type = (body.get("share_type") or "web_search").strip()
            original_url = (body.get("original_url") or reel_url).strip()
            topic = (body.get("topic") or "").strip() or "reels từ facebook"
            reel_id = f"sr_{uuid.uuid4().hex[:10]}"
            created_at = now_iso()
            with tx() as conn:
                conn.execute(
                    "INSERT INTO saved_reels (id, user_id, reel_url, original_url, platform, share_type, sender_psid, sender_name, message_text, topic, created_at) "
                    "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) "
                    "ON CONFLICT (user_id, reel_url) DO UPDATE SET sender_name = EXCLUDED.sender_name, message_text = EXCLUDED.message_text, topic = EXCLUDED.topic",
                    (reel_id, user_id, reel_url, original_url, platform, share_type, user_id, sender_name, message_text, topic, created_at),
                )
            _json(self, 200, {
                "ok": True,
                "reel": {
                    "id": reel_id,
                    "reel_url": reel_url,
                    "original_url": original_url,
                    "platform": platform,
                    "share_type": share_type,
                    "sender_name": sender_name,
                    "message_text": message_text,
                    "topic": topic,
                    "created_at": created_at,
                },
            })
            return
        if parsed.path == "/api/saved-reels/delete":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
            reel_id = body.get("id")
            topic_name = (body.get("topic") or "").strip()
            if not reel_id and not topic_name:
                _json(self, 400, {"error": "Thiếu id hoặc topic."})
                return
            fb_id = self.headers.get("X-Facebook-Id")
            target_ids = {user_id}
            if fb_id:
                target_ids.add(fb_id)
            with tx() as conn:
                cur = conn.execute(
                    "SELECT psid, user_id FROM facebook_user_mappings WHERE user_id = ANY(%s) OR psid = ANY(%s)",
                    (list(target_ids), list(target_ids)),
                )
                for r in cur.fetchall():
                    if r[0]:
                        target_ids.add(r[0])
                    if r[1]:
                        target_ids.add(r[1])
                if reel_id:
                    conn.execute(
                        "DELETE FROM saved_reels WHERE id = %s AND (user_id = ANY(%s) OR sender_psid = ANY(%s))",
                        (reel_id, list(target_ids), list(target_ids)),
                    )
                else:
                    conn.execute(
                        "DELETE FROM saved_reels WHERE COALESCE(NULLIF(topic, ''), 'reels từ facebook') = %s "
                        "AND (user_id = ANY(%s) OR sender_psid = ANY(%s))",
                        (topic_name, list(target_ids), list(target_ids)),
                    )
            _json(self, 200, {"ok": True, "message": "Đã xoá Reel đã lưu."})
            return
        if parsed.path == "/api/sources/parse":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để nhập file vào thư viện."})
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
                if length <= 0:
                    _json(self, 400, {"error": "Thiếu dữ liệu file"})
                    return
                raw = self.rfile.read(length)
                filename = unquote(self.headers.get("X-Filename") or "upload.xlsx")
                topics = PROFILE_STORE.import_from_source(raw, filename, user_id=user_id)
                _json(self, 200, {
                    "ok": True,
                    "filename": filename,
                    "sheets": topics,
                    "topics": topics,
                })
            except Exception as exc:
                _json(self, 400, {"error": f"Không đọc được file: {exc}"})
            return
        if parsed.path == "/api/sources/topics":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để thao tác thư viện."})
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
                topic = body.get("topic") or body.get("name")
                url = body.get("url")
                name = body.get("channel_name") or body.get("name")
                if not topic:
                    _json(self, 400, {"error": "Thiếu tên chủ đề"})
                    return
                if url:
                    res = PROFILE_STORE.add_profile(topic, url, name, user_id=user_id)
                else:
                    res = PROFILE_STORE.upsert_topic(topic, body.get("targets"), user_id=user_id)
                _json(self, 200, {"ok": True, "topic": res, "topics": PROFILE_STORE.list_topics(user_id=user_id)})
            except Exception as exc:
                _json(self, 400, {"error": str(exc)})
            return
        if parsed.path == "/api/sources/topics/delete":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để xoá chủ đề."})
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
                slug = body.get("slug")
                if not slug:
                    _json(self, 400, {"error": "Thiếu slug chủ đề"})
                    return
                PROFILE_STORE.delete_topic(slug, user_id=user_id)
                _json(self, 200, {"ok": True, "topics": PROFILE_STORE.list_topics(user_id=user_id)})
            except Exception as exc:
                _json(self, 400, {"error": str(exc)})
            return
        if parsed.path == "/api/sources/profiles/delete":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để xoá kênh."})
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
                slug = body.get("slug")
                url = body.get("url")
                if not slug or not url:
                    _json(self, 400, {"error": "Thiếu slug chủ đề hoặc url kênh"})
                    return
                PROFILE_STORE.delete_profile(slug, url, user_id=user_id)
                _json(self, 200, {"ok": True, "topics": PROFILE_STORE.list_topics(user_id=user_id)})
            except Exception as exc:
                _json(self, 400, {"error": str(exc)})
            return
        if parsed.path == "/api/jobs":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để tạo job phân tích."})
                return
            self._create_job(parse_qs(parsed.query), user_id=user_id)
            return
        match = re.fullmatch(r"/api/jobs/([a-f0-9]+)/cancel", parsed.path)
        if match:
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để dừng job."})
                return
            ok = STORE.cancel(match.group(1), user_id=user_id)
            _json(self, 200 if ok else 404, {"cancelled": ok})
            return
        match = re.fullmatch(r"/api/jobs/([a-f0-9]+)/delete", parsed.path)
        if match:
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để xoá job."})
                return
            job_id = match.group(1)
            ok = STORE.delete(job_id, user_id=user_id)
            if ok:
                blobs.delete_prefix(f"runs/{job_id}/")
            _json(self, 200 if ok else 404, {"ok": ok, "jobs": STORE.list_jobs(user_id=user_id)})
            return
        if parsed.path == "/api/logs/client":
            try:
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
                msg = body.get("message", "Unknown client error")
                stack = body.get("stack", "")
                source = body.get("source", "client")
                _log_line(f"[CLIENT-ERROR] [{source}] {msg}\n{stack}".strip())
                _json(self, 200, {"ok": True})
            except Exception as exc:
                _json(self, 400, {"error": str(exc)})
            return
        if parsed.path == "/api/logs/reveal":
            try:
                LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
                if not LOG_PATH.exists():
                    LOG_PATH.write_text(f"[{datetime.now().isoformat()}] Log initialized.\n", encoding="utf-8")
                if sys.platform == "darwin":
                    subprocess.Popen(["open", "-R", str(LOG_PATH)])
                elif os.name == "nt":
                    subprocess.Popen(["explorer", f"/select,{LOG_PATH}"])
                else:
                    subprocess.Popen(["xdg-open", str(LOG_PATH.parent)])
                _json(self, 200, {"ok": True})
            except Exception as exc:
                _json(self, 500, {"error": str(exc)})
            return
        if parsed.path == "/api/media":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để tải lên phương tiện."})
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
                if length <= 0:
                    _json(self, 400, {"error": "Thiếu dữ liệu hình ảnh."})
                    return
                raw = self.rfile.read(length)
                qs = parse_qs(parsed.query)
                kind = qs.get("kind", [None])[0] or self.headers.get("X-Media-Kind") or "context"
                content_type = self.headers.get("Content-Type") or "image/jpeg"
                media = MEDIA_STORE.save_media(user_id=user_id, kind=kind, raw_bytes=raw, mime_type=content_type)
                _json(self, 200, {"ok": True, "media": media})
            except Exception as exc:
                _json(self, 400, {"error": str(exc)})
            return
        if parsed.path == "/api/media/delete":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
                media_id = body.get("id") or body.get("media_id")
                if not media_id:
                    _json(self, 400, {"error": "Thiếu media ID"})
                    return
                ok = MEDIA_STORE.delete_media(user_id=user_id, media_id=media_id)
                _json(self, 200 if ok else 404, {"ok": ok})
            except Exception as exc:
                _json(self, 400, {"error": str(exc)})
            return
        if parsed.path == "/api/videos/estimate":
            user_id = self._user_id()
            try:
                est = CREDIT_STORE.estimate(user_id=user_id)
                _json(self, 200, {"ok": True, **est})
            except Exception as exc:
                _json(self, 400, {"error": str(exc)})
            return
        if parsed.path in ("/api/user/profile", "/api/profile"):
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
                prof = USER_PROFILE_STORE.save_profile(user_id, body)
                _json(self, 200, {"ok": True, "profile": prof})
            except Exception as exc:
                _json(self, 400, {"error": str(exc)})
            return
        if parsed.path == "/api/brand-assistant/chat":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
                stored = USER_PROFILE_STORE.get_profile(user_id)
                stored_brand = stored.get("brand") or {}
                body_brand = body.get("brand")
                merged_brand = {**stored_brand, **body_brand} if isinstance(body_brand, dict) else stored_brand
                language = body.get("language") or stored.get("language") or "vi"
                mode = str(body.get("mode") or "").strip()
                if body.get("async"):
                    job_id = start_brand_assistant_chat_job(
                        mode=mode,
                        messages=body.get("messages"),
                        brand_profile=merged_brand,
                        language=language,
                        user_id=user_id,
                    )
                    _json(self, 202, {"ok": True, "job_id": job_id, "status": "running"})
                    return
                result = run_brand_assistant_chat(
                    mode=mode,
                    messages=body.get("messages"),
                    brand_profile=merged_brand,
                    language=language,
                    user_id=user_id,
                )
                _json(self, 200, {"ok": True, **result})
            except ValueError as exc:
                _json(self, 400, {"error": str(exc)})
            except ACPError as exc:
                _json(self, 502, {"error": handle_acp_error(exc).message})
            except Exception as exc:
                _json(self, 500, {"error": str(exc)})
            return
        if parsed.path == "/api/brand-assistant/hashtags":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            try:
                from tools.app.backend.telemetry import cost_control

                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
                stored = USER_PROFILE_STORE.get_profile(user_id)
                language = body.get("language") or stored.get("language") or "vi"
                # ponytail: sync call; add async job polling if timeout becomes an issue
                with cost_control.cost_scope(user_id=user_id, action="hashtag_search"):
                    result = run_brand_assistant_hashtags(
                        keywords=body.get("keywords"),
                        language=language,
                        user_id=user_id,
                    )
                _json(self, 200, {"ok": True, **result})
            except ValueError as exc:
                _json(self, 400, {"error": str(exc)})
            except Exception as exc:
                _json(self, 500, {"error": str(exc)})
            return
        if parsed.path == "/api/videos":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để tạo video."})
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
                prompt = body.get("prompt", "")
                profile_media_id = body.get("profile_media_id", "")
                context_media_ids = body.get("context_media_ids", [])
                duration = get_video_duration()
                cost_micro = duration * get_rate_per_sec_micro()

                actor_profile = body.get("actor_profile")
                if not actor_profile and (body.get("gender") or body.get("age")):
                    actor_profile = {
                        "gender": body.get("gender"),
                        "age": body.get("age"),
                        "name": body.get("name"),
                        "voice_tone": body.get("voice_tone"),
                    }
                if actor_profile:
                    USER_PROFILE_STORE.save_profile(user_id, actor_profile)
                if not profile_media_id:
                    _json(self, 400, {"error": "Thiếu ảnh chân dung mẫu (profile_media_id)."})
                    return
                prof = MEDIA_STORE.get_media(user_id=user_id, media_id=profile_media_id)
                if not prof or prof.get("kind") != "profile":
                    _json(self, 400, {"error": "Ảnh chân dung mẫu không tồn tại hoặc không thuộc quyền sở hữu của bạn."})
                    return
                for cid in context_media_ids:
                    ctx = MEDIA_STORE.get_media(user_id=user_id, media_id=cid)
                    if not ctx:
                        _json(self, 400, {"error": f"Ảnh bối cảnh '{cid}' không hợp lệ hoặc không thuộc quyền sở hữu của bạn."})
                        return
                job = VIDEO_STORE.create_job(
                    user_id=user_id,
                    prompt=prompt,
                    profile_media_id=profile_media_id,
                    context_media_ids=context_media_ids,
                    cost_micro=cost_micro,
                )
                VIDEO_RUNNER.trigger()
                _json(self, 201, {"ok": True, "job": job})
            except ValueError as exc:
                if "INSUFFICIENT_CREDITS" in str(exc):
                    _json(self, 402, {"error": "Số dư không đủ. Cần 0.23 USD (230,000 micro-credits) để tạo 1 video 10 giây."})
                else:
                    _json(self, 400, {"error": str(exc)})
            except Exception as exc:
                _json(self, 500, {"error": str(exc)})
            return
        if parsed.path == "/api/videos/templates":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để lưu template."})
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
                name = (body.get("name") or "").strip()
                visibility = (body.get("visibility") or "public").strip().lower()
                job_id = (body.get("job_id") or "").strip()
                if job_id:
                    job = VIDEO_STORE.get_job(user_id=user_id, job_id=job_id)
                    if not job:
                        _json(self, 404, {"error": "Không tìm thấy video job."})
                        return
                    config = job.get("produced_template")
                    plan_key = f"videos/{user_id}/{job_id}/edit_config.json"
                    try:
                        raw_cfg = json.loads(blobs.get(plan_key).decode("utf-8"))
                        if isinstance(raw_cfg, dict) and isinstance(raw_cfg.get("effects"), list):
                            config = extract_template_from_edit_config(raw_cfg, base_template=config if isinstance(config, dict) else None)
                    except Exception:
                        pass
                    if not isinstance(config, dict) or not config:
                        _json(self, 400, {"error": "Video job này chưa có template JSON."})
                        return
                else:
                    config = body.get("config")
                    if not isinstance(config, dict):
                        _json(self, 400, {"error": "Thiếu cấu hình template (config hoặc job_id)."})
                        return
                tpl = TEMPLATE_STORE.create_template(
                    user_id=user_id,
                    name=name,
                    config=config,
                    visibility=visibility,
                )
                _json(self, 201, {"ok": True, "template": tpl})
            except ValueError as exc:
                _json(self, 400, {"error": str(exc)})
            except Exception as exc:
                _json(self, 500, {"error": str(exc)})
            return
        match = re.fullmatch(r"/api/videos/templates/([a-zA-Z0-9_-]+)/delete", parsed.path)
        if match:
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            status = TEMPLATE_STORE.delete_template(user_id=user_id, template_id=match.group(1))
            if status == "not_found":
                _json(self, 404, {"error": "Không tìm thấy template."})
                return
            if status == "forbidden":
                _json(self, 403, {"error": "Chỉ chủ sở hữu mới có quyền xoá template này."})
                return
            _json(self, 200, {"ok": True})
            return
        if parsed.path == "/api/videos/edit":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để chỉnh sửa video."})
                return
            try:
                content_type = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                length = int(self.headers.get("Content-Length") or 0)
                if content_type == "application/json":
                    body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
                    prompt = (body.get("prompt") or "").strip()
                    source_job_id = (body.get("source_job_id") or "").strip()
                    reference_video_url = (body.get("reference_video_url") or "").strip() or None
                    template_id = (body.get("template_id") or "").strip() or None
                    if not source_job_id:
                        _json(self, 400, {"error": "Thiếu video đầu vào (source_job_id)."})
                        return
                    src_job = VIDEO_STORE.get_job(user_id=user_id, job_id=source_job_id)
                    if not src_job or not src_job.get("blob_key"):
                        _json(self, 404, {"error": "Không tìm thấy video đầu vào."})
                        return
                    source_blob_key = src_job["blob_key"]
                else:
                    max_video_bytes = 200 * 1024 * 1024
                    if length <= 0:
                        _json(self, 400, {"error": "Thiếu dữ liệu video đầu vào."})
                        return
                    if length > max_video_bytes:
                        _json(self, 413, {"error": "Video quá lớn (giới hạn 200MB)."})
                        return
                    raw = self.rfile.read(length)
                    prompt = unquote(self.headers.get("X-Edit-Prompt") or "").strip()
                    reference_video_url = unquote(self.headers.get("X-Reference-Url") or "").strip() or None
                    template_id = unquote(self.headers.get("X-Template-Id") or "").strip() or None
                    source_blob_key = f"videos/{user_id}/uploads/{uuid.uuid4().hex[:12]}.mp4"
                    blobs.put(source_blob_key, raw, content_type=content_type or "video/mp4")

                reference_video_url = extract_reference_url(prompt, reference_video_url)
                resolved_tpl = None
                if template_id and not reference_video_url:
                    resolved_tpl = TEMPLATE_STORE.get_template(template_id, user_id=user_id)
                    if not resolved_tpl:
                        _json(self, 400, {"error": "Template không tồn tại hoặc không có quyền sử dụng."})
                        return
                    if not prompt:
                        prompt = f"Apply template: {resolved_tpl['name']}"

                if not prompt:
                    _json(self, 400, {"error": "Thiếu yêu cầu chỉnh sửa (prompt)."})
                    return
                job = VIDEO_STORE.create_edit_job(
                    user_id=user_id,
                    prompt=prompt,
                    source_video_blob_key=source_blob_key,
                    reference_video_url=reference_video_url,
                    template_id=resolved_tpl["id"] if resolved_tpl else None,
                )
                VIDEO_RUNNER.trigger()
                _json(self, 201, {"ok": True, "job": job})
            except ValueError as exc:
                _json(self, 400, {"error": str(exc)})
            except Exception as exc:
                _json(self, 500, {"error": str(exc)})
            return
        match = re.fullmatch(r"/api/videos/([a-zA-Z0-9_-]+)/file", parsed.path)
        if match:
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            job_id = match.group(1)
            job = VIDEO_STORE.get_job(user_id=user_id, job_id=job_id)
            if not job:
                _json(self, 404, {"error": "Không tìm thấy video job."})
                return
            if job.get("job_type") != "edit_plan":
                _json(self, 400, {"error": "Chỉ hỗ trợ lưu file từ client cho job edit_plan."})
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
                max_video_bytes = 200 * 1024 * 1024
                if length <= 0:
                    _json(self, 400, {"error": "Thiếu dữ liệu video."})
                    return
                if length > max_video_bytes:
                    _json(self, 413, {"error": "Video quá lớn (giới hạn 200MB)."})
                    return
                content_type = (self.headers.get("Content-Type") or "video/mp4").split(";")[0].strip().lower()
                raw = self.rfile.read(length)
                blob_key = f"videos/{user_id}/{job_id}/output.mp4"
                blobs.put(blob_key, raw, content_type=content_type or "video/mp4")
                VIDEO_STORE.mark_completed(job_id, blob_key)
                _json(self, 200, {"ok": True, "job": VIDEO_STORE.get_job(user_id=user_id, job_id=job_id)})
            except Exception as exc:
                _json(self, 500, {"error": str(exc)})
            return
        if parsed.path == "/api/videos/transcribe":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để tạo phụ đề video."})
                return
            try:
                import base64
                import tempfile
                from tools.app.backend.video_engine.edit import transcribe_client_audio
                from tools.loop.viral_analyzer.video_research.transcriber.transcriber import extract_audio_ffmpeg

                length = int(self.headers.get("Content-Length") or 0)
                ctype = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
                if length <= 0:
                    _json(self, 400, {"error": "Thiếu dữ liệu âm thanh."})
                    return

                if ctype == "application/json":
                    max_plan_bytes = 15 * 1024 * 1024
                    if length > max_plan_bytes:
                        _json(self, 413, {"error": "Dữ liệu âm thanh quá lớn (giới hạn 15MB)."})
                        return
                    body = json.loads(self.rfile.read(length).decode("utf-8"))
                    audio_b64 = body.get("audio_b64")
                    if not isinstance(audio_b64, str) or not audio_b64.strip():
                        _json(self, 400, {"error": "Thiếu audio_b64."})
                        return
                    try:
                        audio_bytes = base64.b64decode(audio_b64, validate=True)
                    except Exception:
                        _json(self, 400, {"error": "audio_b64 không hợp lệ."})
                        return
                    audio_format = (body.get("audio_format") or "wav").strip() or "wav"
                    speech_segments = body.get("speech_segments") if isinstance(body.get("speech_segments"), list) else None
                    transcript = transcribe_client_audio(
                        audio_bytes,
                        audio_format=audio_format,
                        speech_segments=speech_segments,
                    )
                else:
                    max_media_bytes = 250 * 1024 * 1024
                    if length > max_media_bytes:
                        _json(self, 413, {"error": "File video quá lớn (giới hạn 250MB)."})
                        return
                    raw_media = self.rfile.read(length)
                    transcript = None
                    with tempfile.TemporaryDirectory() as td:
                        td_path = Path(td)
                        src_file = td_path / "upload.mp4"
                        wav_file = td_path / "audio.wav"
                        src_file.write_bytes(raw_media)
                        if extract_audio_ffmpeg(src_file, wav_file):
                            transcript = transcribe_client_audio(wav_file.read_bytes(), audio_format="wav")
                _json(self, 200, {"ok": True, "transcript": transcript})
            except Exception as exc:
                _json(self, 400, {"error": str(exc)})
            return
        if parsed.path == "/api/videos/edit-plan":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập để chỉnh sửa video."})
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
                max_plan_bytes = 15 * 1024 * 1024
                if length <= 0:
                    _json(self, 400, {"error": "Thiếu dữ liệu metadata video."})
                    return
                if length > max_plan_bytes:
                    _json(self, 413, {"error": "Metadata quá lớn (giới hạn 15MB)."})
                    return
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                prompt = (body.get("prompt") or "").strip()
                probe = body.get("probe")
                template_id = (body.get("template_id") or "").strip() or None
                reference_video_url = extract_reference_url(
                    prompt, (body.get("reference_video_url") or "").strip() or None
                )
                resolved_tpl = None
                if template_id and not reference_video_url:
                    resolved_tpl = TEMPLATE_STORE.get_template(template_id, user_id=user_id)
                    if not resolved_tpl:
                        _json(self, 400, {"error": "Template không tồn tại hoặc không có quyền sử dụng."})
                        return
                    if not prompt:
                        prompt = f"Apply template: {resolved_tpl['name']}"
                if not prompt:
                    _json(self, 400, {"error": "Thiếu yêu cầu chỉnh sửa (prompt)."})
                    return
                if not isinstance(probe, dict):
                    _json(self, 400, {"error": "Thiếu thông tin probe của video."})
                    return
                keyframes_raw = body.get("keyframes_b64") or []
                keyframes_b64 = [k for k in keyframes_raw[:6] if isinstance(k, str)]
                audio_b64 = body.get("audio_b64") if isinstance(body.get("audio_b64"), str) else None
                audio_format = (body.get("audio_format") or "wav").strip() or "wav"
                transcript = body.get("transcript") if isinstance(body.get("transcript"), dict) else None
                input_blob_key = f"videos/{user_id}/plans/{uuid.uuid4().hex[:12]}/input.json"
                blobs.put(
                    input_blob_key,
                    json.dumps(
                        {
                            "probe": probe,
                            "keyframes_b64": keyframes_b64,
                            "audio_b64": audio_b64,
                            "audio_format": audio_format,
                            "transcript": transcript,
                        },
                        ensure_ascii=False,
                    ).encode("utf-8"),
                    content_type="application/json",
                )
                job = VIDEO_STORE.create_edit_plan_job(
                    user_id=user_id,
                    prompt=prompt,
                    input_blob_key=input_blob_key,
                    reference_video_url=reference_video_url,
                    template_id=resolved_tpl["id"] if resolved_tpl else None,
                )
                VIDEO_RUNNER.trigger()
                _json(self, 201, {"ok": True, "job": job})
            except ValueError as exc:
                _json(self, 400, {"error": str(exc)})
            except Exception as exc:
                _json(self, 500, {"error": str(exc)})
            return
        match = re.fullmatch(r"/api/videos/([a-zA-Z0-9_-]+)/file", parsed.path)
        if match:
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            job_id = match.group(1)
            job = VIDEO_STORE.get_job(user_id=user_id, job_id=job_id)
            if not job:
                _json(self, 404, {"error": "Không tìm thấy video job."})
                return
            if job.get("job_type") != "edit_plan":
                _json(self, 400, {"error": "Chỉ hỗ trợ lưu file từ client cho job edit_plan."})
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
                max_video_bytes = 200 * 1024 * 1024
                if length <= 0:
                    _json(self, 400, {"error": "Thiếu dữ liệu video."})
                    return
                if length > max_video_bytes:
                    _json(self, 413, {"error": "Video quá lớn (giới hạn 200MB)."})
                    return
                content_type = (self.headers.get("Content-Type") or "video/mp4").split(";")[0].strip().lower()
                raw = self.rfile.read(length)
                blob_key = f"videos/{user_id}/{job_id}/output.mp4"
                blobs.put(blob_key, raw, content_type=content_type or "video/mp4")
                VIDEO_STORE.mark_completed(job_id, blob_key)
                _json(self, 200, {"ok": True, "job": VIDEO_STORE.get_job(user_id=user_id, job_id=job_id)})
            except Exception as exc:
                _json(self, 500, {"error": str(exc)})
            return
        match = re.fullmatch(r"/api/videos/([a-zA-Z0-9_-]+)/cancel", parsed.path)
        if match:
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            ok = VIDEO_STORE.cancel_job(user_id=user_id, job_id=match.group(1))
            if ok:
                _json(self, 200, {"ok": True, "cancelled": True})
            else:
                _json(self, 400, {"ok": False, "error": "Chỉ có thể huỷ video đang trong hàng đợi (pending)."})
            return
        match = re.fullmatch(r"/api/videos/([a-zA-Z0-9_-]+)/delete", parsed.path)
        if match or parsed.path == "/api/videos/delete":
            user_id = self._user_id()
            if not user_id:
                _json(self, 401, {"error": "Yêu cầu đăng nhập."})
                return
            if match:
                job_id = match.group(1)
            else:
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
                job_id = body.get("id") or body.get("job_id")
            if not job_id:
                _json(self, 400, {"error": "Thiếu job ID"})
                return
            ok = VIDEO_STORE.delete_job(user_id=user_id, job_id=job_id)
            _json(self, 200 if ok else 404, {"ok": ok})
            return
        if parsed.path == "/api/shutdown":
            _json(self, 200, {"ok": True})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        _json(self, 404, {"error": "Không tìm thấy endpoint"})

    def _create_job(self, query: Dict[str, list[str]], user_id: Optional[str] = None) -> None:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            _json(self, 400, {"error": "Thiếu dữ liệu đầu vào"})
            return
        if length > MAX_UPLOAD_BYTES:
            _json(self, 413, {"error": "File quá lớn (giới hạn 25MB)"})
            return
        raw = self.rfile.read(length)
        filename = unquote(self.headers.get("X-Filename") or "upload.xlsx")
        try:
            agent_id = configured_agent()["id"]
        except Exception as exc:
            _json(self, 400, {"error": str(exc)})
            return
        job_kind = (query.get("job_kind") or ["profile"])[0].strip() or "profile"
        if job_kind not in {"profile", "reel", "keyword"}:
            _json(self, 400, {"error": f"job_kind không hợp lệ: {job_kind}"})
            return
        try:
            env_max = _int(os.environ.get("VIRAL_APP_MAX_VIDEOS"), 5, minimum=0, maximum=500)
            model_val = (query.get("model") or [os.environ.get("VIRAL_APP_AGY_MODEL", "")])[0].strip()
            options = {
                "agent": agent_id,
                "model": model_val if (agent_id == "agy" and model_val) else None,
                "max_videos": _int((query.get("max_videos") or [str(env_max)])[0], env_max, minimum=0, maximum=500),
                "transcribe": _bool((query.get("transcribe") or ["0"])[0], False),
                "window_hours": _int((query.get("window_hours") or ["48"])[0], 48, minimum=1, maximum=720),
                "acp_timeout": _int((query.get("acp_timeout") or ["240"])[0], 240, minimum=20, maximum=1800),
            }
        except ValueError as exc:
            _json(self, 400, {"error": f"Tuỳ chọn không hợp lệ: {exc}"})
            return
        try:
            job = create_job(raw, filename, options, self._client_id(), user_id=user_id, job_kind=job_kind)
        except Exception as exc:
            _json(self, 400, {"error": f"Không đọc được danh sách nguồn: {exc}"})
            return
        _json(self, 202, job)

    def _serve_static(self, path: str) -> None:
        if not DIST_DIR.exists():
            body = (
                "<!doctype html><meta charset='utf-8'>"
                "<body style='font-family:system-ui;padding:40px;line-height:1.6'>"
                "<h1>Frontend chưa được build</h1>"
                "<p>Chạy <code>cd tools/app && npm install && npm run build</code> "
                "rồi mở lại trang này.</p></body>"
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        rel = "index.html" if path in {"", "/"} else path.lstrip("/")
        file_path = (DIST_DIR / rel).resolve()
        if not str(file_path).startswith(str(DIST_DIR.resolve())) or not file_path.is_file():
            fallback = DIST_DIR / "index.html"
            if fallback.is_file() and not rel.startswith("assets/") and not rel.startswith("api/"):
                file_path = fallback
            else:
                _json(self, 404, {"error": "Not found"})
                return
        data = file_path.read_bytes()
        content_type = mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self._cors()
        self.end_headers()
        self.wfile.write(data)

    def _proxy_firebase_auth(self, method: str) -> None:
        """Proxy /__/auth/* and /__/firebase/* to Firebase Hosting for same-origin OAuth."""
        domain = os.environ.get("VITE_FIREBASE_AUTH_DOMAIN", "").strip()
        if not domain:
            _json(self, 404, {"error": "VITE_FIREBASE_AUTH_DOMAIN not configured"})
            return
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length > 0 else None
        skip_req = {"host", "connection", "accept-encoding", "content-length"}
        fwd_headers = {k: v for k, v in self.headers.items() if k.lower() not in skip_req}
        conn = http.client.HTTPSConnection(domain, timeout=15)
        try:
            conn.request(method, self.path, body=body, headers=fwd_headers)
            resp = conn.getresponse()
            data = resp.read()
            self.send_response(resp.status)
            skip_resp = {"transfer-encoding", "connection", "content-length", "content-encoding"}
            for k, v in resp.getheaders():
                if k.lower() not in skip_resp:
                    self.send_header(k, v)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            if method != "HEAD":
                self.wfile.write(data)
        except Exception as exc:
            _json(self, 502, {"error": f"Firebase auth proxy error: {exc}"})
        finally:
            conn.close()


def _transcription_status() -> Dict[str, bool]:
    return {
        "mlx": importlib.util.find_spec("mlx_qwen3_asr") is not None,
        "transformers": importlib.util.find_spec("transformers") is not None
        and importlib.util.find_spec("torch") is not None,
        "whisper": importlib.util.find_spec("faster_whisper") is not None,
    }


def _ffmpeg_status() -> bool:
    if shutil.which("ffmpeg") or Path("/opt/homebrew/bin/ffmpeg").exists():
        return True
    try:
        import imageio_ffmpeg

        return True
    except Exception:
        return False


def _glasser_status() -> Dict[str, Any]:
    try:
        from tools.loop.viral_analyzer.glasser import check_glasser_status
        return check_glasser_status()
    except Exception as exc:
        return {"ok": False, "installed": False, "has_key": False, "error": str(exc)}


def _agent_status() -> Optional[str]:
    try:
        agent = configured_agent()
        label = agent["label"]
        if agent.get("model"):
            return f"{label} ({agent['model']})"
        return label
    except Exception:
        return None


def _augment_path() -> None:
    """Finder-launched apps get a minimal PATH; add the user's tool locations."""
    home = Path.home()
    if os.name == "nt":
        local = Path(os.environ.get("LOCALAPPDATA", home / "AppData" / "Local"))
        roaming = Path(os.environ.get("APPDATA", home / "AppData" / "Roaming"))
        candidates = [
            str(roaming / "npm"),
            str(local / "Programs" / "opencode"),
            "C:\\Program Files\\nodejs",
            str(home / "scoop" / "shims"),
            str(home / ".local" / "bin"),
            str(home / ".opencode" / "bin"),
            str(home / ".cargo" / "bin"),
            str(home / ".volta" / "bin"),
            str(home / ".bun" / "bin"),
        ]
    else:
        candidates = [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            str(home / ".local" / "bin"),
            str(home / ".opencode" / "bin"),
            str(home / ".cargo" / "bin"),
            str(home / ".volta" / "bin"),
            str(home / ".bun" / "bin"),
        ]
        for pattern in (
            ".nvm/versions/node/*/bin",
            ".local/share/fnm/node-versions/*/installation/bin",
        ):
            candidates.extend(str(path) for path in home.glob(pattern))
    parts: list[str] = []
    for item in candidates + os.environ.get("PATH", "").split(os.pathsep):
        if item and item not in parts:
            parts.append(item)
    os.environ["PATH"] = os.pathsep.join(parts)
    workspace_str = str(WORKSPACE)
    existing_ppath = os.environ.get("PYTHONPATH", "")
    if workspace_str not in existing_ppath.split(os.pathsep):
        os.environ["PYTHONPATH"] = f"{workspace_str}{os.pathsep}{existing_ppath}" if existing_ppath else workspace_str


class BoundedHTTPServer(ThreadingHTTPServer):
    request_queue_size = 256

    def __init__(self, server_address, RequestHandlerClass, max_workers: int = 64):
        super().__init__(server_address, RequestHandlerClass)
        self.executor = ThreadPoolExecutor(max_workers=max_workers)

    def process_request(self, request, client_address):
        self.executor.submit(self.process_request_thread, request, client_address)

    def server_close(self):
        super().server_close()
        self.executor.shutdown(wait=False)


def main() -> None:
    multiprocessing.freeze_support()  # job processes re-launch the PyInstaller binary
    _augment_path()
    parser = argparse.ArgumentParser(description="Viral research web app")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--parent-pid", type=int, default=0, help="Exit when this process disappears")
    parser.add_argument("--check-asr", action="store_true", help="Load the transcriber and exit")
    parser.add_argument(
        "--role",
        choices=["all", "api", "worker"],
        default="all",
        help="all: API + in-process worker (desktop); api: HTTP only; worker: run queued jobs only",
    )
    parser.add_argument("--dist", type=Path, default=None, help="Custom frontend dist directory to serve")
    args = parser.parse_args()

    global DIST_DIR
    if args.dist:
        DIST_DIR = args.dist.resolve()

    if args.check_asr:
        import traceback

        from tools.loop.viral_analyzer.video_research.transcriber import UnifiedTranscriber

        try:
            transcriber = UnifiedTranscriber()
            print(f"ASR_OK {transcriber.engine}")
        except Exception:
            traceback.print_exc()
            raise SystemExit(1)
        return

    if args.parent_pid:
        def parent_alive(pid: int) -> bool:
            if os.name == "nt":
                import ctypes

                handle = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)
                if not handle:
                    return False
                ctypes.windll.kernel32.CloseHandle(handle)
                return True
            try:
                os.kill(pid, 0)
                return True
            except OSError:
                return False

        def watch_parent() -> None:
            while True:
                time.sleep(1)
                if not parent_alive(args.parent_pid):
                    os._exit(0)

        threading.Thread(target=watch_parent, daemon=True).start()

    if args.role == "worker":
        print("Viral Research worker: waiting for queued jobs")
        try:
            run_worker()
        except KeyboardInterrupt:
            pass
        return
    if args.role == "all":
        threading.Thread(target=run_worker, daemon=True).start()

    VIDEO_STORE.recover_stale_jobs()
    try:
        TEMPLATE_STORE.sync_builtin_templates()
    except Exception as exc:
        print(f"Template sync warning: {exc}")
    VIDEO_RUNNER.trigger()

    if os.environ.get("ENABLE_DM_POLLER", "1") == "1":
        try:
            from tools.app.backend.services.dm_service import start_dm_service
            start_dm_service(daemon=True)
            print("24/7 Facebook DM poller service: started background worker")
        except Exception as exc:
            print(f"Facebook DM poller warning: {exc}")

    BoundedHTTPServer.allow_reuse_address = True
    api_threads = int(os.environ.get("API_THREADS", "64"))
    try:
        server = BoundedHTTPServer((args.host, args.port), Handler, max_workers=api_threads)
    except OSError as exc:
        if exc.errno in (48, 98, 10048):
            print(f"Lỗi: Cổng {args.port} đã được sử dụng bởi một tiến trình khác.")
            print(f"Gợi ý: Kiểm tra tiến trình đang chạy (lsof -i :{args.port}) hoặc đổi cổng với --port <khác>.")
            raise SystemExit(1)
        raise
    print(f"Viral Research app: http://{args.host}:{args.port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
