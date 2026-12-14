# Long-Form Video Clipping & Aura-Maxxing Workflow

```text
Fetch (yt-dlp H.264) -> Mine SRT + Qwen3-ASR -> Clean Banners & Frame 4:5 -> Music (spotdl/ElevenLabs)
    -> Stack Effects (effect_editor.py) -> Concat 24fps CTA Outro (setsar=1) -> Verify -> Publish (Drive + Postiz)
```

## Pipeline

| Stage | Action | Command / Tool |
|---|---|---|
| 1. Filter & fetch | Exclude third-party recap channels; download QuickTime-safe `avc1` + `mp4a` MP4 | `uv run yt-dlp -f "bv*[vcodec^=avc1][height<=1080]+ba[acodec^=mp4a]/bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[ext=mp4]" --merge-output-format mp4 -o "<OUT_DIR>/%(title)s [%(id)s].%(ext)s" "<URL>"` |
| 2. Subtitles | Fetch `.vi`/`.en` subs separately with `--ignore-errors` so HTTP 429 never aborts video; convert `.vtt` to `.srt` | `ffmpeg -y -i in.vtt out.srt` |
| 3. Mine arc | Deduplicate rolling `.srt` blocks into a 20–30s 2–3 beat arc (Hook -> Contrast -> Mic-drop); prefer polarizing claims over obscure company names | `python3` SRT parser |
| 4. Exact timing | Transcribe extracted clips via `colab.py` (Qwen3-ASR-1.7B) or `cloud.py` (`CloudTranscriber`), paired with `silencedetect` to avoid clipped syllables | `projects/aibrand/tools/loop/viral_analyzer/video_research/transcriber/colab.py` or `cloud.py` + `ffmpeg -af silencedetect=noise=-32dB:d=0.25` |
| 5. Banner cleanup | Inspect frames for burned-in chapter banners; on tripod shots, mask banner hue in HSV, restore static wall/sofa from a clean frame, and `cv2.inpaint` clothing overlap | `.venv/bin/python` (`cv2`) |
| 6. Portrait base | Crop `4:5` (`918×1080` -> `1080×1270` at `y=340`) over blurred/darkened `1080×1920` canvas; `loudnorm=I=-14` | `ffmpeg` (`crop`, `gblur=sigma=35`, `overlay=0:340`) |
| 7. BGM & SFX | Download phonk/cinematic BGM; scan 10s windows with `volumedetect` to trim to the loudest drop (`bass=g=3:f=95`, mix `0.28–0.32`) | `bash .agents/skills/video-editing/scripts/download_music.sh "<OUT_DIR>/music" "<QUERY_OR_URL>"` |
| 8. Stack effects | Run `effect_editor.py` (`punch_zoom`, standalone `transition` flash/fade_out, `color_grade`, `subtitles`, `bgm`, `sfx`) | `.venv/bin/python .agents/skills/video-editing/scripts/video_engine/effect_editor.py <CONFIG.json>` |
| 9. CTA outro | Render `3.2s` `1080×1920` dual-card outro at `24 fps` using a banner-free keyframe; normalize `setsar=1` before `concat` (non-1:1 SAR from `918->1080` breaks concat) | `ffmpeg` (`setsar=1`, `concat=n=2:v=1:a=1`) |
| 10. Audit | Confirm `h264`, `aac`, `1080×1920`, `bt709`, `24 fps` and inspect extracted frames across all safe zones | `ffprobe` + `ffmpeg -ss <T> -vframes 1` |
| 11. Publish | Share Drive MP4 publicly (`anyone` / `reader`), ingest via `uploadFromUrlTool` (`https://drive.google.com/uc?export=download&id=<ID>`), and post with `integrationSchedulePostTool` | `gdrive mutate share` + Postiz MCP |

## Effect & Caption Defaults

| Parameter | Recommended Setting | Purpose |
|---|---|---|
| `punch_zoom` | `1.00x` -> `1.22x`, `y_focus: 0.45` | Phrase-synced visual energy without clipping head |
| `transition` | Standalone `flash` (`0.08–0.10s` white) on cuts; `fade_out` (`1.3–1.5s` black) on exit | Clean beat transitions; never nest inside `punch_zoom` |
| `color_grade` | `contrast: 1.20`, `saturation: 0.82`, `brightness: -0.03` | Moody high-contrast aura-maxxing grade |
| Header `subtitles` | `alignment: 8`, `margin_v: 170` (`#FFD700` `fs=50`) + `margin_v: 235` (`#FFFFFF` `fs=34`) | Credential bar in top safe zone |
| Kinetic `subtitles` | `alignment: 2`, `margin_v: 650`, `pop_in: true`, `1–3` words per beat | Sits clear of mouth and bottom player UI |
| `bgm` + `sfx` | `volume: 0.28`, `fade_out: 1.5–2.2`, `sfx_whoosh.wav` at cut timestamps | Beat-synced impact (`-16 LUFS` final mix) |
