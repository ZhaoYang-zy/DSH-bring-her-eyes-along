// 视频通话帧存储：按 episode 分目录，文件路径会写进历史笔记。
// 历史笔记只记录 `frames/<episodeId>/` 引用，真正图片留在磁盘上。

import { mkdirSync, writeFileSync, readdirSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MAX_FRAMES_PER_EPISODE = 180;

export class FrameStore {
  constructor(root) {
    this.root = root;
    mkdirSync(this.root, { recursive: true });
  }

  #episode(id) {
    const value = String(Number(id));
    if (!/^\d+$/.test(value)) throw new Error('invalid episode id');
    return { id: value, dir: join(this.root, value) };
  }

  save(episodeId, jpeg, at = Date.now()) {
    if (!jpeg?.length) return null;
    const { id, dir } = this.#episode(episodeId);
    let existing = [];
    try {
      existing = readdirSync(dir).filter((name) => /\.jpe?g$/i.test(name));
    } catch {
      // 目录还不存在
    }
    if (existing.length >= MAX_FRAMES_PER_EPISODE) return null;
    mkdirSync(dir, { recursive: true });
    let name = `${at}.jpg`;
    let file = join(dir, name);
    let n = 2;
    while (existsSync(file)) {
      name = `${at}-${n}.jpg`;
      file = join(dir, name);
      n += 1;
    }
    writeFileSync(file, jpeg);
    return `frames/${id}/${name}`;
  }

  list(episodeId) {
    try {
      const { id, dir } = this.#episode(episodeId);
      return readdirSync(dir)
        .filter((name) => /\.jpe?g$/i.test(name))
        .sort()
        .map((name) => `frames/${id}/${name}`);
    } catch {
      return [];
    }
  }

  read(relPath) {
    const match = String(relPath ?? '').match(/^frames\/(\d+)\/([A-Za-z0-9._-]+\.jpe?g)$/i);
    if (!match) return null;
    try {
      return readFileSync(join(this.root, match[1], match[2]));
    } catch {
      return null;
    }
  }

  /** 从若干 episode 里各挑一张代表性画面（默认取中间那张）。 */
  pick(episodeIds, maxFrames = 2) {
    const picked = [];
    for (const episodeId of episodeIds ?? []) {
      const list = this.list(episodeId);
      if (!list.length) continue;
      const path = list[Math.floor(list.length / 2)];
      const data = this.read(path);
      if (!data) continue;
      picked.push({ path, episodeId: String(episodeId), data });
      if (picked.length >= maxFrames) break;
    }
    return picked;
  }
}
