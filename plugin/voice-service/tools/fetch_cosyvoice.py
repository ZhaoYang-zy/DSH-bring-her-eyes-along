"""把 CosyVoice2 的权重连同仓库里的代码一起拉到本地。

ModelScope 的模型仓库里带 `cosyvoice/` 包源码，所以不需要 GitHub 也能跑。
"""

import os
import time

os.environ.setdefault("MODELSCOPE_LOG_LEVEL", "20")

from modelscope.hub.snapshot_download import snapshot_download  # noqa: E402


def main() -> int:
    started = time.time()
    path = snapshot_download("iic/CosyVoice2-0.5B")
    print("snapshot:", path)
    print(f"用时 {time.time() - started:.1f}s")

    total = 0
    for root, _dirs, files in os.walk(path):
        for name in files:
            total += os.path.getsize(os.path.join(root, name))
    print(f"大小 {total / 1024 / 1024:.0f} MB")

    for name in sorted(os.listdir(path))[:40]:
        print(" -", name)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
