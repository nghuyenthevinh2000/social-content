import { expect, test, devices, type Browser, type BrowserContext, type Page } from '@playwright/test';

type SharedJob = {
  id: string;
  user_id: string;
  prompt: string;
  profile_media_id: string;
  context_media_ids: string[];
  cost: number;
  cost_usd: number;
  status: 'pending' | 'running' | 'planned' | 'completed' | 'failed' | 'cancelled';
  video_path: string | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  job_type: 'generate' | 'edit' | 'edit_plan';
};

type SharedBackend = {
  jobs: SharedJob[];
  blobs: Map<string, Buffer>;
  allowUpload: boolean;
  allowDownload?: boolean;
};

const FAKE_MP4_BYTES = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00, 0x6d, 0x70, 0x34,
  0x32, 0x69, 0x73, 0x6f, 0x6d,
]);

async function createDeviceContext(
  browser: Browser,
  uid: string,
  email: string,
  sharedBackend: SharedBackend,
  opts?: { simulateQuotaExceeded?: boolean },
): Promise<BrowserContext> {
  const context = await browser.newContext({ ...devices['Pixel 7'] });

  await context.addInitScript(
    ({ testUid, testEmail, quotaExceeded }) => {
      localStorage.setItem(`aibrand-tour-done-${testUid}`, '1');
      (window as any).__E2E_TEST_USER__ = {
        uid: testUid,
        email: testEmail,
        displayName: 'Hieu',
        metadata: { lastSignInTime: '2026-11-30T10:00:00Z' },
        getIdToken: async () => 'e2e-fake-token',
      };

      if (quotaExceeded && typeof IDBObjectStore !== 'undefined') {
        const origPut = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (value: any, key?: IDBValidKey) {
          if (typeof key === 'string' && key.startsWith('video_cache_')) {
            throw new DOMException('Quota exceeded', 'QuotaExceededError');
          }
          return origPut.call(this, value, key);
        };
      }
    },
    { testUid: uid, testEmail: email, quotaExceeded: Boolean(opts?.simulateQuotaExceeded) },
  );

  await context.route('**/api/sources/topics*', (route) => route.fulfill({ json: { ok: true, topics: [] } }));
  await context.route('**/api/jobs', (route) => route.fulfill({ json: { ok: true, jobs: [] } }));
  await context.route('**/api/media*', (route) => route.fulfill({ json: { ok: true, media: [] } }));
  await context.route('**/api/credits', (route) => route.fulfill({ json: { ok: true, balance: 500000 } }));
  await context.route('**/api/videos/estimate', (route) =>
    route.fulfill({
      json: {
        ok: true,
        cost_micro: 230000,
        cost_usd: 0.23,
        duration_sec: 10,
        balance: 500000,
        balance_usd: 0.5,
        can_afford: true,
      },
    }),
  );
  await context.route('**/api/videos/templates', (route) => route.fulfill({ json: { ok: true, templates: [] } }));

  await context.route('**/api/videos', (route) => {
    route.fulfill({
      json: { ok: true, jobs: sharedBackend.jobs.filter((j) => j.user_id === uid).map((j) => ({ ...j })) },
    });
  });

  await context.route(/^https?:\/\/[^/]+\/api\/videos\/([^/?]+)$/, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith('/estimate') || pathname.endsWith('/templates')) {
      return route.fallback();
    }
    const jobId = pathname.split('/').pop() ?? '';
    const job = sharedBackend.jobs.find((j) => j.id === jobId && j.user_id === uid);
    if (!job) {
      return route.fulfill({ status: 404, json: { error: 'Job not found' } });
    }
    return route.fulfill({ status: 200, json: { ok: true, job: { ...job } } });
  });

  await context.route('**/api/videos/*/delete', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const match = url.pathname.match(/\/api\/videos\/([^/]+)\/delete$/);
    const jobId = match?.[1] ?? '';
    const idx = sharedBackend.jobs.findIndex((j) => j.id === jobId && j.user_id === uid);
    if (idx === -1) {
      await route.fulfill({ status: 404, json: { error: 'Job not found' } });
      return;
    }
    const [removed] = sharedBackend.jobs.splice(idx, 1);
    if (removed.video_path) {
      sharedBackend.blobs.delete(removed.video_path);
    }
    await route.fulfill({ status: 200, json: { ok: true } });
  });

  await context.route('**/api/videos/*/plan', (route) => {
    route.fulfill({ json: { ok: true, plan: { width: 720, height: 1280, fps: 24, effects: [] } } });
  });

  await context.route('**/api/videos/*/file*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const match = url.pathname.match(/\/api\/videos\/([^/]+)\/file$/);
    const jobId = match?.[1] ?? '';
    const job = sharedBackend.jobs.find((j) => j.id === jobId && j.user_id === uid);
    if (!job) {
      await route.fulfill({ status: 404, json: { error: 'Job not found' } });
      return;
    }

    if (req.method() === 'POST') {
      if (!sharedBackend.allowUpload) {
        await route.fulfill({ status: 500, json: { error: 'Simulated network failure' } });
        return;
      }
      const buf = req.postDataBuffer() ?? FAKE_MP4_BYTES;
      const blobKey = `videos/${job.user_id}/${job.id}/output.mp4`;
      sharedBackend.blobs.set(blobKey, buf);
      job.video_path = blobKey;
      job.status = 'completed';
      await route.fulfill({ status: 200, json: { ok: true, job: { ...job } } });
      return;
    }

    if (sharedBackend.allowDownload === false) {
      await route.fulfill({ status: 500, json: { error: 'Simulated download failure' } });
      return;
    }

    if (!job.video_path || !sharedBackend.blobs.has(job.video_path)) {
      await route.fulfill({ status: 404, json: { error: 'Video file not available' } });
      return;
    }
    const buf = sharedBackend.blobs.get(job.video_path)!;
    await route.fulfill({
      status: 200,
      contentType: 'video/mp4',
      body: buf,
    });
  });

  return context;
}

async function seedIndexedDbBlob(page: Page, key: string, bytes: number[]): Promise<void> {
  await page.evaluate(
    async ({ k, arr }) => {
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('aibrand-video-edit-db', 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains('files')) {
            req.result.createObjectStore('files');
          }
        };
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('files', 'readwrite');
          tx.objectStore('files').put(new Blob([new Uint8Array(arr)], { type: 'video/mp4' }), k);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        };
      });
    },
    { k: key, arr: bytes },
  );
}

async function hasIndexedDbBlob(page: Page, key: string): Promise<boolean> {
  return page.evaluate(async (k) => {
    return new Promise<boolean>((resolve) => {
      const req = indexedDB.open('aibrand-video-edit-db', 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('files')) {
          req.result.createObjectStore('files');
        }
      };
      req.onerror = () => resolve(false);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('files', 'readonly');
        const getReq = tx.objectStore('files').get(k);
        getReq.onsuccess = () => resolve(getReq.result instanceof Blob);
        getReq.onerror = () => resolve(false);
        tx.oncomplete = () => db.close();
      };
    });
  }, key);
}

async function clearIndexedDbBlob(page: Page, key: string): Promise<void> {
  await page.evaluate(async (k) => {
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('aibrand-video-edit-db', 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('files')) {
          req.result.createObjectStore('files');
        }
      };
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('files', 'readwrite');
        tx.objectStore('files').delete(k);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      };
    });
  }, key);
}

async function openHistoryAndExpandCard(page: Page, promptText: string): Promise<void> {
  await page.goto('/?tab=video');
  const historyTab = page.getByRole('tab', { name: 'Lịch sử' });
  await expect(historyTab).toBeVisible();
  await historyTab.click();
  await expect(page.getByText(promptText).first()).toBeVisible();
  await page.locator('.video-card-head').first().click();
}

test('3 separate headless devices sync edit_plan video across cloud, local cache, and full-storage warning', async ({
  browser,
}) => {
  const uid = 'e2e_multi_hieu';
  const email = 'hieu@gmail.com';
  const jobPrompt = 'Apply template: kinetic-explainer';
  const sharedBackend: SharedBackend = {
    jobs: [
      {
        id: 'job_multi_1',
        user_id: uid,
        prompt: jobPrompt,
        profile_media_id: '',
        context_media_ids: [],
        cost: 0,
        cost_usd: 0,
        status: 'planned',
        video_path: `videos/${uid}/job_multi_1/edit_config.json`,
        error: null,
        created_at: '2026-11-30T11:24:54Z',
        started_at: '2026-11-30T11:24:54Z',
        finished_at: '2026-11-30T11:27:48Z',
        job_type: 'edit_plan',
      },
    ],
    blobs: new Map(),
    allowUpload: false,
  };

  const phoneA = await createDeviceContext(browser, uid, email, sharedBackend);
  const phoneB = await createDeviceContext(browser, uid, email, sharedBackend);
  const phoneC = await createDeviceContext(browser, uid, email, sharedBackend, { simulateQuotaExceeded: true });

  try {
    const pageA = await phoneA.newPage();
    const pageB = await phoneB.newPage();
    const pageC = await phoneC.newPage();

    // 1. Phone A (origin device): rendered output exists locally, initial cloud upload fails (500)
    await pageA.goto('/?tab=video');
    await seedIndexedDbBlob(pageA, 'plan_out_job_multi_1', Array.from(FAKE_MP4_BYTES));
    await openHistoryAndExpandCard(pageA, jobPrompt);

    const videoA = pageA.locator('.video-player-box video');
    await expect(videoA).toHaveAttribute('src', /^blob:/);
    const syncUploadBtn = pageA.locator('.video-player-box .video-sync-btn');
    await expect(syncUploadBtn).toBeVisible();
    await expect(syncUploadBtn).toContainText('Đồng bộ lên máy chủ');

    // 2. Phone B (second device): while Phone A hasn't uploaded yet, job is NOT displayed on Phone B
    await pageB.goto('/?tab=video');
    await pageB.getByRole('tab', { name: 'Lịch sử' }).click();
    await expect(pageB.locator('.video-card')).toHaveCount(0);
    await expect(pageB.locator('.history-empty-text')).toBeVisible();

    // 3. Phone A retries upload to cloud -> transitions job to completed & caches video_cache_job_multi_1 locally
    sharedBackend.allowUpload = true;
    await syncUploadBtn.click();
    await expect(syncUploadBtn).toHaveCount(0);
    await expect.poll(() => sharedBackend.blobs.has(`videos/${uid}/job_multi_1/output.mp4`)).toBe(true);
    await expect.poll(() => hasIndexedDbBlob(pageA, 'video_cache_job_multi_1')).toBe(true);

    // 4. Phone B opens/reloads History -> now sees completed job + Sync button
    await openHistoryAndExpandCard(pageB, jobPrompt);
    await expect(pageB.locator('.status-chip.completed')).toContainText('Hoàn tất');
    const videoB = pageB.locator('.video-player-box video');
    await expect(videoB).toHaveAttribute('src', `/api/videos/job_multi_1/file?uid=${uid}`);
    const syncDownBtnB = pageB.locator('.video-player-box .video-sync-btn');
    await expect(syncDownBtnB).toBeVisible();
    await expect(syncDownBtnB).toContainText('Đồng bộ video');
    expect(await hasIndexedDbBlob(pageB, 'video_cache_job_multi_1')).toBe(false);

    // Click Sync on Phone B -> downloads via ?proxy=1, caches in Phone B's IndexedDB, switches <video> to blob:
    await syncDownBtnB.click();
    await expect(videoB).toHaveAttribute('src', /^blob:/);
    await expect(syncDownBtnB).toHaveCount(0);
    await expect.poll(() => hasIndexedDbBlob(pageB, 'video_cache_job_multi_1')).toBe(true);

    // Reload Phone B -> loads directly from Phone B's own IndexedDB with no Sync button
    await openHistoryAndExpandCard(pageB, jobPrompt);
    await expect(pageB.locator('.video-player-box video')).toHaveAttribute('src', /^blob:/);
    await expect(pageB.locator('.video-player-box .video-sync-btn')).toHaveCount(0);

    // 5. Phone C (third device with full local storage): isolated cache is empty, Sync triggers storage-full popup
    await openHistoryAndExpandCard(pageC, jobPrompt);
    expect(await hasIndexedDbBlob(pageC, 'video_cache_job_multi_1')).toBe(false);
    const syncDownBtnC = pageC.locator('.video-player-box .video-sync-btn');
    await expect(syncDownBtnC).toBeVisible();
    await syncDownBtnC.click();

    const alertDialog = pageC.getByRole('alertdialog');
    await expect(alertDialog).toBeVisible();
    await expect(alertDialog).toContainText('Bộ nhớ thiết bị đã đầy');
    await pageC.getByRole('button', { name: 'Đã hiểu' }).click();
    await expect(alertDialog).toHaveCount(0);
    await expect(pageC.locator('.video-player-box video')).toHaveAttribute('src', /^blob:/);
  } finally {
    await Promise.all([phoneA.close(), phoneB.close(), phoneC.close()]);
  }
});

test('3 devices sync server AI generate video and propagate deletion across devices', async ({ browser }) => {
  const uid = 'e2e_multi_del';
  const email = 'hieu@gmail.com';
  const jobId = 'job_gen_del_1';
  const prompt = 'AI generated product showcase';
  const blobKey = `videos/${uid}/${jobId}/output.mp4`;
  const sharedBackend: SharedBackend = {
    jobs: [
      {
        id: jobId,
        user_id: uid,
        prompt,
        profile_media_id: 'prof_1',
        context_media_ids: [],
        cost: 230000,
        cost_usd: 0.23,
        status: 'completed',
        video_path: blobKey,
        error: null,
        created_at: '2026-11-30T11:30:00Z',
        started_at: '2026-11-30T11:30:01Z',
        finished_at: '2026-11-30T11:31:00Z',
        job_type: 'generate',
      },
    ],
    blobs: new Map([[blobKey, FAKE_MP4_BYTES]]),
    allowUpload: true,
  };

  const phoneA = await createDeviceContext(browser, uid, email, sharedBackend);
  const phoneB = await createDeviceContext(browser, uid, email, sharedBackend);
  const phoneC = await createDeviceContext(browser, uid, email, sharedBackend);

  try {
    const pageA = await phoneA.newPage();
    const pageB = await phoneB.newPage();
    const pageC = await phoneC.newPage();

    // Phone A and Phone B sync the generated video locally; Phone C does not
    await openHistoryAndExpandCard(pageA, prompt);
    await pageA.locator('.video-player-box .video-sync-btn').click();
    await expect(pageA.locator('.video-player-box video')).toHaveAttribute('src', /^blob:/);
    await expect.poll(() => hasIndexedDbBlob(pageA, `video_cache_${jobId}`)).toBe(true);

    await openHistoryAndExpandCard(pageB, prompt);
    await pageB.locator('.video-player-box .video-sync-btn').click();
    await expect(pageB.locator('.video-player-box video')).toHaveAttribute('src', /^blob:/);
    await expect.poll(() => hasIndexedDbBlob(pageB, `video_cache_${jobId}`)).toBe(true);

    await openHistoryAndExpandCard(pageC, prompt);
    await expect(pageC.locator('.video-player-box .video-sync-btn')).toBeVisible();
    expect(await hasIndexedDbBlob(pageC, `video_cache_${jobId}`)).toBe(false);

    // Phone A deletes the job -> removes card, clears Phone A's IndexedDB cache, and deletes from backend
    await pageA.locator('.video-card-head-right button[aria-label="Xoá"]').click();
    await expect(pageA.locator('.video-card')).toHaveCount(0);
    await expect.poll(() => hasIndexedDbBlob(pageA, `video_cache_${jobId}`)).toBe(false);
    expect(sharedBackend.jobs).toHaveLength(0);

    // Phone B and Phone C reload History -> see empty state
    for (const p of [pageB, pageC]) {
      await p.goto('/?tab=video');
      await p.getByRole('tab', { name: 'Lịch sử' }).click();
      await expect(p.locator('.video-card')).toHaveCount(0);
      await expect(p.locator('.history-empty-text')).toBeVisible();
    }
  } finally {
    await Promise.all([phoneA.close(), phoneB.close(), phoneC.close()]);
  }
});

test('multi-account isolation across 3 devices keeps videos and local caches separate', async ({ browser }) => {
  const uidA = 'e2e_user_a';
  const uidB = 'e2e_user_b';
  const promptA = 'User A private video';
  const promptB = 'User B private video';
  const blobKeyA = `videos/${uidA}/job_a_1/output.mp4`;
  const blobKeyB = `videos/${uidB}/job_b_1/output.mp4`;

  const sharedBackend: SharedBackend = {
    jobs: [
      {
        id: 'job_a_1',
        user_id: uidA,
        prompt: promptA,
        profile_media_id: 'p_a',
        context_media_ids: [],
        cost: 230000,
        cost_usd: 0.23,
        status: 'completed',
        video_path: blobKeyA,
        error: null,
        created_at: '2026-11-30T11:32:00Z',
        started_at: '2026-11-30T11:32:01Z',
        finished_at: '2026-11-30T11:33:00Z',
        job_type: 'generate',
      },
      {
        id: 'job_b_1',
        user_id: uidB,
        prompt: promptB,
        profile_media_id: 'p_b',
        context_media_ids: [],
        cost: 230000,
        cost_usd: 0.23,
        status: 'completed',
        video_path: blobKeyB,
        error: null,
        created_at: '2026-11-30T11:34:00Z',
        started_at: '2026-11-30T11:34:01Z',
        finished_at: '2026-11-30T11:35:00Z',
        job_type: 'generate',
      },
    ],
    blobs: new Map([
      [blobKeyA, FAKE_MP4_BYTES],
      [blobKeyB, FAKE_MP4_BYTES],
    ]),
    allowUpload: true,
  };

  const phoneA = await createDeviceContext(browser, uidA, 'hieu@gmail.com', sharedBackend);
  const phoneB = await createDeviceContext(browser, uidB, 'other@gmail.com', sharedBackend);
  const phoneC = await createDeviceContext(browser, uidA, 'hieu@gmail.com', sharedBackend);

  try {
    const pageA = await phoneA.newPage();
    const pageB = await phoneB.newPage();
    const pageC = await phoneC.newPage();

    // Phone A (User A) sees only User A's video and syncs it
    await openHistoryAndExpandCard(pageA, promptA);
    await expect(pageA.locator('.video-card')).toHaveCount(1);
    await expect(pageA.getByText(promptB)).toHaveCount(0);
    await pageA.locator('.video-player-box .video-sync-btn').click();
    await expect.poll(() => hasIndexedDbBlob(pageA, 'video_cache_job_a_1')).toBe(true);

    // Phone B (User B) sees only User B's video and syncs it
    await openHistoryAndExpandCard(pageB, promptB);
    await expect(pageB.locator('.video-card')).toHaveCount(1);
    await expect(pageB.getByText(promptA)).toHaveCount(0);
    await pageB.locator('.video-player-box .video-sync-btn').click();
    await expect.poll(() => hasIndexedDbBlob(pageB, 'video_cache_job_b_1')).toBe(true);

    // Phone C (User A, fresh device) sees only User A's video, uncached until synced
    await openHistoryAndExpandCard(pageC, promptA);
    await expect(pageC.locator('.video-card')).toHaveCount(1);
    await expect(pageC.getByText(promptB)).toHaveCount(0);
    expect(await hasIndexedDbBlob(pageC, 'video_cache_job_a_1')).toBe(false);
    await expect(pageC.locator('.video-player-box .video-sync-btn')).toBeVisible();
    await pageC.locator('.video-player-box .video-sync-btn').click();
    await expect.poll(() => hasIndexedDbBlob(pageC, 'video_cache_job_a_1')).toBe(true);
  } finally {
    await Promise.all([phoneA.close(), phoneB.close(), phoneC.close()]);
  }
});

test('transient download failure on Phone B keeps Sync button and recovers on retry while Phone A and C succeed', async ({
  browser,
}) => {
  const uid = 'e2e_multi_retry';
  const email = 'hieu@gmail.com';
  const jobId = 'job_retry_1';
  const prompt = 'Retry sync resilience video';
  const blobKey = `videos/${uid}/${jobId}/output.mp4`;
  const sharedBackend: SharedBackend = {
    jobs: [
      {
        id: jobId,
        user_id: uid,
        prompt,
        profile_media_id: 'prof_1',
        context_media_ids: [],
        cost: 230000,
        cost_usd: 0.23,
        status: 'completed',
        video_path: blobKey,
        error: null,
        created_at: '2026-11-30T11:36:00Z',
        started_at: '2026-11-30T11:36:01Z',
        finished_at: '2026-11-30T11:37:00Z',
        job_type: 'generate',
      },
    ],
    blobs: new Map([[blobKey, FAKE_MP4_BYTES]]),
    allowUpload: true,
    allowDownload: true,
  };

  const phoneA = await createDeviceContext(browser, uid, email, sharedBackend);
  const phoneB = await createDeviceContext(browser, uid, email, sharedBackend);
  const phoneC = await createDeviceContext(browser, uid, email, sharedBackend);

  try {
    const pageA = await phoneA.newPage();
    const pageB = await phoneB.newPage();
    const pageC = await phoneC.newPage();

    // Phone A syncs while download is healthy
    await openHistoryAndExpandCard(pageA, prompt);
    await pageA.locator('.video-player-box .video-sync-btn').click();
    await expect(pageA.locator('.video-player-box video')).toHaveAttribute('src', /^blob:/);

    // Phone B attempts sync during backend 500 -> does not cache broken blob, keeps Sync button enabled
    sharedBackend.allowDownload = false;
    await openHistoryAndExpandCard(pageB, prompt);
    const syncBtnB = pageB.locator('.video-player-box .video-sync-btn');
    await syncBtnB.click();
    await expect(syncBtnB).toBeVisible();
    await expect(syncBtnB).toBeEnabled();
    await expect(pageB.locator('.video-player-box video')).toHaveAttribute(
      'src',
      `/api/videos/${jobId}/file?uid=${uid}`,
    );
    expect(await hasIndexedDbBlob(pageB, `video_cache_${jobId}`)).toBe(false);

    // Backend recovers -> Phone B retries and succeeds, Phone C syncs cleanly
    sharedBackend.allowDownload = true;
    await syncBtnB.click();
    await expect(pageB.locator('.video-player-box video')).toHaveAttribute('src', /^blob:/);
    await expect(syncBtnB).toHaveCount(0);
    await expect.poll(() => hasIndexedDbBlob(pageB, `video_cache_${jobId}`)).toBe(true);

    await openHistoryAndExpandCard(pageC, prompt);
    await pageC.locator('.video-player-box .video-sync-btn').click();
    await expect(pageC.locator('.video-player-box video')).toHaveAttribute('src', /^blob:/);
    await expect.poll(() => hasIndexedDbBlob(pageC, `video_cache_${jobId}`)).toBe(true);
  } finally {
    await Promise.all([phoneA.close(), phoneB.close(), phoneC.close()]);
  }
});

test('local cache eviction on Phone B shows Sync button again without affecting Phone A or Phone C', async ({
  browser,
}) => {
  const uid = 'e2e_multi_evict';
  const email = 'hieu@gmail.com';
  const jobId = 'job_evict_1';
  const prompt = 'OS cache eviction recovery video';
  const blobKey = `videos/${uid}/${jobId}/output.mp4`;
  const sharedBackend: SharedBackend = {
    jobs: [
      {
        id: jobId,
        user_id: uid,
        prompt,
        profile_media_id: 'prof_1',
        context_media_ids: [],
        cost: 230000,
        cost_usd: 0.23,
        status: 'completed',
        video_path: blobKey,
        error: null,
        created_at: '2026-11-30T11:38:00Z',
        started_at: '2026-11-30T11:38:01Z',
        finished_at: '2026-11-30T11:39:00Z',
        job_type: 'generate',
      },
    ],
    blobs: new Map([[blobKey, FAKE_MP4_BYTES]]),
    allowUpload: true,
  };

  const phoneA = await createDeviceContext(browser, uid, email, sharedBackend);
  const phoneB = await createDeviceContext(browser, uid, email, sharedBackend);
  const phoneC = await createDeviceContext(browser, uid, email, sharedBackend);

  try {
    const pageA = await phoneA.newPage();
    const pageB = await phoneB.newPage();
    const pageC = await phoneC.newPage();

    // Phone A and Phone B both sync; Phone C stays uncached
    await openHistoryAndExpandCard(pageA, prompt);
    await pageA.locator('.video-player-box .video-sync-btn').click();
    await expect(pageA.locator('.video-player-box .video-sync-btn')).toHaveCount(0);

    await openHistoryAndExpandCard(pageB, prompt);
    await pageB.locator('.video-player-box .video-sync-btn').click();
    await expect(pageB.locator('.video-player-box .video-sync-btn')).toHaveCount(0);

    await openHistoryAndExpandCard(pageC, prompt);
    await expect(pageC.locator('.video-player-box .video-sync-btn')).toBeVisible();

    // Evict Phone B's local cache (simulating OS clearing IndexedDB)
    await clearIndexedDbBlob(pageB, `video_cache_${jobId}`);
    expect(await hasIndexedDbBlob(pageB, `video_cache_${jobId}`)).toBe(false);

    // Reload all 3 devices:
    // Phone A still plays from its own IndexedDB (no Sync button)
    await openHistoryAndExpandCard(pageA, prompt);
    await expect(pageA.locator('.video-player-box video')).toHaveAttribute('src', /^blob:/);
    await expect(pageA.locator('.video-player-box .video-sync-btn')).toHaveCount(0);

    // Phone B detects missing cache, shows Sync button, and re-syncs cleanly
    await openHistoryAndExpandCard(pageB, prompt);
    const syncBtnB = pageB.locator('.video-player-box .video-sync-btn');
    await expect(syncBtnB).toBeVisible();
    await syncBtnB.click();
    await expect(pageB.locator('.video-player-box video')).toHaveAttribute('src', /^blob:/);
    await expect(syncBtnB).toHaveCount(0);

    // Phone C still shows Sync button
    await openHistoryAndExpandCard(pageC, prompt);
    await expect(pageC.locator('.video-player-box .video-sync-btn')).toBeVisible();
  } finally {
    await Promise.all([phoneA.close(), phoneB.close(), phoneC.close()]);
  }
});

test('concurrent open devices: Machine 2 hides planned job while Machine 1 renders, then displays it automatically once rendered', async ({
  browser,
}) => {
  const uid = 'e2e_multi_concurrent';
  const email = 'hieu@gmail.com';
  const jobId = 'job_concurrent_1';
  const prompt = 'Concurrent two-machine edit plan';
  const recentIso = new Date().toISOString();
  const sharedBackend: SharedBackend = {
    jobs: [
      {
        id: jobId,
        user_id: uid,
        prompt,
        profile_media_id: '',
        context_media_ids: [],
        cost: 0,
        cost_usd: 0,
        status: 'planned',
        video_path: `videos/${uid}/${jobId}/edit_config.json`,
        error: null,
        created_at: recentIso,
        started_at: recentIso,
        finished_at: recentIso,
        job_type: 'edit_plan',
      },
    ],
    blobs: new Map(),
    allowUpload: false,
  };

  const machine1 = await createDeviceContext(browser, uid, email, sharedBackend);
  const machine2 = await createDeviceContext(browser, uid, email, sharedBackend);

  try {
    const page1 = await machine1.newPage();
    const page2 = await machine2.newPage();

    // Machine 1 has local rendered output (initial upload failed); Machine 2 is open at the same time and does NOT see the job
    await page1.goto('/?tab=video');
    await seedIndexedDbBlob(page1, `plan_out_${jobId}`, Array.from(FAKE_MP4_BYTES));
    await openHistoryAndExpandCard(page1, prompt);
    await expect(page1.locator('.video-player-box .video-sync-btn')).toContainText('Đồng bộ lên máy chủ');

    await page2.goto('/?tab=video');
    await page2.getByRole('tab', { name: 'Lịch sử' }).click();
    await expect(page2.locator('.video-card')).toHaveCount(0);
    await expect(page2.locator('.history-empty-text')).toBeVisible();

    // Machine 1 finishes uploading output.mp4 -> Machine 2 auto-polls within 3s and displays the rendered video
    sharedBackend.allowUpload = true;
    await page1.locator('.video-player-box .video-sync-btn').click();
    await expect(page1.locator('.video-player-box .video-sync-btn')).toHaveCount(0);

    await expect(page2.locator('.status-chip.completed')).toContainText('Hoàn tất', { timeout: 10000 });
    await page2.locator('.video-card-head').first().click();
    await expect(page2.locator('.video-player-box video')).toHaveAttribute(
      'src',
      `/api/videos/${jobId}/file?uid=${uid}`,
    );
    await expect(page2.locator('.video-player-box .video-sync-btn')).toContainText('Đồng bộ video');
  } finally {
    await Promise.all([machine1.close(), machine2.close()]);
  }
});
