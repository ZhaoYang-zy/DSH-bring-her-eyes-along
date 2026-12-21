# 从源码安装

适用于想改代码、或者 npm 上还装不到的时候。

## 前置

| 需要 | 说明 |
|---|---|
| DSH | 能打开「设置 → Plugins」 |
| Python 3.10–3.12 | **勾选 Add to PATH**，安装器要用 |
| Node 20+ | DSH 自带 |
| 磁盘 | 约 12 GB（两个 venv 约 10 GB + 模型 6.3 GB，有重叠） |
| GPU | 非必需，但本地 TTS 用 GPU 才快（8 GB 显存够） |

## 1. 拿到代码

```powershell
git clone https://github.com/<你的用户名>/her-eyes.git D:\her-eyes
```

没有 git 就下载 ZIP 解压，效果一样（只是以后更新麻烦）。

## 2. 装进 DSH

**方式 A：界面**

设置 → Plugins → **Add plugin** → 选 `D:\her-eyes\plugin` 这个目录。

**方式 B：命令行 / 对话**

让 agent 执行 `plugin_manager` 的 `install_bundle`，`target` 填：

```
D:\her-eyes\plugin
```

装完在 Plugins 里能看到「她的眼睛」，图标是条胖鱼。

## 3. 装语音环境

打开 **设置 → 她的眼睛** → 「语音环境」：

1. 安装目录默认是 `$DSH_HOME/companion-eyes/runtime`，可以改成任意盘（比如 `D:\her-eyes-runtime`）
2. 点 **一键安装**，等 10–30 分钟（取决于网速，torch 就 2.5 GB）
3. 装完点 **一键重启**，两个状态点变绿

安装器会做：

```
复制 voice-service 源码
建 .venv（ASR）       → pip install -r requirements.txt
建 .venv-tts（TTS）   → torch + CosyVoice 依赖 + 版本回锁
下载 CosyVoice 源码   → GitHub（失败可手动放到 .tmp\CosyVoice-main）
下载模型             → ModelScope（SenseVoice 0.9 GB + CosyVoice2 5.4 GB）
写 voice_config      → 相对路径，整个目录可迁移
```

失败时看 `<安装目录>\install.log`，最后一行 `FAIL|步骤|原因` 就是卡点。

## 4. 连手机

1. 手机装 **Tailscale**，和电脑登录同一账号，打开开关
2. 电脑执行：

```powershell
tailscale serve --bg http://127.0.0.1:8787
```

3. 控制台 `http://127.0.0.1:8787/panel` 看 6 位配对码
4. 手机浏览器打开 `https://<电脑名>.<tailnet>.ts.net/`，输配对码

手机浏览器必须 HTTPS，否则拿不到麦克风和相机权限——这就是要 `tailscale serve` 的原因。

### 用 Android App（可选）

App 源码在 `app-android/`，需要自己编译（JDK 17+ + Android SDK + Gradle 8.7+）：

```powershell
.\build-apk.ps1
# 产物：app-android\app\build\outputs\apk\debug\dsh-bring-her-eyes-along-android-debug.apk
adb install -r app-android\app\build\outputs\apk\debug\dsh-bring-her-eyes-along-android-debug.apk
```

App 的地址栏填 `https://<电脑名>.<tailnet>.ts.net`，端口留空（自动走 443 + wss）。

## 更新

```powershell
git pull
```

然后重启 DSH（插件代码在启动时加载），面板里点「一键重启」让语音服务用新配置。

## 目录结构

```
her-eyes/
├─ plugin/                DSH 插件（装这个目录）
│  ├─ index.js            Host 插件入口
│  ├─ src/                网关、大脑、记忆、人设、安装器
│  ├─ scripts/            install-voice.ps1（安装器）+ prepack.mjs
│  ├─ client.js           设置页 UI
│  └─ voice-service/      Python：ASR 主服务 8811 + CosyVoice2 8812
├─ app-android/           Android 客户端（Kotlin，零第三方依赖）
├─ start-voice.ps1        启动脚本（读 voice.config.json）
├─ build-apk.ps1          编译 APK
└─ dist/                  打包产物（git 不跟踪）
```

运行时数据不在仓库里，在：

```
$DSH_HOME\companion-eyes\
├─ bootstrap.json         数据目录/安装目录的配置
├─ data\                  记忆、人设、设置、配对 token
└─ runtime\               语音环境（venv + 模型），如果没改安装目录
```

## 常见问题

**装完两个点不绿**
看 `$DSH_HOME\companion-eyes\data\service-start.log`，和 `<安装目录>\.tmp\cosy-run-err.txt`。

**CosyVoice 起不来**
8 GB 显存同时跑 ASR 和 TTS 会 OOM。安装器默认让 ASR 走 CPU（`asrDevice: cpu`），如果被改过，在面板「语音模型」里改回 CPU。

**没有 GPU 能用吗**
能。把 `asrDevice` 设 `cpu`（默认），`ttsBackend` 换成 `edge`（云端，免费但需要联网，且是 GPL 依赖）。本地 CosyVoice 在纯 CPU 上大约 10–20 秒一句，不建议。
