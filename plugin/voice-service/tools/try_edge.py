"""验证 edge-tts 能不能出声、能不能在不装 ffmpeg 的情况下解码成 PCM。"""

import asyncio
import io
import wave
from pathlib import Path

import numpy as np

TEXT = "今天傍晚的风很舒服，我想在外面多走一会儿。"
VOICE = "zh-CN-XiaoxiaoNeural"


async def synth() -> bytes:
    import edge_tts

    communicate = edge_tts.Communicate(TEXT, VOICE)
    chunks = bytearray()
    async for chunk in communicate.stream():
        if chunk["type"] == "audio":
            chunks.extend(chunk["data"])
    return bytes(chunks)


def decode(mp3: bytes) -> tuple[np.ndarray, int]:
    import soundfile as sf

    data, rate = sf.read(io.BytesIO(mp3), dtype="float32", always_2d=False)
    if data.ndim > 1:
        data = data.mean(axis=1)
    return data, rate


def main() -> int:
    import time

    t0 = time.time()
    mp3 = asyncio.run(synth())
    print(f"合成 {len(mp3) / 1024:.0f} KB，用时 {time.time() - t0:.2f}s")

    t0 = time.time()
    data, rate = decode(mp3)
    print(f"解码 {len(data) / rate:.2f}s @ {rate}Hz，用时 {time.time() - t0:.2f}s")

    if rate != 16000:
        target = int(len(data) / rate * 16000)
        data = np.interp(
            np.linspace(0, 1, target, endpoint=False),
            np.linspace(0, 1, len(data), endpoint=False),
            data,
        ).astype("float32")
        print(f"重采样到 16 kHz：{len(data) / 16000:.2f}s")

    pcm = (np.clip(data, -1, 1) * 32767).astype("<i2")
    output = Path(__file__).resolve().parents[3] / ".tmp" / "edge.wav"
    output.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(output), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(16000)
        out.writeframes(pcm.tobytes())
    print(f"已写出 {output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
