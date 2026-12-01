from datetime import datetime, timezone
import json
from unittest.mock import patch

import pytest

from tools.app.backend import notifications
from tools.app.backend.profiles import PROFILE_STORE
from tools.app.backend.services.dm_service import link_psid_to_user


def test_upsert_validation_and_initial_run_date():
    with pytest.raises(ValueError, match="topic_slug"):
        notifications.upsert_notification("u1", "   ", "08:00")

    with pytest.raises(ValueError, match="notify_time"):
        notifications.upsert_notification("u1", "fashion", "25:99")

    # 01:00 UTC == 08:00 UTC+7 (offset=420) -> 09:00 is still upcoming today
    now_0800_local = datetime(2026, 12, 1, 1, 0, tzinfo=timezone.utc)
    upcoming = notifications.upsert_notification(
        "u1",
        "fashion",
        "09:00",
        topic_name="Fashion",
        timezone_offset_min=420,
        now_utc=now_0800_local,
    )
    assert upcoming["last_run_date"] is None
    assert upcoming["enabled"] is True

    # 07:00 is already past 08:00 local -> starts tomorrow (last_run_date = today)
    past = notifications.upsert_notification(
        "u1",
        "tech",
        "07:00",
        topic_name="Tech",
        timezone_offset_min=420,
        now_utc=now_0800_local,
    )
    assert past["last_run_date"] == "2026-12-01"

    rows = notifications.list_notifications("u1")
    assert len(rows) == 2

    assert notifications.delete_notification("u1", upcoming["id"]) is True
    assert notifications.delete_notification("u1", upcoming["id"]) is False


def test_scheduler_tick_resolves_topic_targets_and_skips_empty():
    PROFILE_STORE.upsert_topic(
        "Fashion",
        targets=[
            {"name": "Style Channel", "url": "https://facebook.com/style"},
            {"name": "Streetwear", "url": "https://facebook.com/street"},
        ],
        user_id="u_sched",
    )
    PROFILE_STORE.upsert_topic("Empty Topic", targets=[], user_id="u_sched")

    now_0730_local = datetime(2026, 12, 1, 0, 30, tzinfo=timezone.utc)
    due = notifications.upsert_notification(
        "u_sched",
        "fashion",
        "08:00",
        topic_name="Fashion",
        timezone_offset_min=420,
        now_utc=now_0730_local,
    )
    empty_due = notifications.upsert_notification(
        "u_sched",
        "empty-topic",
        "08:00",
        topic_name="Empty Topic",
        timezone_offset_min=420,
        now_utc=now_0730_local,
    )
    future = notifications.upsert_notification(
        "u_sched",
        "future-topic",
        "10:00",
        topic_name="Future",
        timezone_offset_min=420,
        now_utc=now_0730_local,
    )

    now_0805_local = datetime(2026, 12, 1, 1, 5, tzinfo=timezone.utc)
    with (
        patch("tools.app.backend.notifications.configured_agent", return_value={"id": "agy"}),
        patch("tools.app.backend.notifications.create_job", return_value={"id": "job_daily_1"}) as mock_create,
    ):
        created = notifications.run_daily_scheduler_tick(now_utc=now_0805_local)
        assert created == ["job_daily_1"]
        mock_create.assert_called_once()
        payload = json.loads(mock_create.call_args[0][0].decode("utf-8"))
        assert payload["sheets"][0]["name"] == "Fashion"
        assert [t["url"] for t in payload["sheets"][0]["targets"]] == [
            "https://www.facebook.com/style",
            "https://www.facebook.com/street",
        ]
        options_arg = mock_create.call_args[0][2]
        assert options_arg["notification_id"] == due["id"]
        assert options_arg["notify_topic_name"] == "Fashion"

        # Second tick on the same day must not re-run the due schedule
        created_again = notifications.run_daily_scheduler_tick(now_utc=now_0805_local)
        assert created_again == []

    refreshed = {r["id"]: r for r in notifications.list_notifications("u_sched")}
    assert refreshed[due["id"]]["last_run_date"] == "2026-12-01"
    assert refreshed[due["id"]]["last_job_id"] == "job_daily_1"
    assert refreshed[empty_due["id"]]["last_run_date"] is None
    assert refreshed[future["id"]]["last_run_date"] is None


def test_notify_job_completed_sends_facebook_dm_or_skips_unlinked(monkeypatch):
    monkeypatch.setenv("APP_PUBLIC_URL", "https://app.example.com")
    now_0730_local = datetime(2026, 12, 1, 0, 30, tzinfo=timezone.utc)
    sched = notifications.upsert_notification(
        "u_dm",
        "fashion",
        "08:00",
        topic_name="Fashion",
        timezone_offset_min=420,
        now_utc=now_0730_local,
    )

    with patch("tools.app.backend.notifications.send_messenger_reply") as mock_send:
        assert notifications.notify_job_completed("job_1", "u_dm", "completed", sched["id"], "Fashion") is False
        mock_send.assert_not_called()

    link_psid_to_user("psid_dm_1", "u_dm", "DM User")
    with (
        patch("tools.app.backend.notifications.get_credentials", return_value=("page_1", "tok_1")),
        patch("tools.app.backend.notifications.send_messenger_reply", return_value=True) as mock_send,
    ):
        assert notifications.notify_job_completed("job_1", "u_dm", "completed", sched["id"], "Fashion") is True
        mock_send.assert_called_once()
        args, kwargs = mock_send.call_args
        assert args[0] == "page_1"
        assert args[1] == "tok_1"
        assert args[2] == "psid_dm_1"
        assert "https://app.example.com/?tab=analyzer&job_id=job_1" in args[3]
        assert kwargs.get("proactive") is True

    updated = notifications.list_notifications("u_dm")[0]
    assert updated["last_notified_at"] is not None
