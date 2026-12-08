# Video Wireframe Preview

Verify vertical (`1080x1920`) video structure, layout split (`60/40`, `75/25`, or custom bands), beat sequence, and TikTok/Reels safe zones **before** rendering.

| Step | Action | Rule |
|---|---|---|
| 1. Copy | Copy `preview.js`, `wireframe_preview.html`, and `wireframe_preview.json` into `video/<slug>/` (or edit a local copy) | Keep reusable examples in `references/` intact |
| 2. Author | Define `beats`, `bands`, `spoken_script`, and `reasoning` in `wireframe_preview.json` | Band heights must sum to `1920` (e.g., `1152 + 120 + 220 + 248 + 180` for `60/40`); non-zero cell widths per band must sum to `1080` (`width: 0` cells are skipped for `1080-0` layouts) |
| 3. Preview | Run `node preview.js` from the project directory | Review all screens side-by-side in the storyboard, `% • px` border pills, `150–180px` safe-zone overlay, and spoken lines |
| 4. Render | Proceed to `build_video.py` / `engine.py` only after structure passes | Keep `wireframe_preview.json` alongside `template.json` |

```text
Author wireframe_preview.json -> node preview.js -> Validate 1920px bands & safe zone -> Render final.mp4
```
