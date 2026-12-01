import type { ClientVideoProbe, EditEffect, EditPlan } from './videoClientRender';

export type FlashTranscript = {
  language?: string;
  text?: string;
  segments?: Array<{ start: number; end: number; text: string }>;
};

export type FlashEditOptions = {
  titleText?: string;
  transcript?: FlashTranscript | null;
};

const VALID_SFX = new Set(['pop', 'ding', 'whoosh']);

function normalizeSfx(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (s === 'swoosh') return 'whoosh';
  return VALID_SFX.has(s) ? s : null;
}

/**
 * Deterministic, zero-AI client-side compiler for `flash_edit`.
 * Never emits `subtitles` or generated copy (those belong exclusively to `pro_edit`).
 */
export function compileFlashEditPlan(
  probe: ClientVideoProbe,
  template: Record<string, any> | null | undefined,
  opts?: FlashEditOptions,
): EditPlan {
  const tpl = template || {};
  const duration = Math.max(0.5, Number(probe?.duration) || 1);
  const width = Number(tpl.width) > 0 ? Number(tpl.width) : 720;
  const height = Number(tpl.height) > 0 ? Number(tpl.height) : 1280;
  const fps = Number(tpl.fps) > 0 ? Number(tpl.fps) : 24;
  const loudnorm = tpl.loudnorm !== false;

  const effects: EditEffect[] = [];

  const grade =
    tpl.color_grade && typeof tpl.color_grade === 'object'
      ? { ...tpl.color_grade }
      : { contrast: 1.04, saturation: 1.06, brightness: 0.01 };
  effects.push({ type: 'color_grade', ...grade });

  if (duration >= 2) {
    effects.push({
      type: 'transition',
      kind: 'fade_out',
      start: Number(Math.max(0, duration - 0.25).toFixed(2)),
      duration: 0.25,
      color: 'black',
    });
  }

  const zoom = tpl.zoom && typeof tpl.zoom === 'object' ? tpl.zoom : {};
  const zoomScale = Number(zoom.scale ?? tpl.punch_zoom_scale ?? 1.1);
  const zoomDur = Number(zoom.dur ?? tpl.punch_zoom_duration ?? 1.4);
  const minGap = Math.max(0.5, Number(zoom.min_gap ?? 4));
  const zoomKind = zoom.kind === 'push' ? 'push' : 'punch';
  const perMinute = Math.max(1, Number(zoom.per_minute ?? 8));
  const maxWindows = Math.max(1, Math.ceil((duration / 60) * perMinute));

  const rawCandidates: number[] = [];
  if (Array.isArray(probe?.cuts)) {
    for (const c of probe.cuts) {
      const t = Number(c);
      if (Number.isFinite(t) && t >= 0.3 && t < duration - 0.4) rawCandidates.push(t);
    }
  }
  if (Array.isArray(probe?.speech_segments)) {
    for (const seg of probe.speech_segments) {
      const t = Number(seg?.start);
      if (Number.isFinite(t) && t >= 0.3 && t < duration - 0.4) rawCandidates.push(t);
    }
  }
  if (rawCandidates.length === 0 && duration >= 1.5) {
    const step = Math.max(minGap, 3);
    for (let t = 0.4; t < duration - 0.5; t += step) {
      rawCandidates.push(Number(t.toFixed(2)));
    }
  }

  rawCandidates.sort((a, b) => a - b);
  const windows: Array<{ start: number; end: number; scale: number; kind: string; y_focus: number }> = [];
  let lastEnd = -minGap;
  for (const cand of rawCandidates) {
    if (windows.length >= maxWindows) break;
    if (cand - lastEnd < minGap) continue;
    const end = Math.min(duration, Number((cand + zoomDur).toFixed(2)));
    if (end - cand < 0.25) continue;
    windows.push({
      start: Number(cand.toFixed(2)),
      end,
      scale: zoomScale,
      kind: zoomKind,
      y_focus: 0.45,
    });
    lastEnd = cand;
  }

  if (zoomScale > 1.0 && zoomDur > 0 && windows.length > 0) {
    effects.push({ type: 'punch_zoom', windows });
    if (zoomScale >= 1.15 || tpl.caption_look === 'pop_karaoke' || tpl.caption_look === 'news_bar') {
      for (const w of windows.slice(0, 4)) {
        effects.push({ type: 'transition', kind: 'flash', start: w.start, duration: 0.12, color: 'white' });
      }
    }
  }

  const sfxCfg = tpl.sfx && typeof tpl.sfx === 'object' ? tpl.sfx : {};
  const zoomSound = normalizeSfx(sfxCfg.on_zoom ?? tpl.step_sfx);
  const maxSfx = Math.max(0, Number(sfxCfg.max ?? 6));
  const sfxEvents: Array<{ time: number; sound: string; volume: number }> = [];
  if (zoomSound && maxSfx > 0) {
    for (const w of windows.slice(0, maxSfx)) {
      sfxEvents.push({ time: w.start, sound: zoomSound, volume: 0.2 });
    }
  }
  const ctaSfx = normalizeSfx(tpl.cta_sfx);
  if (ctaSfx && duration > 2) {
    sfxEvents.push({ time: Number((duration - 1.2).toFixed(2)), sound: ctaSfx, volume: 0.22 });
  }
  if (sfxEvents.length > 0) {
    effects.push({ type: 'sfx', events: sfxEvents });
  }

  const title = opts?.titleText?.trim();
  if (title) {
    const hookStyle = tpl.hook_card_style && typeof tpl.hook_card_style === 'object' ? tpl.hook_card_style : {};
    effects.push({
      type: 'text_box',
      variant: 'hook',
      bg_color: '#B91C1C',
      bg_alpha: 235,
      text_color: '#FFFFFF',
      y: 160,
      ...hookStyle,
      start: 0.2,
      end: Number(Math.min(3.0, duration).toFixed(2)),
      lines: [title],
    });
  }

  const look = String(tpl.caption_look || 'clean_lower');
  const maxWordsPerCard = look === 'pop_karaoke' ? 2 : 4;
  const rawSegments = (opts?.transcript?.segments || []).filter(
    (s) => s && typeof s.text === 'string' && s.text.trim(),
  );
  let subItems: Array<{ start: number; end: number; text: string }> = [];

  if (rawSegments.length > 0) {
    for (const seg of rawSegments) {
      const words = seg.text.trim().split(/\s+/).filter(Boolean);
      const start = Number(seg.start) || 0;
      const end = Math.max(start + 0.2, Number(seg.end) || start + 0.5);
      if (words.length <= maxWordsPerCard) {
        subItems.push({ start: Number(start.toFixed(2)), end: Number(end.toFixed(2)), text: words.join(' ') });
        continue;
      }
      const chunks: string[][] = [];
      for (let i = 0; i < words.length; i += maxWordsPerCard) {
        chunks.push(words.slice(i, i + maxWordsPerCard));
      }
      const weights = chunks.map((ch) => Math.max(1, ch.reduce((acc, w) => acc + w.length, 0)));
      const totalW = weights.reduce((a, b) => a + b, 0);
      let cur = start;
      const span = end - start;
      for (let i = 0; i < chunks.length; i++) {
        const nxt = i === chunks.length - 1 ? end : cur + span * (weights[i] / totalW);
        subItems.push({
          start: Number(cur.toFixed(2)),
          end: Number(nxt.toFixed(2)),
          text: chunks[i].join(' '),
        });
        cur = nxt;
      }
    }
  } else if (opts?.transcript?.text?.trim()) {
    const words = opts.transcript.text.trim().split(/\s+/).filter(Boolean);
    const chunks: string[] = [];
    for (let i = 0; i < words.length; i += maxWordsPerCard) {
      chunks.push(words.slice(i, i + maxWordsPerCard).join(' '));
    }
    const span = Math.max(0.8, duration - 0.4);
    const step = span / Math.max(1, chunks.length);
    subItems = chunks.map((chunk, idx) => ({
      start: Number((idx === 0 ? 0 : 0.2 + idx * step).toFixed(2)),
      end: Number((0.2 + (idx + 1) * step).toFixed(2)),
      text: chunk,
    }));
  }
  if (subItems.length > 0 && subItems[0].start > 0 && subItems[0].start <= 0.5) {
    subItems[0] = { ...subItems[0], start: 0 };
  }
  if (subItems.length > 0) {
    effects.push({
      type: 'subtitles',
      look,
      ...(tpl.subtitle_style && typeof tpl.subtitle_style === 'object' ? { style: { ...tpl.subtitle_style } } : {}),
      items: subItems,
    });
  }

  return { width, height, fps, loudnorm, effects };
}

/**
 * Swap visual/pacing style on an existing EditPlan without re-running ASR or LLM.
 * Preserves existing `subtitles.items` and `text_box` text content.
 */
export function applyTemplateToEditPlan(plan: EditPlan, template: Record<string, any> | null | undefined): EditPlan {
  const tpl = template || {};
  const effects = Array.isArray(plan?.effects) ? plan.effects : [];
  const zoomCfg = tpl.zoom && typeof tpl.zoom === 'object' ? tpl.zoom : {};
  const zoomScale = Number(zoomCfg.scale ?? tpl.punch_zoom_scale ?? 0);
  const zoomKind = zoomCfg.kind === 'push' ? 'push' : 'punch';
  const zoomSound = normalizeSfx(tpl.sfx?.on_zoom ?? tpl.step_sfx);

  let hasGrade = false;
  const nextEffects: EditEffect[] = effects.map((eff) => {
    if (eff.type === 'color_grade' && tpl.color_grade && typeof tpl.color_grade === 'object') {
      hasGrade = true;
      return { type: 'color_grade', ...tpl.color_grade };
    }
    if (eff.type === 'subtitles') {
      const subStyle = tpl.subtitle_style && typeof tpl.subtitle_style === 'object' ? tpl.subtitle_style : {};
      return {
        ...eff,
        ...(tpl.caption_look ? { look: tpl.caption_look } : {}),
        style: { ...(eff.style || {}), ...subStyle },
      };
    }
    if (eff.type === 'punch_zoom' && Array.isArray(eff.windows) && zoomScale > 1.0) {
      return {
        ...eff,
        windows: eff.windows.map((w: any) => ({ ...w, scale: zoomScale, kind: zoomKind })),
      };
    }
    if (eff.type === 'sfx' && zoomSound && Array.isArray(eff.events)) {
      return {
        ...eff,
        events: eff.events.map((ev: any) => ({ ...ev, sound: zoomSound })),
      };
    }
    return { ...eff };
  });

  if (!hasGrade && tpl.color_grade && typeof tpl.color_grade === 'object') {
    nextEffects.unshift({ type: 'color_grade', ...tpl.color_grade });
  }

  return {
    ...plan,
    width: Number(tpl.width) > 0 ? Number(tpl.width) : plan.width,
    height: Number(tpl.height) > 0 ? Number(tpl.height) : plan.height,
    fps: Number(tpl.fps) > 0 ? Number(tpl.fps) : plan.fps,
    effects: nextEffects,
  };
}
