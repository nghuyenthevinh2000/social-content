# Information & Review Reel Workflow (60/40 Visual-First)

| Aspect | Rule |
|---|---|
| **When to use** | Short-form vertical (`1080x1920`) information, founder-playbook, or app-review reels combining footage/collages/charts with spoken commentary |
| **Mandatory artifacts** | Every project under `video/<slug>/` requires `template.json` (following `scripts/video_engine/templates/*.template.json`) and `wireframe_preview.json` |
| **Storyboard gate** | Verify all screens in `references/wireframe_preview.html` (`node preview.js`) **before** rendering; embed `spoken_script` & `reasoning` per beat |

| Canvas Zone (`1080x1920`) | Height | Rules |
|---|---:|---|
| **Top 60% Visual Stage** | `1152px` | Lead with **human footage/photos, brand symbols, and `opus-motion-library`-style animated SVG diagrams** (`network-graph`, `flow-diagram`, `comparison-dumbbell`, `orbiting-icons-sphere`); avoid code/text-heavy webpage screenshots or missing benchmark pages; vary collage styles (polaroid, 2-row grid, fanned cards) |
| **Top Padding (40% of pad)** | `120px` | Clean breathing gap separating 60% visuals from the 40% comparison bar |
| **Bottom Row 1 (Numbers)** | `220px` | Constant `600-480` (After vs. Before) or `1080-0` (full-width when no comparison exists); every number **must compare the exact same metric** |
| **Bottom Row 2 (Commentary)** | `248px` | Short 2-line spoken caption (`~52px`) with highlighted punchline; keep speech tight and quick-to-value |
| **Bottom Safe Margin (60% of pad)** | `180px` | Reserved clean space (`>= 150px`) for native TikTok/Reels/Shorts UI |

| Production Rule | Implementation |
|---|---|
| **Embedded `<video>` clips** | Extend intro clips (e.g. `setpts`) to exceed the full beat duration, clamp `currentTime <= duration - 0.05`, and fade out (`0.35s`) to prevent blank EOF frames |
| **Audio pacing** | Generate smooth, airy instrumental groove via ElevenLabs Sound Generation (`~118 BPM`, `volume=0.12`) + sparse major-transition SFX (`0.22`); delete old BGM/temp mixes before rendering |
| **Post-render check** | Probe `final.mp4` (`1080x1920`, `30fps`, `bt709`) and inspect transition frames (especially clip end/beat handoffs) before delivery |

```text
Author wireframe_preview.json (60/40 + script) -> Verify Storyboard -> Render HyperFrames + ElevenLabs -> Inspect Transitions
```
