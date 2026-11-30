const DRAFT_STORAGE_KEY = 'aibrand-video-edit-draft';
const IDB_NAME = 'aibrand-video-edit-db';
const IDB_STORE = 'files';
const IDB_KEY = 'source';

export type VideoEditDraft = {
  prompt: string;
  referenceUrl: string;
  historyJobId: string | null;
  templateId: string | null;
};

export function loadEditDraft(): VideoEditDraft {
  try {
    const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return { prompt: '', referenceUrl: '', historyJobId: null, templateId: null };
    const parsed = JSON.parse(raw);
    return {
      prompt: typeof parsed?.prompt === 'string' ? parsed.prompt : '',
      referenceUrl: typeof parsed?.referenceUrl === 'string' ? parsed.referenceUrl : '',
      historyJobId: typeof parsed?.historyJobId === 'string' ? parsed.historyJobId : null,
      templateId: typeof parsed?.templateId === 'string' ? parsed.templateId : null,
    };
  } catch {
    return { prompt: '', referenceUrl: '', historyJobId: null, templateId: null };
  }
}

export function saveEditDraft(draft: VideoEditDraft): void {
  try {
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // ignore storage quota / privacy mode errors
  }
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

export async function loadEditVideoFile(): Promise<File | null> {
  const db = await openVideoDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => {
        const val = req.result;
        resolve(val instanceof File ? val : null);
      };
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function saveEditVideoFile(file: File | null): Promise<void> {
  const db = await openVideoDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      if (file) {
        store.put(file, IDB_KEY);
      } else {
        store.delete(IDB_KEY);
      }
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export function clearEditDraft(): void {
  try {
    localStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // ignore
  }
  void saveEditVideoFile(null);
}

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

export async function saveJobBlob(key: string, blob: Blob): Promise<SaveBlobResult> {
  const db = await openVideoDb();
  if (!db) return 'unavailable';
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: SaveBlobResult) => {
      if (settled) return;
      settled = true;
      try {
        db.close();
      } catch {
        // ignore close errors
      }
      resolve(result);
    };
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const req = tx.objectStore(IDB_STORE).put(blob, key);
      tx.oncomplete = () => finish('ok');
      req.onerror = () => finish(isQuotaExceededError(req.error ?? tx.error) ? 'quota_exceeded' : 'unavailable');
      tx.onerror = () => finish(isQuotaExceededError(tx.error ?? req.error) ? 'quota_exceeded' : 'unavailable');
      tx.onabort = () => finish(isQuotaExceededError(tx.error ?? req.error) ? 'quota_exceeded' : 'unavailable');
    } catch (err) {
      finish(isQuotaExceededError(err) ? 'quota_exceeded' : 'unavailable');
    }
  });
}

export async function loadJobBlob(key: string): Promise<Blob | null> {
  const db = await openVideoDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => {
        const val = req.result;
        resolve(val instanceof Blob ? val : null);
      };
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function deleteJobBlob(key: string): Promise<void> {
  const db = await openVideoDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
