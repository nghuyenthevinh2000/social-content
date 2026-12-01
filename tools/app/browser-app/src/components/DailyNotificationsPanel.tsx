import { IonIcon } from '@ionic/react';
import { checkmarkOutline, notificationsOutline } from 'ionicons/icons';
import React, { useEffect, useMemo, useState } from 'react';

import { apiJson } from '../api';
import { useLocale } from '../locales';
import type { TopicItem } from '../pages/Home';

export type DailyNotification = {
  id: string;
  user_id: string;
  topic_slug: string;
  topic_name: string;
  notify_time: string;
  timezone_offset_min: number;
  enabled: boolean;
  last_run_date: string | null;
  last_job_id: string | null;
  last_notified_at: string | null;
};

type Props = {
  isOpen: boolean;
  onClose: () => void;
  topics: TopicItem[];
  fbName: string | null | undefined;
  generatingLinkCode: boolean;
  onLinkMessenger: () => void;
  onOpenJob: (jobId: string) => void;
  demoTopicSlug: string;
};

export const DailyNotificationsPanel: React.FC<Props> = ({
  isOpen,
  onClose,
  topics,
  fbName,
  generatingLinkCode,
  onLinkMessenger,
  onOpenJob,
  demoTopicSlug,
}) => {
  const { t } = useLocale();
  const [items, setItems] = useState<DailyNotification[]>([]);
  const [selectedSlug, setSelectedSlug] = useState('');
  const [notifyTime, setNotifyTime] = useState('08:00');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const realTopics = useMemo(
    () => topics.filter((topic) => topic.slug !== demoTopicSlug && topic.targets.length > 0),
    [topics, demoTopicSlug],
  );

  const effectiveSelectedSlug = realTopics.some((topic) => topic.slug === selectedSlug)
    ? selectedSlug
    : (realTopics[0]?.slug ?? '');

  useEffect(() => {
    if (!isOpen) return;
    let ignore = false;
    apiJson<{ ok: boolean; notifications?: DailyNotification[] }>('/api/notifications')
      .then((res) => {
        if (!ignore && Array.isArray(res.notifications)) {
          setItems(res.notifications);
        }
      })
      .catch(() => {});
    return () => {
      ignore = true;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  async function upsertSchedule(payload: {
    topic_slug: string;
    topic_name: string;
    notify_time: string;
    enabled: boolean;
  }): Promise<boolean> {
    setSaving(true);
    setError(null);
    try {
      const res = await apiJson<{ ok: boolean; notification: DailyNotification }>('/api/notifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          timezone_offset_min: -new Date().getTimezoneOffset(),
        }),
      });
      setItems((prev) => {
        const rest = prev.filter((item) => item.id !== res.notification.id);
        return [res.notification, ...rest];
      });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!effectiveSelectedSlug) return;
    const topic = realTopics.find((item) => item.slug === effectiveSelectedSlug);
    const ok = await upsertSchedule({
      topic_slug: effectiveSelectedSlug,
      topic_name: topic?.name || effectiveSelectedSlug,
      notify_time: notifyTime,
      enabled: true,
    });
    if (ok) {
      onLinkMessenger();
    }
  }

  async function handleToggle(item: DailyNotification) {
    await upsertSchedule({
      topic_slug: item.topic_slug,
      topic_name: item.topic_name,
      notify_time: item.notify_time,
      enabled: !item.enabled,
    });
  }

  async function handleDelete(id: string) {
    setError(null);
    try {
      await apiJson('/api/notifications/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      setItems((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="payment-backdrop" onClick={onClose}>
      <div
        className="payment-sheet daily-notifications-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t.notifications.title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="payment-sheet-head">
          <div className="payment-sheet-title">
            <IonIcon icon={notificationsOutline} aria-hidden="true" />
            <h3>{t.notifications.title}</h3>
          </div>
          <button type="button" className="payment-close-btn" aria-label={t.common.close} onClick={onClose}>
            ✕
          </button>
        </div>

        <p className="muted payment-subtext">{t.notifications.subtitle}</p>

        {!fbName && (
          <div className="alert daily-notify-alert">
            <span>{t.notifications.linkMessengerPrompt}</span>
            <button type="button" className="link-fb-btn" onClick={onLinkMessenger} disabled={generatingLinkCode}>
              {generatingLinkCode ? t.library.linkMessengerLoading : t.library.linkMessengerBtn}
            </button>
          </div>
        )}

        {realTopics.length === 0 ? (
          <p className="muted daily-notify-empty">{t.notifications.noTopicsHint}</p>
        ) : (
          <form className="daily-notify-form" onSubmit={handleSubmit}>
            <select
              className="text-input small daily-notify-select"
              aria-label={t.notifications.topicLabel}
              value={effectiveSelectedSlug}
              onChange={(e) => setSelectedSlug(e.target.value)}
            >
              {realTopics.map((topic) => (
                <option key={topic.slug} value={topic.slug}>
                  {topic.name}
                </option>
              ))}
            </select>
            <input
              type="time"
              className="text-input small daily-notify-time"
              aria-label={t.notifications.timeLabel}
              value={notifyTime}
              onChange={(e) => setNotifyTime(e.target.value)}
              required
            />
            <button
              type="submit"
              className="primary daily-notify-submit"
              aria-label={saving ? t.notifications.savingBtn : t.notifications.saveBtn}
              title={t.notifications.saveBtn}
              disabled={saving || !effectiveSelectedSlug}
            >
              <IonIcon icon={checkmarkOutline} aria-hidden="true" />
            </button>
          </form>
        )}

        {error && <div className="alert error daily-notify-feedback">{error}</div>}

        {fbName &&
          (items.length === 0 ? (
            <p className="muted empty daily-notify-empty">{t.notifications.emptyList}</p>
          ) : (
            <div className="daily-notify-list">
              {items.map((item) => (
                <div key={item.id} className="channel-card">
                  <div className="channel-info">
                    <span className="channel-name">{item.topic_name || item.topic_slug}</span>
                    <span className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                      {item.notify_time}
                    </span>
                    {item.last_job_id && (
                      <button
                        type="button"
                        className="ghost small"
                        onClick={() => {
                          onClose();
                          onOpenJob(item.last_job_id!);
                        }}
                        style={{ alignSelf: 'flex-start', marginTop: 'var(--space-1)' }}
                      >
                        {t.notifications.viewLatestBtn}
                      </button>
                    )}
                  </div>
                  <div className="daily-notify-actions">
                    <button type="button" className="ghost small" onClick={() => handleToggle(item)} disabled={saving}>
                      {item.enabled ? t.notifications.enabledLabel : t.notifications.pausedLabel}
                    </button>
                    <button
                      type="button"
                      className="channel-del-btn"
                      aria-label={t.notifications.deleteAria(item.topic_name || item.topic_slug)}
                      onClick={() => handleDelete(item.id)}
                    >
                      ✕
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ))}
      </div>
    </div>
  );
};
