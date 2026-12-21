"""CosyVoice2 服务（独立 venv 运行，默认 127.0.0.1:8812）。

为什么单独跑：CosyVoice 的依赖（transformers 4.51 / diffusers 0.29 / 特定 hub 版本）
和 ASR 那套（funasr + 新 transformers）互相冲突，分进程是最省心的隔离方式。

接口（和主语音服务的 /tts 保持一致，方便上层代理）：
  GET  /health -> {"ok": true, "ready": bool, "sampleRate": 24000, "ref": "..."}
  POST /tts    -> body {"text": "...", "voice": "<参考音频路径，可选>"}，返回 16 kHz WAV
"""

from __future__ import annotations

import io
import json
import os
import sys
import threading
import time
import traceback
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _path(value, default):
    """配置里可以是相对路径（相对于安装根目录），也可以是绝对路径。"""
    if not value:
        return default
    return value if os.path.isabs(value) else os.path.join(BASE, value)


SRC = _path(os.environ.get("EYES_COSY_DIR"), os.path.join(BASE, ".tmp", "CosyVoice-main"))
MATCHA = _path(os.environ.get("EYES_MATCHA_DIR"), os.path.join(BASE, ".tmp", "Matcha-TTS-main"))
MODEL = _path(
    os.environ.get("EYES_COSY_MODEL"),
    os.path.join(BASE, "models", "models", "iic--CosyVoice2-0.5B", "snapshots", "master"),
)
REF = _path(os.environ.get("EYES_COSY_REF"), os.path.join(BASE, "voice-service", "voices", "ref.wav"))
PROMPT_TEXT = os.environ.get("EYES_COSY_PROMPT", "今天下午的风很轻，树影在地上慢慢移动。")
VOICES_DIR = os.path.dirname(REF)
HOST = os.environ.get("EYES_COSY_HOST", "127.0.0.1")
PORT = int(os.environ.get("EYES_COSY_PORT", "8812"))
TARGET_RATE = 16000

sys.path.insert(0, MATCHA)
sys.path.insert(0, SRC)
os.environ.setdefault("MODELSCOPE_LOG_LEVEL", "40")
os.environ.setdefault("MPLCONFIGDIR", os.path.join(BASE, ".tmp", "mpl"))

# CPython's platform module probes WMI on Windows. If WMI hangs, torch import hangs
# (platform.machine -> win32_ver -> _wmi_query), so make the optional probe fail fast.
try:
    import platform as _platform

    if hasattr(_platform, "_wmi_query"):
        def _wmi_unavailable(*args, **kwargs):
            raise OSError("WMI probe disabled")

        _platform._wmi_query = _wmi_unavailable
except ImportError:
    pass

import numpy as np  # noqa: E402
import torch  # noqa: E402
from style_presets import STYLE_INSTRUCTIONS, STYLE_SPEEDS  # noqa: E402


def log(*args):
    print("[cosy]", *args, flush=True)


def list_voices():
    """voices 目录里的音色：每个 <name>.wav 是一个音色，同名 .txt 是它的转写。"""
    try:
        names = []
        for entry in sorted(os.listdir(VOICES_DIR)):
            if not entry.lower().endswith(".wav"):
                continue
            stem = os.path.splitext(entry)[0]
            text_path = os.path.join(VOICES_DIR, stem + ".txt")
            prompt = ""
            if os.path.isfile(text_path):
                try:
                    with open(text_path, encoding="utf-8") as handle:
                        prompt = handle.read().strip()
                except OSError:
                    prompt = ""
            names.append({"id": stem, "file": entry, "prompt": prompt[:60]})
        return names
    except OSError:
        return []


def resolve_voice(name):
    """
    把 voice 参数解析成 (参考音频路径, 转写文本)。
    和 edge 的约定统一：传一个名字就行，找不到就退回默认参考音。
    """
    if not name:
        return REF, PROMPT_TEXT, None

    candidate = str(name)
    if not os.path.isabs(candidate) and not os.path.isfile(candidate):
        for suffix in ("", ".wav"):
            path = os.path.join(VOICES_DIR, candidate + suffix)
            if os.path.isfile(path):
                candidate = path
                break

    if not os.path.isfile(candidate):
        return REF, PROMPT_TEXT, f"voice not found: {name}"

    prompt = PROMPT_TEXT
    text_path = os.path.splitext(candidate)[0] + ".txt"
    if os.path.isfile(text_path):
        try:
            with open(text_path, encoding="utf-8") as handle:
                prompt = handle.read().strip() or PROMPT_TEXT
        except OSError:
            pass
    return candidate, prompt, None


def _patch_wav_loader():
    """torchaudio 2.9 的 load 依赖 TorchCodec，换成 soundfile。"""
    import soundfile as sf

    def load_wav(path, sr):
        data, rate = sf.read(path, dtype="float32", always_2d=False)
        if getattr(data, "ndim", 1) > 1:
            data = data.mean(axis=1)
        wav = torch.from_numpy(np.asarray(data)).unsqueeze(0)
        if rate != sr:
            import torchaudio

            wav = torchaudio.functional.resample(wav, rate, sr)
        return wav

    import cosyvoice.utils.file_utils as file_utils

    file_utils.load_wav = load_wav
    try:
        import cosyvoice.cli.frontend as frontend

        frontend.load_wav = load_wav
    except Exception:  # noqa: BLE001
        pass


class Cosy:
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
                _patch_wav_loader()
                from cosyvoice.cli.cosyvoice import CosyVoice2

                self.model = CosyVoice2(MODEL, load_jit=False, load_trt=False, fp16=False)
                self.load_ms = int((time.time() - started) * 1000)
                log(f"就绪：{self.load_ms} ms，采样率 {self.model.sample_rate}")
            except Exception as exc:  # noqa: BLE001
                self.error = f"{type(exc).__name__}: {exc}"
                log("加载失败：", self.error)
                traceback.print_exc()
            finally:
                self.loading = False

    def synthesize(
        self,
        text: str,
        voice: str | None = None,
        style: str | None = None,
        speed: float | None = None,
    ) -> tuple[bytes, str]:
        if self.model is None:
            raise RuntimeError(self.error or "模型未加载")
        ref_path, prompt_text, warning = resolve_voice(voice)
        if warning:
            log("音色退回默认：", warning)
        style_key = str(style or "").strip().lower() or None
        instruct_text = STYLE_INSTRUCTIONS.get(style_key) if style_key else None
        effective_speed = float(speed) if isinstance(speed, (int, float)) and speed > 0 else STYLE_SPEEDS.get(style_key, 1.0)
        with self.lock:  # 模型不是线程安全的，串行合成
            if instruct_text and hasattr(self.model, "inference_instruct2"):
                try:
                    chunks = list(
                        self.model.inference_instruct2(
                            text,
                            instruct_text,
                            ref_path,
                            stream=False,
                            speed=effective_speed,
                        )
                    )
                except Exception as exc:  # noqa: BLE001
                    log(f"instruct2 失败，退回 zero-shot（style={style_key}）：{type(exc).__name__}: {exc}")
                    chunks = list(
                        self.model.inference_zero_shot(
                            text,
                            prompt_text,
                            ref_path,
                            stream=False,
                            speed=effective_speed,
                        )
                    )
            else:
                chunks = list(
                    self.model.inference_zero_shot(
                        text,
                        prompt_text,
                        ref_path,
                        stream=False,
                        speed=effective_speed,
                    )
                )
        speech = torch.cat([c["tts_speech"] for c in chunks], dim=1)
        return _to_16k_wav(speech.squeeze(0).numpy(), self.model.sample_rate), os.path.basename(ref_path)


def _to_16k_wav(samples: np.ndarray, rate: int) -> bytes:
    if rate != TARGET_RATE and len(samples):
        target = int(len(samples) / rate * TARGET_RATE)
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
        out.setframerate(TARGET_RATE)
        out.writeframes(pcm.tobytes())
    return buffer.getvalue()


COSY = Cosy()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        return

    def _json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):  # noqa: N802
        if self.path == "/health":
            self._json(200, {
                "ok": True,
                "ready": COSY.model is not None,
                "loading": COSY.loading,
                "loadMs": COSY.load_ms,
                "error": COSY.error,
                "sampleRate": COSY.model.sample_rate if COSY.model else None,
                "ref": REF,
                "voices": list_voices(),
                "cuda": torch.cuda.is_available(),
                "device": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu",
            })
            return
        self._json(404, {"ok": False, "error": "not found"})

    def do_POST(self):  # noqa: N802
        if self.path == "/warmup":
            t0 = time.time()
            COSY.load()
            self._json(200, {"ok": COSY.model is not None, "ms": int((time.time() - t0) * 1000), "error": COSY.error})
            return
        if self.path != "/tts":
            self._json(404, {"ok": False, "error": "not found"})
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
            payload = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            text = (payload.get("text") or "").strip()
            if not text:
                self._json(400, {"ok": False, "error": "text is required"})
                return
            COSY.load()
            started = time.time()
            wav, used = COSY.synthesize(
                text,
                payload.get("voice"),
                payload.get("style"),
                payload.get("speed"),
            )
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(wav)))
            self.send_header("X-Synthesis-Ms", str(int((time.time() - started) * 1000)))
            self.send_header("X-Voice", used)
            self.end_headers()
            self.wfile.write(wav)
        except Exception as exc:  # noqa: BLE001
            log("失败：", f"{type(exc).__name__}: {exc}")
            self._json(500, {"ok": False, "error": f"{type(exc).__name__}: {exc}"})


def main():
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    log(f"listening on http://{HOST}:{PORT}")
    log(f"模型目录 {MODEL}")
    log(f"参考音频 {REF}  存在={os.path.exists(REF)}")
    log(f"可用音色 {[v['id'] for v in list_voices()]}")
    threading.Thread(target=COSY.load, daemon=True).start()
    server.serve_forever()


if __name__ == "__main__":
    main()
