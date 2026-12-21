"""直接验证 SenseVoice 能不能加载、能不能出字。

不经过 HTTP，先用最少的代码确认模型这一层是通的。
"""

import os
import time
import numpy as np

os.environ.setdefault("MODELSCOPE_LOG_LEVEL", "40")

print("importing funasr…", flush=True)
t0 = time.time()
from funasr import AutoModel  # noqa: E402
print(f"imported in {time.time() - t0:.1f}s", flush=True)

import torch  # noqa: E402
print("torch", torch.__version__, "cuda", torch.cuda.is_available(), flush=True)

t0 = time.time()
model = AutoModel(model="iic/SenseVoiceSmall", device="cuda" if torch.cuda.is_available() else "cpu", disable_update=True, disable_pbar=True)
print(f"model ready in {time.time() - t0:.1f}s", flush=True)

# 2 秒静音：只验证推理路径能跑通，不指望出字
silence = np.zeros(16000 * 2, dtype="float32")
t0 = time.time()
result = model.generate(input=silence, fs=16000, language="zh", use_itn=True)
print(f"inference {time.time() - t0:.2f}s", flush=True)
print("result:", result, flush=True)
