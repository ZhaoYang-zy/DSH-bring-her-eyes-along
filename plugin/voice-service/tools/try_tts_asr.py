"""一次跑通：SenseVoice 在 GPU 上的真实耗时 + 用 Sambert 合成一句话再识别回来。"""

import io
import os
import time
import wave
from pathlib import Path

import numpy as np

os.environ.setdefault("MODELSCOPE_LOG_LEVEL", "40")

SENTENCE = "今天傍晚的风很舒服，我想在外面多走一会儿。"


def main() -> int:
    from funasr import AutoModel
    import torch

    print("torch", torch.__version__, "cuda", torch.cuda.is_available(), flush=True)
    model = AutoModel(model="iic/SenseVoiceSmall", device="cuda", disable_update=True, disable_pbar=True)

    silence = np.zeros(16000 * 2, dtype="float32")
    for i in range(3):
        t0 = time.time()
        model.generate(input=silence, fs=16000, language="zh", use_itn=True)
        print(f"静音推理 #{i + 1}: {time.time() - t0:.2f}s", flush=True)

    print("\n加载 Sambert TTS…", flush=True)
    try:
        from modelscope.pipelines import pipeline
        from modelscope.utils.constant import Tasks

        t0 = time.time()
        tts = pipeline(task=Tasks.text_to_speech, model="damo/speech_sambert-hifigan_tts_zh-cn_16k")
        print(f"TTS 就绪 {time.time() - t0:.1f}s", flush=True)

        t0 = time.time()
        result = tts(input=SENTENCE)
        print(f"合成耗时 {time.time() - t0:.2f}s", flush=True)

        wav_bytes = result["output_wav"]
        if isinstance(wav_bytes, np.ndarray):
            wav_bytes = wav_bytes.tobytes()

        output = Path(__file__).resolve().parents[3] / ".tmp" / "tts-sample.wav"
        output.parent.mkdir(parents=True, exist_ok=True)
        with open(output, "wb") as handle:
            handle.write(wav_bytes)

        with wave.open(io.BytesIO(wav_bytes), "rb") as src:
            rate = src.getframerate()
            channels = src.getnchannels()
            frames = src.readframes(src.getnframes())
        print(f"音频 {len(frames) / 2 / channels / rate:.2f}s @ {rate}Hz x{channels}", flush=True)

        samples = np.frombuffer(frames, dtype=np.int16)
        if channels > 1:
            samples = samples.reshape(-1, channels).mean(axis=1)
        if rate != 16000:
            target = int(len(samples) / rate * 16000)
            samples = np.interp(
                np.linspace(0, 1, target, endpoint=False),
                np.linspace(0, 1, len(samples), endpoint=False),
                samples,
            )
        audio = samples.astype("float32") / 32768.0

        t0 = time.time()
        out = model.generate(input=audio, fs=16000, language="zh", use_itn=True)
        print(f"识别耗时 {time.time() - t0:.2f}s", flush=True)
        print("原文：", SENTENCE, flush=True)
        print("识别：", out[0].get("text") if out else None, flush=True)
    except Exception as exc:  # noqa: BLE001
        print(f"TTS 环节失败：{type(exc).__name__}: {exc}", flush=True)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
