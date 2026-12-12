# Long-Form Video Clipping & Aura-Maxxing Workflow

End-to-end workflow for turning long-form interviews/podcasts into high-retention 20–30s vertical (`1080×1920`) social clips with close-up framing, kinetic captions, beat-matched phonk/cinematic BGM, and optional branded CTA end-cards.

## Pipeline Overview

```text
Search & Filter (yt-dlp) -> Mine SRTs -> Close-Up Base Cut -> Music (spotDL / ElevenLabs)
    -> Stack Effects (effect_editor.py) -> Optional CTA End-Card -> Frame/Codec Audit -> Publish (Postiz)
```

## 1. Fetch & Verify Long-Form Sources

1. **Filter primary sources before downloading:** Search with `yt-dlp --flat-playlist --print "%(duration)s | %(uploader)s | %(title)s | %(webpage_url)s"` and inspect `--print "%(description).400s"` to exclude third-party AI-recap or commentary channels.
2. **Download QuickTime-compatible H.264 + AAC MP4:** Prefer `avc1` + `mp4a` so files open natively in macOS QuickTime Player (YouTube's `av01`/AV1 and `vp09`/VP9 streams fail or require M3+ hardware in QuickTime):
   ```bash
   uv run yt-dlp \
     -f "bv*[vcodec^=avc1][height<=1080]+ba[acodec^=mp4a]/bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b" \
     --merge-output-format mp4 \
     -o "<OUT_DIR>/%(title)s [%(id)s].%(ext)s" "<URL>"
   ```
3. **Fetch subtitles safely:** Download `.vi`/`.en` subtitles with `--ignore-errors` (or in a separate `--skip-download` pass) so HTTP 429 rate-limits on auto-subs never abort video downloads. Convert `.vtt` → `.srt` via `ffmpeg -y -i in.vtt out.srt`.

## 2. Transcript Mining & Narrative Arc

- Deduplicate rolling YouTube `.srt` lines into timestamped blocks and select a tight **2–3 beat arc (20–30s)**:
  - **Beat 1 (Hook, 0–10s):** Provocative question, contrarian claim, or high-stakes stat.
  - **Beat 2 (Insight / Contrast, 10–21s):** Core principle, founder/industry proof, or turning point.
  - **Beat 3 / Exit:** Either a punchy mic-drop stat or a gradual fade-out (`fade_out` + music tail) into a CTA end-card.

## 3. Close-Up Portrait Framing (`base_cut.mp4`)

- Crop a tight close-up face/upper-chest window per source shot (`4:5` hero `1080×1270` overlaid at `y=340` on a darkened, blurred `1080×1920` canvas, `30fps`, `yuv420p`, `loudnorm=I=-14`).
- For two-person wide shots, shift the horizontal crop offset (`iw*0.26` etc.) onto the target speaker and verify at peak zoom (`1.22x`) that the face stays centered.

## 4. Music & SFX Sourcing

- **Spotify / Search (`spotdl`):**
  ```bash
  bash .agents/skills/video-editing/scripts/download_music.sh "<OUT_DIR>/music" "<SPOTIFY_URL_OR_QUERY>"
  ```
- **Custom BGM / Impact SFX (ElevenLabs):** Use `client.music.compose` (avoiding copyrighted artist names in prompts) and `client.text_to_sound_effects.convert` for sub-bass trailer drops.
- **Find the hardest beat drop:** Scan 10s windows with `ffmpeg -af volumedetect` to trim directly to the loudest drop (`-8 dB`), optionally apply `bass=g=3:f=95`, and mix at `volume: 0.28–0.32` under voice.

## 5. Stackable Effects (`effect_editor.py`)

Author a JSON config using `"input_video"` and `"output_video"` and run:
```bash
.venv/bin/python .agents/skills/video-editing/scripts/video_engine/effect_editor.py <effects_config.json>
```

Recommended effect stack:
- `punch_zoom`: Phrase-synced `1.00x` → `1.22x` windows (keep `transitions` as standalone `{"type": "transition", ...}` items in `effects` rather than nested inside `punch_zoom` so `[v_base]` connects cleanly).
- `transition`: `flash` (`0.10s` white flash on interview cuts) and `fade_out` (`1.5s` black fade on exit).
- `color_grade`: Moody high-contrast grade (`contrast: 1.20, saturation: 0.82, brightness: -0.03`).
- `subtitles`: 1–3 word `pop_in: true` captions positioned in lower-center (`alignment: 2, margin_v: 650`) clear of the speaker's mouth and bottom player controls, plus a top credential header (`alignment: 8, margin_v: 170`).
- `bgm` + `sfx`: Ducked BGM with `fade_out: 2.2` and timed `sfx_impact.mp3` / `whoosh` cues (`-16 LUFS` broadcast loudness).

## 6. Optional Branded CTA End-Card & Publishing

- **End-card:** Render a `1080×1920` `3.2s` dual-card outro (`channel_avatar.jpg` + speaker keyframe + **"Follow ngay"** pill) fading in from black while the BGM tail fades out.
- **Verify:** Run `ffprobe` to confirm `h264`, `aac`, `1080×1920`, `bt709`, and inspect extracted frames (`ffmpeg -ss ... -vframes 1`) for text placement and face centering.
- **Publish (Postiz):** Upload public/Drive URLs with `uploadFromUrlTool` (or local MP4s via `POST /public/v1/upload`) and publish with `integrationSchedulePostTool`.
