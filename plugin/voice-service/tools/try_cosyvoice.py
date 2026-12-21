"""试着把 CosyVoice2 加载起来并合成一句话。

不经过 HTTP，先确认模型和代码这一层能跑通。
参考音频用 edge-tts 现成生成的 wav（3 秒左右），之后合成全程在本机。
"""

import os
import sys
import time
from pathlib import Path

BASE = str(Path(__file__).resolve().parents[3])
SRC = os.path.join(BASE, ".tmp", "CosyVoice-main")
MATCHA = os.path.join(BASE, ".tmp", "Matcha-TTS-main")
MODEL = os.path.join(BASE, "models", "models", "iic--CosyVoice2-0.5B", "snapshots", "master")

sys.path.insert(0, MATCHA)
sys.path.insert(0, SRC)

os.environ.setdefault("MODELSCOPE_LOG_LEVEL", "40")

import torch  # noqa: E402


def _patch_wav_loader():
    """torchaudio 2.9 的 load 走 TorchCodec，没装就报错；用 soundfile 顶上。"""
    import numpy as np
    import soundfile as sf
    import torch
    import torchaudio

    def load_wav(path, sr):
        data, rate = sf.read(path, dtype="float32", always_2d=False)
        if getattr(data, "ndim", 1) > 1:
            data = data.mean(axis=1)
        wav = torch.from_numpy(np.asarray(data)).unsqueeze(0)
        if rate != sr:
            wav = torchaudio.functional.resample(wav, rate, sr)
        return wav

    import cosyvoice.utils.file_utils as file_utils

    file_utils.load_wav = load_wav
    try:
        import cosyvoice.cli.frontend as frontend

        frontend.load_wav = load_wav
    except Exception:  # noqa: BLE001
        pass


def main() -> int:
    print("torch", torch.__version__, "cuda", torch.cuda.is_available(), flush=True)
    print("importing cosyvoice…", flush=True)
    t0 = time.time()
    from cosyvoice.cli.cosyvoice import CosyVoice2  # noqa: E402

    print(f"import ok {time.time() - t0:.1f}s", flush=True)

    _patch_wav_loader()

    t0 = time.time()
    model = CosyVoice2(MODEL, load_jit=False, load_trt=False, fp16=False)
    print(f"model ready {time.time() - t0:.1f}s", flush=True)

    prompt_wav = os.path.join(BASE, ".tmp", "edge.wav")
    if not os.path.exists(prompt_wav):
        print("缺少参考音频 .tmp\\edge.wav，先跑 try_edge.py", flush=True)
        return 1

    t0 = time.time()
    chunks = list(
        model.inference_zero_shot(
            "风确实舒服，我们再多走一段吧。",
            "希望你今天过得还不错。",
            prompt_wav,
            stream=False,
        )
    )
    print(f"合成 {time.time() - t0:.2f}s，{len(chunks)} 段", flush=True)

    import torchaudio as ta

    speech = torch.cat([c["tts_speech"] for c in chunks], dim=1)
    out = os.path.join(BASE, ".tmp", "cosy-out.wav")
    ta.save(out, speech, model.sample_rate)
    print(f"写出 {out}，{speech.shape[1] / model.sample_rate:.2f}s", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
