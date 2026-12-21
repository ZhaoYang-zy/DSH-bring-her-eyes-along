// 运行时可改的设置。改完立即生效的放这里；需要重启的（端口、模型）只读展示。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const DEFAULT_SETTINGS = {
  // 声音：她说话 + 你说话
  voiceEnabled: true,
  // 画面：手机是否开摄像头 / 多久抓一帧
  videoEnabled: true,
  frameIntervalMs: 1500,
  // 她多主动：proactiveIntervalSec 是直接填的秒数；为空时用旧的 initiative 系数换算
  proactive: true,
  initiative: 0.35,
  proactiveIntervalSec: null,
  // 固定 6 位配对码；为空时按 10 分钟自动轮换
  fixedPairingCode: null,
  ttsVoice: 'zh-CN-XiaoxiaoNeural',
  voiceUrl: 'http://127.0.0.1:8811',

  // ---- 工具与推理 ----
  // 是否允许她调用工具（关掉 = 现在的"只会说话"）
  agentMode: false,
  // 档位：和"推理等级"类似，控制她最多能折腾几步
  gear: 'off',
  // 工具白名单：空数组 = 一个都不给
  toolWhitelist: [],
  // 真去调工具前先说一句垫场，避免几秒沉默
  fillerEnabled: true,
  fillerText: '我看一下啊。',
};

/**
 * 档位 = 推理等级 + 工具步数上限。
 * 打电话时"想太久"比"想得浅"更伤体验，所以高档位要自己承担延迟。
 * 注意 reasoningEffort 用 DeepSeek 适配器真正接受的词（off/low/high/max）；
 * medium 不在适配器词表里，call-agent 会落到模型的默认档（通常是 high）。
 */
export const GEARS = [
  { id: 'off', label: '关闭 · 只说话，不调工具', maxToolRounds: 0, reasoningEffort: null },
  { id: 'low', label: '低 · 最多 1 步，先给结论', maxToolRounds: 1, reasoningEffort: 'low' },
  { id: 'medium', label: '中 · 最多 3 步，可查一次再答', maxToolRounds: 3, reasoningEffort: 'medium' },
  { id: 'high', label: '高 · 最多 6 步，允许串联推理', maxToolRounds: 6, reasoningEffort: 'max' },
];

export function gearOf(settings) {
  const id = settings?.agentMode ? settings?.gear : 'off';
  return GEARS.find((gear) => gear.id === id) ?? GEARS[0];
}

/** 取帧间隔的上下限：太快费电费流量，太慢她看不到"变化"。 */
export const FRAME_INTERVAL_MIN = 500;
export const FRAME_INTERVAL_MAX = 30000;

export const TTS_VOICES = [
  { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 温和（默认）' },
  { id: 'zh-CN-XiaoyiNeural', label: '晓伊 · 活泼' },
  { id: 'zh-CN-YunxiNeural', label: '云希 · 少年' },
  { id: 'zh-CN-YunjianNeural', label: '云健 · 沉稳' },
];

/** 手机端和面板共用同一套档位说法。 */
export const FRAME_PRESETS = [
  { ms: 500, label: '快 · 0.5 秒一帧（费电）' },
  { ms: 1000, label: '较快 · 1 秒一帧' },
  { ms: 1500, label: '标准 · 1.5 秒一帧' },
  { ms: 3000, label: '省电 · 3 秒一帧' },
  { ms: 6000, label: '很省 · 6 秒一帧' },
];

export class Settings {
  constructor(file) {
    this.file = file;
    this.value = { ...DEFAULT_SETTINGS };
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      if (raw && typeof raw === 'object') this.value = { ...DEFAULT_SETTINGS, ...raw };
    } catch {
      // 文件不存在或坏掉就用默认值
    }
  }

  get() {
    return { ...this.value };
  }

  save(patch = {}) {
    const next = { ...this.value };
    if (typeof patch.voiceEnabled === 'boolean') next.voiceEnabled = patch.voiceEnabled;
    if (typeof patch.videoEnabled === 'boolean') next.videoEnabled = patch.videoEnabled;
    if (typeof patch.proactive === 'boolean') next.proactive = patch.proactive;
    if (typeof patch.agentMode === 'boolean') next.agentMode = patch.agentMode;
    if (typeof patch.fillerEnabled === 'boolean') next.fillerEnabled = patch.fillerEnabled;
    if (typeof patch.fillerText === 'string' && patch.fillerText.trim()) {
      next.fillerText = patch.fillerText.trim().slice(0, 40);
    }
    if (typeof patch.gear === 'string' && GEARS.some((gear) => gear.id === patch.gear)) {
      next.gear = patch.gear;
    }
    if (Array.isArray(patch.toolWhitelist)) {
      next.toolWhitelist = [...new Set(
        patch.toolWhitelist
          .filter((name) => typeof name === 'string')
          .map((name) => name.trim())
          .filter(Boolean),
      )].slice(0, 40);
    }
    if (Number.isFinite(patch.frameIntervalMs)) {
      next.frameIntervalMs = Math.min(FRAME_INTERVAL_MAX, Math.max(FRAME_INTERVAL_MIN, Math.round(patch.frameIntervalMs)));
    }
    if (typeof patch.ttsVoice === 'string' && patch.ttsVoice) next.ttsVoice = patch.ttsVoice;
    if (typeof patch.voiceUrl === 'string' && patch.voiceUrl) next.voiceUrl = patch.voiceUrl.replace(/\/$/, '');
    if (Number.isFinite(patch.initiative)) next.initiative = Math.min(1, Math.max(0, patch.initiative));
    if (Number.isFinite(patch.proactiveIntervalSec)) {
      next.proactiveIntervalSec = Math.min(3600, Math.max(3, Math.round(patch.proactiveIntervalSec)));
    }
    if (patch.fixedPairingCode === null || patch.fixedPairingCode === '') {
      next.fixedPairingCode = null;
    } else if (typeof patch.fixedPairingCode === 'string' && /^\d{6}$/.test(patch.fixedPairingCode)) {
      next.fixedPairingCode = patch.fixedPairingCode;
    }

    this.value = next;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(next, null, 2), 'utf8');
    } catch {
      // 写不进去也不让调用方崩，内存里已经生效
    }
    return this.get();
  }
}
