# Changelog

All notable changes to AIBrand are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.3] - 2026-12-01

### Added

- Per-topic daily analysis scheduling and Facebook DM result notifications (`daily_notifications` table, `/api/notifications`, worker scheduler tick, and `DailyNotificationsPanel` modal).
- `APP_PUBLIC_URL` configuration defaulting to `https://aibrand.zen-labs.link` for DM result links.
- Automatic `/api/facebook/status` polling (`pending_link`) while the Messenger link dialog is open, with success pop-up and auto-reopen.

### Fixed

- Opening a `/?tab=analyzer&job_id=...` link while signed into a different account now signs out, preserves `job_id` in the URL, and opens the login modal.
- Suppresses auto-tour when `job_id` is present in the URL query so the target analysis renders immediately after login.

### Removed

- Redundant "Run all" and per-topic summary delete buttons from `topics-panel`.

## [0.1.2] - 2026-12-01

### Added

- Client-side `flash_edit` live `<canvas>` AutoCut preview with horizontally swipable talking-head presets, centered transcribing spinner, mute/unmute toggle, and MP4 download button (ADR-0006).
- Cloud OpenAI-compatible ASR transcriber (`CloudTranscriber`) and waveform speech-burst caption alignment in `POST /api/videos/transcribe`.
- `localStorage` + IndexedDB persistence for uploaded source video and `flash_edit` transcript across page reloads.

### Fixed

- Prevented `Home.tsx` `onAuthStateChanged` initial session restore from clearing the saved video edit draft and IndexedDB file.

## [0.1.1] - 2026-11-30

### Added

- One-tap transcript copy with iOS Safari synchronous fallback, `Sao chép`/`Copy` button, and green toast/highlight feedback.
- Makefile for redeploying backend, dm-service, and frontend.

### Removed

- Redundant `"Lịch sử cập nhật"` heading inside `#app-version-info`.

## [0.1.0] - 2026-11-30

### Added

- In-app version and release notes tracking in Profile (`v0.1.0` + `CHANGELOG.md`).
- Video edit templates with save/load/delete and portrait preview.
- Video job history tab and client-side WebCodecs rendering split.

### Fixed

- Brand Assistant chat history auto-scrolls to the latest chat bubble when returning from another tab or focusing/entering a message.
- Tour step 7 tooltip height/gap calculation and viewport clamping so it never overflows.
- Brand keywords replacement on draft save and mobile button spacing in reel cards.
