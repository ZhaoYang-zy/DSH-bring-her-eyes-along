// 数据目录：程序放哪、数据放哪，必须分开。
// 程序可能在 node_modules 里（升级会被覆盖），数据必须留在用户自己的地方。
//
// 解析顺序：config.dataDir > bootstrap.json 里用户设的 > <DSH_HOME>/companion-eyes/data
// bootstrap.json 固定放在 <DSH_HOME>/companion-eyes，因为"数据目录"这个设置不能存在数据目录里。

import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export function resolveDshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh');
}

export class DataDir {
  constructor({ configDir = null, explicit = null } = {}) {
    this.root = configDir ?? join(resolveDshHome(), 'companion-eyes');
    this.bootstrapPath = join(this.root, 'bootstrap.json');
    this.explicit = explicit ?? null;
    this.bootstrap = this.#readBootstrap();
    this.dir = explicit || this.bootstrap.dataDir || join(this.root, 'data');
  }

  #readBootstrap() {
    try {
      const raw = JSON.parse(readFileSync(this.bootstrapPath, 'utf8'));
      return raw && typeof raw === 'object' ? raw : {};
    } catch {
      return {};
    }
  }

  /** 用户在面板里改的地址，写进 bootstrap，重启后生效。 */
  setPending(dir) {
    const next = { ...this.bootstrap, dataDir: String(dir).trim() };
    mkdirSync(this.root, { recursive: true });
    writeFileSync(this.bootstrapPath, JSON.stringify(next, null, 2), 'utf8');
    this.bootstrap = next;
    return next.dataDir;
  }

  get pendingDir() {
    return this.bootstrap.dataDir ?? null;
  }

  /** bootstrap.json 里的通用键值（installRoot 之类）。 */
  get(key) {
    return this.bootstrap[key] ?? null;
  }

  set(key, value) {
    const next = { ...this.bootstrap, [key]: value };
    mkdirSync(this.root, { recursive: true });
    writeFileSync(this.bootstrapPath, JSON.stringify(next, null, 2), 'utf8');
    this.bootstrap = next;
    return value;
  }

  /** 老版本把数据写在包目录里，第一次启动时复制过来（不删原件，留个后路）。 */
  migrateFrom(legacyDir, legacyPersonaDir) {
    const moved = [];
    mkdirSync(this.dir, { recursive: true });
    const files = ['memory.db', 'memory.db-wal', 'memory.db-shm', 'settings.json', 'gateway.json', 'vision.log'];
    for (const name of files) {
      const from = join(legacyDir, name);
      const to = join(this.dir, name);
      if (!existsSync(from) || existsSync(to)) continue;
      try {
        copyFileSync(from, to);
        moved.push(name);
      } catch {}
    }

    const personaTarget = join(this.dir, 'persona');
    if (legacyPersonaDir && existsSync(legacyPersonaDir) && !existsSync(personaTarget)) {
      try {
        mkdirSync(personaTarget, { recursive: true });
        for (const name of readdirSync(legacyPersonaDir)) {
          const from = join(legacyPersonaDir, name);
          const to = join(personaTarget, name);
          const stat = statSync(from);
          if (stat.isFile()) {
            copyFileSync(from, to);
          } else if (stat.isDirectory() && !existsSync(to)) {
            mkdirSync(to, { recursive: true });
            for (const sub of readdirSync(from)) copyFileSync(join(from, sub), join(to, sub));
          }
        }
        moved.push('persona/');
      } catch {}
    }
    return moved;
  }
}
