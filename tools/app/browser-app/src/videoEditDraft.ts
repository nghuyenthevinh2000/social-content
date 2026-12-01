import type { FlashTranscript } from './flashEditCompiler';
import {
  idbDelete,
  idbGet,
  idbPut,
  isQuotaExceededError,
  readJson,
  removeKey,
  type SaveBlobResult,
  STORAGE_KEYS,
  writeJson,
} from './storage';

const IDB_SOURCE_KEY = 'source';

export type { SaveBlobResult };
export { isQuotaExceededError };

export function fileSignature(file: File): string {
  return `${file.name}:${file.size}:${file.lastModified}`;
}

export function loadFlashTranscript(file: File): FlashTranscript | null {
  const parsed = readJson<{ key?: unknown; transcript?: unknown } | null>(STORAGE_KEYS.videoFlashTranscript, null);
  if (!parsed || parsed.key !== fileSignature(file)) return null;
  const tr = parsed.transcript;
  if (!tr || typeof tr !== 'object') return null;
  return tr as FlashTranscript;
}

export function saveFlashTranscript(file: File | null, transcript: FlashTranscript | null): void {
  if (!file || !transcript) {
    removeKey(STORAGE_KEYS.videoFlashTranscript);
    return;
  }
  writeJson(STORAGE_KEYS.videoFlashTranscript, { key: fileSignature(file), transcript });
}

export type VideoEditMode = 'flash_edit' | 'pro_edit';

export type VideoEditDraft = {
  prompt: string;
  referenceUrl: string;
  historyJobId: string | null;
  templateId: string | null;
  editMode: VideoEditMode;
};

const EMPTY_DRAFT: VideoEditDraft = {
  prompt: '',
  referenceUrl: '',
  historyJobId: null,
  templateId: null,
  editMode: 'flash_edit',
};

export function loadEditDraft(): VideoEditDraft {
  const parsed = readJson<Partial<VideoEditDraft>>(STORAGE_KEYS.videoEditDraft, EMPTY_DRAFT);
  return {
    prompt: typeof parsed?.prompt === 'string' ? parsed.prompt : '',
    referenceUrl: typeof parsed?.referenceUrl === 'string' ? parsed.referenceUrl : '',
    historyJobId: typeof parsed?.historyJobId === 'string' ? parsed.historyJobId : null,
    templateId: typeof parsed?.templateId === 'string' ? parsed.templateId : null,
    editMode: parsed?.editMode === 'pro_edit' ? 'pro_edit' : 'flash_edit',
  };
}

export function saveEditDraft(draft: VideoEditDraft): void {
  writeJson(STORAGE_KEYS.videoEditDraft, draft);
}

export async function loadEditVideoFile(): Promise<File | null> {
  const val = await idbGet<unknown>(IDB_SOURCE_KEY);
  if (val instanceof File) return val;
  if (val instanceof Blob) {
    return new File([val], 'source.mp4', { type: val.type || 'video/mp4' });
  }
  if (val && typeof val === 'object' && 'blob' in val && (val as { blob: unknown }).blob instanceof Blob) {
    const rec = val as { blob: Blob; name?: unknown; type?: unknown; lastModified?: unknown };
    return new File([rec.blob], typeof rec.name === 'string' ? rec.name : 'source.mp4', {
      type: typeof rec.type === 'string' && rec.type ? rec.type : rec.blob.type || 'video/mp4',
      lastModified: typeof rec.lastModified === 'number' ? rec.lastModified : Date.now(),
    });
  }
  return null;
}

export async function saveEditVideoFile(file: File | null): Promise<void> {
  if (!file) {
    await idbDelete(IDB_SOURCE_KEY);
    return;
  }
  let payload: { name: string; type: string; lastModified: number; blob: Blob };
  try {
    const buf = await file.arrayBuffer();
    const mime = file.type || 'video/mp4';
    payload = {
      name: file.name || 'source.mp4',
      type: mime,
      lastModified: file.lastModified || Date.now(),
      blob: new Blob([buf], { type: mime }),
    };
  } catch {
    payload = {
      name: file.name || 'source.mp4',
      type: file.type || 'video/mp4',
      lastModified: file.lastModified || Date.now(),
      blob: file,
    };
  }
  await idbPut(IDB_SOURCE_KEY, payload);
}

export function clearEditDraft(): void {
  removeKey(STORAGE_KEYS.videoEditDraft);
  removeKey(STORAGE_KEYS.videoFlashTranscript);
  void saveEditVideoFile(null);
}

export function saveJobBlob(key: string, blob: Blob): Promise<SaveBlobResult> {
  return idbPut(key, blob);
}

export async function loadJobBlob(key: string): Promise<Blob | null> {
  const val = await idbGet<unknown>(key);
  return val instanceof Blob ? val : null;
}

export function deleteJobBlob(key: string): Promise<void> {
  return idbDelete(key);
}
