# 本地语音服务

把 16 kHz PCM 转成文字，把文字转成声音。默认使用本地 SenseVoice 做 ASR、CosyVoice2 做 TTS；也可以把 TTS 后端切换成 edge / sapi 兜底。

## 组件

| 组件 | 默认 | 说明 |
|---|---|---|
| ASR | SenseVoice-Small | FunASR + ModelScope 权重，默认 CPU |
| TTS | CosyVoice2 | 独立 `.venv-tts`，支持 zero-shot 和 instruct2 |
| 兜底 | edge-tts | 需要通过 `EYES_TTS_BACKEND=edge` 显式启用 |

两个 Python 环境分开的原因：CosyVoice2 和 FunASR 的依赖版本会互相冲突。

## 端口

```text
127.0.0.1:8811  主语音服务（ASR + TTS 代理）
127.0.0.1:8812  CosyVoice2
```

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 模型状态、CUDA、加载耗时 |
| POST | `/asr` | 请求体为 PCM16LE、16 kHz、单声道音频，返回识别文本 |
| POST | `/tts` | JSON：`{"text":"...","voice":"ref","style":"happy"}`，返回 16 kHz WAV |
| POST | `/warmup` | 预加载模型 |

`style` 是表情动作 id，例如 `happy`、`shy`、`angry`。主语音服务会把 `style` 和 `speed` 转给 CosyVoice2，由 `style_presets.py` 映射成语气指令。

## 运行

推荐通过 DSH 插件面板的一键安装和启动。手动启动时：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\start-voice.ps1
```

脚本会读取安装根目录中的 `voice-service/voice.config.json`。

如果只需要调试语音服务单进程，可以在已安装的 Python 环境里执行：

```powershell
& "<安装目录>\.venv\Scripts\python.exe" "<安装目录>\voice-service\server.py"
```

## 音色

音色放在 `voices/` 目录：

```text
<name>.wav   3–10 秒参考录音
<name>.txt   与录音对应的逐字转写
```

当前服务启动时会扫描 `voices/*.wav`，并作为可选音色返回给插件和 App。添加音色后刷新面板或重新连接即可。

语气不需要为每个音色单独准备参考音；同一个 `style` 映射会应用到所有音色。只有在 instruct2 不可用时才需要 `.txt` 参与普通 zero-shot。

## 环境提示

- 推荐 Python 3.10–3.12。
- 如果使用 NVIDIA 新显卡，需要 CUDA 对应的 PyTorch 轮子。
- 没有 GPU 时可以把 ASR 设为 CPU、TTS 切换成 `edge` 兜底。
- 第一次 CosyVoice2 推理会比较慢，属于 CUDA 预热。
