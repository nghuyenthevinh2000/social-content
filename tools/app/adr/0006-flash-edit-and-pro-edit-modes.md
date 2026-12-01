# ADR-0006: Dual Video Edit Modes (flash_edit vs pro_edit)

```text
VideoTab (default flash_edit | upgrade icon -> pro_edit)
  |-- flash_edit [client-only, 0 server]:
  |     └─ WebCodecs ok -> flashEditCompiler.ts -> Canvas2D/WebCodecs
  |        (WebCodecs unsupported -> auto-fallback to pro_edit)
  |-- pro_edit [server AI]:
        └─ POST /api/videos/edit-plan | edit -> ASR + ACPClient
             -> edit_config.json -> WebCodecs (local style swap) | FFmpeg
```

| Field | Decision |
|---|---|
| Status | Accepted (2026-11-30) |
| Core Principle | `flash_edit` is **strictly client-side only** (zero server calls, zero AI): it compiles `probe` + `template` in the browser (<5 ms) and renders via Canvas2D/WebCodecs. `pro_edit` owns all server-backed AI and advanced capabilities—AI speech transcription and accurate running captions, semantic copy/hook generation, freeform prompts, reference-URL replication, and server FFmpeg fallback when WebCodecs is unavailable. Both share one `EditPlan` (`edit_config.json`) contract, LumReels-inspired style presets, and instant client-side style/look swapping. |
| Scope | `tools/app/browser-app/src/` (`flashEditCompiler.ts` [new], `videoClientRender.ts`, `components/VideoTab.tsx`, `videoEditDraft.ts`, `locales/en.ts`, `locales/vi.ts`), `tools/app/backend/video_engine/` (`templates.py`, `edit.py`), and `.agents/skills/video-editing/scripts/video_engine/templates/*.template.json`. |

## 1. Context & Motivation

| Driver | Observation | Implication |
|---|---|---|
| Zero server cost for routine edits | ADR-0004 already runs probing, VAD, cut detection, and WebCodecs rendering in the browser; ADR-0005 already syncs `video_templates` via `GET /api/videos/templates`. | Routine template edits need zero server compute or HTTP job round-trips—`flash_edit` can run 100% locally in the browser. |
| Running captions & advanced edits need AI | Accurate running captions require server AI transcription (`_transcribe_client_audio()` / `Qwen3-ASR` or `faster_whisper`) plus LLM cleanup (punctuation, Vietnamese diacritics, phrase chunking, safe-zone timing), alongside `ACPClient` for hooks, prompts, and `reference_video_url` replication. | Only `pro_edit` calls the backend; `flash_edit` stays instantaneous, offline-capable, and free of AI latency/cost. |
| Preset library & instant tweaks | LumReels shows that talking-head styles work cleanly as tiny declarative JSON presets plus pure `draw(ctx, t - start)` looks and zero-LLM post-edit patching. | Expanding `video_templates` and compiling `flash_edit` on the client unlocks instant style switching and post-`pro_edit` look tweaks with zero re-analysis. |

## 2. Capability Split: flash_edit (Client-Only) vs pro_edit (Server AI)

| Capability | `flash_edit` (Client-Only, Zero Server) | `pro_edit` (Server AI + Advanced) |
|---|---|---|
| Server execution | **Never.** 0 backend calls, 0 worker slots, 0 WAV/keyframe upload (only fetches template catalog via `GET /api/videos/templates`). | **Always** uses backend (`POST /api/videos/edit-plan` or `POST /api/videos/edit` for server FFmpeg fallback). |
| AI transcription & running captions | **Not supported.** Never runs ASR or emits unverified `subtitles`. | **Supported.** Runs `_transcribe_client_audio()` / `faster_whisper` + LLM cleanup and phrase chunking for accurate, punctuated running `subtitles` with proper diacritics and safe-zone layout. |
| Visual & pacing polish | `color_grade`, `punch_zoom` / `push_zoom` on `cuts`/`speech_segments`, `transition` (`fade_in`/`fade_out`/`flash`), `sfx` (`pop`/`ding`/`whoosh`), optional `bgm` ducking. | All of `flash_edit`, tuned semantically to speech content and keyframe framing; can emit compact word-index proposals compiled via the same deterministic rules. |
| Text overlays (hooks, step cards, CTAs) | Static user-typed title/CTA `text_box` only (no generated copy). | AI-authored hook cards, step anchors, highlight lines, info/table cards aligned to spoken topics and keyframe safe zones. |
| Prompts, reference URLs & browser fallback | No freeform prompts or `reference_video_url`; requires `canRenderVideoOnClient()` (unsupported browsers auto-route to `pro_edit`). | Full natural-language `prompt`, `reference_video_url` replication via `rea-video decompose`, and server FFmpeg fallback for non-WebCodecs WebViews. |
| Latency & cost | <5 ms planning in browser ($0 server/AI cost, zero network wait). | Tens of seconds (ASR + `ACPClient` LLM session + optional `rea-video`); incurs AI compute/token cost. |
| Output contract | Shared `EditPlan` (`width`, `height`, `fps`, `loudnorm`, `effects[]`). | Identical `edit_config.json` / `EditPlan` schema; `renderVideoEditPlan()` remains mode-agnostic, and users can swap looks/music/SFX locally afterward. |

## 3. Architecture & Components

| Layer | Component | Responsibility |
|---|---|---|
| Client `flash_edit` compiler | `tools/app/browser-app/src/flashEditCompiler.ts` | Pure TypeScript `compileFlashEditPlan(probe, template, opts) -> EditPlan` running in <5 ms entirely in the browser: emits `color_grade`, `punch_zoom`/`push_zoom` (with `min_gap` and `per_minute` guards), `transition`, `sfx` (`on_zoom`/beats), `bgm` ducking, and optional static `text_box`. |
| Expanded preset library | `templates/*.template.json`, `video_engine/templates.py` | Extend `ALLOWED_TEMPLATE_KEYS` with LumReels-inspired rhythm/look knobs (`zoom.kind`, `zoom.min_gap`, `zoom.per_minute`, `sfx.on_zoom`, `caption_look`, `music_duck_db`, plus optional `guide_md` wrapped as untrusted data for `pro_edit`) and seed talking-head archetypes (`sach-gon`, `phu-de-nay-mau`, `review-san-pham`, `huong-dan-buoc`, `ban-tin-nhanh`, `podcast-trich-doan`, etc.). |
| Canvas2D look registry | `videoClientRender.ts` | Add pure `CAPTION_LOOKS` (`draw(ctx, t - card.start)`) with Vietnamese-safe fonts (`Be Vietnam Pro`, `Anton`, `Montserrat`) for lower-third outline, word-pop karaoke, boxed highlight, and news bar styles. |
| Server `pro_edit` engine | `video_engine/edit.py`, `jobs.py`, `server.py` | Serves `pro_edit` exclusively (`POST /api/videos/edit-plan` and `POST /api/videos/edit`): runs ASR + `ACPClient` (plus optional `rea-video` and FFmpeg fallback), reusing `_LOCAL_TRANSCRIBER` in `_prepare_user_source()`. No `flash_edit` execution path exists on the server. |
| Frontend UI & instant swap | `VideoTab.tsx`, `videoEditDraft.ts`, `locales/` | Defaults `editMode` to client-side `flash_edit` when `canRenderVideoOnClient()` is true (skips WAV extraction/upload and server job creation), provides an upgrade-to-`pro_edit` icon button (auto-upgrading when captions, reference URL, creative prompt, or non-WebCodecs fallback are needed), and allows instant local style/look/zoom/music/SFX swapping on `EditPlan` even after `pro_edit`. |
| Future AutoCut hook | `flashEditCompiler.ts` | Deterministic client-side VAD silence trimming (`segments`/`cuts`) and local beat detection fit into `flash_edit`, while transcript-driven jump-cuts (filler-word removal, semantic highlight clipping) remain in server `pro_edit`. |

## 4. Alternatives, Verification & Rollback

| Aspect | Detail |
|---|---|
| Alternatives rejected | Duplicating a Python `flash_edit.py` compiler on the server (unnecessary maintenance; `flash_edit` is strictly client-side and non-WebCodecs browsers already fall back to `pro_edit` / `POST /api/videos/edit`); running ASR inside `flash_edit` (breaks zero-server guarantee and still lacks LLM punctuation/diacritic/chunking correction for accurate running captions). |
| Verification (implementation phase) | Frontend unit tests for `flashEditCompiler.ts` determinism, `CAPTION_LOOKS` rendering, `flash_edit` default + zero network calls + upgrade-to-`pro_edit` icon, and instant style swap; backend tests in `test_video_edit_engine.py` for extended `ALLOWED_TEMPLATE_KEYS` / `sanitize_template_config()`. |
| Rollback | Default frontend `editMode` back to `pro_edit` and hide the upgrade icon in `VideoTab.tsx`; existing `pro_edit` behavior remains unchanged. |
