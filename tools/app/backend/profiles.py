"""Social profile storage, query, URL normalization, and workbook parsing."""

from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timezone
import io
import json
import os
from pathlib import Path
import re
import sys
import unicodedata
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional, Tuple, Union

import openpyxl

from tools.facebook_agent.dm_crawl.crawler import canonicalize_reel_url
from tools.loop.viral_analyzer.platforms import (
    FACEBOOK_RESERVED_SEGMENTS,
    INSTAGRAM_RESERVED_SEGMENTS,
    YOUTUBE_RESERVED_SEGMENTS,
    detect_platform,
    facebook_handle,
    is_reel_url,
    social_handle,
)

WORKSPACE = Path(__file__).resolve().parents[3]
custom_runs = os.environ.get("VIRAL_APP_RUNS")
if custom_runs:
    candidate = Path(custom_runs)
    try:
        candidate.mkdir(parents=True, exist_ok=True)
        RUNS_ROOT = candidate
    except OSError:
        RUNS_ROOT = WORKSPACE / "local" / "app-runs"
elif getattr(sys, "frozen", False):
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share"))
    RUNS_ROOT = base / "AIBrand" / "runs"
else:
    RUNS_ROOT = WORKSPACE / "local" / "app-runs"


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# -- Social profile URL and handle helpers -----------------------------------
def slugify(value: str) -> str:
    normalized = unicodedata.normalize("NFKD", value)
    ascii_text = "".join(ch for ch in normalized if not unicodedata.combining(ch))
    ascii_text = ascii_text.replace("đ", "d").replace("Đ", "D")
    return re.sub(r"[^a-zA-Z0-9]+", "-", ascii_text).strip("-").lower() or "sheet"


def is_facebook_url(value: str) -> bool:
    lowered = value.lower()
    return lowered.startswith("http") and ("facebook.com" in lowered or "fb.com" in lowered)


def is_social_url(value: str) -> bool:
    """Return True if value is an HTTP(S) URL for a supported social platform."""
    lowered = (value or "").strip().lower()
    return lowered.startswith(("http://", "https://")) and detect_platform(lowered) in {
        "facebook",
        "youtube",
        "tiktok",
        "instagram",
    }


def clean_name(value: str) -> str:
    return re.sub(r"\s+", " ", value).strip()


def _validate_profile_target(handle: str, canonical: str) -> None:
    """Reject unresolved shortlinks, single-video links, and non-profile URLs across platforms."""
    lower_canon = (canonical or "").strip().lower()
    if not lower_canon.startswith(("http://", "https://")):
        raise ValueError("Link không hợp lệ. Vui lòng nhập URL đầy đủ bắt đầu bằng https://...")

    platform = detect_platform(canonical)
    if platform not in {"facebook", "youtube", "tiktok", "instagram"}:
        raise ValueError(
            "Link không thuộc nền tảng hỗ trợ (Facebook, TikTok, Instagram, YouTube) "
            "hoặc không thể giải mã link rút gọn. Vui lòng dán link kênh/trang chính thức."
        )

    if is_reel_url(canonical):
        raise ValueError(
            "Đây là link video/reel đơn lẻ, không phải link kênh/trang. "
            "Vui lòng dán link trang cá nhân hoặc kênh chính thức."
        )

    lower_handle = (handle or "").strip().lower()
    if platform == "facebook":
        if not lower_handle or lower_handle in FACEBOOK_RESERVED_SEGMENTS or lower_handle in {
            "unknown", "facebook.com", "www.facebook.com", "m.facebook.com", "fb.com",
        }:
            if lower_handle == "share":
                raise ValueError(
                    "Không thể giải mã link chia sẻ Facebook (facebook.com/share/...). "
                    "Vui lòng mở link trên trình duyệt và dán link trang chính thức (ví dụ: facebook.com/<tên-trang> hoặc profile.php?id=...)."
                )
            raise ValueError(
                f"Link Facebook không phải trang/hồ sơ hợp lệ (/{handle}). "
                "Vui lòng dùng link trang chính thức (ví dụ: facebook.com/<tên-trang> hoặc profile.php?id=...)."
            )
    elif platform == "tiktok":
        if "/@" not in lower_canon or not lower_handle or lower_handle in {"tiktok", "t", "share"}:
            raise ValueError(
                "Không thể xác định kênh TikTok từ link này (link rút gọn không giải mã được hoặc không phải trang hồ sơ). "
                "Vui lòng dán link dạng tiktok.com/@<tên-kênh>."
            )
    elif platform == "instagram":
        if not lower_handle or lower_handle in INSTAGRAM_RESERVED_SEGMENTS or lower_handle in {
            "instagram", "instagram.com", "www.instagram.com", "instagr.am",
        }:
            raise ValueError(
                "Không thể xác định trang Instagram từ link này (link rút gọn/chia sẻ không giải mã được hoặc không phải trang hồ sơ). "
                "Vui lòng dán link dạng instagram.com/<tên-kênh>/."
            )
    elif platform == "youtube":
        if (
            not lower_handle
            or lower_handle in YOUTUBE_RESERVED_SEGMENTS
            or lower_handle in {"youtube", "youtube.com", "www.youtube.com", "youtu.be"}
            or not any(seg in lower_canon for seg in ("/@", "/channel/", "/c/", "/user/"))
        ):
            raise ValueError(
                "Link YouTube không phải trang kênh hợp lệ. "
                "Vui lòng dán link dạng youtube.com/@<tên-kênh> hoặc youtube.com/channel/<ID>."
            )


def _normalize_target(url: str, name: str = "", category: str = "") -> Dict[str, Any]:
    # Keep direct Reel/video permalinks intact: profile canonicalization
    # would strip the id and turn saved-reel analysis into profile crawling.
    direct = canonicalize_reel_url(url, resolve_redirects=False)
    if direct:
        handle, canonical = direct[1], direct[0]
        platform = direct[1]
    else:
        handle, canonical = social_handle(url)
        platform = detect_platform(canonical)
    return {
        "handle": handle,
        "url": canonical,
        "name": name or handle,
        "category": category,
        "platform": platform,
    }


def parse_sheets_input(raw: bytes) -> List[Dict[str, Any]]:
    """Parse JSON {sheets: [...]} input into normalized topic sheets."""
    try:
        data = json.loads(raw.decode("utf-8", errors="ignore").strip())
    except Exception as exc:
        raise ValueError("Dữ liệu đầu vào phải là JSON hợp lệ") from exc
    if not isinstance(data, dict) or not isinstance(data.get("sheets"), list):
        raise ValueError("Thiếu danh sách sheets trong JSON đầu vào")

    sheets: List[Dict[str, Any]] = []
    for idx, s in enumerate(data["sheets"]):
        if not isinstance(s, dict):
            continue
        sheet_name = clean_name(str(s.get("name") or f"Sheet {idx + 1}"))
        targets: List[Dict[str, Any]] = []
        seen = set()
        for t in s.get("targets", []):
            url = clean_name(str(t.get("url") if isinstance(t, dict) else t or ""))
            if not url:
                continue
            name = clean_name(str(t.get("name") or "")) if isinstance(t, dict) else ""
            target = _normalize_target(url, name=name, category=sheet_name)
            if target["url"] in seen:
                continue
            seen.add(target["url"])
            targets.append(target)
        sheets.append(
            {
                "name": sheet_name,
                "slug": slugify(sheet_name),
                "is_aggregate": slugify(sheet_name) == "tong-hop",
                "targets": targets,
            }
        )
    return sheets


# -- Workbook and source file resolution -------------------------------------
def parse_workbook(source: Union[Path, bytes, io.BytesIO, str]) -> List[Dict[str, Any]]:
    """Parse Excel sheets into topics with extracted social profile targets."""
    if isinstance(source, bytes):
        source = io.BytesIO(source)
    workbook = openpyxl.load_workbook(source, read_only=True, data_only=True)
    sheets: List[Dict[str, Any]] = []
    try:
        for sheet_name in workbook.sheetnames:
            worksheet = workbook[sheet_name]
            targets: List[Dict[str, Any]] = []
            seen = set()
            for row in worksheet.iter_rows(values_only=True):
                raw_cells = [clean_name(str(cell)) if cell is not None else "" for cell in row]
                url_index = next(
                    (
                        i
                        for i, cell in enumerate(raw_cells)
                        if is_social_url(cell) or canonicalize_reel_url(cell, resolve_redirects=False)
                    ),
                    None,
                )
                if url_index is None:
                    continue
                url = raw_cells[url_index]
                name = ""
                if url_index + 1 < len(raw_cells):
                    candidate = raw_cells[url_index + 1]
                    if candidate and not is_social_url(candidate) and candidate.lower() not in {
                        "tên kênh", "mô tả", "source lưu", "file excel", "chú ý", "chú ys",
                        "link chatbot", "chatbot tạo ảnh", "link page đối chiếu", "tên page",
                    }:
                        name = candidate
                target = _normalize_target(url, name=name, category=sheet_name)
                if target["url"] in seen:
                    continue
                seen.add(target["url"])
                targets.append(target)
            sheets.append(
                {
                    "name": sheet_name,
                    "slug": slugify(sheet_name),
                    "is_aggregate": slugify(sheet_name) == "tong-hop",
                    "targets": targets,
                }
            )
    finally:
        workbook.close()
    return sheets


def resolve_xlsx_bytes(raw: bytes, filename: str) -> Tuple[bytes, str]:
    """Return valid .xlsx bytes, converting Google Sheets URLs, .gsheet JSON, or custom JSON."""
    if raw.startswith(b"PK\x03\x04"):
        return raw, filename

    try:
        text = raw.decode("utf-8", errors="ignore").strip()
    except Exception:
        return raw, filename

    sheet_id: Optional[str] = None
    match = re.search(r"/spreadsheets/d/([a-zA-Z0-9-_]+)", text)
    if match:
        sheet_id = match.group(1)
    else:
        try:
            data = json.loads(text)
        except Exception:
            data = None
        if isinstance(data, dict):
            if "sheets" in data and isinstance(data["sheets"], list):
                wb = openpyxl.Workbook()
                for idx, s in enumerate(data["sheets"]):
                    raw_title = str(s.get("name") or f"Sheet {idx+1}")
                    # Excel forbids \ / ? * : [ ] and caps worksheet titles at 31 chars.
                    title = re.sub(r'[\\/*?:\[\]]', "_", raw_title).strip()[:31] or f"Sheet {idx+1}"
                    ws = wb.active if idx == 0 else wb.create_sheet(title=title)
                    ws.title = title
                    ws.append(["url", "name"])
                    for t in s.get("targets", []):
                        url = t.get("url") if isinstance(t, dict) else str(t)
                        name = t.get("name", "") if isinstance(t, dict) else ""
                        ws.append([url, name])
                buf = io.BytesIO()
                wb.save(buf)
                stem = Path(filename).stem or "custom_sources"
                clean_filename = f"{stem}.xlsx" if not stem.endswith(".xlsx") else stem
                return buf.getvalue(), clean_filename
            if "doc_id" in data:
                sheet_id = str(data["doc_id"])
            elif "url" in data and isinstance(data["url"], str):
                url_match = re.search(r"/spreadsheets/d/([a-zA-Z0-9-_]+)", data["url"])
                if url_match:
                    sheet_id = url_match.group(1)

    if sheet_id:
        export_url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=xlsx"
        req = urllib.request.Request(export_url, headers={"User-Agent": "Mozilla/5.0"})
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                downloaded = resp.read()
                if downloaded.startswith(b"PK\x03\x04"):
                    stem = Path(filename).stem or f"google_sheet_{sheet_id[:8]}"
                    clean_filename = f"{stem}.xlsx" if not stem.endswith(".xlsx") else stem
                    return downloaded, clean_filename
                err_text = downloaded[:400].decode("utf-8", errors="ignore").lower()
                if "service login" in err_text or "accounts.google.com" in err_text:
                    raise ValueError(
                        "Google Sheet này chưa được cấp quyền công khai. Vui lòng mở file trên Google Drive → "
                        "chọn Chia sẻ (Share) → chọn 'Bất kỳ ai có đường liên kết' (Anyone with link - quyền Xem) rồi thử lại."
                    )
                raise ValueError("Không thể tải Google Sheet về định dạng Excel. Hãy kiểm tra quyền truy cập file.")
        except urllib.error.HTTPError as exc:
            if exc.code in (401, 403):
                raise ValueError(
                    "Google Sheet bị từ chối truy cập (401/403). Vui lòng vào Chia sẻ (Share) → bật quyền xem công khai."
                ) from exc
            raise ValueError(f"Không thể tải Google Sheet (HTTP {exc.code}): {exc.reason}") from exc
        except urllib.error.URLError as exc:
            raise ValueError(f"Lỗi kết nối khi tải Google Sheet: {exc.reason}") from exc

    return raw, filename


# -- Social Profile Store and Query ------------------------------------------
DEFAULT_SEEDS = [
    {
        "name": "Mẹ chồng - nàng dâu",
        "targets": [
            {"name": "Mẹ chồng vào bếp", "url": "https://www.facebook.com/100084795256037"},
            {"name": "Nàng dâu kể chuyện", "url": "https://www.facebook.com/Nangdaukechuyen"},
            {"name": "Mẹ dạy mẹo hay", "url": "https://www.facebook.com/Medaymeohay"},
        ],
    },
    {
        "name": "Thực phẩm bẩn",
        "targets": [{"name": "Đơn giản thôi", "url": "https://www.facebook.com/dongianthoi.ok"}],
    },
    {
        "name": "Vợ chồng",
        "targets": [{"name": "Gia trưởng lo cho em", "url": "https://www.facebook.com/Giatruonglochoem"}],
    },
    {
        "name": "Cỏ cây sức khoẻ",
        "targets": [{"name": "Sống khoẻ mỗi ngày", "url": "https://www.facebook.com/100084795256037"}],
    },
]


class SocialProfileStore:
    """PostgreSQL-backed store for competitor social accounts organized by topic."""

    def __init__(self) -> None:
        try:
            from tools.app.backend.db import init_schema
            init_schema()
            self._ensure_seeds("default")
        except Exception:
            pass

    def claim_legacy_topics(self, user_id: str) -> None:
        """Migrate unassigned 'default' or test legacy topics to the given user account."""
        from tools.app.backend.db import tx
        with tx() as conn:
            cur = conn.execute("SELECT COUNT(*) FROM topics WHERE user_id = %s", (user_id,))
            user_count = cur.fetchone()[0]
            if user_count == 0:
                for src in ("default", "uid_hieu_111"):
                    cur = conn.execute("SELECT COUNT(*) FROM topics WHERE user_id = %s", (src,))
                    if cur.fetchone()[0] > 0:
                        conn.execute("UPDATE topics SET user_id = %s WHERE user_id = %s", (user_id, src))
                        conn.execute("UPDATE profiles SET user_id = %s WHERE user_id = %s", (user_id, src))
                        break

    def _ensure_seeds(self, user_id: str = "default") -> None:
        if user_id != "default":
            # Real accounts start clean with their own library. NEVER copy from default or other users!
            return
        from tools.app.backend.db import tx
        with tx() as conn:
            cur = conn.execute("SELECT COUNT(*) FROM topics WHERE user_id = 'default'")
            if cur.fetchone()[0] == 0:
                now = now_iso()
                for seed in DEFAULT_SEEDS:
                    slug = slugify(seed["name"])
                    conn.execute(
                        "INSERT INTO topics (user_id, slug, name, created_at) VALUES ('default', %s, %s, %s) ON CONFLICT DO NOTHING",
                        (slug, seed["name"], now),
                    )
                    for target in seed["targets"]:
                        handle, canonical = facebook_handle(target["url"])
                        conn.execute(
                            "INSERT INTO profiles (user_id, topic_slug, name, url, handle, created_at) VALUES ('default', %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING",
                            (slug, target["name"], canonical, handle, now),
                        )

    def list_topics(self, user_id: str = "default", query: Optional[str] = None) -> List[Dict[str, Any]]:
        """Query topics and attached social profiles, optionally filtered by keyword."""
        self._ensure_seeds(user_id)
        from tools.app.backend.db import ro
        with ro() as conn:
            rows = conn.execute(
                "SELECT t.slug, t.name, p.name, p.url, p.handle "
                "FROM topics t "
                "LEFT JOIN profiles p ON p.user_id = t.user_id AND p.topic_slug = t.slug "
                "WHERE t.user_id = %s "
                "ORDER BY t.created_at ASC, p.id ASC",
                (user_id,),
            ).fetchall()
        grouped: Dict[str, Dict[str, Any]] = {}
        for slug, t_name, p_name, p_url, p_handle in rows:
            entry = grouped.get(slug)
            if entry is None:
                entry = {"name": t_name, "slug": slug, "targets": []}
                grouped[slug] = entry
            if p_url is not None:
                entry["targets"].append({"name": p_name, "url": p_url, "handle": p_handle})
        q = (query or "").strip().lower()
        if not q:
            return list(grouped.values())
        results: List[Dict[str, Any]] = []
        for entry in grouped.values():
            topic_matches = q in entry["name"].lower() or q in entry["slug"]
            if topic_matches:
                results.append(entry)
            else:
                matched_targets = [
                    t for t in entry["targets"]
                    if q in t["name"].lower() or q in t["url"].lower() or q in t["handle"].lower()
                ]
                if matched_targets:
                    results.append({"name": entry["name"], "slug": entry["slug"], "targets": matched_targets})
        return results

    def get_topic(self, slug: str, user_id: str = "default") -> Optional[Dict[str, Any]]:
        from tools.app.backend.db import ro
        with ro() as conn:
            row = conn.execute("SELECT slug, name FROM topics WHERE user_id = %s AND slug = %s", (user_id, slug)).fetchone()
            if not row:
                return None
            slug, name = row
            p_rows = conn.execute(
                "SELECT name, url, handle FROM profiles WHERE user_id = %s AND topic_slug = %s ORDER BY id ASC",
                (user_id, slug),
            ).fetchall()
            return {
                "name": name,
                "slug": slug,
                "targets": [{"name": r[0], "url": r[1], "handle": r[2]} for r in p_rows],
            }

    def upsert_topic(
        self, name: str, targets: Optional[List[Dict[str, Any]]] = None, user_id: str = "default"
    ) -> Dict[str, Any]:
        slug = slugify(name)
        now = now_iso()
        from tools.app.backend.db import tx
        with tx() as conn:
            conn.execute(
                "INSERT INTO topics (user_id, slug, name, created_at) VALUES (%s, %s, %s, %s) "
                "ON CONFLICT(user_id, slug) DO UPDATE SET name = EXCLUDED.name",
                (user_id, slug, name.strip(), now),
            )
            if targets:
                for target in targets:
                    url = target.get("url") or ""
                    if not url:
                        continue
                    handle, canonical = social_handle(url)
                    _validate_profile_target(handle, canonical)
                    t_name = clean_name(target.get("name") or handle)
                    conn.execute(
                        "INSERT INTO profiles (user_id, topic_slug, name, url, handle, created_at) VALUES (%s, %s, %s, %s, %s, %s) "
                        "ON CONFLICT(user_id, topic_slug, url) DO UPDATE SET name = EXCLUDED.name",
                        (user_id, slug, t_name, canonical, handle, now),
                    )
        return self.get_topic(slug, user_id=user_id) or {"name": name, "slug": slug, "targets": targets or []}

    def add_profile(
        self, topic_name_or_slug: str, url: str, name: Optional[str] = None, user_id: str = "default"
    ) -> Dict[str, Any]:
        slug = slugify(topic_name_or_slug)
        handle, canonical = social_handle(url)
        _validate_profile_target(handle, canonical)
        channel_name = clean_name(name or handle)
        now = now_iso()
        from tools.app.backend.db import tx
        with tx() as conn:
            row = conn.execute("SELECT slug, name FROM topics WHERE user_id = %s AND slug = %s", (user_id, slug)).fetchone()
            if not row:
                conn.execute(
                    "INSERT INTO topics (user_id, slug, name, created_at) VALUES (%s, %s, %s, %s)",
                    (user_id, slug, topic_name_or_slug.strip(), now),
                )
            conn.execute(
                "INSERT INTO profiles (user_id, topic_slug, name, url, handle, created_at) VALUES (%s, %s, %s, %s, %s, %s) "
                "ON CONFLICT(user_id, topic_slug, url) DO UPDATE SET name = EXCLUDED.name",
                (user_id, slug, channel_name, canonical, handle, now),
            )
        return self.get_topic(slug, user_id=user_id) or {"name": topic_name_or_slug, "slug": slug, "targets": []}

    def delete_profile(self, topic_slug: str, url: str, user_id: str = "default") -> bool:
        _, canonical = social_handle(url)
        from tools.app.backend.db import tx
        with tx() as conn:
            res = conn.execute(
                "DELETE FROM profiles WHERE user_id = %s AND topic_slug = %s AND (url = %s OR url = %s)",
                (user_id, topic_slug, url, canonical),
            )
            return res.rowcount > 0

    def delete_topic(self, topic_slug: str, user_id: str = "default") -> bool:
        from tools.app.backend.db import tx
        with tx() as conn:
            conn.execute("DELETE FROM profiles WHERE user_id = %s AND topic_slug = %s", (user_id, topic_slug))
            res = conn.execute("DELETE FROM topics WHERE user_id = %s AND slug = %s", (user_id, topic_slug))
            return res.rowcount > 0

    def import_from_source(self, raw: bytes, filename: str, user_id: str = "default") -> List[Dict[str, Any]]:
        """Parse an Excel or Google Sheet and persist the discovered topics and profiles."""
        xlsx_bytes, _ = resolve_xlsx_bytes(raw, filename)
        sheets = parse_workbook(xlsx_bytes)
        for sheet in sheets:
            self.upsert_topic(sheet["name"], sheet["targets"], user_id=user_id)
        return self.list_topics(user_id=user_id)


PROFILE_STORE = SocialProfileStore()
