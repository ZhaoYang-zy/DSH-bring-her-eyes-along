// 语音环境安装器：只在需要时下载/创建 venv 和模型。
// 面板看到的一切（进度、日志、检测结果）都从这里来。

import { existsSync, readFileSync, appendFileSync, mkdirSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';

export class Installer {
  /**
   * @param {object} options
   * @param {string} options.root 安装根目录（venv / models / voice-service 都在这）
   * @param {string} options.script install-voice.ps1 的绝对路径
   * @param {string} options.packageRoot 插件包根目录（有 start-voice.ps1）
   */
  constructor({ root, script, packageRoot }) {
    this.root = root;
    this.script = script;
    this.packageRoot = packageRoot;
    this.running = false;
    this.startedAt = null;
    this.finishedAt = null;
    this.exitCode = null;
  }

  get logPath() {
    return join(this.root, 'install.log');
  }

  /** 已经装好的部分（面板用来显示"已安装/缺失"）。 */
  detect() {
    const checks = {
      voiceService: join(this.root, 'voice-service', 'server.py'),
      venvMain: join(this.root, '.venv', 'Scripts', 'python.exe'),
      venvTts: join(this.root, '.venv-tts', 'Scripts', 'python.exe'),
      models: join(this.root, 'models'),
      config: join(this.root, 'voice-service', 'voice.config.json'),
      cosySrc: join(this.root, '.tmp', 'CosyVoice-main', 'cosyvoice'),
    };
    const state = {};
    for (const [key, path] of Object.entries(checks)) state[key] = existsSync(path);
    const ready = state.venvMain && state.models && state.config;
    return { root: this.root, script: this.script, state, ready, running: this.running };
  }

  /** 解析安装日志：最后一步、进度、错误。 */
  progress() {
    let text = '';
    try {
      text = readFileSync(this.logPath, 'utf8');
    } catch {
      return { steps: [], current: null, done: false, failed: null, lines: [] };
    }

    const steps = [];
    let current = null;
    let failed = null;
    let done = false;

    for (const raw of text.split('\n')) {
      const line = raw.trim();
      const match = line.match(/\]\s*(STEP|OK|FAIL|DONE)\|(.+)$/);
      if (!match) continue;
      const [, kind, rest] = match;
      const [name, detail] = rest.split('|');
      if (kind === 'STEP') {
        current = { name, detail: detail ?? '', status: 'running' };
        steps.push(current);
      } else if (kind === 'OK') {
        const step = steps.find((item) => item.name === name && item.status === 'running');
        if (step) {
          step.status = 'ok';
          step.detail = detail ?? step.detail;
        } else {
          steps.push({ name, detail: detail ?? '', status: 'ok' });
        }
        current = null;
      } else if (kind === 'FAIL') {
        failed = { name, detail: detail ?? '' };
        const step = steps.find((item) => item.name === name && item.status === 'running');
        if (step) step.status = 'failed';
        current = null;
      } else if (kind === 'DONE') {
        done = true;
        current = null;
      }
    }

    return {
      steps,
      current,
      done,
      failed,
      lines: text.split('\n').filter(Boolean).slice(-40),
    };
  }

  start({ mirror, skipTts = false, skipModels = false, dryRun = false } = {}) {
    if (this.running) throw new Error('安装正在进行中');
    if (!this.script) throw new Error('找不到 install-voice.ps1（请重新安装插件包）');

    mkdirSync(this.root, { recursive: true });
    try {
      appendFileSync(this.logPath, `\n--- 新的一次安装 ${new Date().toISOString()} ---\n`);
    } catch {}

    const args = [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      this.script,
      '-Root',
      this.root,
    ];
    if (mirror) args.push('-Mirror', mirror);
    if (skipTts) args.push('-SkipTts');
    if (skipModels) args.push('-SkipModels');
    if (dryRun) args.push('-DryRun');

    this.running = true;
    this.startedAt = Date.now();
    this.finishedAt = null;
    this.exitCode = null;

    const child = spawn('powershell', args, { windowsHide: true, stdio: 'ignore' });
    this.child = child;
    child.on('error', (err) => {
      this.running = false;
      this.finishedAt = Date.now();
      this.error = String(err?.message ?? err);
      try {
        appendFileSync(this.logPath, `FAIL|spawn|${this.error}\n`);
      } catch {}
    });
    child.on('exit', (code) => {
      this.running = false;
      this.finishedAt = Date.now();
      this.exitCode = code;
    });

    return { pid: child.pid, root: this.root, log: this.logPath };
  }
}
