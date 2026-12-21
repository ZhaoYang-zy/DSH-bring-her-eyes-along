"""把 SenseVoice / CosyVoice2 的权重下载到指定目录。

安装脚本会调用它：
    python fetch_models.py --cache .\\models --only asr
    python fetch_models.py --cache .\\models

用 ModelScope 而不是 HuggingFace：国内直连 HF 基本不可用。
"""

from __future__ import annotations

import argparse
import os
import sys

MODELS = {
    "asr": "iic/SenseVoiceSmall",
    "tts": "iic/CosyVoice2-0.5B",
}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", required=True, help="模型缓存目录（会作为 MODELSCOPE_CACHE）")
    parser.add_argument("--only", choices=["asr", "tts"], default=None, help="只下某一个")
    args = parser.parse_args()

    cache = os.path.abspath(args.cache)
    os.makedirs(cache, exist_ok=True)
    os.environ["MODELSCOPE_CACHE"] = cache

    try:
        from modelscope.hub.snapshot_download import snapshot_download
    except Exception as exc:  # noqa: BLE001
        print(f"FAIL|modelscope 不可用: {type(exc).__name__}: {exc}")
        return 1

    wanted = [args.only] if args.only else list(MODELS)
    for key in wanted:
        model_id = MODELS[key]
        print(f"STEP|{key}|下载 {model_id}")
        try:
            path = snapshot_download(model_id, cache_dir=cache)
            print(f"OK|{key}|{path}")
        except Exception as exc:  # noqa: BLE001
            print(f"FAIL|{key}|{type(exc).__name__}: {exc}")
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
