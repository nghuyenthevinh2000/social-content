import { beforeEach, describe, expect, test } from 'vitest';
import {
  getAssistantInput,
  getBrandAssistantSnapshot,
  resetBrandAssistantStore,
  setAssistantInput,
  setAssistantMode,
  setBrandAssistantUser,
} from './brandAssistantStore';
import { readJson, removeKey, scopedKey, STORAGE_KEYS, writeJson } from './storage';

describe('storage registry & helpers', () => {
  beforeEach(() => {
    localStorage.clear();
    resetBrandAssistantStore();
  });

  test('STORAGE_KEYS has no duplicate key strings', () => {
    const values = Object.values(STORAGE_KEYS);
    expect(new Set(values).size).toBe(values.length);
  });

  test('readJson supports versioned envelopes, legacy JSON, and corrupt/version-mismatch fallback', () => {
    expect(scopedKey(STORAGE_KEYS.brandAssistantChat, 'u1')).toBe('aibrand-assistant-chat:u1');
    expect(scopedKey(STORAGE_KEYS.tourDone, 'u1', '-')).toBe('aibrand-tour-done-u1');

    writeJson(STORAGE_KEYS.videoEditDraft, { prompt: 'hello' }, { userId: 'u1', version: 1 });
    expect(readJson(STORAGE_KEYS.videoEditDraft, { prompt: '' }, { userId: 'u1', version: 1 })).toEqual({
      prompt: 'hello',
    });
    expect(readJson(STORAGE_KEYS.videoEditDraft, { prompt: 'fallback' }, { userId: 'u1', version: 2 })).toEqual({
      prompt: 'fallback',
    });

    // Legacy un-enveloped JSON still loads cleanly
    localStorage.setItem(STORAGE_KEYS.videoEditDraft, JSON.stringify({ prompt: 'legacy' }));
    expect(readJson(STORAGE_KEYS.videoEditDraft, { prompt: '' })).toEqual({ prompt: 'legacy' });

    // Corrupt JSON falls back safely
    localStorage.setItem(STORAGE_KEYS.videoEditDraft, '{bad-json');
    expect(readJson(STORAGE_KEYS.videoEditDraft, { prompt: 'safe' })).toEqual({ prompt: 'safe' });

    removeKey(STORAGE_KEYS.videoEditDraft, 'u1');
    expect(localStorage.getItem('aibrand-video-edit-draft:u1')).toBeNull();
  });

  test('brandAssistantStore preserves draft input across mode/tab/null-user transitions', () => {
    setAssistantInput('brand_setup', 'unsent draft');
    setAssistantMode('brand_setup');
    setBrandAssistantUser(null);
    expect(getAssistantInput('brand_setup')).toBe('unsent draft');
    expect(getBrandAssistantSnapshot().inputs.brand_setup).toBe('unsent draft');
  });
});
