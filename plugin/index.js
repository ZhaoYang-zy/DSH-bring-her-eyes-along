// 「她的眼睛」Host 插件。
// 在 DSH 进程内起一个独立监听（默认 8787），手机通过它和这里通话。
// 不碰 DSH 自己的 Web 端口，避免把整个 GUI 暴露到局域网。

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { appendFileSync, mkdirSync, existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { Gateway } from './src/gateway.js';
import { Memory } from './src/memory.js';
import { NotesStore } from './src/notes.js';
import { FrameStore } from './src/frames.js';
import { PersonaStore, buildSystemPrompt } from './src/persona.js';
import { createBrain, observe as observeScene } from './src/brain.js';
import { createCallAgents } from './src/call-agent.js';
import { VoiceClient } from './src/voice.js';
import { Settings, TTS_VOICES, FRAME_PRESETS, GEARS } from './src/settings.js';
import { updateNotes } from './src/extract.js';
import { DataDir } from './src/datadir.js';
import { VoiceConfig, defaultVoiceConfig } from './src/voiceconfig.js';
import { Installer } from './src/installer.js';
import { probeServices, probeToolCall, probeTools, probeMessageShapes, probeSubagents, probeReplay } from './src/probe.js';

// 插件可能通过 profile 的 link: 别名声进来（Windows 上是 junction）。
// 用真实路径做语音环境探测，否则会把 node_modules\dsh-bring-her-eyes-along 当成安装根目录，
// 面板就会去读插件包里那份没有模型的 voice.config.json。
const hereRaw = dirname(fileURLToPath(import.meta.url));
let here = hereRaw;
try {
  here = realpathSync(hereRaw);
} catch {}

/** 把每一轮的关键事实写进 vision.log，方便排查"她到底看没看见"。 */
function traceVision(record) {
  try {
    const dir = globalThis.__eyesStateDir ?? join(here, '.state');
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'vision.log'), JSON.stringify({ at: new Date().toISOString(), ...record }) + '\n');
  } catch {}
}

function noteTime(ms) {
  const d = new Date(ms);
  const pad = (value) => String(value).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const name = 'companion-eyes';

// Cordis 要求先声明依赖才能读 ctx.llm，否则抛 "cannot get property 'llm' without inject"。
// llm 在 dsh-base 里总是存在；agents 也在 base 里，子会话靠它建。
export const inject = ['llm', 'attachments', 'agents'];

export function apply(ctx, config = {}) {
  const host = config.host ?? '127.0.0.1';
  const port = Number(config.port ?? 8787);
  const provider = config.provider ?? 'deepseek-official';
  const model = config.model ?? 'deepseek-flash';

  // 数据目录：程序可能装在 node_modules（升级会覆盖），数据必须独立
  const dataDir = new DataDir({ explicit: config.dataDir ?? null });
  dataDir.migrateFrom(join(here, '.state'), join(here, 'persona'));
  const stateDir = config.stateDir ?? dataDir.dir;
  const personaDir = config.personaDir ?? join(dataDir.dir, 'persona');

  // ---- 语音环境位置（可随安装/改目录而变，所以都用 let + refresh 重算）----
  // 安装根目录：显式配置 > 面板里存过的 > 从"已装好的 voice-service"推断
  function looksInstalled(root) {
    return Boolean(root) &&
      (existsSync(join(root, '.venv', 'Scripts', 'python.exe')) ||
        existsSync(join(root, '.venv', 'bin', 'python'))) &&
      existsSync(join(root, 'models'));
  }

  // 显式配置 / 面板里存过的值只在"真的装好了"时采用；
  // 否则忽略旧的错误路径（比如历史上指到了 node_modules 里的包副本）。
  const storedRoot = config.installRoot ?? dataDir.get('installRoot') ?? null;
  let installRoot = storedRoot && looksInstalled(storedRoot) ? storedRoot : null;
  if (!installRoot) {
    const guess = [join(here, '..', 'voice-service'), join(here, 'voice-service'), join(dataDir.dir, 'voice-service')]
      .find((dir) => looksInstalled(join(dir, '..')));
    installRoot = guess ? join(guess, '..') : join(dataDir.root, 'runtime');
  }

  let voiceDir = join(dataDir.dir, 'voice-service');
  let voiceConfig = null;
  let startVoiceScript = null;
  const cosyUrl = config.cosyUrl ?? 'http://127.0.0.1:8812';
  /** 音色列表缓存：backend 一起存，避免切后端后还拿上一份。 */
  let voiceCache = { at: 0, backend: null, voices: null };

  /**
   * 重新解析"语音在哪"。装完环境、改了安装目录之后必须调它，
   * 否则面板和启动脚本还指着旧路径。
   */
  function refreshVoicePaths() {
    const candidates = [
      config.voiceDir,
      join(installRoot, 'voice-service'),
      join(here, '..', 'voice-service'),
      join(here, 'voice-service'),
      join(dataDir.dir, 'voice-service'),
    ]
      .filter(Boolean)
      .filter((dir) => existsSync(dir));

    // 优先"已经装好"的那份（旁边有 .venv），其次包内那份
    voiceDir =
      candidates.find((dir) =>
        existsSync(join(dir, '..', '.venv', 'Scripts', 'python.exe')) ||
        existsSync(join(dir, '..', '.venv', 'bin', 'python')))
      ?? candidates[0]
      ?? join(installRoot, 'voice-service');

    voiceConfig = new VoiceConfig(
      config.voiceConfigPath ?? join(voiceDir, 'voice.config.json'),
      defaultVoiceConfig(voiceDir),
    );

    startVoiceScript =
      config.startVoiceScript
      ?? [
        join(installRoot, 'start-voice.ps1'),
        join(here, 'start-voice.ps1'),
        join(here, '..', 'start-voice.ps1'),
        join(voiceDir, '..', 'start-voice.ps1'),
        join(voiceDir, 'start-voice.ps1'),
      ].find((file) => existsSync(file))
      ?? null;

    // 目录/配置可能换了，音色列表下次重新问服务或扫目录
    voiceCache = { at: 0, backend: null, voices: null };
    return { voiceDir, configPath: voiceConfig.file, startVoiceScript };
  }

  const logger = (...args) => {
    try {
      ctx.logger?.info?.(...args);
    } catch {}
    console.log('[companion-eyes]', ...args);
  };

  const personaStore = new PersonaStore(personaDir);
  const memory = new Memory(config.memoryPath ?? join(stateDir, 'memory.db'), {
    defaultPersonaId: personaStore.get().id,
  });
  const notesStore = new NotesStore(config.notesDir ?? join(stateDir, 'notes'));
  const frameStore = new FrameStore(config.framesDir ?? join(stateDir, 'frames'));
  const settings = new Settings(join(stateDir, 'settings.json'));
  globalThis.__eyesStateDir = stateDir;

  // 旧版的结构化长期记忆迁到每个人设的笔记本；已有笔记文件的人设不覆盖。
  try {
    for (const persona of personaStore.list()) {
      if (notesStore.exists(persona.id)) continue;
      const items = memory.recentItems(500, persona.id);
      if (!items.length) continue;
      const lines = [...items]
        .reverse()
        .map((item) => `- ${String(item.text ?? '').replace(/\s+/g, ' ').trim()}`)
        .filter((line) => line.length > 2);
      if (!lines.length) continue;
      notesStore.setCore(persona.id, `# 我的笔记\n\n${lines.join('\n')}`);
    }
  } catch (err) {
    logger(`旧记忆迁移到笔记失败：${err?.message ?? err}`);
  }

  // llm 通过 inject 声明后可以直接读；万一没注入也退回回声，不让插件崩
  let llm = null;
  try {
    llm = ctx.llm ?? null;
  } catch (err) {
    logger(`llm 不可用，进入回声模式：${err?.message ?? err}`);
  }
  // 把手机传来的 JPEG 存成 DSH 的图片附件，模型请求里用 attachment 引用
  let saveImage = null;
  try {
    const attachments = ctx.attachments;
    if (attachments?.saveImage) {
      saveImage = (bytes) =>
        attachments.saveImage({
          data: new Uint8Array(bytes),
          mediaType: 'image/jpeg',
          name: 'phone-frame.jpg',
        });
    }
  } catch (err) {
    logger(`附件服务不可用，视觉会退化为纯文字：${err?.message ?? err}`);
  }

  // 列工具时的兜底：拿全局 Host 工具（preset 里的工具靠临时子会话组装出来）
  let toolsService = null;
  try {
    ctx.inject(['tools'], (scoped) => {
      toolsService = scoped.tools;
    });
  } catch (err) {
    logger(`tools 服务不可用，工具列表会退化成空：${err?.message ?? err}`);
  }

  // 探针会话清理要用 sessionPersistence 找文件位置；拿不到就只跳过清理
  let sessionPersistenceService = null;
  try {
    ctx.inject(['sessionPersistence'], (scoped) => {
      sessionPersistenceService = scoped.sessionPersistence;
    });
  } catch (err) {
    logger(`sessionPersistence 不可用，探针会话不会自动清理：${err?.message ?? err}`);
  }

  // 一通电话一个子会话：agentMode 开着时，她的回复走 DSH 的 agent 循环。
  const callAgents = createCallAgents({
    agents: ctx.agents,
    llm,
    provider,
    model,
    personaStore,
    memory,
    notesStore,
    settings,
    buildSystemPrompt,
    cwd: join(stateDir, 'calls'),
    getGlobalTools: () => toolsService?.schemas?.() ?? [],
    getPersistence: () => sessionPersistenceService,
    logger,
  });

  // 上一次运行留下的 selftest / tool-list 探针会话，等服务注入完成后再清
  setTimeout(() => {
    callAgents.cleanupProbeSessions().catch(() => {});
  }, 1500);

  const brain = createBrain({
    llm,
    personaStore,
    memory,
    notesStore,
    frameStore,
    provider,
    model,
    saveImage,
    logger,
    agentReply: (args) => callAgents.reply(args),
  });

  /** sessionId -> episodeId */
  const episodes = new Map();
  const lastFrameSave = new Map();
  const FRAME_SAVE_INTERVAL_MS = 10_000;

  /**
   * 挂断后让这个 episode 所属的人设自己更新笔记。
   * 异步跑，失败只记日志，不影响通话记录。
   */
  async function distill(episodeId) {
    const turns = memory.recentTurns(episodeId, 40);
    const personaId = memory.personaOfEpisode(episodeId) ?? personaStore.get().id;
    const persona = personaStore.getById(personaId) ?? personaStore.get();
    const frames = frameStore.list(episodeId);
    const startedAt = memory.getEpisode(episodeId)?.startedAt ?? Date.now();
    if (turns.length < 2) {
      if (frames.length) {
        notesStore.appendHistory(
          personaId,
          `## ${noteTime(startedAt)} · 通话 #${episodeId}\n这次没有留下对话，只有画面。\n画面：frames/${episodeId}/（${frames.length} 帧）`,
        );
      }
      return;
    }
    const existingCore = notesStore.getCore(personaId);

    const result = await updateNotes({
      llm,
      provider,
      model,
      persona,
      turns,
      existingCore,
      logger,
    });
    let coreUpdated = false;
    let historyAdded = false;
    if (result) {
      if (result.summary) memory.endEpisode(episodeId, result.summary);
      if (typeof result.core === 'string' && result.core.trim()) {
        notesStore.setCore(personaId, result.core);
        coreUpdated = true;
      }
      const historyParts = [];
      if (result.summary) historyParts.push(result.summary);
      if (result.historyEntry && result.historyEntry.trim()) historyParts.push(result.historyEntry.trim());
      const historyBody = historyParts.join('\n').trim();
      if (historyBody || frames.length) {
        const frameLine = frames.length
          ? `\n画面：frames/${episodeId}/（${frames.length} 帧）`
          : '';
        notesStore.appendHistory(
          personaId,
          `## ${noteTime(startedAt)} · 通话 #${episodeId}\n${historyBody || '（这次没有文字记录）'}${frameLine}`,
        );
        historyAdded = true;
      }
    } else if (frames.length) {
      notesStore.appendHistory(
        personaId,
        `## ${noteTime(startedAt)} · 通话 #${episodeId}\n（这次没有生成文字记录）\n画面：frames/${episodeId}/（${frames.length} 帧）`,
      );
      historyAdded = true;
    }
    logger(
      `记笔记：${persona.name}${coreUpdated ? ` 核心笔记已更新（${result.core.length} 字）` : ' 核心笔记未变'}`
      + `${historyAdded ? ` · 追加历史记录${frames.length ? `（${frames.length} 帧画面）` : ''}` : ''}`
      + `${result?.summary ? ` · ${result.summary}` : ''}`,
    );
    traceVision({
      kind: 'notes',
      episodeId,
      personaId,
      summary: result?.summary ?? null,
      coreUpdated,
      historyAdded,
      frames: frames.length,
    });
  }

  // 本地语音服务：不在时整条音频链路自动退回"原样回声"，文字通话不受影响
  const voice = config.voice === false
    ? null
    : new VoiceClient({ baseUrl: config.voiceUrl ?? 'http://127.0.0.1:8811', logger });

  if (voice) {
    voice
      .health(1500)
      .then((h) => logger(`语音服务：ASR ${h.asr?.ready ? '就绪' : '未就绪'} · TTS ${h.tts?.backend ?? '无'} · CUDA ${h.cuda}`))
      .catch(() => logger('语音服务未启动（音频会回声，文字通话正常）'));
  }

  let voiceRefresh = null;

  /** 扫目录兜底：每个 <name>.wav 是一个音色，同名 .txt 是它的转写。 */
  function scanVoiceChoices() {
    const cfg = voiceConfig.get();
    try {
      const voicesDir = cfg.cosyRef ? dirname(cfg.cosyRef) : join(voiceDir, 'voices');
      const files = readdirSync(voicesDir).filter((file) => file.toLowerCase().endsWith('.wav'));
      if (!files.length) return TTS_VOICES;
      return files.map((file) => {
        const id = file.replace(/\.wav$/i, '');
        let hasPrompt = false;
        try {
          hasPrompt = readFileSync(join(voicesDir, `${id}.txt`), 'utf8').trim().length > 0;
        } catch {}
        return {
          id,
          label: `${id} · 本地录音${hasPrompt ? '' : '（缺转写）'}`,
          missingPrompt: !hasPrompt,
        };
      });
    } catch {
      return TTS_VOICES;
    }
  }

  /**
   * 问运行中的 CosyVoice 服务它到底认识哪些音色；服务没起就退回扫目录。
   * /health 的 voices 来自服务端 list_voices()，带 prompt（缺 .txt 时为空）。
   */
  async function refreshVoiceChoices() {
    if (voiceRefresh) return voiceRefresh;
    voiceRefresh = (async () => {
      const cfg = voiceConfig.get();
      if (cfg.ttsBackend !== 'cosyvoice') {
        voiceCache = { at: Date.now(), backend: cfg.ttsBackend, voices: TTS_VOICES };
        return TTS_VOICES;
      }
      try {
        const res = await fetch(`${cosyUrl}/health`, { signal: AbortSignal.timeout(800) });
        if (res.ok) {
          const data = await res.json();
          const voices = Array.isArray(data?.voices) ? data.voices : [];
          if (voices.length) {
            const list = voices.map((item) => {
              const id = String(item.id);
              return {
                id,
                label: `${id} · 本地录音${item.prompt ? '' : '（缺转写）'}`,
                missingPrompt: !item.prompt,
              };
            });
            voiceCache = { at: Date.now(), backend: 'cosyvoice', voices: list };
            return list;
          }
        }
      } catch {
        // 服务没起就走下面的目录扫描
      }
      const scanned = scanVoiceChoices();
      voiceCache = { at: Date.now(), backend: 'cosyvoice', voices: scanned };
      return scanned;
    })().finally(() => {
      voiceRefresh = null;
    });
    return voiceRefresh;
  }

  /**
   * 面板和 #speak 用的同步列表：缓存 15 秒内直接用；
   * 过期就先返回目录扫描，同时后台问一次服务，下次请求换成服务端结果。
   */
  function voiceChoices() {
    const cfg = voiceConfig.get();
    if (cfg.ttsBackend !== 'cosyvoice') return TTS_VOICES;
    if (voiceCache.backend === 'cosyvoice' && voiceCache.voices && Date.now() - voiceCache.at < 15_000) {
      return voiceCache.voices;
    }
    refreshVoiceChoices().catch(() => {});
    return scanVoiceChoices();
  }

  /** 直接 TCP 探测端口，不走 WMI（Get-NetTCPConnection/tasklist 在系统卡的时候会挂） */
  function portOpen(port) {
    return new Promise((resolve) => {
      const socket = net.connect({ host: '127.0.0.1', port });
      const finish = (value) => {
        socket.destroy();
        resolve(value);
      };
      socket.setTimeout(500);
      socket.once('connect', () => finish(true));
      socket.once('timeout', () => finish(false));
      socket.once('error', () => finish(false));
    });
  }

  async function portsInUse(ports) {
    const results = await Promise.all(ports.map((p) => portOpen(p)));
    return results.some(Boolean);
  }

  function noteService(line) {
    try {
      appendFileSync(
        join(stateDir, 'service-start.log'),
        `[${new Date().toISOString()}] ${line}\n`,
      );
    } catch {}
  }

  function startVoiceServices() {
    if (!startVoiceScript) throw new Error('找不到 start-voice.ps1');
    noteService(`启动：${startVoiceScript}`);
    // 注意：不能用 detached —— 在 DSH 进程里 detached 的子进程会瞬间退出（实测 code=1/0 都是假退出）
    const child = spawn(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', startVoiceScript],
      { windowsHide: true, stdio: 'ignore' },
    );
    noteService(`spawn pid=${child.pid}`);
    child.on('error', (err) => noteService(`spawn 失败：${err?.message ?? err}`));
    child.on('exit', (code, signal) => noteService(`脚本退出 code=${code} signal=${signal}`));
    child.unref();
    return { pid: child.pid, log: join(stateDir, 'service-start.log') };
  }

  function stopVoiceServices() {
    // 旧实现用 Get-NetTCPConnection / Get-CimInstance（WMI）。系统卡的时候这两个会超时，
    // 结果"停止"只写了一条日志，进程根本没被杀。改成 netstat + PID 文件 + venv 路径匹配。
    const script = join(here, 'scripts', 'stop-voice.ps1');
    if (!existsSync(script)) {
      noteService(`停止失败：找不到 ${script}`);
      return { stopping: false, error: `找不到 ${script}` };
    }
    const cfg = voiceConfig?.get?.() ?? {};
    const ports = [cfg.voicePort ?? 8811, cfg.cosyPort ?? 8812];
    noteService(`停止：${script} ports=${ports.join(',')} root=${installRoot}`);
    return new Promise((resolve) => {
      const child = spawn(
        'powershell',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Root', installRoot, '-Ports', ports.join(',')],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let out = '';
      let err = '';
      child.stdout?.on('data', (chunk) => { out += String(chunk); });
      child.stderr?.on('data', (chunk) => { err += String(chunk); });
      child.on('error', (error) => {
        noteService(`停止脚本失败：${error?.message ?? error}`);
        resolve({ stopping: false, error: String(error?.message ?? error) });
      });
      child.on('exit', (code) => {
        const left = out.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? '';
        noteService(`停止脚本退出 code=${code} ${left}${err.trim() ? ` err=${err.trim().slice(0, 200)}` : ''}`);
        resolve({ stopping: true, code, left });
      });
      child.unref();
    });
  }

  // ---- Tailscale Serve：手机在外面访问 8787 ----
  function tailscaleBin() {
    const candidates = [
      process.env.TAILSCALE_PATH,
      process.env.ProgramFiles ? join(process.env.ProgramFiles, 'Tailscale', 'tailscale.exe') : null,
      process.env['ProgramFiles(x86)'] ? join(process.env['ProgramFiles(x86)'], 'Tailscale', 'tailscale.exe') : null,
      'C:\\Program Files\\Tailscale\\tailscale.exe',
      'C:\\Program Files (x86)\\Tailscale\\tailscale.exe',
      'tailscale',
    ].filter(Boolean);
    return candidates.find((candidate) => candidate === 'tailscale' || existsSync(candidate)) ?? null;
  }

  function runTailscale(args, timeoutMs = 8000, stopWhen = null) {
    const bin = tailscaleBin();
    if (!bin) return Promise.resolve({ ok: false, code: 'not-installed', stdout: '', stderr: '没有找到 tailscale' });
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      let timer = null;
      const child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        try { child.kill(); } catch {}
        resolve({ ...result, stdout, stderr });
      };
      const maybeStop = () => {
        if (stopWhen && stopWhen(`${stdout}\n${stderr}`)) finish({ ok: false, code: 'stopped' });
      };
      timer = setTimeout(() => finish({ ok: false, code: 'timeout' }), timeoutMs);
      child.stdout?.on('data', (chunk) => { stdout += String(chunk); maybeStop(); });
      child.stderr?.on('data', (chunk) => { stderr += String(chunk); maybeStop(); });
      child.on('error', (err) => finish({
        ok: false,
        code: err?.code === 'ENOENT' ? 'not-installed' : 'spawn-failed',
        error: String(err?.message ?? err),
      }));
      child.on('exit', (code) => finish({ ok: code === 0, code }));
    });
  }

  async function serveStatus() {
    if (!tailscaleBin()) {
      return { ok: false, installed: false, configured: false, url: null, status: '没有找到 tailscale（先安装 Tailscale）', error: 'not-installed' };
    }
    const result = await runTailscale(['serve', 'status'], 5000);
    const text = `${result.stdout}\n${result.stderr}`.trim();
    const url = (text.match(/https:\/\/[^\s]+\.ts\.net\/?/i) ?? [])[0] ?? null;
    const configured = Boolean(url) && !/No serve config/i.test(text);
    return {
      ok: result.ok || configured,
      installed: true,
      configured,
      url: configured ? url : null,
      status: text || (result.ok ? 'No serve config' : `tailscale serve status 退出 ${result.code}`),
      error: result.ok ? null : (result.code === 'timeout' ? '读取 Serve 状态超时' : null),
    };
  }

  async function startServe() {
    if (!tailscaleBin()) {
      return { ok: false, code: 'not-installed', error: '没有找到 tailscale.exe，请先安装 Tailscale' };
    }
    const targetHost = host === '0.0.0.0' ? '127.0.0.1' : host;
    const target = `http://${targetHost}:${port}`;
    const result = await runTailscale(
      ['serve', '--bg', '--yes', target],
      12000,
      (text) => /Serve is not enabled/i.test(text),
    );
    const text = `${result.stdout}\n${result.stderr}`.trim();
    const enableUrl = (text.match(/https:\/\/login\.tailscale\.com\/f\/serve[^\s]*/i) ?? [])[0] ?? null;
    if (enableUrl || /Serve is not enabled/i.test(text)) {
      return {
        ok: false,
        code: 'serve-not-enabled',
        error: 'Tailscale 还没启用 Serve/HTTPS，请打开下面的链接启用',
        enableUrl,
        output: text,
      };
    }
    if (!result.ok) {
      return {
        ok: false,
        code: result.code === 'timeout' ? 'timeout' : 'failed',
        error: text || `tailscale 退出 ${result.code}`,
        output: text,
      };
    }
    const status = await serveStatus();
    if (!status.configured) {
      return {
        ok: false,
        code: 'not-configured',
        error: `命令执行了，但 serve status 没看到配置：${status.status}`,
        output: text,
      };
    }
    return { ok: true, url: status.url, status: status.status };
  }

  async function stopServe() {
    if (!tailscaleBin()) return { ok: false, code: 'not-installed', error: '没有找到 tailscale.exe' };
    const result = await runTailscale(['serve', 'reset'], 8000);
    if (!result.ok) {
      return {
        ok: false,
        code: 'failed',
        error: `${result.stdout}\n${result.stderr}`.trim() || `tailscale 退出 ${result.code}`,
      };
    }
    return { ok: true };
  }

  // 环境安装器（路径由 installRoot 决定，装完会 refreshVoicePaths）
  let installer = makeInstaller(installRoot);

  function makeInstaller(root) {
    const instance = new Installer({
      root,
      script: join(here, 'scripts', 'install-voice.ps1'),
      packageRoot: here,
    });
    // 装完立刻重算语音路径：不重启也能看到新目录下的模型
    const originalStart = instance.start.bind(instance);
    instance.start = (options = {}) => {
      const info = originalStart(options);
      const timer = setInterval(() => {
        if (instance.running) return;
        clearInterval(timer);
        refreshVoicePaths();
        logger(`安装结束（code=${instance.exitCode}），语音路径已重新解析：${voiceDir}`);
      }, 1000);
      return info;
    };
    return instance;
  }

  refreshVoicePaths();

  const gateway = new Gateway({
    host,
    port,
    statePath: join(stateDir, 'gateway.json'),
    logger,
    voice,
    settings,
    proactiveIntervalMs: config.proactiveIntervalMs,
    observe: async ({ frame }) => {
      if (!brain.available) return null;
      return observeScene({
        llm,
        personaStore,
        memory,
        notesStore,
        saveImage,
        provider,
        model,
        frame,
        episodeId: null,
        logger,
      });
    },
    panel: {
      getPersona: () => personaStore.get(),
      savePersona: (patch) => personaStore.save(patch),
      usePersona: (id) => personaStore.use(id),
      createPersona: (patch) => personaStore.create(patch),
      personas: () => personaStore.list().map((persona) => ({
        ...persona,
        memory: {
          ...memory.stats(persona.id),
          notes: notesStore.stats(persona.id),
        },
      })),
      mergeMemories: ({ from, to, keepSource = false } = {}) => {
        const fromId = String(from ?? '').trim();
        const toId = String(to ?? '').trim();
        if (!personaStore.getById(fromId) || !personaStore.getById(toId)) {
          throw new Error('来源或目标人设不存在');
        }
        const keep = Boolean(keepSource);
        const result = memory.mergeMemories(fromId, toId, { keepSource: keep });
        const notes = notesStore.merge(fromId, toId, { keepSource: keep });
        return { ...result, notes };
      },
      memoryStats: () => {
        const personaId = personaStore.get().id;
        return {
          ...memory.stats(personaId),
          notes: notesStore.stats(personaId),
          recent: memory.recentEpisodes(5, personaId),
        };
      },
      getNotes: () => {
        const personaId = personaStore.get().id;
        return {
          personaId,
          core: notesStore.getCore(personaId),
          history: notesStore.getHistory(personaId),
          stats: notesStore.stats(personaId),
        };
      },
      saveNotes: ({ core, history, text } = {}) => {
        const personaId = personaStore.get().id;
        if (typeof core === 'string' || typeof text === 'string') {
          notesStore.setCore(personaId, core ?? text);
        }
        if (typeof history === 'string') {
          notesStore.setHistory(personaId, history);
        }
        return {
          personaId,
          core: notesStore.getCore(personaId),
          history: notesStore.getHistory(personaId),
          stats: notesStore.stats(personaId),
        };
      },
      model: () => ({ provider, model, brain: brain.available }),
      voices: () => voiceChoices(),
      frames: () => FRAME_PRESETS,
      gears: () => GEARS,
      tools: (options) => callAgents.listTools(options),
      cleanupProbes: () => callAgents.cleanupProbeSessions(),
      dataDir: () => ({
        current: dataDir.dir,
        configured: dataDir.explicit,
        pending: dataDir.pendingDir,
        root: dataDir.root,
      }),
      setDataDir: (dir) => dataDir.setPending(dir),
      services: () => ({
        script: startVoiceScript,
        voiceUrl: config.voiceUrl ?? 'http://127.0.0.1:8811',
        cosyUrl: config.cosyUrl ?? 'http://127.0.0.1:8812',
      }),
      startServices: () => startVoiceServices(),
      stopServices: () => stopVoiceServices(),
      serve: () => serveStatus(),
      startServe: () => startServe(),
      stopServe: () => stopServe(),
      calls: ({ id = null, limit = 20 } = {}) => {
        if (id !== null && id !== undefined) {
          const episodeId = Number(id);
          const episode = memory.getEpisode(episodeId);
          if (!episode) return { ok: false, error: '没有这通电话' };
          return { ok: true, episode, turns: memory.recentTurns(episodeId, 500) };
        }
        const count = Math.min(100, Math.max(1, Number(limit) || 20));
        return { ok: true, episodes: memory.recentEpisodes(count, personaStore.get().id) };
      },
      restartServices: async () => {
        noteService('重启：先停');
        await stopVoiceServices();
        const cfg = voiceConfig?.get?.() ?? {};
        const ports = [cfg.voicePort ?? 8811, cfg.cosyPort ?? 8812];
        // 等进程真的退出（python 释放显存要一点时间）
        for (let i = 0; i < 20; i++) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          if (!(await portsInUse(ports))) break;
        }
        noteService('重启：再起');
        return startVoiceServices();
      },
      voiceConfig: () => ({
        path: voiceConfig.file,
        config: voiceConfig.get(),
        check: voiceConfig.check(),
        restart: {
          script: startVoiceScript,
          command: startVoiceScript
            ? `powershell -NoProfile -ExecutionPolicy Bypass -File "${startVoiceScript}"`
            : null,
          voiceDir,
        },
      }),
      saveVoiceConfig: (patch) => {
        const saved = voiceConfig.save(patch);
        // 后端 / 参考音目录可能变了，音色缓存立刻作废
        voiceCache = { at: 0, backend: null, voices: null };
        return saved;
      },
      install: () => ({ ...installer.detect(), ...installer.progress(), logPath: installer.logPath }),
      // 临时探测：确认当前 DSH 版本的 tools / agent API 和 tool-call 形状
      probe: async ({ toolCall = false, deep = false, execName = null, shapes = false, sub = false, replay = false, agent = false, question = null, cleanup = false } = {}) => {
        const services = await probeServices(ctx);
        if (cleanup) return { services, cleanup: await callAgents.cleanupProbeSessions() };
        if (agent) return { services, agent: await callAgents.selftest(question ?? undefined) };
        if (shapes) return { services, messageShapes: await probeMessageShapes({ llm, provider, model }) };
        if (sub) return { services, subagents: await probeSubagents(ctx) };
        if (replay) return { replay: await probeReplay({ llm, provider, model }) };
        if (deep) return { services, tools: await probeTools(ctx, { execName }) };
        if (!toolCall) return services;
        return { ...services, toolCall: await probeToolCall({ llm, provider, model }) };
      },
      startInstall: (options = {}) => {        const root = String(options.root ?? installRoot).trim();
        if (!root) throw new Error('安装目录不能为空');
        if (root !== installer.root) {
          dataDir.set('installRoot', root);
          installRoot = root;
          installer = makeInstaller(root);
          refreshVoicePaths();   // 立刻按新目录解析，面板上的语音模型路径跟着变
        }
        return installer.start(options);
      },
    },
    reply: async ({ text, sessionId, frame }) => {
      const episodeId = episodes.get(sessionId) ?? null;

      let answer;
      let expression = null;
      try {
        if (brain.available) {
          const result = await brain.reply({ text, sessionId, episodeId, frame });
          traceVision({
            text,
            frameBytes: frame?.length ?? 0,
            sawImage: result.sawImage,
            fellBack: result.fellBack === true,
            viaAgent: result.viaAgent === true,
            toolCalls: result.toolCalls ?? 0,
            answer: result.text,
            expression: result.expression ?? null,
          });
          if (result.sawImage) logger('这一轮带了一张画面');
          if (result.viaAgent) logger(`这一轮走子会话（工具 ${result.toolCalls ?? 0} 次）`);
          answer = result.text;
          expression = result.expression ?? null;
        } else {
          answer = `（还没接上大脑）${text}`;
          traceVision({ text, frameBytes: frame?.length ?? 0, sawImage: false, answer });
        }
      } finally {
        // 先让大脑读"这一轮之前"的历史，再记这一句；否则普通回复会把
        // 当前这句话在 recentTurns 和最后一条 user 消息里各放一次。
        if (episodeId) memory.addTurn(episodeId, 'me', text);
      }

      if (episodeId && answer) memory.addTurn(episodeId, 'her', answer);
      return { text: answer, expression };
    },
    onEvent(event) {
      if (event.type === 'frame') {
        const episodeId = episodes.get(event.sessionId);
        if (episodeId && event.data?.length) {
          const at = event.at ?? Date.now();
          const last = lastFrameSave.get(event.sessionId) ?? 0;
          if (at - last >= FRAME_SAVE_INTERVAL_MS) {
            lastFrameSave.set(event.sessionId, at);
            try {
              frameStore.save(episodeId, event.data, at);
            } catch (err) {
              logger(`保存通话画面失败：${err?.message ?? err}`);
            }
          }
        }
        return;
      }
      if (event.type === 'session-start') {
        const personaId = personaStore.get().id;
        episodes.set(event.sessionId, memory.startEpisode(null, personaId));
        lastFrameSave.delete(event.sessionId);
        // 电话一通就先建子会话，第一句话不用等建会话
        callAgents.prefetch(event.sessionId, personaId);
        logger(`会话 #${event.sessionId} 开始（人设 ${personaId}），记忆库 ${JSON.stringify(memory.stats(personaId))}`);
      }
      if (event.type === 'persona-change') {
        const personaId = event.personaId ?? personaStore.get().id;
        let switched = 0;
        for (const [sessionId, oldEpisodeId] of [...episodes.entries()]) {
          const oldPersonaId = memory.personaOfEpisode(oldEpisodeId);
          if (!oldPersonaId || oldPersonaId === personaId) continue;
          const turns = memory.recentTurns(oldEpisodeId, 200).length;
          memory.endEpisode(oldEpisodeId, `通话 ${turns} 轮`);
          distill(oldEpisodeId).catch((err) => logger(`记忆提炼失败：${err?.message ?? err}`));
          episodes.set(sessionId, memory.startEpisode(null, personaId));
          lastFrameSave.delete(sessionId);
          callAgents.dispose(sessionId).catch(() => {});
          callAgents.prefetch(sessionId, personaId);
          switched += 1;
        }
        if (switched) {
          logger(`人设切换为 ${personaId}，${switched} 个通话会话已切到新人设`);
        }
      }
      if (event.type === 'session-end') {
        callAgents.dispose(event.sessionId).catch(() => {});
        const episodeId = episodes.get(event.sessionId);
        if (episodeId) {
          const turns = memory.recentTurns(episodeId, 200).length;
          memory.endEpisode(episodeId, `通话 ${turns} 轮`);
          distill(episodeId).catch((err) => logger(`记忆提炼失败：${err?.message ?? err}`));
        }
        episodes.delete(event.sessionId);
        lastFrameSave.delete(event.sessionId);
      }
      if (event.type === 'paired') {
        logger(`手机已配对：${event.device?.name ?? '未知设备'}`);
      }
    },
  });

  gateway.start().catch((err) => {
    logger(`网关启动失败：${err?.message ?? err}（端口 ${port} 可能被占用）`);
  });

  logger(
    `启动：${host}:${port} · 模型 ${provider}/${model} · 大脑${brain.available ? '已接上' : '未接上（回声模式）'} · 人设「${personaStore.get().name}」`
  );
  logger(`数据目录：${dataDir.dir}`);

  ctx.effect(() => () => {
    // 插件被卸载/DSH 退出时，把还没收到 session-end 的 episode 收尾，
    // 否则通话记录会永远停在“未提炼/未结束”。
    for (const episodeId of episodes.values()) {
      try {
        const turns = memory.recentTurns(episodeId, 200).length;
        memory.endEpisode(episodeId, `通话 ${turns} 轮`);
      } catch {}
    }
    episodes.clear();
    lastFrameSave.clear();
    gateway.stop().catch(() => {});
    callAgents.disposeAll().catch(() => {});
    memory.close();
  });

  return gateway;
}
