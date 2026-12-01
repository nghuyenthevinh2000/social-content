"""Unified Transcriber Package for Viral Reels Analyzer.

Provides three transcription engines:
- "cloud"   : OpenAI-compatible ASR endpoint (`cloud.py`)
- "local"   : Local video download + FFmpeg audio extraction + Qwen3-ASR / Whisper (`local.py`)
- "glasser" : Direct cloud transcript retrieval via Glasser ScrapeCreators (`glasser.py`)
"""

from tools.loop.viral_analyzer.video_research.collect import download_video_stream
from tools.loop.viral_analyzer.video_research.transcriber.cloud import (
    CloudTranscriber,
    load_cloud_asr_config,
)
from tools.loop.viral_analyzer.video_research.transcriber.download_models import (
    DEFAULT_MODEL,
    download_model,
)
from tools.loop.viral_analyzer.video_research.transcriber.glasser import (
    GlasserTranscriber,
    fetch_reel_transcript,
    fetch_top_reels_transcripts,
    transcribe_reels_glasser,
)
from tools.loop.viral_analyzer.video_research.transcriber.local import (
    LocalTranscriber,
    UnifiedTranscriber,
    transcribe_reels_local,
)
from tools.loop.viral_analyzer.video_research.transcriber.transcriber import (
    extract_audio_ffmpeg,
    ffmpeg_bin,
)

__all__ = [
    "CloudTranscriber",
    "DEFAULT_MODEL",
    "GlasserTranscriber",
    "LocalTranscriber",
    "UnifiedTranscriber",
    "download_model",
    "download_video_stream",
    "extract_audio_ffmpeg",
    "fetch_reel_transcript",
    "fetch_top_reels_transcripts",
    "ffmpeg_bin",
    "load_cloud_asr_config",
    "transcribe_reels_glasser",
    "transcribe_reels_local",
]
