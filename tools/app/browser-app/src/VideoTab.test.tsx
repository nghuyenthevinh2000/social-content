import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { formatTopicForAI } from './analysis/format';
import { MediaPanel } from './components/MediaPanel';
import { VideoTab, videoDownloadUrl, videoFileUrl } from './components/VideoTab';
import type { User } from './firebase';
import { clearEditDraft, loadEditDraft, saveEditDraft } from './videoEditDraft';

const mockUser = {
  uid: 'test_uid_123',
  email: 'test@example.com',
  displayName: 'Test User',
  metadata: { lastSignInTime: '2026-11-10T10:00:00Z' },
} as unknown as User;

describe('VideoTab and MediaPanel', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('VideoTab renders login prompt when user is not logged in', () => {
    const onOpenAuth = vi.fn();
    render(<VideoTab user={null} onOpenAuth={onOpenAuth} />);

    expect(screen.getByText('Yêu cầu đăng nhập')).toBeDefined();
    expect(screen.getByText('Đăng nhập / Đăng ký')).toBeDefined();

    fireEvent.click(screen.getByText('Đăng nhập / Đăng ký'));
    expect(onOpenAuth).toHaveBeenCalled();
  });

  test('VideoTab has no file upload inputs and navigates to Profile when no profile image exists', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input: any) => {
      const url = String(input);
      if (url.includes('/api/videos/estimate') || url.includes('/api/credits')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ ok: true, balance: 500000, cost_micro: 230000, cost_usd: 0.23, can_afford: true }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/api/media')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, media: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true, jobs: [] }), { status: 200 }));
    });

    const onGoToProfile = vi.fn();
    const { container } = render(<VideoTab user={mockUser} onOpenAuth={vi.fn()} onGoToProfile={onGoToProfile} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Tạo AI Video' }));

    await waitFor(() => {
      expect(screen.getByText(/Chưa có ảnh chân dung mẫu/)).toBeDefined();
    });

    // VideoTab must NOT contain any direct file upload input
    expect(container.querySelectorAll('input[type="file"]').length).toBe(0);

    // Even with prompt text and balance, Generate button is disabled without profile image
    fireEvent.change(screen.getByPlaceholderText(/Nhập lời thoại/), {
      target: { value: 'Xin chào các bạn' },
    });
    const genBtn = screen.getByRole('button', { name: /Tạo video ngay/ });
    expect(genBtn).toBeDisabled();

    // Clicking "Đi tới Hồ sơ" navigates to Profile tab
    fireEvent.click(screen.getByRole('button', { name: 'Đi tới Hồ sơ' }));
    expect(onGoToProfile).toHaveBeenCalledTimes(1);
  });

  test('VideoTab disables generation when balance is insufficient (< $0.23)', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input: any) => {
      const url = String(input);
      if (url.includes('/api/videos/estimate') || url.includes('/api/credits')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ ok: true, balance: 0, cost_micro: 230000, cost_usd: 0.23, can_afford: false }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/api/media')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              media: [
                {
                  id: 'prof1',
                  user_id: 'test_uid_123',
                  kind: 'profile',
                  path: '/path/to/prof1.jpg',
                  mime: 'image/jpeg',
                  bytes: 12345,
                  created_at: '2026-11-10T10:00:00Z',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true, jobs: [] }), { status: 200 }));
    });

    render(<VideoTab user={mockUser} onOpenAuth={vi.fn()} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Tạo AI Video' }));

    await waitFor(() => {
      expect(screen.getByText(/Số dư không đủ/)).toBeDefined();
    });

    fireEvent.change(screen.getByPlaceholderText(/Nhập lời thoại/), {
      target: { value: 'Thử tạo video khi hết tiền' },
    });
    expect(screen.getByRole('button', { name: /Tạo video ngay/ })).toBeDisabled();
  });

  test('VideoTab selects profile/context images from Profile, confirms cost, and manages job history', async () => {
    const postCalls: { url: string; body: any }[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation((input: any, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';

      if (url.includes('/api/videos/estimate')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ ok: true, balance: 500000, cost_micro: 230000, cost_usd: 0.23, can_afford: true }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/api/media')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              media: [
                {
                  id: 'prof1',
                  user_id: 'test_uid_123',
                  kind: 'profile',
                  path: '/path/to/prof1.jpg',
                  mime: 'image/jpeg',
                  bytes: 12345,
                  created_at: '2026-11-10T10:00:00Z',
                },
                {
                  id: 'ctx1',
                  user_id: 'test_uid_123',
                  kind: 'context',
                  path: '/path/to/ctx1.png',
                  mime: 'image/png',
                  bytes: 23456,
                  created_at: '2026-11-10T10:01:00Z',
                },
                {
                  id: 'ctx2',
                  user_id: 'test_uid_123',
                  kind: 'context',
                  path: '/path/to/ctx2.jpg',
                  mime: 'image/jpeg',
                  bytes: 34567,
                  created_at: '2026-11-10T10:02:00Z',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.endsWith('/api/videos') && method === 'POST') {
        const parsed = init?.body ? JSON.parse(String(init.body)) : {};
        postCalls.push({ url, body: parsed });
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              job: {
                id: 'vj_new',
                user_id: 'test_uid_123',
                prompt: parsed.prompt,
                profile_media_id: parsed.profile_media_id,
                context_media_ids: parsed.context_media_ids,
                cost: 230000,
                cost_usd: 0.23,
                status: 'pending',
                video_path: null,
                error: null,
                created_at: '2026-11-10T10:10:00Z',
                started_at: null,
                finished_at: null,
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/cancel') || url.includes('/delete')) {
        postCalls.push({ url, body: null });
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, cancelled: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.includes('/api/videos')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              jobs: [
                {
                  id: 'vj_pending',
                  user_id: 'test_uid_123',
                  prompt: 'Video đang chờ',
                  profile_media_id: 'prof1',
                  context_media_ids: [],
                  cost: 230000,
                  cost_usd: 0.23,
                  status: 'pending',
                  video_path: null,
                  error: null,
                  created_at: '2026-11-10T10:04:00Z',
                  started_at: null,
                  finished_at: null,
                },
                {
                  id: 'vj_done',
                  user_id: 'test_uid_123',
                  prompt: 'Prompt test video',
                  profile_media_id: 'prof1',
                  context_media_ids: [],
                  cost: 230000,
                  cost_usd: 0.23,
                  status: 'completed',
                  video_path: '/path/out.mp4',
                  error: null,
                  created_at: '2026-11-10T10:05:00Z',
                  started_at: null,
                  finished_at: null,
                },
                {
                  id: 'vj_fail',
                  user_id: 'test_uid_123',
                  prompt: 'Video lỗi',
                  profile_media_id: 'prof1',
                  context_media_ids: [],
                  cost: 230000,
                  cost_usd: 0.23,
                  status: 'failed',
                  video_path: null,
                  error: 'Omni timeout',
                  created_at: '2026-11-10T10:06:00Z',
                  started_at: null,
                  finished_at: null,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(new Response('{}', { status: 200 }));
    });

    const { container } = render(<VideoTab user={mockUser} onOpenAuth={vi.fn()} />);

    const historyTab = screen.getByRole('tab', { name: 'Lịch sử' });
    fireEvent.click(historyTab);
    expect(historyTab).toHaveAttribute('aria-selected', 'true');

    await waitFor(() => {
      expect(screen.getAllByText(/Prompt test video/)[0]).toBeDefined();
      expect(screen.getByText('Hoàn tất')).toBeDefined();
      expect(screen.getByText(/Omni timeout/)).toBeDefined();
    });

    // Verify <video> tag includes ?uid=test_uid_123
    const videoEl = container.querySelector('video.video-player') as HTMLVideoElement;
    expect(videoEl?.getAttribute('src')).toBe('/api/videos/vj_done/file?uid=test_uid_123');

    // Verify AI jobs show AI tag instead of duration
    const completedCard = screen.getAllByText('Prompt test video')[0].closest('.video-card');
    expect(completedCard?.querySelector('.duration-tag')?.textContent).toBe('AI');

    // Verify download & delete icon buttons are present in card header and redundant player toolbar link is removed
    const headerDownloadLink = container.querySelector('.video-card-head-right a.download-btn') as HTMLAnchorElement;
    expect(headerDownloadLink).toBeDefined();
    expect(headerDownloadLink?.getAttribute('href')).toBe('/api/videos/vj_done/file?uid=test_uid_123&download=1');
    expect(headerDownloadLink?.getAttribute('download')).toBe('video-vj_done.mp4');
    expect(headerDownloadLink?.getAttribute('aria-label')).toBe('Tải về');
    expect(headerDownloadLink?.querySelector('ion-icon')).not.toBeNull();
    const headerDeleteBtn = container.querySelector(
      '.video-card-head-right button[aria-label="Xoá"]',
    ) as HTMLButtonElement;
    expect(headerDeleteBtn).not.toBeNull();
    expect(headerDeleteBtn?.querySelector('ion-icon')).not.toBeNull();
    expect(container.querySelector('a.download-video-action')).toBeNull();

    // Pending and failed cards do not have download links
    const pendingCard = screen.getAllByText('Video đang chờ')[0].closest('.video-card');
    expect(pendingCard?.querySelector('a.download-btn')).toBeNull();
    const failedCard = screen.getAllByText('Video lỗi')[0].closest('.video-card');
    expect(failedCard?.querySelector('a.download-btn')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Tạo AI Video' }));

    await waitFor(() => {
      expect(screen.getByText('Đã chọn ảnh đại diện mẫu')).toBeDefined();
    });

    // Verify <img> tags include ?uid=test_uid_123 so browser requests succeed
    const profileImg = container.querySelector('[data-testid="profile-select-prof1"] img') as HTMLImageElement;
    expect(profileImg?.getAttribute('src')).toBe('/api/media/prof1?uid=test_uid_123');

    // Toggle context image ctx1 selection
    fireEvent.click(screen.getByTestId('context-select-ctx1'));
    expect(screen.getByText(/đã chọn 1\/2/)).toBeDefined();

    // Enter prompt and open Confirm Modal
    fireEvent.change(screen.getByPlaceholderText(/Nhập lời thoại/), {
      target: { value: 'Chia sẻ công thức làm bánh mì' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Tạo video ngay/ }));

    expect(screen.getByText('Xác nhận tạo video AI')).toBeDefined();
    expect(screen.getByText('$0.27')).toBeDefined(); // 0.50 - 0.23 = 0.27 remaining
    expect(screen.getByText('1 ảnh')).toBeDefined();

    // Confirm creation
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận tạo' }));
    await waitFor(() => {
      expect(postCalls.some((c) => c.url.endsWith('/api/videos'))).toBe(true);
    });
    const createCall = postCalls.find((c) => c.url.endsWith('/api/videos'))!;
    expect(createCall.body).toEqual({
      prompt: 'Chia sẻ công thức làm bánh mì',
      profile_media_id: 'prof1',
      context_media_ids: ['ctx1'],
      duration: 15,
    });

    // Test cancel pending job button
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ & Hoàn tiền' }));
    await waitFor(() => {
      expect(postCalls.some((c) => c.url.includes('/api/videos/vj_pending/cancel'))).toBe(true);
    });
  });

  test('VideoTab defaults to Edit Video mode, submits local/history edit jobs, and switches to Generate AI Video', async () => {
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:local-video-preview');
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const editCalls: { url: string; headers: any; body: any }[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation((input: any, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      if (url.includes('/api/videos/estimate')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ ok: true, balance: 500000, cost_micro: 230000, cost_usd: 0.23, can_afford: true }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/api/media')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, media: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.endsWith('/api/videos/edit') && method === 'POST') {
        const hdrs = Object.fromEntries(new Headers(init?.headers).entries());
        editCalls.push({ url, headers: hdrs, body: init?.body });
        const promptText = hdrs['x-edit-prompt']
          ? decodeURIComponent(hdrs['x-edit-prompt'])
          : JSON.parse(String(init?.body)).prompt;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              job: {
                id: `ve_${editCalls.length}`,
                user_id: 'test_uid_123',
                prompt: promptText,
                profile_media_id: '',
                context_media_ids: [],
                cost: 0,
                cost_usd: 0,
                status: 'pending',
                video_path: null,
                error: null,
                created_at: '2026-11-10T10:15:00Z',
                started_at: null,
                finished_at: null,
                job_type: 'edit',
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/api/videos')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              jobs: [
                {
                  id: 'vj_done',
                  user_id: 'test_uid_123',
                  prompt: 'Video mẫu hoàn tất',
                  profile_media_id: 'prof1',
                  context_media_ids: [],
                  cost: 230000,
                  cost_usd: 0.23,
                  status: 'completed',
                  video_path: '/path/out.mp4',
                  error: null,
                  created_at: '2026-11-10T10:05:00Z',
                  started_at: null,
                  finished_at: null,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(new Response('{}', { status: 200 }));
    });

    const { container } = render(
      <VideoTab user={mockUser} onOpenAuth={vi.fn()} editReferenceUrl="https://www.facebook.com/reel/999" />,
    );

    const editTab = screen.getByRole('tab', { name: 'Edit Video' });
    const genTab = screen.getByRole('tab', { name: 'Tạo AI Video' });
    expect(editTab).toHaveAttribute('aria-selected', 'true');
    expect(genTab).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByText('https://www.facebook.com/reel/999')).toBeDefined();
    expect(container.querySelector('.video-edit-history')).toBeNull();

    const applyBtn = screen.getByRole('button', { name: 'Custom Edit (Pro)' });
    expect(applyBtn).toBeDisabled();

    // Pick a local video file and submit edit
    const fileInput = container.querySelector('input[type="file"][accept="video/*"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();
    const file = new File(['video-bytes'], 'sample-clip.mp4', { type: 'video/mp4' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(createObjectUrlSpy).toHaveBeenCalledWith(file);
      const preview = container.querySelector('.video-edit-preview video.video-player') as HTMLVideoElement;
      expect(preview?.getAttribute('src')).toBe('blob:local-video-preview');
    });
    expect(screen.getByText('sample-clip.mp4')).toBeDefined();

    fireEvent.change(screen.getByPlaceholderText(/Mô tả chỉnh sửa/), {
      target: { value: 'Thêm phụ đề tiếng Việt' },
    });
    expect(applyBtn).toBeEnabled();
    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(editCalls.length).toBe(1);
      const toast = document.querySelector('ion-toast');
      expect(toast).not.toBeNull();
      expect(toast?.getAttribute('message')).toBe('Đã gửi yêu cầu chỉnh sửa video!');
      expect(revokeObjectUrlSpy).not.toHaveBeenCalledWith('blob:local-video-preview');
    });
    expect(decodeURIComponent(editCalls[0].headers['x-edit-prompt'])).toBe('Thêm phụ đề tiếng Việt');
    expect(decodeURIComponent(editCalls[0].headers['x-reference-url'])).toBe('https://www.facebook.com/reel/999');

    // Switch to Generate AI Video
    fireEvent.click(genTab);
    expect(genTab).toHaveAttribute('aria-selected', 'true');
    expect(container.querySelectorAll('input[type="file"]').length).toBe(0);
  });

  test('VideoTab preserves controlled editSourceFile across unmount/remount (tab switch + Copy Edit)', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:persisted-video');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ ok: true, media: [], jobs: [], balance: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    const file = new File(['video-bytes'], 'my-uploaded-clip.mp4', { type: 'video/mp4' });
    const { unmount } = render(
      <VideoTab user={mockUser} onOpenAuth={vi.fn()} editSourceFile={file} editPrompt="" editReferenceUrl="" />,
    );
    await waitFor(() => {
      expect(screen.getByText('my-uploaded-clip.mp4')).toBeDefined();
    });

    // Simulate switching away to Analyze tab and returning via Copy Edit
    unmount();
    const { container } = render(
      <VideoTab
        user={mockUser}
        onOpenAuth={vi.fn()}
        editSourceFile={file}
        editPrompt="Copy edit style"
        editReferenceUrl="https://www.facebook.com/reel/555"
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('my-uploaded-clip.mp4')).toBeDefined();
      const preview = container.querySelector('.video-edit-preview video.video-player') as HTMLVideoElement;
      expect(preview?.getAttribute('src')).toBe('blob:persisted-video');
    });
    expect(screen.getByText('https://www.facebook.com/reel/555')).toBeDefined();
  });

  test('videoEditDraft persists and clears edit prompt, reference URL, and historyJobId', () => {
    localStorage.clear();
    expect(loadEditDraft()).toEqual({
      prompt: '',
      referenceUrl: '',
      historyJobId: null,
      templateId: null,
      editMode: 'flash_edit',
    });

    saveEditDraft({
      prompt: 'Add captions and zoom',
      referenceUrl: 'https://www.tiktok.com/@a/video/1',
      historyJobId: 'vj_123',
      templateId: 'kinetic-explainer',
      editMode: 'pro_edit',
    });
    expect(loadEditDraft()).toEqual({
      prompt: 'Add captions and zoom',
      referenceUrl: 'https://www.tiktok.com/@a/video/1',
      historyJobId: 'vj_123',
      templateId: 'kinetic-explainer',
      editMode: 'pro_edit',
    });

    clearEditDraft();
    expect(loadEditDraft()).toEqual({
      prompt: '',
      referenceUrl: '',
      historyJobId: null,
      templateId: null,
      editMode: 'flash_edit',
    });
  });

  test('VideoTab renders progressbar for active jobs and omits it for completed/failed jobs', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input: any) => {
      const url = String(input);
      if (url.includes('/api/videos/estimate')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, balance: 500000, cost_micro: 230000, cost_usd: 0.23 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.includes('/api/media')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, media: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.includes('/api/videos')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              jobs: [
                {
                  id: 've_running',
                  user_id: 'test_uid_123',
                  prompt: 'Editing video',
                  profile_media_id: '',
                  context_media_ids: [],
                  cost: 0,
                  cost_usd: 0,
                  status: 'running',
                  job_type: 'edit',
                  video_path: null,
                  error: null,
                  created_at: new Date(Date.now() - 20_000).toISOString(),
                  started_at: new Date(Date.now() - 20_000).toISOString(),
                  finished_at: null,
                },
                {
                  id: 'vj_done',
                  user_id: 'test_uid_123',
                  prompt: 'Done video',
                  profile_media_id: 'prof1',
                  context_media_ids: [],
                  cost: 230000,
                  cost_usd: 0.23,
                  status: 'completed',
                  video_path: '/path/out.mp4',
                  error: null,
                  created_at: '2026-11-10T10:05:00Z',
                  started_at: null,
                  finished_at: null,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(new Response('{}', { status: 200 }));
    });

    render(<VideoTab user={mockUser} onOpenAuth={vi.fn()} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Lịch sử' }));

    const bars = await screen.findAllByRole('progressbar');
    expect(bars).toHaveLength(1);
    const pct = Number(bars[0].getAttribute('aria-valuenow'));
    expect(pct).toBeGreaterThanOrEqual(10);
    expect(pct).toBeLessThanOrEqual(95);
    expect(screen.getByText('Đang phân tích video…')).toBeDefined();
  });

  test('MediaPanel renders authenticated image URLs with uid', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input: any) => {
      const url = String(input);
      if (url.includes('/api/media')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              media: [
                {
                  id: 'prof_abc',
                  user_id: 'test_uid_123',
                  kind: 'profile',
                  path: '/path/prof.jpg',
                  mime: 'image/jpeg',
                  bytes: 15360,
                  created_at: '2026-11-10T10:00:00Z',
                },
                {
                  id: 'ctx1',
                  user_id: 'test_uid_123',
                  kind: 'context',
                  path: '/path/ctx.jpg',
                  mime: 'image/jpeg',
                  bytes: 20000,
                  created_at: '2026-11-10T10:00:00Z',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(new Response('{}', { status: 200 }));
    });

    const { container } = render(<MediaPanel />);

    await waitFor(() => {
      expect(screen.getByText('Ảnh chân dung mẫu (Profile)')).toBeDefined();
      expect(screen.getByText('Ảnh bối cảnh / Sản phẩm (Context)')).toBeDefined();
    });

    const imgs = Array.from(container.querySelectorAll('img')).map((img) => img.getAttribute('src'));
    expect(imgs).toContain('/api/media/prof_abc?uid=test_uid_123');
    expect(imgs).toContain('/api/media/ctx1?uid=test_uid_123');
  });

  test('formatTopicForAI uses backend AI generated prompt directly', () => {
    const aiPrompt = `[CAMERA & COMPOSITION]\nVertical 9:16 mobile POV\n\n[ACTION & TIMECODE]\n00:00 - 00:15\n\n[AUDIO & DIALOGUE]\nSpoken Vietnamese`;
    const topic = {
      title: 'Bao lì xì giấy mỹ thuật',
      hook: 'Có ai lấy giấy mỹ thuật này in bao lì xì Tết chưa?',
      angle: 'Trải nghiệm thực tế xưởng in',
      why_viral: 'Hiếu kỳ về chất liệu giấy cao cấp',
      outline: ['1. Chọn định lượng giấy 180gsm phù hợp', '2. Kỹ thuật ép kim vàng sắc nét'],
      format: 'Reels 15s UGC',
      source_urls: [],
      generated_by: 'agent',
      prompt: aiPrompt,
    };

    expect(formatTopicForAI(topic)).toBe(aiPrompt);

    // Fallback if prompt is not present
    const legacyTopic = { ...topic, prompt: undefined };
    const fallbackText = formatTopicForAI(legacyTopic, 'Nhóm in ấn');
    expect(fallbackText).toContain('### Chủ đề: Bao lì xì giấy mỹ thuật');
    expect(fallbackText).toContain('Nhóm in ấn');
    expect(fallbackText).toContain('Có ai lấy giấy mỹ thuật này in bao lì xì Tết chưa?');
  });

  test('videoFileUrl and videoDownloadUrl generate proper URLs', () => {
    const job = {
      id: 'job_456',
      user_id: 'user_789',
    } as any;

    expect(videoFileUrl(job)).toBe('/api/videos/job_456/file?uid=user_789');
    expect(videoDownloadUrl(job)).toBe('/api/videos/job_456/file?uid=user_789&download=1');
  });

  test('VideoTab uses POST /api/videos/edit-plan and renders locally when WebCodecs is supported', async () => {
    const clientRenderMod = await import('./videoClientRender');
    const draftMod = await import('./videoEditDraft');
    vi.spyOn(clientRenderMod, 'canRenderVideoOnClient').mockResolvedValue(true);
    vi.spyOn(clientRenderMod, 'probeAndExtractKeyframes').mockResolvedValue({
      probe: {
        width: 720,
        height: 1280,
        duration: 10,
        fps: 30,
        has_audio: true,
        speech_segments: [{ start: 0.5, end: 4.5, energy: 0.2 }],
        cuts: [],
      },
      keyframes_b64: ['ZmFrZWpwZw=='],
      audio_b64: 'UklGRg==',
      decomposition: {
        speech_segments: [{ start: 0.5, end: 4.5, energy: 0.2 }],
        cuts: [],
        speech_duration_sec: 4.0,
        speaking_ratio: 0.4,
      },
    });
    const renderSpy = vi
      .spyOn(clientRenderMod, 'renderVideoEditPlan')
      .mockResolvedValue(new Blob(['rendered-mp4'], { type: 'video/mp4' }));
    const blobStore = new Map<string, Blob>();
    vi.spyOn(draftMod, 'saveJobBlob').mockImplementation(async (k, b) => {
      blobStore.set(k, b);
      return 'ok';
    });
    vi.spyOn(draftMod, 'loadJobBlob').mockImplementation(async (k) => blobStore.get(k) ?? null);
    vi.spyOn(draftMod, 'deleteJobBlob').mockImplementation(async (k) => {
      blobStore.delete(k);
    });
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: any) =>
      obj instanceof Blob && obj.size === 12 ? 'blob:rendered-local-mp4' : 'blob:source-preview',
    );
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const planJob: any = {
      id: 'vp_1',
      user_id: 'test_uid_123',
      prompt: 'Client plan captions',
      profile_media_id: '',
      context_media_ids: [],
      cost: 0,
      cost_usd: 0,
      status: 'completed',
      video_path: 'videos/test_uid_123/vp_1/edit_config.json',
      error: null,
      created_at: '2026-11-27T09:00:00Z',
      started_at: null,
      finished_at: null,
      job_type: 'edit_plan',
    };
    const postedUrls: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation((input: any, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      if (url.endsWith('/api/videos/edit-plan') && method === 'POST') {
        postedUrls.push(url);
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, job: planJob }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.endsWith('/api/videos/vp_1/plan')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, plan: { width: 720, height: 1280, fps: 24, effects: [] } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.endsWith('/api/videos/vp_1/file') && method === 'POST') {
        postedUrls.push(url);
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              job: { ...planJob, video_path: 'videos/test_uid_123/vp_1/output.mp4' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/api/videos/estimate')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, balance: 500000, cost_micro: 0, cost_usd: 0 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.includes('/api/media')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, media: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.includes('/api/videos')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, jobs: postedUrls.length ? [planJob] : [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(new Response('{}', { status: 200 }));
    });

    const srcFile = new File(['raw-mp4'], 'clip.mp4', { type: 'video/mp4' });
    render(
      <VideoTab user={mockUser} onOpenAuth={vi.fn()} editSourceFile={srcFile} editPrompt="Client plan captions" />,
    );

    const applyBtn = await screen.findByRole('button', { name: 'Custom Edit (Pro)' });
    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(postedUrls.some((u) => u.endsWith('/api/videos/edit-plan'))).toBe(true);
    });
    await waitFor(() => {
      expect(renderSpy).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(postedUrls.some((u) => u.endsWith('/api/videos/vp_1/file'))).toBe(true);
    });
  });

  test('drawEffectsOnCanvas renders table, info.tag, highlight_lines, and top-level subtitles', async () => {
    const { drawEffectsOnCanvas } = await import('./videoClientRender');
    const calls: string[] = [];
    const mockCtx: any = {
      save: () => {},
      restore: () => {},
      clearRect: () => {},
      drawImage: () => {},
      beginPath: () => {},
      moveTo: () => {},
      arcTo: () => {},
      closePath: () => {},
      fill: () => {},
      fillRect: () => {},
      strokeText: (t: string) => calls.push(`stroke:${t}`),
      fillText: (t: string) => calls.push(`fill:${t}`),
      filter: 'none',
      fillStyle: '#000',
      strokeStyle: '#000',
      font: '',
      textAlign: 'center',
      textBaseline: 'top',
      globalAlpha: 1,
      lineJoin: 'round',
      lineWidth: 1,
      shadowColor: '',
      shadowBlur: 0,
      shadowOffsetY: 0,
    };

    drawEffectsOnCanvas(mockCtx, {} as CanvasImageSource, 360, 640, 720, 1280, 2.0, [
      {
        type: 'text_box',
        variant: 'info',
        tag: 'Tóm tắt',
        title: 'Điểm chính',
        body: ['Chi tiết'],
        start: 0,
        end: 5,
      },
      {
        type: 'text_box',
        variant: 'table',
        headers: ['Mục', 'Giá trị'],
        rows: [['1. Thuê', 'Tốt']],
        start: 0,
        end: 5,
      },
      {
        type: 'subtitles',
        color: '#93E227',
        uppercase: true,
        items: [{ start: 1, end: 3, text: 'xin chào' }],
      },
    ]);

    expect(calls).toContain('fill:Tóm tắt');
    expect(calls).toContain('fill:Điểm chính');
    expect(calls).toContain('fill:Mục');
    expect(calls).toContain('fill:1. Thuê');
    expect(calls).toContain('stroke:XIN CHÀO');
    expect(calls).toContain('fill:XIN CHÀO');
  });

  test('VideoTab displays templates, enforces owner-only delete, allows template-only edit, and saves produced template', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input: any, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/videos/templates/tpl_mine/delete') && init?.method === 'POST') {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
        );
      }
      if (url.includes('/api/videos/templates') && init?.method === 'POST') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              template: {
                id: 'tpl_new',
                slug: 'my-saved-tpl',
                name: 'My Saved Tpl',
                source: 'user',
                author_id: 'test_uid_123',
                is_owner: true,
                visibility: 'public',
                config: { width: 1080, height: 1920 },
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/api/videos/templates')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              templates: [
                {
                  id: 'kinetic-explainer',
                  slug: 'kinetic-explainer',
                  name: 'kinetic-explainer',
                  source: 'builtin',
                  author_id: null,
                  is_owner: false,
                  visibility: 'public',
                  config: { width: 1080, height: 1920, fps: 30, theme: { bgTop: '#f8f4ec', bgBot: '#ede4d3' } },
                },
                {
                  id: 'tpl_mine',
                  slug: 'tpl-mine',
                  name: 'My Own Style',
                  source: 'user',
                  author_id: 'test_uid_123',
                  is_owner: true,
                  visibility: 'public',
                  config: { width: 1080, height: 1920, fps: 30 },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/api/videos/edit') && init?.method === 'POST') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              job: {
                id: 'job_edit_tpl',
                user_id: 'test_uid_123',
                prompt: 'Apply template: kinetic-explainer',
                profile_media_id: '',
                context_media_ids: [],
                cost: 0,
                cost_usd: 0,
                status: 'pending',
                video_path: null,
                error: null,
                created_at: '2026-11-27T12:00:00Z',
                started_at: null,
                finished_at: null,
                job_type: 'edit',
                template_id: 'kinetic-explainer',
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              jobs: [
                {
                  id: 'job_done_1',
                  user_id: 'test_uid_123',
                  prompt: 'Edited clip',
                  profile_media_id: '',
                  context_media_ids: [],
                  cost: 0,
                  cost_usd: 0,
                  status: 'completed',
                  video_path: 'videos/test_uid_123/job_done_1/output.mp4',
                  error: null,
                  created_at: '2026-11-27T12:00:00Z',
                  started_at: null,
                  finished_at: null,
                  job_type: 'edit',
                  produced_template: { width: 1080, height: 1920, color_grade: { contrast: 1.05 } },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/api/videos/estimate') || url.includes('/api/credits')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, balance: 500000, cost_micro: 230000, cost_usd: 0.23 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, media: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    const mockFile = new File([new Uint8Array([1, 2, 3])], 'clip.mp4', { type: 'video/mp4' });
    render(<VideoTab user={mockUser} onOpenAuth={vi.fn()} editSourceFile={mockFile} editMode="pro_edit" />);

    // Both templates render; only owner template shows delete button
    await waitFor(() => {
      expect(screen.getByTestId('template-card-kinetic-explainer')).toBeDefined();
      expect(screen.getByTestId('template-card-tpl_mine')).toBeDefined();
    });
    expect(screen.getAllByRole('button', { name: 'Xoá mẫu' })).toHaveLength(1);

    // Delete owner template
    fireEvent.click(screen.getByRole('button', { name: 'Xoá mẫu' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/videos/templates/tpl_mine/delete'),
        expect.objectContaining({ method: 'POST' }),
      );
      expect(screen.queryByTestId('template-card-tpl_mine')).toBeNull();
    });

    // Selecting built-in template enables Apply Edits even with empty prompt
    const applyBtn = screen.getByRole('button', { name: 'Custom Edit (Pro)' });
    expect(applyBtn).toBeDisabled();
    fireEvent.click(screen.getByTestId('template-card-kinetic-explainer'));
    expect(applyBtn).not.toBeDisabled();

    // Switch to History, expand completed job, and save produced template
    fireEvent.click(screen.getByRole('tab', { name: 'Lịch sử' }));
    await waitFor(() => {
      expect(screen.getAllByText('Edited clip').length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByText('Edited clip')[0]);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Lưu thành mẫu' })).toBeDefined();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thành mẫu' }));
    fireEvent.change(screen.getByLabelText('Tên mẫu'), { target: { value: 'My Saved Tpl' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu mẫu' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/videos/templates'),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ job_id: 'job_done_1', name: 'My Saved Tpl', visibility: 'public' }),
        }),
      );
    });
  });

  test('isQuotaExceededError detects browser storage quota errors', async () => {
    const { isQuotaExceededError } = await import('./videoEditDraft');
    expect(isQuotaExceededError(new DOMException('Quota exceeded', 'QuotaExceededError'))).toBe(true);
    expect(isQuotaExceededError({ name: 'NS_ERROR_DOM_QUOTA_REACHED' })).toBe(true);
    expect(isQuotaExceededError({ code: 22 })).toBe(true);
    expect(isQuotaExceededError(new Error('Network error'))).toBe(false);
    expect(isQuotaExceededError(null)).toBe(false);
  });

  test('VideoTab shows sync button in .video-player-box when local cache is missing and caches video from backend', async () => {
    const draftMod = await import('./videoEditDraft');
    const blobStore = new Map<string, Blob>();
    vi.spyOn(draftMod, 'loadJobBlob').mockImplementation(async (k) => blobStore.get(k) ?? null);
    const saveSpy = vi.spyOn(draftMod, 'saveJobBlob').mockImplementation(async (k, b) => {
      blobStore.set(k, b);
      return 'ok';
    });
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:synced-mobile-video');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const serverJob = {
      id: 'vj_sync_1',
      user_id: 'test_uid_123',
      prompt: 'Cross-device synced video',
      profile_media_id: 'p1',
      context_media_ids: [],
      cost: 230000,
      cost_usd: 0.23,
      status: 'completed',
      video_path: 'videos/test_uid_123/vj_sync_1/output.mp4',
      error: null,
      created_at: '2026-11-30T10:00:00Z',
      started_at: null,
      finished_at: '2026-11-30T10:01:00Z',
    };

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input: any) => {
      const url = String(input);
      if (url.includes('/api/videos/vj_sync_1/file')) {
        return Promise.resolve(
          new Response(new Blob(['synced-mp4-bytes'], { type: 'video/mp4' }), {
            status: 200,
            headers: { 'Content-Type': 'video/mp4' },
          }),
        );
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, jobs: [serverJob] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.includes('/api/videos/estimate') || url.includes('/api/credits')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, balance: 500000, cost_micro: 230000, cost_usd: 0.23 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, media: [], templates: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    const { container } = render(<VideoTab user={mockUser} onOpenAuth={vi.fn()} mode="history" />);

    await waitFor(() => {
      expect(screen.getAllByText('Cross-device synced video').length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByText('Cross-device synced video')[0]);

    const syncBtn = await waitFor(() => {
      const btn = container.querySelector('.video-player-box .video-sync-btn') as HTMLButtonElement | null;
      expect(btn).not.toBeNull();
      return btn!;
    });
    expect(syncBtn.textContent).toContain('Đồng bộ video');

    fireEvent.click(syncBtn);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/videos/vj_sync_1/file?uid=test_uid_123&proxy=1'),
        expect.anything(),
      );
      expect(saveSpy).toHaveBeenCalledWith('video_cache_vj_sync_1', expect.any(Blob));
    });

    await waitFor(() => {
      const videoEl = container.querySelector('.video-player-box video') as HTMLVideoElement;
      expect(videoEl.getAttribute('src')).toBe('blob:synced-mobile-video');
      expect(container.querySelector('.video-player-box .video-sync-btn')).toBeNull();
    });
  });

  test('VideoTab warns with a popup when local storage is full during sync', async () => {
    const draftMod = await import('./videoEditDraft');
    vi.spyOn(draftMod, 'loadJobBlob').mockResolvedValue(null);
    vi.spyOn(draftMod, 'saveJobBlob').mockResolvedValue('quota_exceeded');
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:temp-stream');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const serverJob = {
      id: 'vj_full_1',
      user_id: 'test_uid_123',
      prompt: 'Storage full video',
      profile_media_id: 'p1',
      context_media_ids: [],
      cost: 230000,
      cost_usd: 0.23,
      status: 'completed',
      video_path: 'videos/test_uid_123/vj_full_1/output.mp4',
      error: null,
      created_at: '2026-11-30T10:00:00Z',
      started_at: null,
      finished_at: '2026-11-30T10:01:00Z',
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation((input: any) => {
      const url = String(input);
      if (url.includes('/api/videos/vj_full_1/file')) {
        return Promise.resolve(
          new Response(new Blob(['huge-mp4'], { type: 'video/mp4' }), {
            status: 200,
            headers: { 'Content-Type': 'video/mp4' },
          }),
        );
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, jobs: [serverJob] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, media: [], templates: [], balance: 500000 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    const { container } = render(<VideoTab user={mockUser} onOpenAuth={vi.fn()} mode="history" />);

    await waitFor(() => {
      expect(screen.getAllByText('Storage full video').length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByText('Storage full video')[0]);

    const syncBtn = await waitFor(() => {
      const btn = container.querySelector('.video-player-box .video-sync-btn') as HTMLButtonElement | null;
      expect(btn).not.toBeNull();
      return btn!;
    });

    fireEvent.click(syncBtn);

    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Bộ nhớ thiết bị đã đầy');

    fireEvent.click(screen.getByRole('button', { name: 'Đã hiểu' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
  });

  test('VideoTab shows sync-to-cloud button when edit_plan upload failed and retries upload', async () => {
    const clientRenderMod = await import('./videoClientRender');
    const draftMod = await import('./videoEditDraft');
    const blobStore = new Map<string, Blob>([
      ['plan_src_vp_fail', new File(['src'], 'clip.mp4', { type: 'video/mp4' })],
    ]);
    vi.spyOn(clientRenderMod, 'renderVideoEditPlan').mockResolvedValue(new Blob(['rendered'], { type: 'video/mp4' }));
    vi.spyOn(draftMod, 'loadJobBlob').mockImplementation(async (k) => blobStore.get(k) ?? null);
    vi.spyOn(draftMod, 'saveJobBlob').mockImplementation(async (k, b) => {
      blobStore.set(k, b);
      return 'ok';
    });
    vi.spyOn(draftMod, 'deleteJobBlob').mockImplementation(async (k) => {
      blobStore.delete(k);
    });
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:local-rendered');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const planJob: any = {
      id: 'vp_fail',
      user_id: 'test_uid_123',
      prompt: 'Unsynced edit plan',
      profile_media_id: '',
      context_media_ids: [],
      cost: 0,
      cost_usd: 0,
      status: 'completed',
      video_path: 'videos/test_uid_123/vp_fail/edit_config.json',
      error: null,
      created_at: '2026-11-30T10:00:00Z',
      started_at: null,
      finished_at: '2026-11-30T10:01:00Z',
      job_type: 'edit_plan',
    };

    let uploadAttempts = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input: any, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      if (url.endsWith('/api/videos/vp_fail/plan')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, plan: { width: 720, height: 1280, fps: 24, effects: [] } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.endsWith('/api/videos/vp_fail/file') && method === 'POST') {
        uploadAttempts += 1;
        if (uploadAttempts === 1) {
          return Promise.resolve(new Response(JSON.stringify({ error: 'Offline' }), { status: 500 }));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ ok: true, job: { ...planJob, video_path: 'videos/test_uid_123/vp_fail/output.mp4' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, jobs: [planJob] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, media: [], templates: [], balance: 500000 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    const { container } = render(<VideoTab user={mockUser} onOpenAuth={vi.fn()} mode="history" />);

    await waitFor(() => {
      expect(screen.getAllByText('Unsynced edit plan').length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByText('Unsynced edit plan')[0]);

    const uploadSyncBtn = await waitFor(() => {
      const btn = container.querySelector('.video-player-box .video-sync-btn') as HTMLButtonElement | null;
      expect(btn).not.toBeNull();
      return btn!;
    });
    expect(uploadSyncBtn.textContent).toContain('Đồng bộ lên máy chủ');

    fireEvent.click(uploadSyncBtn);

    await waitFor(() => {
      expect(uploadAttempts).toBe(2);
      expect(container.querySelector('.video-player-box .video-sync-btn')).toBeNull();
    });
  });

  test('VideoTab shows Paused status and Play button when edit_plan render fails and resumes on Play click', async () => {
    const clientRenderMod = await import('./videoClientRender');
    const draftMod = await import('./videoEditDraft');
    const blobStore = new Map<string, Blob>([
      ['plan_src_vp_pause', new File(['src'], 'clip.mp4', { type: 'video/mp4' })],
    ]);
    let renderCalls = 0;
    vi.spyOn(clientRenderMod, 'renderVideoEditPlan').mockImplementation(async () => {
      renderCalls += 1;
      if (renderCalls === 1) {
        throw new Error('Interrupted on mobile');
      }
      return new Blob(['resumed-mp4'], { type: 'video/mp4' });
    });
    vi.spyOn(draftMod, 'loadJobBlob').mockImplementation(async (k) => blobStore.get(k) ?? null);
    vi.spyOn(draftMod, 'saveJobBlob').mockImplementation(async (k, b) => {
      blobStore.set(k, b);
      return 'ok';
    });
    vi.spyOn(draftMod, 'deleteJobBlob').mockImplementation(async (k) => {
      blobStore.delete(k);
    });
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:resumed-video');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const planJob: any = {
      id: 'vp_pause',
      user_id: 'test_uid_123',
      prompt: 'Paused render job',
      profile_media_id: '',
      context_media_ids: [],
      cost: 0,
      cost_usd: 0,
      status: 'completed',
      video_path: 'videos/test_uid_123/vp_pause/edit_config.json',
      error: null,
      created_at: '2026-11-30T10:00:00Z',
      started_at: null,
      finished_at: '2026-11-30T10:01:00Z',
      job_type: 'edit_plan',
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation((input: any, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      if (url.endsWith('/api/videos/vp_pause/plan')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, plan: { width: 720, height: 1280, fps: 24, effects: [] } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.endsWith('/api/videos/vp_pause/file') && method === 'POST') {
        return Promise.resolve(
          new Response(
            JSON.stringify({ ok: true, job: { ...planJob, video_path: 'videos/test_uid_123/vp_pause/output.mp4' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, jobs: [planJob] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, media: [], templates: [], balance: 500000 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    const { container } = render(<VideoTab user={mockUser} onOpenAuth={vi.fn()} mode="history" />);

    await waitFor(() => {
      expect(screen.getByText('Tạm dừng')).toBeInTheDocument();
    });
    expect(container.querySelector('.status-chip.paused')).not.toBeNull();

    fireEvent.click(screen.getAllByText('Paused render job')[0]);
    expect(screen.getByText(/Quá trình render đang tạm dừng/)).toBeInTheDocument();

    const playBtn = container.querySelector(
      '.video-card-head-right button[aria-label="Tiếp tục render"]',
    ) as HTMLButtonElement;
    expect(playBtn).not.toBeNull();
    fireEvent.click(playBtn);

    await waitFor(() => {
      expect(renderCalls).toBe(2);
      expect(screen.getByText('Hoàn tất')).toBeInTheDocument();
      expect((container.querySelector('.video-player-box video') as HTMLVideoElement)?.getAttribute('src')).toBe(
        'blob:resumed-video',
      );
    });
  });

  test('VideoTab hides planned edit_plan job on other devices until rendered output is uploaded', async () => {
    const draftMod = await import('./videoEditDraft');
    vi.spyOn(draftMod, 'loadJobBlob').mockResolvedValue(null);

    const planJob: any = {
      id: 'vp_remote',
      user_id: 'test_uid_123',
      prompt: 'Remote pending upload',
      profile_media_id: '',
      context_media_ids: [],
      cost: 0,
      cost_usd: 0,
      status: 'planned',
      video_path: 'videos/test_uid_123/vp_remote/edit_config.json',
      error: null,
      created_at: '2026-11-30T10:00:00Z',
      started_at: null,
      finished_at: '2026-11-30T10:01:00Z',
      job_type: 'edit_plan',
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation((input: any) => {
      const url = String(input);
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, jobs: [planJob] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, media: [], templates: [], balance: 500000 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    const { container } = render(<VideoTab user={mockUser} onOpenAuth={vi.fn()} mode="history" />);

    await waitFor(() => {
      expect(screen.getByText('Lịch sử tạo video (0)')).toBeInTheDocument();
    });
    expect(container.querySelector('.video-card')).toBeNull();
    expect(screen.queryByText('Remote pending upload')).toBeNull();
  });

  test('VideoTab hides planned job on Machine 2 and displays it automatically once Machine 1 finishes rendering', async () => {
    const draftMod = await import('./videoEditDraft');
    vi.spyOn(draftMod, 'loadJobBlob').mockResolvedValue(null);

    const recentIso = new Date().toISOString();
    const planJob: any = {
      id: 'vp_concurrent',
      user_id: 'test_uid_123',
      prompt: 'Concurrent device render',
      profile_media_id: '',
      context_media_ids: [],
      cost: 0,
      cost_usd: 0,
      status: 'planned',
      video_path: 'videos/test_uid_123/vp_concurrent/edit_config.json',
      error: null,
      created_at: recentIso,
      started_at: recentIso,
      finished_at: recentIso,
      job_type: 'edit_plan',
    };

    let uploaded = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input: any) => {
      const url = String(input);
      if (url.endsWith('/api/videos')) {
        const job = uploaded
          ? { ...planJob, status: 'completed', video_path: 'videos/test_uid_123/vp_concurrent/output.mp4' }
          : planJob;
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, jobs: [job] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, media: [], templates: [], balance: 500000 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    const { container } = render(<VideoTab user={mockUser} onOpenAuth={vi.fn()} mode="history" />);

    await waitFor(() => {
      expect(screen.getByText('Lịch sử tạo video (0)')).toBeInTheDocument();
    });
    expect(container.querySelector('.video-card')).toBeNull();

    // Machine 1 finishes upload -> trigger window focus (simulating switching back to Machine 2 or 3s poll firing)
    uploaded = true;
    fireEvent(window, new Event('focus'));

    await waitFor(() => {
      expect(screen.getByText('Hoàn tất')).toBeInTheDocument();
    });
    fireEvent.click(screen.getAllByText('Concurrent device render')[0]);
    expect((container.querySelector('.video-player-box video') as HTMLVideoElement)?.getAttribute('src')).toBe(
      '/api/videos/vp_concurrent/file?uid=test_uid_123',
    );
    expect(container.querySelector('.video-player-box .video-sync-btn')).not.toBeNull();
  });

  test('VideoTab switches status chip from planned to completed as soon as client render finishes even if upload is still pending', async () => {
    const clientRenderMod = await import('./videoClientRender');
    const draftMod = await import('./videoEditDraft');
    const blobStore = new Map<string, Blob>([
      ['plan_src_vp_planned', new File(['src'], 'clip.mp4', { type: 'video/mp4' })],
    ]);
    vi.spyOn(clientRenderMod, 'renderVideoEditPlan').mockResolvedValue(new Blob(['rendered'], { type: 'video/mp4' }));
    vi.spyOn(draftMod, 'loadJobBlob').mockImplementation(async (k) => blobStore.get(k) ?? null);
    vi.spyOn(draftMod, 'saveJobBlob').mockImplementation(async (k, b) => {
      blobStore.set(k, b);
      return 'ok';
    });
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:planned-done');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const planJob: any = {
      id: 'vp_planned',
      user_id: 'test_uid_123',
      prompt: 'Planned render transition',
      profile_media_id: '',
      context_media_ids: [],
      cost: 0,
      cost_usd: 0,
      status: 'planned',
      video_path: 'videos/test_uid_123/vp_planned/edit_config.json',
      error: null,
      created_at: '2026-11-30T10:00:00Z',
      started_at: '2026-11-30T10:00:00Z',
      finished_at: '2026-11-30T10:01:00Z',
      job_type: 'edit_plan',
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation((input: any, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      if (url.endsWith('/api/videos/vp_planned/plan')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, plan: { width: 720, height: 1280, fps: 24, effects: [] } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.endsWith('/api/videos/vp_planned/file') && method === 'POST') {
        return Promise.resolve(new Response(JSON.stringify({ error: 'Timeout' }), { status: 504 }));
      }
      if (url.endsWith('/api/videos')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, jobs: [planJob] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, media: [], templates: [], balance: 500000 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    const { container } = render(<VideoTab user={mockUser} onOpenAuth={vi.fn()} mode="history" />);

    await waitFor(() => {
      expect(screen.getByText('Hoàn tất')).toBeInTheDocument();
    });
    expect(container.querySelector('.status-chip.planned')).toBeNull();
    expect(container.querySelector('.status-chip.completed')).not.toBeNull();
  });
});

test('compileFlashEditPlan is deterministic, enforces min_gap, emits no subtitles, and applyTemplateToEditPlan preserves subtitles', async () => {
  const { compileFlashEditPlan, applyTemplateToEditPlan } = await import('./flashEditCompiler');
  const probe = {
    width: 720,
    height: 1280,
    duration: 12,
    fps: 30,
    has_audio: true,
    cuts: [1.5, 2.2, 6.5],
    speech_segments: [{ start: 1.0, end: 4.0, energy: 0.5 }],
  };
  const tpl = {
    width: 720,
    height: 1280,
    fps: 24,
    color_grade: { contrast: 1.08, saturation: 1.1 },
    zoom: { kind: 'push', scale: 1.15, dur: 1.4, min_gap: 4.0, per_minute: 12 },
    sfx: { on_zoom: 'whoosh', max: 4 },
    caption_look: 'pop_karaoke',
    subtitle_style: { color: '#FFE119', uppercase: true },
  };

  const planA = compileFlashEditPlan(probe, tpl);
  const planB = compileFlashEditPlan(probe, tpl);
  expect(planA).toEqual(planB);
  expect(planA.effects.some((e) => e.type === 'subtitles')).toBe(false);

  const planWithTr = compileFlashEditPlan(probe, tpl, {
    transcript: {
      language: 'vi',
      text: 'Xin chào tất cả mọi người hôm nay',
      segments: [{ start: 0.5, end: 4.5, text: 'Xin chào tất cả mọi người hôm nay' }],
    },
  });
  const flashSubEff = planWithTr.effects.find((e) => e.type === 'subtitles');
  expect(flashSubEff?.look).toBe('pop_karaoke');
  expect(flashSubEff?.items?.length).toBeGreaterThan(1);
  expect(flashSubEff?.items?.[0]?.start).toBe(0);
  expect(flashSubEff?.items?.[0]?.text).toBe('Xin chào');

  const zoomEff = planA.effects.find((e) => e.type === 'punch_zoom');
  expect(zoomEff?.windows?.length).toBe(2);
  expect(zoomEff?.windows?.[0].kind).toBe('push');
  expect(zoomEff?.windows?.[1].start - zoomEff?.windows?.[0].start).toBeGreaterThanOrEqual(4.0);

  const proPlan = {
    width: 720,
    height: 1280,
    fps: 24,
    effects: [
      { type: 'color_grade', contrast: 1.0 },
      { type: 'subtitles', items: [{ start: 0.5, end: 1.5, text: 'Xin chào' }] },
    ],
  };
  const swapped = applyTemplateToEditPlan(proPlan, tpl);
  const subEff = swapped.effects.find((e) => e.type === 'subtitles');
  expect(subEff?.items?.[0]?.text).toBe('Xin chào');
  expect(subEff?.look).toBe('pop_karaoke');
  expect(swapped.effects.find((e) => e.type === 'color_grade')?.contrast).toBe(1.08);
});

test('VideoTab defaults to client-only flash_edit (0 server POSTs) and upgrades to pro_edit via icon', async () => {
  const clientRenderMod = await import('./videoClientRender');
  vi.spyOn(clientRenderMod, 'canRenderVideoOnClient').mockResolvedValue(true);
  const probeSpy = vi.spyOn(clientRenderMod, 'probeAndExtractKeyframes').mockResolvedValue({
    probe: { width: 720, height: 1280, duration: 8, fps: 30, has_audio: true, cuts: [2.0], speech_segments: [] },
    keyframes_b64: [],
    audio_b64: null,
    decomposition: { speech_segments: [], cuts: [2.0], speech_duration_sec: 0, speaking_ratio: 0 },
  });
  vi.spyOn(clientRenderMod, 'extractMonoAudioAndDecompose').mockResolvedValue({
    audio_b64: 'UklGRg==',
    speech_segments: [{ start: 0.2, end: 1.8, energy: 0.5 }],
  });
  vi.spyOn(clientRenderMod, 'renderVideoEditPlan').mockResolvedValue(new Blob(['flash-mp4'], { type: 'video/mp4' }));

  const postedUrls: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation((input: any, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') postedUrls.push(url);
    if (url.endsWith('/api/videos/transcribe')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            transcript: {
              language: 'vi',
              text: 'Xin chào',
              segments: [{ start: 0.2, end: 1.8, text: 'Xin chào' }],
            },
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes('/api/videos/templates')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            templates: [
              {
                id: 'sach-gon',
                slug: 'sach-gon',
                name: 'Sạch & gọn',
                source: 'builtin',
                author_id: null,
                is_owner: false,
                visibility: 'public',
                config: { name: 'Sạch & gọn', color_grade: { contrast: 1.04 } },
              },
              {
                id: 'phu-de-nay-mau',
                slug: 'phu-de-nay-mau',
                name: 'Phụ đề nảy màu',
                source: 'builtin',
                author_id: null,
                is_owner: false,
                visibility: 'public',
                config: { name: 'Phụ đề nảy màu', color_grade: { contrast: 1.12 } },
              },
            ],
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes('/api/videos/credits')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, balance: 500000 }), { status: 200 }));
    }
    if (url.includes('/api/media')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, media: [] }), { status: 200 }));
    }
    if (url.includes('/api/videos')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, jobs: [] }), { status: 200 }));
    }
    return Promise.resolve(new Response('{}', { status: 200 }));
  });

  const srcFile = new File(['raw-mp4'], 'clip.mp4', { type: 'video/mp4' });
  render(<VideoTab user={mockUser} onOpenAuth={vi.fn()} editSourceFile={srcFile} />);

  expect(await screen.findByTestId('flash-live-preview')).toBeDefined();
  expect((await screen.findByTestId('template-card-sach-gon')).className).toContain('selected');
  fireEvent.click(screen.getByTestId('template-card-phu-de-nay-mau'));
  expect(screen.getByTestId('template-card-phu-de-nay-mau').className).toContain('selected');

  fireEvent.click(await screen.findByRole('button', { name: 'Custom Edit (Pro)' }));

  expect(await screen.findByTestId('flash-edit-result')).toBeDefined();
  expect(probeSpy).toHaveBeenCalledWith(srcFile, { includeAudioB64: false, includeKeyframes: false });
  expect(postedUrls.some((u) => u.endsWith('/api/videos/transcribe'))).toBe(true);
  expect(
    postedUrls.filter((u) => !u.endsWith('/api/videos/estimate') && !u.endsWith('/api/videos/transcribe')),
  ).toEqual([]);
});

test('loadFlashTranscript restores persisted transcript by file signature without re-calling /api/videos/transcribe', async () => {
  localStorage.clear();
  const { saveFlashTranscript, loadFlashTranscript } = await import('./videoEditDraft');
  const file = new File(['raw-mp4'], 'clip.mp4', { type: 'video/mp4', lastModified: 1700000000000 });
  const tr = { language: 'vi', text: 'Xin chào', segments: [{ start: 0, end: 1.5, text: 'Xin chào' }] };

  saveFlashTranscript(file, tr);
  expect(loadFlashTranscript(file)).toEqual(tr);

  const otherFile = new File(['other'], 'other.mp4', { type: 'video/mp4', lastModified: 1700000000001 });
  expect(loadFlashTranscript(otherFile)).toBeNull();
});

test('pro_edit POST /api/videos/edit-plan reuses persisted flashTranscript without re-sending audio_b64', async () => {
  localStorage.clear();
  const { saveFlashTranscript } = await import('./videoEditDraft');
  const clientRenderMod = await import('./videoClientRender');

  const srcFile = new File(['raw-mp4'], 'clip.mp4', { type: 'video/mp4', lastModified: 1700000000000 });
  const cachedTr = {
    language: 'vi',
    text: 'Xin chào mọi người',
    segments: [{ start: 0.1, end: 1.5, text: 'Xin chào mọi người' }],
  };
  saveFlashTranscript(srcFile, cachedTr);

  vi.spyOn(clientRenderMod, 'canRenderVideoOnClient').mockResolvedValue(true);
  const probeSpy = vi.spyOn(clientRenderMod, 'probeAndExtractKeyframes').mockResolvedValue({
    probe: { width: 720, height: 1280, duration: 8, fps: 30, has_audio: true, cuts: [], speech_segments: [] },
    keyframes_b64: ['ZmFrZQ=='],
    audio_b64: null,
    decomposition: { speech_segments: [], cuts: [], speech_duration_sec: 0, speaking_ratio: 0 },
  });

  let capturedBody: any = null;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input: any, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/videos/edit-plan') && init?.method === 'POST') {
      capturedBody = JSON.parse(String(init.body));
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, job: { id: 'vp_reuse', status: 'pending', job_type: 'edit_plan' } }), {
          status: 201,
        }),
      );
    }
    if (url.includes('/api/videos/templates')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, templates: [] }), { status: 200 }));
    }
    if (url.includes('/api/videos/credits')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, balance: 500000 }), { status: 200 }));
    }
    if (url.includes('/api/media')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, media: [] }), { status: 200 }));
    }
    if (url.includes('/api/videos')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, jobs: [] }), { status: 200 }));
    }
    return Promise.resolve(new Response('{}', { status: 200 }));
  });

  render(<VideoTab user={mockUser} onOpenAuth={vi.fn()} editSourceFile={srcFile} editPrompt="Copy style" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Custom Edit (Pro)' }));

  await waitFor(() => {
    expect(capturedBody).not.toBeNull();
  });
  expect(probeSpy).toHaveBeenCalledWith(srcFile, { includeAudioB64: false });
  expect(capturedBody.transcript).toEqual(cachedTr);
  expect(capturedBody.audio_b64).toBeUndefined();
});

test('renderVideoEditPlan falls back to direct audio copy when SFX transcoding discards audio track', async () => {
  vi.resetModules();
  const initCalls: any[] = [];
  const executeSpy = vi.fn().mockResolvedValue(undefined);
  let targetIdx = 0;

  vi.doMock('mediabunny', () => {
    class MockBufferTarget {
      buffer: ArrayBuffer | null = null;
      constructor() {
        targetIdx += 1;
        this.buffer = new Uint8Array([1, 2, 3, targetIdx]).buffer;
      }
    }
    return {
      Input: class {},
      ALL_FORMATS: [],
      BlobSource: class {},
      Output: class {},
      Mp4OutputFormat: class {},
      BufferTarget: MockBufferTarget,
      AudioSample: { fromAudioBuffer: vi.fn() },
      Conversion: {
        init: vi.fn(async (opts: any) => {
          initCalls.push(opts);
          const hasAudioOpts = Boolean(opts.audio);
          return {
            isValid: true,
            discardedTracks: hasAudioOpts
              ? [{ track: { isAudioTrack: () => true }, reason: 'no_encodable_target_codec' }]
              : [],
            execute: executeSpy,
          };
        }),
      },
    };
  });

  const origCreateElement = document.createElement.bind(document);
  const createElSpy = vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
    if (tagName === 'canvas') {
      return { width: 0, height: 0, getContext: () => ({}) } as any;
    }
    return origCreateElement(tagName);
  });

  try {
    const { renderVideoEditPlan } = await import('./videoClientRender');
    const srcFile = new File(['raw-mp4'], 'clip.mp4', { type: 'video/mp4' });
    const blob = await renderVideoEditPlan(srcFile, {
      width: 720,
      height: 1280,
      fps: 24,
      effects: [{ type: 'sfx', time: 0.5, sound: 'pop' }],
    });

    expect(initCalls).toHaveLength(2);
    expect(initCalls[0].audio).toBeDefined();
    expect(initCalls[1].audio).toBeUndefined();
    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(blob.size).toBe(4);
  } finally {
    createElSpy.mockRestore();
    vi.doUnmock('mediabunny');
    vi.resetModules();
  }
});

test('Copy Edit with editReferenceUrl omits auto-selected template_id from POST /api/videos/edit-plan', async () => {
  const clientRenderMod = await import('./videoClientRender');
  const srcFile = new File(['dummy-mp4'], 'clip.mp4', { type: 'video/mp4' });
  vi.spyOn(clientRenderMod, 'canRenderVideoOnClient').mockResolvedValue(true);
  vi.spyOn(clientRenderMod, 'probeAndExtractKeyframes').mockResolvedValue({
    probe: { width: 720, height: 1280, duration: 5, fps: 30, has_audio: true, cuts: [], speech_segments: [] },
    keyframes_b64: ['a2Y='],
    audio_b64: 'YXVk',
    decomposition: { speech_segments: [], cuts: [], speech_duration_sec: 0, speaking_ratio: 0 },
  });

  let capturedBody: any = null;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input: any, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/videos/edit-plan') && init?.method === 'POST') {
      capturedBody = JSON.parse(String(init.body));
      return Promise.resolve(
        new Response(
          JSON.stringify({ ok: true, job: { id: 'vp_ref_only', status: 'pending', job_type: 'edit_plan' } }),
          {
            status: 201,
          },
        ),
      );
    }
    if (url.includes('/api/videos/templates')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            templates: [{ id: 'tpl_auto', name: 'AutoTpl', config: { width: 720, height: 1280 } }],
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes('/api/videos/credits')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, balance: 500000 }), { status: 200 }));
    }
    if (url.includes('/api/media')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, media: [] }), { status: 200 }));
    }
    if (url.includes('/api/videos')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, jobs: [] }), { status: 200 }));
    }
    return Promise.resolve(new Response('{}', { status: 200 }));
  });

  render(
    <VideoTab
      user={mockUser}
      onOpenAuth={vi.fn()}
      editSourceFile={srcFile}
      editPrompt="Copy edit style from reel"
      editReferenceUrl="https://www.facebook.com/reel/1155836323705111"
    />,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Custom Edit (Pro)' }));

  await waitFor(() => {
    expect(capturedBody).not.toBeNull();
  });
  expect(capturedBody.reference_video_url).toBe('https://www.facebook.com/reel/1155836323705111');
  expect(capturedBody.template_id).toBeUndefined();
});

test('clicking submit button inside Custom Pro Edit details preserves local saved flashTranscript', async () => {
  localStorage.clear();
  const { saveFlashTranscript, loadFlashTranscript } = await import('./videoEditDraft');
  const clientRenderMod = await import('./videoClientRender');

  const srcFile = new File(['raw-mp4'], 'clip.mp4', { type: 'video/mp4', lastModified: 1700000000000 });
  const cachedTr = {
    language: 'vi',
    text: 'Xin chào mọi người',
    segments: [{ start: 0.1, end: 1.5, text: 'Xin chào mọi người' }],
  };
  saveFlashTranscript(srcFile, cachedTr);

  vi.spyOn(clientRenderMod, 'canRenderVideoOnClient').mockResolvedValue(true);
  vi.spyOn(clientRenderMod, 'probeAndExtractKeyframes').mockResolvedValue({
    probe: { width: 720, height: 1280, duration: 8, fps: 30, has_audio: true, cuts: [], speech_segments: [] },
    keyframes_b64: ['ZmFrZQ=='],
    audio_b64: null,
    decomposition: { speech_segments: [], cuts: [], speech_duration_sec: 0, speaking_ratio: 0 },
  });

  vi.spyOn(globalThis, 'fetch').mockImplementation((input: any, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/videos/edit-plan') && init?.method === 'POST') {
      return Promise.resolve(
        new Response(
          JSON.stringify({ ok: true, job: { id: 'vp_keep_tr', status: 'pending', job_type: 'edit_plan' } }),
          {
            status: 201,
          },
        ),
      );
    }
    if (url.includes('/api/videos/templates')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, templates: [] }), { status: 200 }));
    }
    if (url.includes('/api/videos/credits')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, balance: 500000 }), { status: 200 }));
    }
    if (url.includes('/api/media')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, media: [] }), { status: 200 }));
    }
    if (url.includes('/api/videos')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, jobs: [] }), { status: 200 }));
    }
    return Promise.resolve(new Response('{}', { status: 200 }));
  });

  const { container } = render(
    <VideoTab user={mockUser} onOpenAuth={vi.fn()} editSourceFile={srcFile} editPrompt="Custom edit" />,
  );
  const detailsBtn = container.querySelector('section details > button') as HTMLButtonElement;
  expect(detailsBtn).not.toBeNull();
  fireEvent.click(detailsBtn);

  await waitFor(() => {
    expect(loadFlashTranscript(srcFile)).toEqual(cachedTr);
  });
});

test('uploading a local video runs /api/videos/transcribe even if editMode was previously pro_edit', async () => {
  localStorage.clear();
  const clientRenderMod = await import('./videoClientRender');
  vi.spyOn(clientRenderMod, 'extractMonoAudioAndDecompose').mockResolvedValue({
    audio_b64: 'YXVk',
    speech_segments: [{ start: 0, end: 1, energy: 0.5 }],
  });

  let transcribeCalled = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input: any, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/videos/transcribe') && init?.method === 'POST') {
      transcribeCalled += 1;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            transcript: { language: 'vi', text: 'Xin chào', segments: [{ start: 0, end: 1, text: 'Xin chào' }] },
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes('/api/videos/templates')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, templates: [] }), { status: 200 }));
    }
    if (url.includes('/api/videos/credits')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, balance: 500000 }), { status: 200 }));
    }
    if (url.includes('/api/media')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, media: [] }), { status: 200 }));
    }
    if (url.includes('/api/videos')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, jobs: [] }), { status: 200 }));
    }
    return Promise.resolve(new Response('{}', { status: 200 }));
  });

  const onEditModeChange = vi.fn();
  const { container } = render(
    <VideoTab user={mockUser} onOpenAuth={vi.fn()} editMode="pro_edit" onEditModeChange={onEditModeChange} />,
  );
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File(['dummy-mp4'], 'fresh.mp4', { type: 'video/mp4', lastModified: 1700000001234 });
  fireEvent.change(input, { target: { files: [file] } });

  await waitFor(() => {
    expect(transcribeCalled).toBe(1);
  });
  expect(onEditModeChange).toHaveBeenCalledWith('flash_edit');
});

test('typing in Custom Pro Edit textarea keeps FlashPreviewPlayer live edits mounted', async () => {
  localStorage.clear();
  const { saveFlashTranscript } = await import('./videoEditDraft');
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  URL.createObjectURL = vi.fn(() => 'blob:mock-local-video');
  URL.revokeObjectURL = vi.fn();

  try {
    const srcFile = new File(['dummy-mp4'], 'clip.mp4', { type: 'video/mp4', lastModified: 1700000002222 });
    saveFlashTranscript(srcFile, {
      language: 'vi',
      text: 'Xin chào',
      segments: [{ start: 0.1, end: 1.2, text: 'Xin chào' }],
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation((input: any) => {
      const url = String(input);
      if (url.includes('/api/videos/templates')) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true, templates: [] }), { status: 200 }));
      }
      if (url.includes('/api/videos/credits')) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true, balance: 500000 }), { status: 200 }));
      }
      if (url.includes('/api/media')) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true, media: [] }), { status: 200 }));
      }
      if (url.includes('/api/videos')) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true, jobs: [] }), { status: 200 }));
      }
      return Promise.resolve(new Response('{}', { status: 200 }));
    });

    const { container } = render(<VideoTab user={mockUser} onOpenAuth={vi.fn()} editSourceFile={srcFile} />);
    expect(await screen.findByTestId('flash-live-preview')).toBeTruthy();

    const textarea = container.querySelector('section details > textarea') as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
    fireEvent.change(textarea, { target: { value: 'Add bold yellow captions' } });

    expect(screen.getByTestId('flash-live-preview')).toBeTruthy();
  } finally {
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
  }
});

test('drawEffectsOnCanvas supports boxless stroked text_box with non-numeric x fallback and custom-outlined subtitles', async () => {
  const { drawEffectsOnCanvas } = await import('./videoClientRender');
  const calls: Array<{ fn: string; args: any[] }> = [];
  const ctx: any = {
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    lineJoin: '',
    miterLimit: 0,
    textAlign: '',
    textBaseline: '',
    globalAlpha: 1,
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetY: 0,
    filter: '',
    save: () => {},
    restore: () => {},
    clearRect: () => {},
    drawImage: () => {},
    beginPath: () => {},
    moveTo: () => {},
    arcTo: () => {},
    closePath: () => {},
    fill: () => calls.push({ fn: 'fill', args: [] }),
    fillRect: (...args: any[]) => calls.push({ fn: 'fillRect', args }),
    measureText: (t: string) => ({ width: t.length * 16 }),
    strokeText: (...args: any[]) => calls.push({ fn: 'strokeText', args }),
    fillText: (...args: any[]) => calls.push({ fn: 'fillText', args }),
  };

  drawEffectsOnCanvas(ctx, {} as any, 720, 1280, 720, 1280, 1.0, [
    {
      type: 'text_box',
      variant: 'hook',
      x: '(W-w)/2',
      y: 110,
      width: 616,
      height: 190,
      start: 0,
      end: 10,
      bg_color: 'transparent',
      bg_alpha: 0,
      text_color: '#D10A26',
      stroke_color: '#FFFFFF',
      stroke_width: 7,
      font_size: 46,
      lines: ['3 thay đổi'],
    },
    {
      type: 'subtitles',
      look: 'clean_lower',
      font_size: 46,
      margin_v: 240,
      color: '#F6D045',
      outline_color: '#2E7D32',
      outline_width: 4,
      uppercase: false,
      items: [{ start: 0.5, end: 1.5, text: 'Một' }],
    },
  ]);

  expect(calls.some((c) => c.fn === 'fill')).toBe(false);
  const titleStroke = calls.find((c) => c.fn === 'strokeText' && c.args[0] === '3 thay đổi');
  expect(titleStroke).toBeTruthy();
  expect(Number.isFinite(titleStroke!.args[1])).toBe(true);
  expect(calls.some((c) => c.fn === 'fillText' && c.args[0] === 'Một')).toBe(true);
});
