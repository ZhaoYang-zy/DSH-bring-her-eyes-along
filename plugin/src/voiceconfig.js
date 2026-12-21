// 语音服务的配置：模型放哪、用哪个后端。
// 写进 <voiceDir>/voice.config.json，DSH 面板和启动脚本共用这一份。
//
// 不写死绝对路径：配置里的相对路径一律相对于「安装根目录」（voice-service 的上一级），
// 这样整个目录搬到别的盘、别人装到别的路径都能用。

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve as resolvePath } from 'node:path';

/** voice-service 的上一级就是安装根目录 */
export function installRootOf(voiceDir) {
  return dirname(voiceDir);
}

export function defaultVoiceConfig(voiceDir) {
  const root = installRootOf(voiceDir);
  return {
    modelscopeCache: 'models',
    asrModel: 'iic/SenseVoiceSmall',
    asrDevice: 'cpu',
    ttsBackend: 'cosyvoice',
    cosyModel: join('models', 'models', 'iic--CosyVoice2-0.5B', 'snapshots', 'master'),
    cosyDir: join('.tmp', 'CosyVoice-main'),
    matchaDir: join('.tmp', 'Matcha-TTS-main'),
    cosyRef: join('voice-service', 'voices', 'ref.wav'),
    voicePort: 8811,
    cosyPort: 8812,
    // 仅供内部使用：相对路径的基准，不写进文件
    __root: root,
  };
}

const STRING_KEYS = ['modelscopeCache', 'asrModel', 'asrDevice', 'ttsBackend', 'cosyModel', 'cosyDir', 'matchaDir', 'cosyRef'];
const PATH_KEYS = ['modelscopeCache', 'cosyModel', 'cosyDir', 'matchaDir', 'cosyRef'];

export class VoiceConfig {
  /**
   * @param {string} file voice.config.json 的路径
   * @param {object} defaults 文件不存在或字段缺失时的默认值
   */
  constructor(file, defaults) {
    this.file = file;
    this.defaults = defaults;
    this.root = defaults.__root ?? installRootOf(dirname(file));
    this.value = { ...defaults };
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      if (raw && typeof raw === 'object') this.value = { ...defaults, ...raw };
    } catch {
      // 文件不存在就用默认值；第一次保存时创建
    }
  }

  /** 相对路径按安装根目录展开成绝对路径（只用于展示和检查，不写回文件）。 */
  absolute(value) {
    if (!value || typeof value !== 'string') return value;
    if (isAbsolute(value)) return value;
    // asrModel 是模型 ID，不是路径
    return resolvePath(this.root, value);
  }

  /** 面板展示用：路径全部给绝对路径，用户能直接复制去资源管理器。 */
  get() {
    const out = { ...this.value };
    for (const key of PATH_KEYS) out[key] = this.absolute(this.value[key]);
    delete out.__root;
    return out;
  }

  /** 原样返回（保留用户写的相对路径），启动脚本和 cosy_server 各自解析。 */
  raw() {
    const out = { ...this.value };
    delete out.__root;
    return out;
  }

  save(patch = {}) {
    const next = { ...this.value };
    for (const key of STRING_KEYS) {
      if (typeof patch[key] !== 'string' || !patch[key].trim()) continue;
      const value = patch[key].trim();
      // 路径尽量存成相对（相对于安装根目录），这样整个目录搬走也不用改配置
      if (PATH_KEYS.includes(key) && isAbsolute(value) && value.startsWith(this.root)) {
        next[key] = relative(this.root, value) || '.';
      } else {
        next[key] = value;
      }
    }
    for (const key of ['voicePort', 'cosyPort']) {
      const value = Number(patch[key]);
      if (Number.isInteger(value) && value > 0 && value < 65536) next[key] = value;
    }
    if (!['cpu', 'cuda', 'auto'].includes(next.asrDevice)) next.asrDevice = 'cpu';
    if (!['cosyvoice', 'edge', 'sapi', 'none'].includes(next.ttsBackend)) next.ttsBackend = 'cosyvoice';

    this.value = next;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(this.raw(), null, 2), 'utf8');
    } catch {}
    return this.get();
  }

  /** 检查每个路径存不存在，面板上直接标红。 */
  check() {
    const out = {};
    for (const key of PATH_KEYS) {
      const path = this.absolute(this.value[key]);
      out[key] = { path, exists: Boolean(path && existsSync(path)) };
    }
    return out;
  }
}
