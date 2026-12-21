// 打包前检查插件自带的语音服务源码，并刷新启动脚本。
// npm pack / npm publish 会自动执行 prepack。
//
// plugin/voice-service 是仓库里的唯一语音服务源码；
// venv、模型、__pycache__ 和开发日志不属于 npm 包，由安装器在用户机器上生成。

import { cpSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = dirname(here);
const workspace = dirname(pkgRoot);

const voiceDir = join(pkgRoot, 'voice-service');
const srcStart = join(workspace, 'start-voice.ps1');
const dstStart = join(pkgRoot, 'start-voice.ps1');

if (!existsSync(join(voiceDir, 'server.py'))) {
  console.error(`[prepack] 找不到语音服务源码：${voiceDir}`);
  process.exit(1);
}

if (existsSync(srcStart)) {
  cpSync(srcStart, dstStart);
} else {
  console.warn('[prepack] 没有 start-voice.ps1，安装后无法一键启动');
}

const count = (dir) => {
  let total = 0;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    total += statSync(full).isDirectory() ? count(full) : 1;
  }
  return total;
};

console.log(`[prepack] 已检查 voice-service：${count(voiceDir)} 个文件`);
