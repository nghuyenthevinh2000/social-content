---
name: video-editing
description: "Edit videos using the repository's tools/video_edit CLI first for deterministic product-surface texture replacement, proxy frames, corner detection, and static watermark processing. Use yt-dlp for downloading online source media from supported platforms. Use ffmpeg fallback for unsupported composition, face overlays, audio mixing, frame extraction, and encoding tasks."
---

# Video editing

## Tool selection

| Requirement | Instruction |
|---|---|
| Primary tool | Use `tools/video_edit` for supported operations; do not recreate its detection, compositing, or watermark algorithms in ad-hoc scripts. |
| Invocation | Run `uv run python -m tools.video_edit` from the repository root. Use repository-relative paths rather than machine-specific absolute paths. |
| Source of truth | Read `tools/video_edit/README.md` and the relevant subcommand's `--help` before choosing parameters. Paths in this table are relative to the repository root. |
| Environment | Use the repository's uv-managed environment. OpenCV and NumPy are required; ffmpeg and ffprobe are needed for video processing. Do not install into system Python. |
| Capability boundary | This CLI is not a general nonlinear editor. It does not implement talking-head overlays, audio denoising, music mixing, or arbitrary cuts. |
| Video download | Use `uv run yt-dlp` to download source videos from URLs (Facebook, TikTok, YouTube, Instagram, X). Probe with `-F` and transcode to standard H.264 MP4 if needed. |
| Music download (`spotdl`) | Use `spotdl` (`https://github.com/spotDL/spotify-downloader.git`) via `bash .agents/skills/video-editing/scripts/download_music.sh <OUT_DIR> <QUERY_OR_SPOTIFY_URL>...` to download BGM tracks or Spotify playlists (auto-installs `spotdl` via `uv tool` and downloads Deno if missing). |
| Long-form video clipping | For turning long-form interviews/podcasts into 20–30s vertical aura-maxxing clips (yt-dlp H.264 fetch, SRT mining, close-up framing, `spotdl`/ElevenLabs audio, `effect_editor.py`, CTA outro, Postiz publish), follow `workflows/long-form-clipping.md`. |
| Video translation & subtitle overlay | For translating foreign on-screen subtitles into Vietnamese with ASS vector masking, follow `workflows/vietnamese-video-translation.md` using `scripts/sub_scanner.py` and `scripts/ass_builder.py`. |
| Reel talking head & voice cloning | For downloading social reels, extracting clean banner-free talking head assets (face, front, clothes, side), isolating master voice tracks, and provisioning ElevenLabs instant voice cloning, follow `workflows/reel-talking-head-voice-extraction.md`. |
| Avatar UGC video synthesis | Use `.agents/skills/video-editing/scripts/video_engine/engine.py` (with `.venv/bin/python`) as the single declarative CLI (`--analyze-reel "<URL>"` to transcribe/deconstruct reference reels, and `engine.py [--quality {360p,720p}] <config.json>` to render) alongside `scripts/video_engine/synthesize_eleven_v3.py` (`elevenlabs` Python SDK), `scripts/video_engine/track_lip_movement.py`, `scripts/video_engine/match_lighting.py`, and `scripts/video_engine/normalize_video.py`. Read `scripts/video_engine/README.md` for the JSON config schema and follow `workflows/avatar-ugc-synthesis.md`. **Mandatory execution gate**: Always run `engine.py` end-to-end in the first turn to produce the final `.mp4`; never stop at authoring a JSON config or plan. |
| Long-form multi-clip UGC editing & seam masking | For masking jump lag, stitch seams, and pose resets across multi-clip generative UGC avatar sequences, follow `references/long-form-video.md` and run `.agents/skills/video-editing/scripts/video_engine/effect_editor.py <effects_config.json>` per `workflows/ugc-effect-editing-workflow.md`. |
| Reference edit replication (JSON-first) | When applying a reference video's edit style (TikTok/Reels URL) to a target video, follow `workflows/reference-edit-replication.md`: always author an `edit_config.json` for `effect_editor.py`; if existing `effects/` primitives are insufficient, extend `scripts/video_engine/effects/` first, pass `--check`, then render via JSON. |
| App feature showcase reel | For turning app screenshots (e.g. `features-update/<feature>/images/`) into a vertical hook → steps → CTA promo reel, follow `workflows/app-feature-showcase-reel.md`. |
| Information & review reels | For visual-first 60/40 information, founder-playbook, and app-review reels (footage/collages/charts + same-metric comparisons), follow `workflows/information-reel.md`. |
| Code-generated animation reels | For 2D/3D code-generated vertical animation reels (from `claude-animation-skills`, using shared `kit/`), follow `workflows/<name>/SKILL.md` (`breakdown`, `dan-koe`, `graph`, `kurzgesagt`, `low-poly`, `map-route`, `minecraft`, `minimalistic-graphics`, `stick-figure`, `zach-3d-films`, `zach-d-films`). One-time setup: `bash .agents/skills/video-editing/kit/setup.sh` (add `--voice` for Kokoro TTS + Parakeet timing). |
| Reference video reverse-engineering | For shot-by-shot reverse-engineering of reference videos (visual medium, pacing, captions, audio stems, remake blueprint) using the `.agents/skills/video-editing/scripts/rea-video` submodule, follow `workflows/rea-video-reverse-engineering.md`. |
| Thumbnail creation | For creating high-contrast `9:16` or `16:9` video thumbnails from keyframes, Playwright HTML/Canvas compositions, or generated artwork, follow `workflows/thumbnail-creation.md`. |
| Fallback | For unsupported operations, read `references/ffmpeg-compositing.md` relative to this skill. Keep its face helper at the skill-root path `scripts/detect_face_crop.py`. Use a repository-local or approved temporary workspace instead of the reference's legacy `/tmp` examples. |

## Commands

| Task | Command from repository root |
|---|---|
| Check environment | `uv run python -m tools.video_edit doctor` |
| Inspect available commands | `uv run python -m tools.video_edit --help` |
| Download video from URL | `uv run yt-dlp -o "<OUT_PATH>" -f "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best" "<URL>"` |
| Download music (Spotify / query) | `bash .agents/skills/video-editing/scripts/download_music.sh "<OUT_DIR>" "<SPOTIFY_URL_OR_QUERY>"` (one-time setup: `uv tool install spotdl && spotdl --download-deno`) |
| Inspect video formats & info | `uv run yt-dlp -F "<URL>"` or `uv run yt-dlp --dump-json "<URL>"` |
| Inspect parameters | `uv run python -m tools.video_edit video --help` or `uv run python -m tools.video_edit watermark --help` |
| Generate a test proxy | `uv run python -m tools.video_edit proxy --mode card --width 1080 --height 1350 --out local/video-edit/proxy.png --quad-out local/video-edit/proxy_quad.json` |
| Smooth an existing photo | `uv run python -m tools.video_edit proxy --mode smooth --src PHOTO --out local/video-edit/proxy.png` |
| Inspect a surface | `uv run python -m tools.video_edit corners --image PROXY --out local/video-edit/quad.json --overlay local/video-edit/corners.png` |
| Replace texture in a still | `uv run python -m tools.video_edit run --proxy PROXY --texture TEXTURE --out-dir local/video-edit/still --proxy-kind provided --debug` |
| Preview video texture replacement | `uv run python -m tools.video_edit video --video INPUT --texture TEXTURE --out-dir local/video-edit/texture-preview --limit 24` |
| Install watermark backend | `uv run python -m tools.video_edit watermark-install` — downloads the pinned official Veo backend and verifies its SHA256. |
| Watermark processing | `uv run python -m tools.video_edit watermark --video INPUT --out-dir local/video-edit/watermark-clean` — official calibrated backend only; use a new directory. |
| Scan subtitle segments | `uv run python .agents/skills/video-editing/scripts/sub_scanner.py --video INPUT --out-dir OUT_DIR --roi YMIN:YMAX,XMIN:XMAX` |
| Build ASS subtitle overlay | `uv run python .agents/skills/video-editing/scripts/ass_builder.py --segments SEGMENTS.json --translations TRANSLATIONS.json --out OUT.ass` |
| Burn ASS subtitles & delogo | `ffmpeg -y -i INPUT -vf "delogo=x:y:w:h:enable='between(t,t1,t2)',subtitles='OVERLAY.ass'" -c:v libx264 -crf 18 -preset fast -pix_fmt yuv420p -c:a copy -movflags +faststart OUTPUT.mp4` |
| Analyze & transcribe reference reel | `.venv/bin/python .agents/skills/video-editing/scripts/video_engine/engine.py --analyze-reel "<URL_OR_MP4>"` |
| Synthesize ElevenLabs v3 voice + timestamps | `.venv/bin/python .agents/skills/video-editing/scripts/video_engine/synthesize_eleven_v3.py --voice-id <ID> --text "<TEXT>" --work-dir <DIR>` (or `--config <CONFIG.json>`) |
| Render multi-scene UGC avatar video | `.venv/bin/python .agents/skills/video-editing/scripts/video_engine/engine.py [--quality 360p\|720p] <CONFIG.json>` (`--check` for fast self-check) |
| Track lip movement & clause bounds | `.venv/bin/python .agents/skills/video-editing/scripts/video_engine/track_lip_movement.py --config <CONFIG.json> [--work-dir <DIR>] [--out-bounds <OUT.json>] [--render]` |
| Harmonize lighting across scenes | `.venv/bin/python .agents/skills/video-editing/scripts/video_engine/match_lighting.py --config <CONFIG.json>` (or `--scenes <S1.mp4> <S2.mp4> ...`, `--check`) |
| Normalize video for social (BT.709) | `.venv/bin/python .agents/skills/video-editing/scripts/video_engine/normalize_video.py <INPUT.mp4> <OUTPUT.mp4>` |
| Apply stackable JSON effects & captions | `.venv/bin/python .agents/skills/video-editing/scripts/video_engine/effect_editor.py <EFFECTS_CONFIG.json>` (`--check` for self-test) |
| Install `rea-video` (one-time) | `uv venv --python 3.12 local/rea-video/.venv && uv pip install --python local/rea-video/.venv/bin/python -e ".agents/skills/video-editing/scripts/rea-video[ocr,asr]"` |
| Reverse-engineer reference video | `local/rea-video/.venv/bin/rea-video decompose local/rea-video-runs/<id>/source.mp4 -o local/rea-video-runs/<id>/out --lang en` |
| Visual review & merge | `local/rea-video/.venv/bin/rea-video review <OUT_DIR>` → fill `review_answers.json` → `local/rea-video/.venv/bin/rea-video apply-review <OUT_DIR> --by <agent> --lang en` |
| Print breakdown summary | `local/rea-video/.venv/bin/rea-video summary <OUT_DIR>/breakdown.json` |

## Workflow

```text
Inspect inputs -> Supported by tools/video_edit?
                   yes -> CLI preview -> Inspect -> Full render -> Verify
                    no -> ffmpeg fallback -----------------------> Verify
```

| Stage | Required action |
|---|---|
| Inspect | Confirm input paths, requested effect, output location, duration, frame rate, rotation, decoded dimensions, and audio presence. Use ffprobe and decoded-frame inspection when needed. |
| Verify captured resources | Visually inspect every captured web screenshot or downloaded image with `read_file` before rendering. File size or exit code 0 does not catch 404 pages, unexpected redirects, or off-topic filtered views. |
| Plan | Select a supported command or fallback. Use a new output directory; never overwrite source media. Split at scene cuts before motion-dependent processing. |
| Verify structure (wireframe) | Before editing or rendering a new video, verify the `1080x1920` band split, beat sequence, and safe zones in `references/wireframe_preview.html` + `wireframe_preview.json` (`node references/preview.js`, see `references/WIREFRAME_README.md`). |
| Preview | Texture video supports `--start` and `--limit` in frames. Watermark processing delegates whole files to the official engine; extract a representative clip with ffmpeg if a short trial is needed. |
| Inspect | Review masks/corner overlays for texture work, and the encoded output plus `backend.log` for watermark work. Reject skin spill, shifted edges, texture jitter, visible patches, or unsupported claims of quality. |
| Render | Remove texture-video preview limits only after inspection. Keep each trial in a separate output directory. |
| Verify | Probe the encoded MP4; check dimensions, duration, frame rate, audio, and representative frames. Partial renders need independent audio/timing checks; do not assume slice synchronization. |
| Report | Provide the output path, settings, checks performed, and remaining defects. Passing tests or reduced residuals do not prove visual quality. |
| Template file (mandatory) | Every video folder under `video/<slug>/` **must** include `template.json` following the `.agents/skills/video-editing/scripts/video_engine/templates/*.template.json` schema (plus expanded `voice`, `audio_mix`, `caption_box`, and `visual_slots` fields when needed) so base templates can be remixed over time. |

## Parameters and limits

| Area | Guidance |
|---|---|
| Texture geometry | Intended for a flat product face. Perspective warping resamples real texture; lighting modulation changes brightness. Do not claim bit-identical pixels or physically exact tracking on bending surfaces. |
| Video detection | Prefer `saturated` when the surface differs clearly from skin/background; `edges` and `bright` are alternatives. Video does not expose manual corners or SAM 2; those options belong to still-image operations. |
| Still geometry | `run` supports `--corners`, `--corners-file`, or optional SAM 2. SAM 2 requires extra dependencies, a checkpoint, and a prompt point. Do not install it unless needed. |
| Temporal stability | Video uses aspect reconstruction, straight-edge fitting where applicable, and a fixed texture canvas. `--motion-window` defaults to 11; 1 disables smoothing. Assume one continuous shot. |
| Occlusion | Mask quality depends on material colour. Tune `--mask-s-min`, `--mask-kernel`, `--mask-dilate`, and `--edge-feather` against previews. `--no-occlusion` can paint over hands. |
| Texture quality | Native-scale tiling is the default. `--texture-scale`, `--grain-angle`, and shading controls adjust appearance. Lower CRF improves encoded quality; `--skip-encode` preserves PNG intermediates. |
| Watermark placement | The official engine auto-detects supported Gemini/Veo profiles; override with `--region x,y,w,h` and optionally `--alpha` for a known calibration. Work from original footage before texture replacement. |
| Watermark backend | Use only the calibrated allenk/VeoWatermarkRemover backend. The custom methods and old `--method`, mask and slice flags are removed. CPU denoise is default; `--no-cpu` allows GPU, `--ml` opts into upstream ML estimation. |
| Watermark repair | Inspect reported skipped frames; success is not a quality guarantee. Use `watermark --image FRAME.png --legacy --region x,y,w,h --alpha VALUE --sigma VALUE --force --out-dir NEW_DIRECTORY` for calibrated PNG repair, then reassemble with original audio. Do not assume the Tet clip's calibration applies to every input. |
| Recovery claim | Never promise restoration of never-visible detail or an invisible watermark. Document actual visual results. |
| Fallback correctness | Confirm decoded portrait dimensions, normalize time bases/frame rates for overlays, map audio explicitly, and handle HDR-to-SDR conversion deliberately. Pixel-format conversion alone is not tone mapping. |
| Avatar UGC prompt hygiene | Never include platform brand names ('TikTok', 'Instagram', 'Reels') in visual style prompts. Doing so triggers latent training associations and causes generative video models to hallucinate fake watermarks and handles (e.g. @documentars). Always specify clean raw footage with explicit negative constraints: 'no watermarks, no logos, no text overlays, no usernames'. Follow `workflows/avatar-ugc-synthesis.md`. |
| Voice synthesis & lip-sync | Use `.agents/skills/video-editing/scripts/video_engine/synthesize_eleven_v3.py` (`ElevenLabs.text_to_speech.convert_with_timestamps`, `model_id="eleven_v3"`, `output_format="mp3_44100_128"`) and `engine.py`'s DP word-to-window alignment (`partition_words_to_windows_dp` over `detect_scene_speech_windows`) so TTS words map strictly into mouth-open intervals with zero audio during closed-mouth pauses. Keep Gemini Omni spoken dialogue identical to `clauses` so lip visemes match syllable-for-syllable. |
| Effect editing YAGNI & UI hygiene | Never inject unrequested decorative overlays (progress bars, footer lines, colored accent strips, border boxes). Platform apps (TikTok, Reels, Shorts) already burn native scrub bars, comments, and action buttons. Any artificial footer graphic clutters the interface. Every decorative feature must be strictly opt-in (`enabled: False` by default). Follow `workflows/ugc-effect-editing-workflow.md`. |
| Edge-to-edge frame verification | Post-render frame inspection must audit all four canvas zones, not just center graphics: top safe zone (`y=0..150`), bottom player zone (`y=1100..1280`), and lateral margins (`x=0..100` and `x=620..720`) to verify zero accidental clipping, zero unrequested strips, and zero dark-on-dark contrast failures. |
| HyperFrames media timing | Every `<video>` in a HyperFrames composition must declare `data-start` and `data-duration` (from beat timings) and must not be sought via `video.currentTime` in JS; otherwise HyperFrames skips frame extraction and lint fails. |
| Playwright screenshot capture | When `npx playwright screenshot` lacks its bundled browser binary, pass `--channel=chrome` to use the installed Google Chrome. |

## Outputs

| Operation | Artifacts to inspect |
|---|---|
| Still `run` | `frame0.png`, `mask.png`, `overlay.png`, `quad.json`, `manifest.json`; `debug/` with `--debug`. Label synthetic proxies as fixtures rather than product photography. |
| `video` | `result.mp4`, `frames/`, `manifest.json`, unless output paths or encoding are overridden. |
| `watermark` | `result.mp4` (or `result.png` for `--image`), `backend.log`, and `manifest.json`. No automatic custom-fill fallback or intermediate frame sequence. Existing sources and results are not overwritten. |
| Verification boundary | Read current documentation and actual artifacts; historical sample renders and test counts are not evidence for the current input. |
