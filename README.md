# 她的眼睛 · Bring Her Eyes Along

> 让陪伴 AI 借你的手机看世界：她通过手机相机看见你眼前的画面，通过麦克风听见你说话，用本地语音回答你，并且记住你们聊过的事。

本项目由三部分组成：

- **DSH 插件**：负责对话、人设、记忆、WebSocket 网关、主动开口和工具调用
- **本地语音服务**：负责语音识别（ASR）和本地语音合成（TTS）
- **Android 客户端**：负责手机端的相机、麦克风、播放和人物形象

> 当前安装和启动脚本按 **Windows 10/11** 编写。Linux/macOS 需要自行调整 PowerShell 启动脚本。

---

## 功能

- **手机 ↔ 电脑通话**：WebSocket + 配对码换 token
- **本地语音识别**：SenseVoice，支持中文
- **本地语音合成**：CosyVoice2 参考音克隆，可选多个女声音色
- **语音语气联动**：模型输出表情标签后，人物表情和说话语气同时变化
- **人设系统**：多个人设，JSON 配置，改完下一句生效
- **两层记忆**
  - 核心笔记：长期稳定信息，每轮带入
  - 历史记录：事件和细节，按话题检索
  - 视频通话画面会随历史保存，检索到旧事件时可附上旧画面
- **人物形象**
  - 2D 表情图
  - 8 种表情动作：平静、开心、害羞、喜欢、害怕、生气、惊喜、期待
  - 模型通过 `[表情:开心]` 等标签驱动
  - 支持左右滑动预览、按钮切换和拖动调整大小
- **主动开口**：按间隔查看最新画面，有值得说的事才主动说话
- **工具模式**：通过 DSH 子会话使用允许的工具
- **Android App**
  - 固定人物 + 视频预览舞台
  - 相机取帧、麦克风、语音播放
  - 人设和音色选择
  - 配对地址自动记忆
  - 人物表情动作和语音语气联动

## 人物表情预览

![人物表情动作预览](docs/expression-preview.png)

当前包含：平静、开心、害羞、喜欢、害怕、生气、惊喜、期待。模型回复里的 `[表情:...]` 标签会切换对应动作，同时把语气传给 TTS。

---

## 环境要求

| 组件 | 要求 |
|---|---|
| 操作系统 | Windows 10 / 11 |
| DSH | 已安装，并能在设置里管理插件 |
| Python | 3.10–3.12，安装时勾选 Add to PATH |
| Node.js | 20+，DSH 自带 runtime 即可 |
| pnpm | 可选，仅构建插件包时需要 |
| Tailscale | 手机和电脑登录同一账号，用于跨设备访问 |
| 显卡 | 可选；本地 CosyVoice2 用 NVIDIA GPU 才快，建议 8 GB 显存以上 |
| 磁盘 | 本地语音环境约 10–15 GB；只用 edge 兜底会少很多 |
| Android 构建 | JDK 17+、Android SDK、Gradle 8.7+ |

如果不安装本地语音环境，也可以把 TTS 后端切换为 `edge`，但它依赖云端服务，速度和网络有关。

---

## 安装

### 1. 获取项目

```powershell
git clone https://github.com/<你的用户名>/<仓库名>.git
cd <仓库名>
```

如果暂时不用 Git，也可以下载 ZIP 解压到任意目录，例如 `D:\her-eyes`。

### 2. 安装 DSH 插件

**方式 A：从源码目录安装**

在 DSH 的插件设置里选择：

```text
<项目目录>\plugin
```

也可以通过插件管理接口安装这个目录。

**方式 B：打包后安装**

```powershell
cd plugin
pnpm pack --pack-destination ..\dist
```

把生成的 `.tgz` 通过 DSH 插件管理器安装。

安装完成后，如果 DSH 提示需要重启，请重启一次 DSH。插件修改后必须重启 DSH 才会重新加载。

### 3. 安装本地语音环境

推荐直接在 DSH 的插件面板里操作：

1. 打开 **设置 → 她的眼睛**
2. 找到「语音环境」
3. 选择安装目录，例如 `D:\her-eyes-runtime`
4. 点击「一键安装」
5. 安装完成后点击「一键重启」

安装器会完成：

```text
复制 voice-service 源码
创建 .venv（ASR 依赖）
创建 .venv-tts（CosyVoice2 依赖）
下载 CosyVoice 源码
下载 SenseVoice / CosyVoice2 模型权重
生成 voice.config.json
```

安装时间取决于网络，可能 10–30 分钟。失败时查看：

```text
<安装目录>\install.log
```

也可以手动执行安装脚本：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\plugin\scripts\install-voice.ps1 -Root "D:\her-eyes-runtime"
```

安装完成后，启动语音服务：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "<安装目录>\start-voice.ps1"
```

如果语音环境装在项目根目录，也可以直接运行：

```powershell
.\start-voice.ps1
```

安装器会把 `start-voice.ps1` 复制到安装根目录；如果安装根目录就是项目根目录，项目根目录就会出现这个脚本（它不在源码仓库中）。

语音服务会启动两个端口：

```text
127.0.0.1:8811  主语音服务（ASR + TTS 代理）
127.0.0.1:8812  CosyVoice2（TTS）
```

### 4. 连接手机

插件网关默认只监听：

```text
127.0.0.1:8787
```

手机直接访问局域网或 Tailscale IP 通常连不上，推荐使用 Tailscale Serve 暴露 HTTPS。

**方式 A：面板启动**

在插件面板里找到「手机远程访问（Tailscale）」，点击「启动 Serve」。

**方式 B：命令行**

```powershell
tailscale serve --bg http://127.0.0.1:8787
```

然后在本机打开：

```text
http://127.0.0.1:8787/panel
```

控制台会显示当前配对码。默认配对码 10 分钟轮换，也可以在设置里固定为 6 位数字。

手机和电脑登录同一个 Tailscale 账号，然后使用：

```text
https://<电脑名>.<你的 tailnet>.ts.net
```

作为电脑地址。端口留空或填 `443`，输入控制台里的 6 位配对码。

> 配对成功后 App 会保存长期 token，地址和 token 会记住；更换地址只需要重新输入一次。

### 5. 编译 Android App

App 源码在 `app-android/`。

先设置环境变量：

```powershell
$env:JAVA_HOME = "C:\Program Files\Java\jdk-17"
$env:ANDROID_HOME = "C:\Users\<你的用户名>\AppData\Local\Android\Sdk"
$env:GRADLE_CMD = "gradle"
```

然后运行：

```powershell
.\build-apk.ps1
```

产物路径：

```text
app-android\app\build\outputs\apk\debug\dsh-bring-her-eyes-along-android-debug.apk
```

安装到手机：

```powershell
adb install -r app-android\app\build\outputs\apk\debug\dsh-bring-her-eyes-along-android-debug.apk
```

也可以用 Android Studio 打开 `app-android/` 直接运行。

App 首次打开时填写电脑地址和配对码；之后地址和 token 会自动记住。

---

## 使用

### 本机控制台

```text
http://127.0.0.1:8787/panel
```

可以查看和修改：

- 配对码和配对设备
- 人设
- 核心笔记和历史记录
- 记忆合并
- 可用音色
- 语音服务状态 / 一键安装 / 重启
- Tailscale Serve
- 主动开口开关和间隔
- 工具模式和工具白名单

### Android App

连接成功后可用：

- 文字发送
- 开关麦克风
- 播放她的语音
- 开关相机和前后镜头切换
- 单拍一帧
- 切换人设
- 切换音色
- 开关语音 / 画面
- 查看对话记录

人物形象区域固定在屏幕上方，不随下方设置区滚动。

人物形象支持：

- 点击按钮切换表情
- 左右滑动人物切换表情
- 拖动分隔条调整人物和镜头宽度
- 拖动底部横条调整舞台高度
- 调整后的尺寸会记住

### 表情动作

模型可以在回复最前面加标签：

```text
[表情:开心] 你回来啦。
```

当前支持：

```text
平静、开心、害羞、喜欢、害怕、生气、惊喜、期待
```


### 语音语气

同一个表情标签也会传给 TTS：

- 开心：轻快、兴奋
- 害羞：小声、慢一点
- 喜欢：温柔、甜甜的
- 害怕：紧张、小声
- 生气：傲娇、语速快一点
- 惊喜：意外、轻快
- 期待：开心、充满希望

CosyVoice2 使用 instruct2 指令控制语气；如果模型或参考音不适合 instruct2，会自动回退普通 zero-shot。使用 edge 兜底时会用 rate、volume、pitch 做近似。

### 记忆

每个人的记忆分成两层：

```text
$DSH_HOME/companion-eyes/data/notes/<persona>.core.md
$DSH_HOME/companion-eyes/data/notes/<persona>.history.md
```

- **核心笔记**每轮进入 prompt
- **历史记录**按当前话题检索
- 每次通话结束后由人设自己更新核心笔记并追加历史记录
- 历史记录会引用这次通话保存的画面：

```text
frames/<episodeId>/
```

在面板里可以手动查看和修改两层笔记，也可以合并两个人设的笔记和通话记录。

### 添加音色

音色文件放在：

```text
plugin/voice-service/voices/
```

每个音色包含两个文件：

```text
<音色名>.wav
<音色名>.txt
```

要求：

- 3–10 秒清晰录音
- 推荐 16 kHz 单声道 WAV
- 无明显背景噪音
- `.txt` 和 `.wav` 的实际内容一致

放进去后刷新面板或重新连接即可在 App 里选择，不需要为每个情绪单独准备一份参考音频；语气由表情标签和语音预设控制。

---

## 目录结构

```text
.
├─ plugin/                         DSH 插件
│  ├─ index.js                     Host 插件入口
│  ├─ client.js                    DSH 设置页 UI
│  ├─ src/
│  │  ├─ gateway.js                WebSocket 网关和配对
│  │  ├─ brain.js                  LLM 对话
│  │  ├─ persona.js                人设和 prompt
│  │  ├─ memory.js                 SQLite 通话记录
│  │  ├─ notes.js                  核心笔记 / 历史记录
│  │  ├─ frames.js                 视频帧存储
│  │  ├─ character.js              表情标签解析
│  │  └─ voice.js                  语音服务客户端
│  ├─ scripts/                     语音环境安装脚本
│  ├─ start-voice.ps1              语音服务启动脚本
│  └─ voice-service/               Python 语音服务源码
│     ├─ server.py                 ASR + TTS 代理
│     ├─ cosy_server.py            CosyVoice2 服务
│     ├─ style_presets.py          表情到语气的映射
│     └─ voices/                   参考音色
├─ app-android/                    Android 客户端（Kotlin）
├─ docs/                           安装和设计文档
├─ build-apk.ps1                   编译 Android APK
└─ dist/                           打包产物，不提交
```

运行时数据不在仓库里，默认在：

```text
$DSH_HOME/companion-eyes/data/
```

---

## 配置

### 插件监听地址

在 `plugin/cordis.patch.yml` 中：

```yaml
host: 127.0.0.1
port: 8787
```

默认只监听本机。不要随意改成 `0.0.0.0`，除非你明确知道这个端口会对整个局域网开放；跨设备访问推荐使用 Tailscale Serve。

### 语音服务

`plugin/voice-service/voice.config.json` 控制：

- 模型缓存位置
- ASR 模型
- ASR 设备
- TTS 后端
- CosyVoice2 模型和源码目录
- 参考音路径
- 主服务端口 / CosyVoice 端口

路径可以写相对路径，相对于安装根目录，便于整个目录迁移。

### 数据目录

记忆、人设、设置、笔记、历史画面、配对信息都存在：

```text
$DSH_HOME/companion-eyes/data/
```

其中：

```text
memory.db             通话记录
notes/                核心笔记和历史记录
frames/               通话画面
persona/              人设
settings.json         运行时设置
gateway.json          配对 token
```

这些文件不应提交到 Git。

---

## 常见问题

### 手机配对失败

优先确认：

1. 插件网关已经启动，监听 `127.0.0.1:8787`
2. Tailscale Serve 已启动
3. 手机和电脑在同一 Tailscale 账号下
4. App 地址填的是 `https://<电脑名>.<tailnet>.ts.net`，不是局域网 IP 或 Tailscale IP

命令：

```powershell
tailscale serve status
```

### TTS 没有声音

先看语音服务是否就绪：

```powershell
Invoke-RestMethod http://127.0.0.1:8811/health
```

如果 `asr.ready` 或 `tts.ready` 为 false，查看安装目录下的 `.tmp/cosy-run-err.txt`、`.tmp/voice-run-err.txt` 和 `install.log`。

### CosyVoice2 爆内存 / CUDA 报错

- 确认 ASR 使用 CPU：`asrDevice: cpu`
- 关闭其他占用显存的程序
- 重启语音服务后再试；第一次推理会触发 CUDA 预热，可能明显偏慢

### 语音服务会不会多份占用空间

- `plugin/voice-service` 是仓库里的语音服务源码，打包时会原样进入插件包
- `node_modules/.../dsh-bring-her-eyes-along` 指向 `plugin`，不是第三份
- `.venv`、`.venv-tts`、`models` 只在安装目录中，不进入 npm 包

### 为什么网关默认只监听 127.0.0.1

避免把控制台和网关暴露到局域网。手机远程访问通过 Tailscale Serve 提供 HTTPS，同时保持默认监听本机。

---

## 隐私与发布注意

- **不要提交运行时数据**：`.state/`、`gateway.json`、`settings.json`、`memory.db`、`notes/`、`frames/`、日志和个人语音参考音。
- **不要把配对 token 放进 README、截图或公开聊天**。token 一旦泄露，持有者可以控制网关。
- **Tailscale Serve 只对 tailnet 可见**，不要配置成公网 Funnel，除非你明确理解风险。
- 仓库中的 `.gitignore` 已默认排除模型、虚拟环境、日志、数据库、本机素材和运行时目录。
- 推荐用 Git 提交到 GitHub，让 `.gitignore` 生效；如果直接上传 ZIP，请手动排除 `.venv*`、`models`、`.tmp`、`dist`、根目录旧的 `voice-service/`、`STATUS.md`、`PLAN.md`、`voice-start.log` 和本机图片。
- 如果使用自己的照片或录音作为人物图 / 参考音色，请确认你有权公开和分发；仓库里的示例人物图和合成参考音仅用于演示。
- 本地模型（CosyVoice2、SenseVoice）有自己的开源许可，下载和使用前请阅读对应项目条款。

---

## 开发与测试

Node 核心测试：

```powershell
node plugin\tools\test-core.js
```

Python 语法检查：

```powershell
python -m py_compile plugin\voice-service\server.py plugin\voice-service\cosy_server.py plugin\voice-service\style_presets.py
```

构建插件包：

```powershell
cd plugin
pnpm pack --pack-destination ..\dist
```

构建 Android APK：

```powershell
.\build-apk.ps1
```

`plugin/voice-service` 是仓库里的唯一语音服务源码；`plugin/scripts/prepack.mjs` 会在打包前检查它和 `plugin/start-voice.ps1`。

---

## 已知限制

- 启动脚本按 Windows PowerShell 编写，其他系统需要自行移植。
- 语音服务依赖本地 Python 环境；首次安装和首次 TTS 预热会较慢。
- 没有回声消除，免提时可能被自己的声音触发打断。
- 音频没有完整的抖动缓冲，网络不稳定的情况下可能卡顿。
- Android App 还没有前台服务和后台保活，切到后台可能被系统回收。
- 人物形象目前是 2D 图片 + 动作动画，不是 Live2D/Spine 骨骼模型。
- 网关鉴权只有配对 token，没有内置 TLS；跨设备请使用 Tailscale Serve。

---

## 许可

本项目使用 Apache-2.0 许可，详见 [LICENSE](LICENSE)。

本项目是独立实验项目，与 DSH、DeepSeek、Tailscale、CosyVoice2、SenseVoice 等官方无关联。第三方模型和依赖的许可请分别参考其项目。
