# 她的眼睛 · Android 客户端 v0.1

配合 DSH 插件 `dsh-bring-her-eyes-along` 使用。手机先和电脑处在同一个 Tailscale 网络。

## 现在的功能

- 配对：输入电脑地址 + 6 位配对码，换到长期 token 并记住
- 电脑地址：输入一次即自动保存，下次打开 App 自动填回
- 连接：WebSocket + token，断线手动重连
- 文字：发一句，收她一句（带服务端往返耗时）
- 麦克风：16 kHz / 单声道 / PCM16，20 ms 一包发上去
- 播放：把服务端回来的 PCM16 直接写进 AudioTrack
- 相机：Camera2 预览 + 定时抽帧，支持单拍和前后镜头切换
- 人设：读取服务端人设列表，可在手机上切换当前人设
- 声音：语音开关、音色选择、主动开口开关与间隔（3–3600 秒）
- 界面：深色卡片布局，全屏背景使用插件图标图片
- 固定舞台：顶部人物形象和视频预览不随下方设置区滚动，始终留在屏幕里
- 表情预览：左右滑动人物即可切换表情动作，也可以点下方按钮
- 尺寸调整：拖动人物与镜头之间的分隔条调整宽度，拖动舞台底部横条调整高度
- 人物形象：显示参考人物图，支持平静/开心/害羞/喜欢/害怕/生气/惊喜/期待等表情动作和动态效果，模型可通过回复标签调用，App 内也可手动切换

## 为什么一个第三方依赖都没有

不用 OkHttp、不用 Compose、不用 AndroidX。WebSocket 客户端（[WsClient.kt](app/src/main/java/dev/eyes/app/WsClient.kt)）、
音频采集与播放都用平台 API 自己写。目的只有一个：**第一次编译时尽量少的变量**。

代价是要自己维护握手、掩码、分片这些细节；已经按 RFC 6455 实现，并且和浏览器测试页打的是同一套协议。

## 构建

```bash
# 需要 JDK 17 和 Android SDK（compileSdk 34）
cd app-android
gradle assembleDebug
# 产物：app/build/outputs/apk/debug/dsh-bring-her-eyes-along-android-debug.apk
adb install -r app/build/outputs/apk/debug/dsh-bring-her-eyes-along-android-debug.apk
```

首次构建会从 Google/Maven 下载 AGP 和 Kotlin 插件（约 300 MB）。

## 文件

| 文件 | 职责 |
|---|---|
| `MainActivity.kt` | 全部界面与交互（纯代码布局，没有 XML） |
| `CameraCapture.kt` | Camera2 预览、定时抓帧、前后镜头切换 |
| `EyesClient.kt` | 协议层：hello / ready / text / reply / 音频分包 |
| `WsClient.kt` | 最小 WebSocket 客户端（RFC 6455） |
| `AudioCapture.kt` | AudioRecord 采集 16 kHz PCM16 |
| `AudioPlayer.kt` | AudioTrack 流式播放 |
| `Pairing.kt` | POST /api/pair 换 token |
| `Prefs.kt` | 记住地址和 token |

## 已知限制

- 明文 `http/ws`（`usesCleartextTraffic=true`），只适合 Tailscale 内网。
- 没有回声消除、没有打断；免提时她会被自己的声音触发。
- 音频没有抖动缓冲，网络抖动会卡顿。
- 前台服务没做，切到后台可能被系统回收。
