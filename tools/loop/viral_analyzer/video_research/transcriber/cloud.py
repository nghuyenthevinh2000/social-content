"""Cloud OpenAI-compatible Speech-to-Text Transcriber.

Reads `ASR_API_KEY`, `ASR_OPENAI_COMPATIBLE_ENDPOINT`, and `ASR_MODEL` from
`os.environ` or `local/deployment-service/.env` (and fallback `.env` files).
"""

from __future__ import annotations

import base64
import json
import mimetypes
import os
from pathlib import Path
from typing import Any, Dict, List, Optional
import urllib.error
import urllib.parse
import urllib.request
import uuid

_ENV_KEYS = ("ASR_API_KEY", "ASR_OPENAI_COMPATIBLE_ENDPOINT", "ASR_MODEL")


def _default_env_files() -> List[Path]:
    repo_root = Path(__file__).resolve().parents[5]
    return [
        repo_root / "local" / "deployment-service" / ".env",
        repo_root / "tools" / "app" / "backend" / ".env",
        repo_root / ".env",
        Path(".env"),
    ]


def load_cloud_asr_config(env_files: Optional[List[Path]] = None) -> Dict[str, str]:
    """Load ASR_API_KEY, ASR_OPENAI_COMPATIBLE_ENDPOINT, and ASR_MODEL without leaking secrets."""
    cfg = {k: os.environ.get(k, "").strip() for k in _ENV_KEYS}
    for env_path in env_files if env_files is not None else _default_env_files():
        if all(cfg.values()):
            break
        if not env_path.exists():
            continue
        try:
            for raw in env_path.read_text(encoding="utf-8").splitlines():
                line = raw.strip()
                if not line or line.startswith("#"):
                    continue
                if line.startswith("export "):
                    line = line[7:].strip()
                if "=" not in line:
                    continue
                key, val = line.split("=", 1)
                key = key.strip()
                if key in cfg and not cfg[key]:
                    cleaned = val.strip().strip("\"'")
                    if cleaned:
                        cfg[key] = cleaned
        except Exception:
            continue

    if not cfg["ASR_MODEL"]:
        cfg["ASR_MODEL"] = "whisper-1"
    return cfg


def _build_transcriptions_url(endpoint: str) -> str:
    base = endpoint.strip().rstrip("/")
    if base.endswith("/audio/transcriptions") or base.endswith("/transcriptions"):
        return base
    return f"{base}/audio/transcriptions"


def _build_chat_completions_url(endpoint: str) -> str:
    base = endpoint.strip().rstrip("/")
    if base.endswith("/chat/completions"):
        return base
    return f"{base}/chat/completions"


def _build_dashscope_multimodal_url(endpoint: str) -> str:
    base = endpoint.strip().rstrip("/")
    suffix = "/api/v1/services/aigc/multimodal-generation/generation"
    if base.endswith(suffix):
        return base
    parsed = urllib.parse.urlsplit(base)
    return f"{parsed.scheme}://{parsed.netloc}{suffix}"


def _encode_multipart_form(
    fields: Dict[str, str],
    file_field: str,
    filename: str,
    file_bytes: bytes,
    content_type: str,
) -> tuple[bytes, str]:
    boundary = f"----ConcatASR{uuid.uuid4().hex}"
    chunks: List[bytes] = []
    for k, v in fields.items():
        chunks.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="{k}"\r\n\r\n'
            f"{v}\r\n".encode("utf-8")
        )
    chunks.append(
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="{file_field}"; filename="{filename}"\r\n'
        f"Content-Type: {content_type}\r\n\r\n".encode("utf-8")
    )
    chunks.append(file_bytes)
    chunks.append(f"\r\n--{boundary}--\r\n".encode("utf-8"))
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


class CloudTranscriber:
    """OpenAI-compatible `/audio/transcriptions` ASR client."""

    def __init__(
        self,
        api_key: Optional[str] = None,
        endpoint: Optional[str] = None,
        model: Optional[str] = None,
        language: Optional[str] = None,
        timeout: float = 60.0,
    ):
        cfg = load_cloud_asr_config()
        self.engine = "cloud"
        self.api_key = (api_key if api_key is not None else cfg["ASR_API_KEY"]).strip()
        self.endpoint = (endpoint if endpoint is not None else cfg["ASR_OPENAI_COMPATIBLE_ENDPOINT"]).strip()
        self.model = (model if model is not None else cfg["ASR_MODEL"]).strip() or "whisper-1"
        self.language = language
        self.timeout = timeout

    def is_configured(self) -> bool:
        return bool(self.api_key and self.endpoint)

    def transcribe_audio(self, audio_path: Path) -> Dict[str, Any]:
        """Transcribe an audio file via `/audio/transcriptions` with `/chat/completions` `input_audio` fallback."""
        if not self.is_configured():
            raise ValueError("Cloud ASR is not configured (missing ASR_API_KEY or ASR_OPENAI_COMPATIBLE_ENDPOINT).")

        audio_bytes = audio_path.read_bytes()
        mime, _ = mimetypes.guess_type(audio_path.name)
        resolved_mime = mime or f"audio/{audio_path.suffix.lstrip('.').lower() or 'wav'}"

        if "qwencloudapi" in self.endpoint.lower() or "dashscope" in self.endpoint.lower() or "qwen-audio" in self.model.lower():
            data = self._transcribe_via_dashscope_multimodal(audio_path, audio_bytes, resolved_mime)
        else:
            url = _build_transcriptions_url(self.endpoint)
            fields = {"model": self.model, "response_format": "verbose_json"}
            if self.language:
                fields["language"] = self.language

            body, content_type = _encode_multipart_form(
                fields=fields,
                file_field="file",
                filename=audio_path.name,
                file_bytes=audio_bytes,
                content_type=resolved_mime,
            )
            req = urllib.request.Request(
                url,
                data=body,
                method="POST",
                headers={
                    "Authorization": f"Bearer {self.api_key}",
                    "Content-Type": content_type,
                },
            )
            try:
                with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as exc:
                if exc.code not in (404, 405):
                    raise
                data = self._transcribe_via_chat_completions(audio_path, audio_bytes, resolved_mime)

        text = str(data.get("text") or "").strip()
        language = str(data.get("language") or self.language or "vi")
        segments: List[Dict[str, Any]] = []
        raw_segs = data.get("segments") or data.get("chunks") or []
        for seg in raw_segs:
            if not isinstance(seg, dict):
                continue
            seg_text = str(seg.get("text") or "").strip()
            if not seg_text:
                continue
            ts = seg.get("timestamp")
            start_val = seg.get("start", ts[0] if isinstance(ts, (list, tuple)) and len(ts) >= 2 else 0.0)
            end_val = seg.get("end", ts[1] if isinstance(ts, (list, tuple)) and len(ts) >= 2 else 0.0)
            segments.append({
                "start": round(float(start_val or 0.0), 2),
                "end": round(float(end_val or 0.0), 2),
                "text": seg_text,
            })

        return {
            "engine": f"cloud ({self.model})",
            "language": language,
            "transcript": text,
            "segments": segments,
        }

    def _transcribe_via_chat_completions(
        self,
        audio_path: Path,
        audio_bytes: bytes,
        mime: str,
    ) -> Dict[str, Any]:
        fmt = audio_path.suffix.lstrip(".").lower() or "wav"
        b64 = base64.b64encode(audio_bytes).decode("ascii")
        payload = {
            "model": self.model,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "input_audio",
                            "input_audio": {"data": f"data:{mime};base64,{b64}", "format": fmt},
                        }
                    ],
                }
            ],
        }
        req = urllib.request.Request(
            _build_chat_completions_url(self.endpoint),
            data=json.dumps(payload).encode("utf-8"),
            method="POST",
            headers={
                "Authorization": f"Bearer {self.api_key}",
                "Content-Type": "application/json",
            },
        )
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        choices = data.get("choices") or []
        content = ""
        if choices and isinstance(choices[0], dict):
            msg = choices[0].get("message") or {}
            content = str(msg.get("content") or "").strip()
        return {"text": content, "language": self.language or "vi", "segments": []}

    def _transcribe_via_dashscope_multimodal(
        self,
        audio_path: Path,
        audio_bytes: bytes,
        mime: str,
    ) -> Dict[str, Any]:
        fmt = audio_path.suffix.lstrip(".").lower() or "wav"
        b64 = base64.b64encode(audio_bytes).decode("ascii")
        parameters: Dict[str, Any] = {"format": fmt}
        if self.language:
            parameters["language_hints"] = [self.language]
        payload = {
            "model": self.model,
            "input": {
                "messages": [
                    {
                        "role": "user",
                        "content": [
                            {
                                "type": "input_audio",
                                "input_audio": {"data": f"data:{mime};base64,{b64}"},
                            }
                        ],
                    }
                ]
            },
            "parameters": parameters,
        }
        req = urllib.request.Request(
            _build_dashscope_multimodal_url(self.endpoint),
            data=json.dumps(payload).encode("utf-8"),
            method="POST",
            headers={
                "Authorization": f"Bearer {self.api_key}",
                "Content-Type": "application/json",
            },
        )
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))

        output = data.get("output") or {}
        sentence = data.get("sentence") or output.get("sentence")
        text = str(
            data.get("text")
            or output.get("text")
            or (sentence.get("text") if isinstance(sentence, dict) else "")
            or ""
        ).strip()
        segments: List[Dict[str, Any]] = []
        if isinstance(sentence, dict) and str(sentence.get("text") or "").strip():
            segments.append({
                "start": round(float(sentence.get("begin_time") or 0.0) / 1000.0, 2),
                "end": round(float(sentence.get("end_time") or 0.0) / 1000.0, 2),
                "text": str(sentence["text"]).strip(),
            })
        return {"text": text, "language": self.language or "vi", "segments": segments}
