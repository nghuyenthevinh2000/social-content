"""Daily topic analysis scheduling and Facebook DM result notifications."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
import logging
import os
import re
from typing import Any, Dict, List, Optional
import uuid

from tools.app.backend.db import ro, tx
from tools.app.backend.profiles import PROFILE_STORE
from tools.app.backend.research_engine.research import configured_agent, create_job
from tools.app.backend.services.dm_service import get_credentials, send_messenger_reply
from tools.app.backend.store import now_iso

logger = logging.getLogger("notifications")

TIME_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


def _local_date_and_hhmm(offset_min: int, now_utc: Optional[datetime] = None) -> tuple[str, str]:
    base = now_utc or datetime.now(timezone.utc)
    if base.tzinfo is None:
        base = base.replace(tzinfo=timezone.utc)
    local_dt = base + timedelta(minutes=offset_min)
    return local_dt.strftime("%Y-%m-%d"), local_dt.strftime("%H:%M")


def _row_to_dict(row: Any) -> Dict[str, Any]:
    return {
        "id": row[0],
        "user_id": row[1],
        "topic_slug": row[2],
        "topic_name": row[3],
        "notify_time": row[4],
        "timezone_offset_min": int(row[5]),
        "enabled": bool(row[6]),
        "last_run_date": row[7],
        "last_job_id": row[8],
        "last_notified_at": row[9],
        "created_at": row[10],
        "updated_at": row[11],
    }


def build_result_url(job_id: str) -> str:
    """Return the direct frontend analyzer link for a completed job."""
    base = os.environ.get("APP_PUBLIC_URL", "https://aibrand.zen-labs.link").rstrip("/")
    return f"{base}/?tab=analyzer&job_id={job_id}"


def find_psid_by_user(user_id: str) -> Optional[str]:
    """Return the most recently updated Messenger PSID linked to an app user."""
    with ro() as conn:
        cur = conn.execute(
            "SELECT psid FROM facebook_user_mappings WHERE user_id = %s ORDER BY updated_at DESC LIMIT 1",
            (user_id,),
        )
        row = cur.fetchone()
        return row[0] if row else None


def list_notifications(user_id: str) -> List[Dict[str, Any]]:
    """Return all daily notification schedules for a user, newest first."""
    with ro() as conn:
        cur = conn.execute(
            "SELECT id, user_id, topic_slug, topic_name, notify_time, "
            "timezone_offset_min, enabled, last_run_date, last_job_id, last_notified_at, "
            "created_at, updated_at "
            "FROM daily_notifications WHERE user_id = %s ORDER BY created_at DESC",
            (user_id,),
        )
        return [_row_to_dict(r) for r in cur.fetchall()]


def upsert_notification(
    user_id: str,
    topic_slug: str,
    notify_time: str,
    topic_name: str = "",
    timezone_offset_min: int = 420,
    enabled: bool = True,
    now_utc: Optional[datetime] = None,
) -> Dict[str, Any]:
    """Create or update a daily analysis notification schedule for a user's topic."""
    clean_slug = topic_slug.strip()
    if not clean_slug:
        raise ValueError("topic_slug is required")
    clean_time = notify_time.strip()
    if not TIME_RE.match(clean_time):
        raise ValueError("notify_time must be in HH:MM (24h) format")
    offset = max(-720, min(840, int(timezone_offset_min)))
    today_str, current_hhmm = _local_date_and_hhmm(offset, now_utc)
    initial_last_run_date = today_str if current_hhmm > clean_time else None

    now = now_iso()
    notif_id = f"notif_{uuid.uuid4().hex[:10]}"
    with tx() as conn:
        cur = conn.execute(
            "SELECT id, notify_time, last_run_date FROM daily_notifications "
            "WHERE user_id = %s AND topic_slug = %s",
            (user_id, clean_slug),
        )
        existing = cur.fetchone()
        if existing:
            notif_id = existing[0]
            prev_time, prev_last_run = existing[1], existing[2]
            next_last_run = prev_last_run if prev_time == clean_time else initial_last_run_date
            conn.execute(
                "UPDATE daily_notifications "
                "SET topic_name = %s, notify_time = %s, "
                "timezone_offset_min = %s, enabled = %s, last_run_date = %s, updated_at = %s "
                "WHERE id = %s",
                (
                    topic_name.strip(),
                    clean_time,
                    offset,
                    bool(enabled),
                    next_last_run,
                    now,
                    notif_id,
                ),
            )
        else:
            conn.execute(
                "INSERT INTO daily_notifications "
                "(id, user_id, topic_slug, topic_name, notify_time, "
                "timezone_offset_min, enabled, last_run_date, last_job_id, last_notified_at, "
                "created_at, updated_at) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, NULL, NULL, %s, %s)",
                (
                    notif_id,
                    user_id,
                    clean_slug,
                    topic_name.strip(),
                    clean_time,
                    offset,
                    bool(enabled),
                    initial_last_run_date,
                    now,
                    now,
                ),
            )
        cur = conn.execute(
            "SELECT id, user_id, topic_slug, topic_name, notify_time, "
            "timezone_offset_min, enabled, last_run_date, last_job_id, last_notified_at, "
            "created_at, updated_at "
            "FROM daily_notifications WHERE id = %s",
            (notif_id,),
        )
        return _row_to_dict(cur.fetchone())


def delete_notification(user_id: str, notification_id: str) -> bool:
    """Delete a user's daily notification schedule."""
    with tx() as conn:
        cur = conn.execute(
            "DELETE FROM daily_notifications WHERE id = %s AND user_id = %s",
            (notification_id, user_id),
        )
        return cur.rowcount > 0


def run_daily_scheduler_tick(now_utc: Optional[datetime] = None) -> List[str]:
    """Claim due daily schedules for today and enqueue their topic analysis jobs."""
    with ro() as conn:
        cur = conn.execute(
            "SELECT id, user_id, topic_slug, topic_name, notify_time, "
            "timezone_offset_min, enabled, last_run_date, last_job_id, last_notified_at, "
            "created_at, updated_at "
            "FROM daily_notifications WHERE enabled = TRUE"
        )
        rows = [_row_to_dict(r) for r in cur.fetchall()]

    created_job_ids: List[str] = []
    for row in rows:
        today_str, current_hhmm = _local_date_and_hhmm(row["timezone_offset_min"], now_utc)
        if row["last_run_date"] == today_str or current_hhmm < row["notify_time"]:
            continue

        topic = PROFILE_STORE.get_topic(row["topic_slug"], user_id=row["user_id"])
        if not topic or not topic.get("targets"):
            continue

        now = now_iso()
        with tx() as conn:
            cur = conn.execute(
                "UPDATE daily_notifications "
                "SET last_run_date = %s, updated_at = %s "
                "WHERE id = %s AND enabled = TRUE AND (last_run_date IS NULL OR last_run_date < %s) "
                "RETURNING id",
                (today_str, now, row["id"], today_str),
            )
            if not cur.fetchone():
                continue

        topic_name = topic.get("name") or row["topic_name"] or row["topic_slug"]
        payload = json.dumps({
            "sheets": [
                {
                    "name": topic_name,
                    "targets": [{"name": t.get("name") or t["url"], "url": t["url"]} for t in topic["targets"]],
                }
            ]
        }).encode("utf-8")

        agent_id = configured_agent()["id"]
        model_val = os.environ.get("VIRAL_APP_AGY_MODEL", "").strip()
        try:
            max_videos = max(0, min(500, int(os.environ.get("VIRAL_APP_MAX_VIDEOS") or 5)))
        except ValueError:
            max_videos = 5

        options = {
            "agent": agent_id,
            "model": model_val if (agent_id == "agy" and model_val) else None,
            "max_videos": max_videos,
            "transcribe": False,
            "window_hours": 24,
            "acp_timeout": 240,
            "notification_id": row["id"],
            "notify_topic_name": topic_name,
        }
        job = create_job(
            payload,
            topic_name,
            options,
            f"schedule-{row['user_id']}",
            user_id=row["user_id"],
            job_kind="profile",
        )
        with tx() as conn:
            conn.execute(
                "UPDATE daily_notifications SET last_job_id = %s, updated_at = %s WHERE id = %s",
                (job["id"], now_iso(), row["id"]),
            )
        created_job_ids.append(job["id"])

    return created_job_ids


def notify_job_completed(
    job_id: str,
    user_id: str,
    final_status: str,
    notification_id: str,
    topic_name: str = "",
) -> bool:
    """Send the completed daily analysis result link to the user's linked Facebook DM."""
    psid = find_psid_by_user(user_id)
    if not psid:
        logger.warning("Skipping DM notification for job %s: user %s has no linked Facebook PSID", job_id, user_id)
        return False

    page_id, token = get_credentials()
    if not token:
        logger.warning("Skipping DM notification for job %s: missing Facebook page token", job_id)
        return False

    url = build_result_url(job_id)
    label = topic_name or "đã chọn"
    if final_status == "completed":
        text = f"📊 Kết quả phân tích hằng ngày cho chủ đề {label} đã sẵn sàng!\nXem kết quả: {url}"
    else:
        text = f"⚠️ Phân tích hằng ngày cho chủ đề {label} thất bại.\nXem chi tiết: {url}"

    if not send_messenger_reply(page_id, token, psid, text, proactive=True):
        return False

    with tx() as conn:
        conn.execute(
            "UPDATE daily_notifications SET last_notified_at = %s, updated_at = %s WHERE id = %s",
            (now_iso(), now_iso(), notification_id),
        )
    return True
