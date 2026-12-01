import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { LocaleProvider } from '../locales';

import { DailyNotificationsPanel } from './DailyNotificationsPanel';

const SAMPLE_TOPICS = [
  {
    name: 'Fashion',
    slug: 'fashion',
    targets: [{ name: 'Style Channel', url: 'https://facebook.com/style' }],
  },
  {
    name: 'Tech',
    slug: 'tech',
    targets: [{ name: 'Tech Daily', url: 'https://facebook.com/tech' }],
  },
];

describe('DailyNotificationsPanel', () => {
  beforeEach(() => {
    localStorage.setItem('aibrand-locale', 'en');
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  test('renders nothing when closed', () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    render(
      <LocaleProvider>
        <DailyNotificationsPanel
          isOpen={false}
          onClose={vi.fn()}
          topics={SAMPLE_TOPICS}
          fbName={null}
          generatingLinkCode={false}
          onLinkMessenger={vi.fn()}
          onOpenJob={vi.fn()}
          demoTopicSlug="__tour_demo__"
        />
      </LocaleProvider>,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('hides schedule list when unlinked and triggers link code on submit', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method || 'GET';
      if (url.endsWith('/api/notifications') && method === 'GET') {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, notifications: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.endsWith('/api/notifications') && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}'));
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              notification: {
                id: 'notif_1',
                user_id: 'u1',
                topic_slug: body.topic_slug,
                topic_name: body.topic_name,
                notify_time: body.notify_time,
                timezone_offset_min: body.timezone_offset_min,
                enabled: body.enabled,
                last_run_date: null,
                last_job_id: null,
                last_notified_at: null,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    const onLinkMessenger = vi.fn();
    render(
      <LocaleProvider>
        <DailyNotificationsPanel
          isOpen={true}
          onClose={vi.fn()}
          topics={SAMPLE_TOPICS}
          fbName={null}
          generatingLinkCode={false}
          onLinkMessenger={onLinkMessenger}
          onOpenJob={vi.fn()}
          demoTopicSlug="__tour_demo__"
        />
      </LocaleProvider>,
    );

    fireEvent.change(screen.getByLabelText('Select topic to analyze'), {
      target: { value: 'tech' },
    });
    fireEvent.change(screen.getByLabelText('Daily time'), {
      target: { value: '09:30' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));

    await waitFor(() => {
      expect(onLinkMessenger).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByText('09:30')).not.toBeInTheDocument();
    expect(screen.queryByText('Daily notification schedule saved.')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalled();
  });

  test('renders schedule list, toggles, deletes, and closes when linked', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method || 'GET';
      if (url.endsWith('/api/notifications') && method === 'GET') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              notifications: [
                {
                  id: 'notif_1',
                  user_id: 'u1',
                  topic_slug: 'tech',
                  topic_name: 'Tech',
                  notify_time: '09:30',
                  timezone_offset_min: 420,
                  enabled: true,
                  last_run_date: null,
                  last_job_id: null,
                  last_notified_at: null,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.endsWith('/api/notifications') && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}'));
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              notification: {
                id: 'notif_1',
                user_id: 'u1',
                topic_slug: body.topic_slug,
                topic_name: body.topic_name,
                notify_time: body.notify_time,
                timezone_offset_min: body.timezone_offset_min,
                enabled: body.enabled,
                last_run_date: null,
                last_job_id: null,
                last_notified_at: null,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.endsWith('/api/notifications/delete') && method === 'POST') {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    const onClose = vi.fn();
    render(
      <LocaleProvider>
        <DailyNotificationsPanel
          isOpen={true}
          onClose={onClose}
          topics={SAMPLE_TOPICS}
          fbName="Test User"
          generatingLinkCode={false}
          onLinkMessenger={vi.fn()}
          onOpenJob={vi.fn()}
          demoTopicSlug="__tour_demo__"
        />
      </LocaleProvider>,
    );

    expect(await screen.findByText('09:30')).toBeInTheDocument();

    // Toggle paused
    fireEvent.click(screen.getByRole('button', { name: 'Active' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Paused' })).toBeInTheDocument();
    });

    // Delete schedule
    fireEvent.click(screen.getByLabelText('Delete notification schedule Tech'));
    await waitFor(() => {
      expect(screen.queryByText('09:30')).not.toBeInTheDocument();
    });

    // Close button
    fireEvent.click(screen.getByLabelText('Close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
