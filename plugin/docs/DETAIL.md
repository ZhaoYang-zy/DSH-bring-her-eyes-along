# Bring_Her_Eyes_Along

把手机变成她的眼睛。插件在 DSH 进程内另起一个监听端口（默认 `127.0.0.1:8787`），
手机 App 或浏览器测试页通过它和这里通话。

**当前状态：可用原型。** 配对 / 文本 / 音频 / 相机帧、人设、记忆、真实对话、语音闭环、
视觉、打断、主动开口、工具调用都已接上。逐轮实测和已知问题见仓库根目录的 `STATUS.md`。

## 能力

- **配对**：6 位配对码换长期 token；可在设置里固定 6 位配对码（永久有效），未设置时 10 分钟轮换；同一 IP 每分钟最多试 5 次。
  token 存在插件目录的 `.state/gateway.json`。
- **通话通道**：`/ws` 上的 WebSocket。文本帧是 JSON 控制消息，二进制帧承载音频和相机帧。
- **人设**：多个人设保存在 `persona/presets/*.json`，当前人设镜像在 `persona/active.json`。
  改完下一次拼 prompt 立刻生效，不用重启；切换人设后新通话使用新的人设。
- **记忆（两层）**：每个人设有
  `notes/<personaId>.core.md`（核心笔记，长期稳定的事实/偏好/关系/约定，每轮注入 prompt）和
  `notes/<personaId>.history.md`（历史记录，更早的事件和细节，聊天时按当前话题检索）。
  每次连接是一个 episode，逐轮记 `turn` 存在 `memory.db`（SQLite）；
  挂断后由该人设更新核心笔记并追加一条历史记录。历史记录会引用 `frames/<episodeId>/` 下的通话画面，
  检索命中时会把对应旧画面一并带回模型。旧版 `memory_item` 结构化条目会迁移成核心笔记，原数据保留。
  面板可以查看/修改两层笔记，也支持把一个人设的笔记、历史和记忆合并到另一个。
- **音色**：cosyvoice 时优先问运行中的 CosyVoice 服务 `/health.voices`，服务没起就扫
  `cosyRef` 所在目录的 `*.wav`；每个 `<name>.wav` 一个音色，同名 `.txt` 是参考转写，
  缺转写会在下拉里标「缺转写」。edge 后端用内置的云端音色 ID。
  模型回复里的表情标签会同时传给 TTS 作为语气：cosyvoice 用 instruct2 + 轻微语速变化，
  edge 兜底用 rate/volume/pitch 近似；语气和人物动作使用同一套 id。
- **大脑**：默认走 DSH 的 LLM 路由（`deepseek-official/deepseek-flash`），一次流式请求——电话要的是首字快。
  打开「允许调用工具」后改走 DSH 的 agent：一通电话建一个子会话（`ctx.agents.create`），
  工具白名单用 `ctx.tools.restrict({ allow })`，档位用 `GEARS` 的 `reasoningEffort`；
  agent 不可用 / 超时会自动退回一次性请求。
- **测试页**：浏览器打开 `http://<主机>:8787/`，可以配对、发文字、发测试音、开麦克风、拍一帧。
- **控制台**：`http://127.0.0.1:8787/panel`。看配对码、在线会话、记忆统计，改人设并立刻生效。
  配对码只对本机（127.0.0.1）显示，从局域网打开只看到状态。
- **DSH 内的面板**：两个入口指向同一个组件——
  左下角 **设置 → Bring_Her_Eyes_Along**（`settings.section`），以及 **设置 → 插件 → Bring_Her_Eyes_Along** 的详情页（`plugins.bundle.config`）。
  显示网关/大脑/语音状态、配对码，可开关"说话"、换音色、改人设、看通话记录。与浏览器版 `/panel` 共用同一套接口。
- **手机 App / 浏览器测试页**：连接后通过 `ready` / `catalog` 拿到人设列表、当前人设和可用音色；
  可发送 `select-persona` 切换人设，发送 `settings` 调整语音开关、音色、主动开口开关与间隔。
- **人物形象**：模型可在回复最前面写 `[表情:开心]` 这类标签（可用：平静、开心、害羞、喜欢、害怕、生气、惊喜、期待）。
  插件解析标签、从回复文本里移除，并通过 `character` 消息发给手机 App；App 按动作播放底图动画、图标和文字标签。
- **健康检查**：`GET /api/health`。

## 接口

| 路径 | 说明 |
|---|---|
| `GET /` | 手机端测试页 |
| `GET /panel` | 本机控制台 |
| `GET /api/health` | 存活与统计 |
| `GET /api/info` | 名字与协议版本（不含配对码） |
| `POST /api/pair` | `{code, device}` → `{token}`，同 IP 每分钟 5 次 |
| `GET /api/panel/summary` | 面板数据；配对码仅本机可见 |
| `POST /api/panel/persona` | 只允许本机；增量改人设 |
| `POST /api/panel/persona/select` | 只允许本机；切换当前人设 |
| `POST /api/panel/persona/create` | 只允许本机；新建并切换到新人设 |
| `POST /api/panel/memory/merge` | 只允许本机；`{from, to, keepSource}` 合并人设记忆 |
| `POST /api/panel/notes` | 只允许本机；保存当前人设的 `{core, history}` 两层笔记 |
| `POST /api/settings` | 只允许本机；语音/画面开关、音色、语音地址、工具模式/档位/白名单 |
| `GET /api/tools` | 只允许本机；列出子会话可用的工具（`name` / `description` / `group` / `danger`），面板勾选用 |
| `GET /api/calls` | 只允许本机；通话记录列表，`?id=` 取某一通的逐条 `turn` |
| `GET /api/serve` | 只允许本机；读 `tailscale serve status` |
| `POST /api/serve/start` | 只允许本机；`tailscale serve --bg`，失败返回 `enableUrl` |
| `POST /api/serve/stop` | 只允许本机；`tailscale serve reset` |
| `GET /api/probe` | 只允许本机；`?agent=1` 会真建一个子会话跑一轮，返回 agent 形状和回复 |

## 怎么用

1. 在 **Plugins** 里确认「Bring_Her_Eyes_Along」已启用。
2. 手机和电脑接入同一个 Tailscale 网络。
3. 浏览器打开 `http://<电脑 Tailscale IP>:8787/`，输入控制台里的配对码。
4. 手机浏览器要用麦克风和相机时必须是 HTTPS（用 `tailscale serve https / http://127.0.0.1:8787`），
   或者改用 Android App——原生 App 没有这个限制。

## 配置

```yaml
- id: companion-eyes
  name: 'dsh-bring-her-eyes-along'
  config:
    host: 127.0.0.1      # 要让手机连，改成 Tailscale 网段的地址
    port: 8787
    provider: deepseek-official
    model: deepseek-flash
    personaDir: <默认插件目录/persona>
    memoryPath: <默认插件目录/.state/memory.db>
```

## 限制

- 端口对绑定地址上的任何客户端开放；鉴权只有 token 一层，没有 TLS。出公网务必走 Tailscale 或 HTTPS 反向代理。
- 音频格式固定 16 kHz / 单声道 / Int16LE；帧格式固定 JPEG，长边上限 1024。
- 工具模式依赖 profile 里有 `standard` preset；没有 preset 或白名单名字写错时会自动退回一次性请求。
- `maxToolRounds` 目前只是写进人设的软预算，agent 循环没有硬步数上限（45 秒超时是硬闸）。
- 子会话持久化：真实通话的 `session.v4.jsonl.zstd` 默认保留在
  `<DSH_HOME>/.dsh/sessions/<cwd slug>/<sessionId>/`；`selftest` / `tool-list` 探针会话用完即删。
- 语音服务停止走 `scripts/stop-voice.ps1`（`netstat` + `.voice-pids.json` + venv 路径匹配），
  不依赖 WMI；`start-voice.ps1` 检测到端口已在监听会直接退出，避免重复启动。
- Windows 上 CPython 的 `platform` 会探测 WMI；WMI 卡住时 `import torch` 会永久挂起。
  语音服务在导入 torch 前禁用了这个可选探测，启动不再依赖 WMI。
- 插件通过 profile 的 `link:` 安装时，安装根目录用 `realpath` 解析；面板里的「语音模型」路径应与
  `start-voice.ps1` 指向同一份 `voice.config.json`，否则会出现“下拉有音色、服务找不到”的分叉。
- 改插件代码后要**开关一次 bundle**（插件管理器里关再开）才会重新加载 `src/*.js`；只改文件不生效。
