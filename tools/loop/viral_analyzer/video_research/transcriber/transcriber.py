"""Common audio extraction and FFmpeg helpers for transcription engines."""

from __future__ import annotations

from pathlib import Path
import shutil
import subprocess

FFMPEG_BIN = "/opt/homebrew/bin/ffmpeg"

__all__ = ["FFMPEG_BIN", "extract_audio_ffmpeg", "ffmpeg_bin"]


def ffmpeg_bin() -> str:
    """Resolve the ffmpeg binary path."""
    if Path(FFMPEG_BIN).exists():
        return FFMPEG_BIN
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return "ffmpeg"


def extract_audio_ffmpeg(
    video_path: Path,
    audio_path: Path,
    max_duration_sec: int = 180,
    sample_rate: int = 16000,
) -> bool:
    """Extract lightweight mono WAV audio capped at max_duration_sec."""
    cmd = [
        ffmpeg_bin(),
        "-y",
        "-i", str(video_path),
        "-vn",
        "-ar", str(sample_rate),
        "-ac", "1",
        "-t", str(max_duration_sec),
        str(audio_path),
    ]
    proc = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return proc.returncode == 0 and audio_path.exists() and audio_path.stat().st_size > 100
