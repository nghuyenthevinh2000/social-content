import { globeOutline, logoFacebook, logoInstagram, logoTiktok, logoYoutube } from 'ionicons/icons';

import { getMessages, getStoredLocale } from '../locales';

import type { Job, Topic } from './types';

export const TERMINAL = new Set(['completed', 'failed', 'cancelled']);

export const STATUS_LABEL: Record<Job['status'], string> = getMessages('vi').analysis.statusLabel;

export const formatNumber = (value: number): string =>
  new Intl.NumberFormat(getStoredLocale() === 'en' ? 'en-US' : 'vi-VN').format(value);

export const formatCompact = (val?: number | null): string => {
  if (!val && val !== 0) return '0';
  if (val >= 1_000_000) return (val / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (val >= 1_000) return (val / 1_000).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(val);
};

export const reelLink = (url: string): string => {
  if (!url) return '';
  const trimmed = url.trim();
  if (trimmed.includes('/reel/') || trimmed.includes('/videos/') || trimmed.includes('/watch/')) {
    return trimmed;
  }
  if (trimmed.includes('facebook.com') && !trimmed.includes('/reels')) {
    return trimmed.replace(/\/+$/, '') + '/reels/';
  }
  return trimmed;
};

export const getTopicReelUrl = (topic: Topic): string => {
  if (topic.reel_url) return reelLink(topic.reel_url);
  if (topic.source_urls && topic.source_urls.length > 0) return reelLink(topic.source_urls[0]);
  if (topic.video_id) return `https://www.facebook.com/reel/${topic.video_id}`;
  return '';
};

export function formatTopicForAI(topic: Topic, sheetName?: string): string {
  // Use the AI-generated director prompt directly from backend
  if (topic.prompt && topic.prompt.trim()) {
    return topic.prompt.trim();
  }
  // Minimal fallback for legacy topics without generated prompt
  const p = getMessages().analysis.aiPrompt;
  const lines: string[] = [];
  lines.push(`### ${p.topic}: ${topic.title}`);
  if (sheetName) lines.push(`- **${p.sheet}**: ${sheetName}`);
  if (topic.format) lines.push(`- **${p.format}**: ${topic.format}`);
  if (topic.hook) lines.push(`- **${p.hook}**: "${topic.hook}"`);
  if (topic.angle) lines.push(`- **${p.angle}**: ${topic.angle}`);
  if (topic.outline && topic.outline.length > 0) {
    lines.push(`- **${p.outline}**:`);
    topic.outline.forEach((step, idx) => lines.push(`  ${idx + 1}. ${step}`));
  }
  return lines.join('\n');
}

export function formatTopicForEdit(topic: Topic): string {
  const url = getTopicReelUrl(topic) || topic.video_url || '';
  const title = (topic.title || '').trim();
  if (url && title) {
    return `Copy edit style from "${title}" (${url}) and apply it to my video.`;
  }
  if (url) {
    return `Copy edit style from ${url} and apply it to my video.`;
  }
  return title ? `Apply edit style inspired by "${title}" to my video.` : '';
}

function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

function copyWithExecCommand(text: string): boolean {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.readOnly = false;
  textarea.style.position = 'fixed';
  textarea.style.top = '0';
  textarea.style.left = '0';
  textarea.style.width = '2em';
  textarea.style.height = '2em';
  textarea.style.padding = '0';
  textarea.style.border = 'none';
  textarea.style.outline = 'none';
  textarea.style.boxShadow = 'none';
  textarea.style.background = 'transparent';
  textarea.style.color = 'transparent';
  textarea.style.caretColor = 'transparent';
  textarea.style.fontSize = '16px';
  document.body.appendChild(textarea);
  textarea.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(textarea);
  const selection = window.getSelection();
  if (selection) {
    selection.removeAllRanges();
    selection.addRange(range);
  }
  textarea.select();
  textarea.setSelectionRange(0, text.length);
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    selection?.removeAllRanges();
    textarea.blur();
    textarea.remove();
  }
}

export function copyToClipboard(text: string): Promise<void> {
  if (isIOS()) {
    if (copyWithExecCommand(text)) return Promise.resolve();
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return Promise.reject(new Error('Copy failed'));
  }
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard
      .writeText(text)
      .catch(() => (copyWithExecCommand(text) ? Promise.resolve() : Promise.reject(new Error('Copy failed'))));
  }
  return copyWithExecCommand(text) ? Promise.resolve() : Promise.reject(new Error('Copy failed'));
}

export const cleanTopicTitle = (title?: string | null): string => {
  const m = getMessages().analysis;
  if (!title) return m.defaultTitle;
  const stripped = String(title).replace(/\.(xlsx|json)$/i, '');
  if (stripped === 'all_topics' || stripped === 'tong-hop') return m.allTopics;
  return stripped;
};

export const PLATFORM_LABELS: Record<string, string> = {
  youtube: 'YouTube',
  tiktok: 'TikTok',
  instagram: 'Instagram',
  facebook: 'Facebook',
};

export const PLATFORM_ICONS: Record<string, string> = {
  youtube: logoYoutube,
  tiktok: logoTiktok,
  instagram: logoInstagram,
  facebook: logoFacebook,
};

export function getPlatformIcon(platform: string): string {
  return PLATFORM_ICONS[platform.toLowerCase()] || globeOutline;
}

export const PLATFORM_ORDER = ['facebook', 'youtube', 'tiktok', 'instagram'] as const;

export function sortPlatformCounts(counts: Record<string, number>): [string, number][] {
  return Object.entries(counts).sort(([a], [b]) => {
    const ia = PLATFORM_ORDER.indexOf(a.toLowerCase() as (typeof PLATFORM_ORDER)[number]);
    const ib = PLATFORM_ORDER.indexOf(b.toLowerCase() as (typeof PLATFORM_ORDER)[number]);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
}

export function inferPlatform(topic: Topic, url: string): string {
  if (topic.platform && PLATFORM_LABELS[topic.platform]) return topic.platform;
  const lower = url.toLowerCase();
  if (lower.includes('youtube.com') || lower.includes('youtu.be')) return 'youtube';
  if (lower.includes('tiktok.com')) return 'tiktok';
  if (lower.includes('instagram.com')) return 'instagram';
  return 'facebook';
}

export function getEmbedUrl(url: string, platform: string): string | null {
  if (!url) return null;
  if (platform === 'facebook') {
    return `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(url)}&show_text=0&width=280`;
  }
  if (platform === 'youtube') {
    const m = url.match(/(?:v=|youtu\.be\/|\/shorts\/)([A-Za-z0-9_-]{6,})/);
    if (m) return `https://www.youtube.com/embed/${m[1]}`;
  }
  if (platform === 'tiktok') {
    const m = url.match(/\/video\/(\d+)/);
    if (m) return `https://www.tiktok.com/embed/v2/${m[1]}`;
  }
  if (platform === 'instagram') {
    const m = url.match(/\/reel\/([A-Za-z0-9_-]+)/);
    if (m) return `https://www.instagram.com/reel/${m[1]}/embed`;
  }
  return null;
}

export const formatTime = (iso?: string): string => {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return new Intl.DateTimeFormat(getStoredLocale() === 'en' ? 'en-US' : 'vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
    }).format(d);
  } catch {
    return iso;
  }
};
