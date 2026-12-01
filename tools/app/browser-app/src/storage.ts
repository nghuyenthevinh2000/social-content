export const STORAGE_KEYS = {
  activeJobId: 'aibrand-active-job-id',
  brandProfile: 'aibrand-brand-profile',
  actorProfile: 'aibrand-actor-profile',
  brandAssistantChat: 'aibrand-assistant-chat',
  videoEditDraft: 'aibrand-video-edit-draft',
  videoFlashTranscript: 'aibrand-video-flash-transcript',
  profileBrandCollapsed: 'aibrand-profile-brand-collapsed',
  profileMediaCollapsed: 'aibrand-profile-media-collapsed',
  tourDone: 'aibrand-tour-done',
  clientId: 'aibrand-client-id',
  locale: 'aibrand-locale',
} as const;

export type StorageKey = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS];

type VersionedEnvelope<T> = {
  __v: number;
  data: T;
};

export function scopedKey(key: string, userId?: string | null, sep = ':'): string {
  return userId ? `${key}${sep}${userId}` : key;
}

export function readString(key: string, userId?: string | null): string | null {
  try {
    return localStorage.getItem(scopedKey(key, userId));
  } catch {
    return null;
  }
}

export function writeString(key: string, value: string, userId?: string | null): boolean {
  try {
    localStorage.setItem(scopedKey(key, userId), value);
    return true;
  } catch {
    return false;
  }
}

export function removeKey(key: string, userId?: string | null): void {
  try {
    localStorage.removeItem(scopedKey(key, userId));
  } catch {
    // ignore storage errors
  }
}

export function readJson<T>(key: string, fallback: T, options?: { userId?: string | null; version?: number }): T {
  const version = options?.version ?? 1;
  try {
    const raw = localStorage.getItem(scopedKey(key, options?.userId));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && '__v' in parsed && 'data' in parsed) {
      const env = parsed as VersionedEnvelope<T>;
      return env.__v === version ? env.data : fallback;
    }
    return parsed as T;
  } catch {
    return fallback;
  }
}

export function writeJson<T>(key: string, data: T, options?: { userId?: string | null; version?: number }): boolean {
  const version = options?.version ?? 1;
  try {
    const payload: VersionedEnvelope<T> = { __v: version, data };
    localStorage.setItem(scopedKey(key, options?.userId), JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

const IDB_NAME = 'aibrand-video-edit-db';
const IDB_STORE = 'files';

export type SaveBlobResult = 'ok' | 'quota_exceeded' | 'unavailable';

export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as { name?: unknown; code?: unknown; message?: unknown };
  const name = typeof anyErr.name === 'string' ? anyErr.name : '';
  const message = typeof anyErr.message === 'string' ? anyErr.message : '';
  const code = typeof anyErr.code === 'number' ? anyErr.code : -1;
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    code === 22 ||
    code === 1014 ||
    /quota/i.test(`${name} ${message}`)
  );
}

function openVideoDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

// Serialize IndexedDB operations so async clears/writes never race across components.
let idbQueue: Promise<unknown> = Promise.resolve();

function enqueueIdb<T>(task: () => Promise<T>): Promise<T> {
  const next = idbQueue.then(task, task);
  idbQueue = next.catch(() => {});
  return next;
}

export function idbGet<T = unknown>(key: string): Promise<T | null> {
  return enqueueIdb(async () => {
    const db = await openVideoDb();
    if (!db) return null;
    return new Promise<T | null>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
        req.onerror = () => resolve(null);
        tx.oncomplete = () => db.close();
        tx.onerror = () => db.close();
        tx.onabort = () => db.close();
      } catch {
        try {
          db.close();
        } catch {
          // ignore
        }
        resolve(null);
      }
    });
  });
}

export function idbPut(key: string, value: unknown): Promise<SaveBlobResult> {
  return enqueueIdb(async () => {
    const db = await openVideoDb();
    if (!db) return 'unavailable';
    return new Promise<SaveBlobResult>((resolve) => {
      let settled = false;
      const finish = (result: SaveBlobResult) => {
        if (settled) return;
        settled = true;
        try {
          db.close();
        } catch {
          // ignore
        }
        resolve(result);
      };
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const req = tx.objectStore(IDB_STORE).put(value, key);
        tx.oncomplete = () => finish('ok');
        req.onerror = () => finish(isQuotaExceededError(req.error ?? tx.error) ? 'quota_exceeded' : 'unavailable');
        tx.onerror = () => finish(isQuotaExceededError(tx.error ?? req.error) ? 'quota_exceeded' : 'unavailable');
        tx.onabort = () => finish(isQuotaExceededError(tx.error ?? req.error) ? 'quota_exceeded' : 'unavailable');
      } catch (err) {
        finish(isQuotaExceededError(err) ? 'quota_exceeded' : 'unavailable');
      }
    });
  });
}

export function idbDelete(key: string): Promise<void> {
  return enqueueIdb(async () => {
    const db = await openVideoDb();
    if (!db) return;
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        try {
          db.close();
        } catch {
          // ignore
        }
        resolve();
      };
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = finish;
        tx.onerror = finish;
        tx.onabort = finish;
      } catch {
        finish();
      }
    });
  });
}
