"""她的眼睛 · 本地语音服务

只做两件事：把 16 kHz PCM 变成文字，把文字变成声音。
ASR 在本进程跑（SenseVoice + CUDA）；TTS 默认代理到 CosyVoice2（独立 venv，8812），
因为 CosyVoice 的依赖和 funasr 冲突，分进程是最省心的隔离。

接口（127.0.0.1:8811）：
  GET  /health   -> 服务与模型状态
  POST /asr      -> body: raw PCM16LE 16k mono，返回 {"text": ..., "ms": ...}
  POST /tts      -> body: {"text": "...", "voice": "..."}，返回 audio/wav（16 kHz）
  POST /warmup   -> 预加载模型，返回用时
"""

from __future__ import annotations

import io
import json
import os
import sys
import threading
import time
import traceback
import urllib.request
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from style_presets import STYLE_EDGE

SAMPLE_RATE = 16000
HOST = os.environ.get("EYES_VOICE_HOST", "127.0.0.1")
PORT = int(os.environ.get("EYES_VOICE_PORT", "8811"))
ASR_MODEL = os.environ.get("EYES_ASR_MODEL", "iic/SenseVoiceSmall")
# auto | cuda | cpu。8 GB 显存同时放 ASR + CosyVoice2 会 OOM，所以默认让 ASR 走 CPU。
ASR_DEVICE = os.environ.get("EYES_ASR_DEVICE", "auto")

# auto | cosyvoice | edge | sapi | none
TTS_BACKEND = os.environ.get("EYES_TTS_BACKEND", "auto")
EDGE_VOICE = os.environ.get("EYES_EDGE_VOICE", "zh-CN-XiaoxiaoNeural")
COSY_URL = os.environ.get("EYES_COSY_URL", "http://127.0.0.1:8812").rstrip("/")


def log(*args):
    print("[voice]", *args, flush=True)


def _disable_wmi_probe():
    """CPython's platform module probes WMI on Windows. If WMI hangs, torch import hangs;
    voice startup must not depend on WMI, so make that optional probe fail fast."""
    try:
        import platform
    except ImportError:
        return
    if hasattr(platform, "_wmi_query"):
        def _wmi_unavailable(*args, **kwargs):
            raise OSError("WMI probe disabled")
        platform._wmi_query = _wmi_unavailable


_disable_wmi_probe()


def _cuda_available() -> bool:
    try:
        import torch

        return torch.cuda.is_available()
    except Exception:  # noqa: BLE001
        return False


# --------------------------------------------------------------------- ASR


class Asr:
    def __init__(self):
        self.model = None
        self.error = None
        self.loading = False
        self.load_ms = None
        self.lock = threading.Lock()

    def load(self):
        with self.lock:
            if self.model is not None or self.loading:
                return
            self.loading = True
            started = time.time()
            try:
                from funasr import AutoModel

                device = ASR_DEVICE if ASR_DEVICE in ("cuda", "cpu") else ("cuda" if _cuda_available() else "cpu")
                self.model = AutoModel(
                    model=ASR_MODEL,
                    device=device,
                    disable_update=True,
                    disable_pbar=True,
                )
                self.load_ms = int((time.time() - started) * 1000)
                self.error = None
                log(f"ASR 就绪: {ASR_MODEL} ({self.load_ms} ms)")
            except Exception as exc:  # noqa: BLE001
                self.error = f"{type(exc).__name__}: {exc}"
                log("ASR 加载失败:", self.error)
                traceback.print_exc()
            finally:
                self.loading = False

    def transcribe(self, pcm: bytes) -> str:
        if self.model is None:
            raise RuntimeError(self.error or "ASR 尚未加载")
        import numpy as np

        audio = np.frombuffer(pcm, dtype=np.int16).astype("float32") / 32768.0
        result = self.model.generate(input=audio, fs=SAMPLE_RATE, language="zh", use_itn=True)
        return _clean_asr(result)


def _clean_asr(result) -> str:
    if not result:
        return ""
    item = result[0] if isinstance(result, list) else result
    text = item.get("text", "") if isinstance(item, dict) else str(item)
    while text.startswith("<|") and "|>" in text:
        text = text[text.index("|>") + 2 :]
    return text.strip()


# --------------------------------------------------------------------- TTS


class Tts:
    def __init__(self):
        self.backend = None
        self.error = None
        self.load_ms = None
        self.extra = None
        self.lock = threading.Lock()

    def load(self):
        with self.lock:
            if self.backend is not None:
                return
            order = ["cosyvoice", "edge", "sapi"] if TTS_BACKEND == "auto" else [TTS_BACKEND]
            for name in order:
                started = time.time()
                try:
                    if name == "cosyvoice":
                        self._load_cosyvoice()
                    elif name == "edge":
                        self._load_edge()
                    elif name == "sapi":
                        self._check_sapi()
                    else:
                        continue
                    self.backend = name
                    self.load_ms = int((time.time() - started) * 1000)
                    self.error = None
                    log(f"TTS 就绪: {name} ({self.load_ms} ms)")
                    return
                except Exception as exc:  # noqa: BLE001
                    log(f"TTS 后端 {name} 不可用: {type(exc).__name__}: {exc}")
            self.error = "没有可用的 TTS 后端"
            log(self.error)

    def _load_cosyvoice(self):
        """CosyVoice2 在独立进程；启动有先后，等一下再判定失败。"""
        deadline = time.time() + 25
        last = None
        while time.time() < deadline:
            try:
                with urllib.request.urlopen(f"{COSY_URL}/health", timeout=5) as resp:
                    data = json.loads(resp.read().decode())
                if data.get("ready"):
                    self.extra = data
                    return
                last = data.get("error") or "加载中"
            except Exception as exc:  # noqa: BLE001
                last = f"{type(exc).__name__}: {exc}"
            time.sleep(1)
        raise RuntimeError(f"cosyvoice 未就绪: {last}")

    def _load_edge(self):
        import edge_tts  # noqa: F401

    def _check_sapi(self):
        import subprocess

        script = (
            "Add-Type -AssemblyName System.Speech;"
            "(New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices()"
            "| ForEach-Object { $_.VoiceInfo.Name }"
        )
        out = subprocess.run(
            ["powershell", "-NoProfile", "-Command", script],
            capture_output=True,
            text=True,
            timeout=30,
        )
        if not [line for line in out.stdout.splitlines() if line.strip()]:
            raise RuntimeError("System.Speech 没有可用语音")

    def synthesize(
        self,
        text: str,
        voice: str | None = None,
        style: str | None = None,
        speed: float | None = None,
    ) -> bytes:
        if self.backend == "cosyvoice":
            return _cosy_wav(text, voice, style, speed)
        if self.backend == "edge":
            return _edge_wav(text, voice or EDGE_VOICE, style)
        if self.backend == "sapi":
            return _sapi_wav(text)
        raise RuntimeError(self.error or "TTS 尚未加载")


def _cosy_wav(
    text: str,
    voice: str | None = None,
    style: str | None = None,
    speed: float | None = None,
) -> bytes:
    """转给 CosyVoice2 进程，它已经输出 16 kHz WAV。

    voice 的约定和 edge 统一：传音色名（voices 目录下的 wav 文件名，不带扩展名），
    不传或找不到就用默认参考音。
    """
    body = {"text": text}
    if voice:
        body["voice"] = voice
    if style:
        body["style"] = style
    if isinstance(speed, (int, float)) and speed > 0:
        body["speed"] = float(speed)
    payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        f"{COSY_URL}/tts",
        data=payload,
        headers={"Content-Type": "application/json; charset=utf-8"},
    )
    with urllib.request.urlopen(req, timeout=180) as resp:
        return resp.read()


def _edge_wav(text: str, voice: str, style: str | None = None) -> bytes:
    """edge-tts 出 mp3，用 soundfile 解码，不需要 ffmpeg。只当兜底。"""
    import asyncio

    import edge_tts
    import numpy as np
    import soundfile as sf

    style_key = str(style or "").strip().lower()
    options = STYLE_EDGE.get(style_key, {})

    async def collect() -> bytes:
        communicate = edge_tts.Communicate(
            text,
            voice,
            rate=options.get("rate", "+0%"),
            volume=options.get("volume", "+0%"),
            pitch=options.get("pitch", "+0Hz"),
        )
        buffer = bytearray()
        async for chunk in communicate.stream():
            if chunk["type"] == "audio":
                buffer.extend(chunk["data"])
        return bytes(buffer)

    mp3 = asyncio.run(collect())
    if not mp3:
        raise RuntimeError("edge-tts 没有返回音频")

    data, rate = sf.read(io.BytesIO(mp3), dtype="float32", always_2d=False)
    if getattr(data, "ndim", 1) > 1:
        data = data.mean(axis=1)
    return _wav_from_float(data, rate)


def _sapi_wav(text: str) -> bytes:
    import subprocess
    import tempfile

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        path = tmp.name
    script = (
        "Add-Type -AssemblyName System.Speech;"
        "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;"
        f"$s.SetOutputToWaveFile('{path}');"
        "$s.Speak([Console]::In.ReadToEnd());"
        "$s.Dispose()"
    )
    subprocess.run(
        ["powershell", "-NoProfile", "-Command", script],
        input=text,
        capture_output=True,
        text=True,
        timeout=60,
    )
    with open(path, "rb") as handle:
        data = handle.read()
    os.unlink(path)
    return _to_16k_wav(data)


def _to_16k_wav(data: bytes) -> bytes:
    import numpy as np

    with wave.open(io.BytesIO(data), "rb") as src:
        channels = src.getnchannels()
        rate = src.getframerate()
        frames = src.readframes(src.getnframes())
    samples = np.frombuffer(frames, dtype=np.int16)
    if channels > 1:
        samples = samples.reshape(-1, channels).mean(axis=1)
    return _wav_from_float(samples.astype("float32") / 32768.0, rate)


def _wav_from_float(samples, rate: int) -> bytes:
    """统一成 16 kHz / 单声道 / 16-bit WAV。"""
    import numpy as np

    samples = np.asarray(samples, dtype="float32")
    if rate != SAMPLE_RATE and len(samples):
        target = int(len(samples) / rate * SAMPLE_RATE)
        samples = np.interp(
            np.linspace(0, 1, target, endpoint=False),
            np.linspace(0, 1, len(samples), endpoint=False),
            samples,
        )
    pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2")
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(SAMPLE_RATE)
        out.writeframes(pcm.tobytes())
    return buffer.getvalue()


ASR = Asr()
TTS = Tts()


# --------------------------------------------------------------------- HTTP


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        return

    def _json(self, status: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self, limit: int = 32 * 1024 * 1024) -> bytes:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return b""
        if length > limit:
            raise ValueError("body too large")
        return self.rfile.read(length)

    def do_GET(self):  # noqa: N802
        if self.path == "/health":
            self._json(
                200,
                {
                    "ok": True,
                    "asr": {
                        "model": ASR_MODEL,
                        "ready": ASR.model is not None,
                        "loading": ASR.loading,
                        "loadMs": ASR.load_ms,
                        "error": ASR.error,
                    },
                    "tts": {
                        "backend": TTS.backend,
                        "ready": TTS.backend is not None,
                        "loadMs": TTS.load_ms,
                        "error": TTS.error,
                    },
                    "cuda": _cuda_available(),
                },
            )
            return
        self._json(404, {"ok": False, "error": "not found"})

    def do_POST(self):  # noqa: N802
        try:
            if self.path == "/asr":
                self._handle_asr()
            elif self.path == "/tts":
                self._handle_tts()
            elif self.path == "/warmup":
                self._handle_warmup()
            else:
                self._json(404, {"ok": False, "error": "not found"})
        except Exception as exc:  # noqa: BLE001
            log("请求失败:", f"{type(exc).__name__}: {exc}")
            self._json(500, {"ok": False, "error": f"{type(exc).__name__}: {exc}"})

    def _handle_asr(self):
        started = time.time()
        pcm = self._body()
        if len(pcm) < 2 * SAMPLE_RATE // 10:
            self._json(400, {"ok": False, "error": "audio too short"})
            return
        ASR.load()
        text = ASR.transcribe(pcm)
        self._json(
            200,
            {
                "ok": True,
                "text": text,
                "ms": int((time.time() - started) * 1000),
                "audioMs": int(len(pcm) / 2 / SAMPLE_RATE * 1000),
            },
        )

    def _handle_tts(self):
        started = time.time()
        payload = json.loads(self._body().decode("utf-8") or "{}")
        text = (payload.get("text") or "").strip()
        if not text:
            self._json(400, {"ok": False, "error": "text is required"})
            return
        TTS.load()
        wav = TTS.synthesize(
            text,
            payload.get("voice"),
            payload.get("style"),
            payload.get("speed"),
        )
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(wav)))
        self.send_header("X-Synthesis-Ms", str(int((time.time() - started) * 1000)))
        self.end_headers()
        self.wfile.write(wav)

    def _handle_warmup(self):
        started = time.time()
        ASR.load()
        TTS.load()
        self._json(
            200,
            {
                "ok": True,
                "ms": int((time.time() - started) * 1000),
                "asr": ASR.model is not None,
                "tts": TTS.backend,
            },
        )


def main():
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    log(f"listening on http://{HOST}:{PORT}  asr={ASR_MODEL} tts={TTS_BACKEND}")
    if os.environ.get("EYES_VOICE_WARMUP", "1") == "1":
        threading.Thread(target=lambda: (ASR.load(), TTS.load()), daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        log("bye")
        sys.exit(0)


if __name__ == "__main__":
    main()
