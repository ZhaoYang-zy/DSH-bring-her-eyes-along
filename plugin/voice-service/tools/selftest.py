"""语音服务自检：合成一句 → 识别回来 → 再合成一句。

不依赖麦克风：用服务自己的 /tts 生成中文语音，喂回 /asr，
再把识别结果送进 /tts 验证第二段。整条回路都在本地 HTTP 上跑。

用法：
    .venv\\Scripts\\python.exe voice-service\\tools\\selftest.py
"""

from __future__ import annotations

import io
import json
import os
import time
import urllib.request
import wave


BASE = os.environ.get("EYES_VOICE_URL", "http://127.0.0.1:8811")
SENTENCE = "今天傍晚的风很舒服，我想在外面多走一会儿。"


def http_json(path: str, payload: dict | None = None, timeout: int = 120):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(
        BASE + path,
        data=data,
        headers={"Content-Type": "application/json"} if data else {},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode())


def http_tts(text: str, timeout: int = 120) -> tuple[bytes, str | None]:
    req = urllib.request.Request(
        BASE + "/tts",
        data=json.dumps({"text": text}).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read(), resp.headers.get("X-Synthesis-Ms")


def http_asr(wav_bytes: bytes, timeout: int = 180) -> dict:
    with wave.open(io.BytesIO(wav_bytes), "rb") as src:
        assert src.getsampwidth() == 2, "只支持 16-bit"
        assert src.getframerate() == 16000, f"期望 16 kHz，收到 {src.getframerate()}"
        pcm = src.readframes(src.getnframes())

    req = urllib.request.Request(
        BASE + "/asr", data=pcm, headers={"Content-Type": "application/octet-stream"}
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode())


def main() -> int:
    print("== health ==")
    print(json.dumps(http_json("/health"), ensure_ascii=False, indent=2))

    print("\n== 合成第一句 ==")
    started = time.time()
    wav, synth_ms = http_tts(SENTENCE)
    with wave.open(io.BytesIO(wav), "rb") as src:
        seconds = src.getnframes() / src.getframerate()
    print(f"文本：{SENTENCE}")
    print(f"音频：{seconds:.2f} 秒 · 合成 {synth_ms} ms · 往返 {int((time.time() - started) * 1000)} ms")

    print("\n== 识别 ==")
    started = time.time()
    result = http_asr(wav)
    print(json.dumps(result, ensure_ascii=False))
    print(f"往返 {int((time.time() - started) * 1000)} ms")

    heard = (result.get("text") or "").strip()
    print(f"\n原文：{SENTENCE}")
    print(f"识别：{heard}")

    print("\n== 合成第二句 ==")
    reply = "风确实舒服，我们再多走一段吧。"
    wav2, synth_ms2 = http_tts(reply)
    with wave.open(io.BytesIO(wav2), "rb") as src:
        seconds2 = src.getnframes() / src.getframerate()
    print(f"文本：{reply}")
    print(f"音频：{seconds2:.2f} 秒 · 合成 {synth_ms2} ms")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
