// 人设自己的两层记忆笔记：
//   <personaId>.core.md   长期稳定的核心笔记，每轮注入 prompt
//   <personaId>.history.md 更早的事件/细节记录，聊天时按话题检索
// 旧版的 <personaId>.md 会迁移成 core 文件。

import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  statSync,
  readdirSync,
  renameSync,
} from 'node:fs';
import { join } from 'node:path';
import { keywordGrams } from './memory.js';

const PERSONA_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_CORE_CHARS = 2000;
export const MAX_HISTORY_CHARS = 20000;
// 兼容旧代码/测试的别名。
export const MAX_NOTES_CHARS = MAX_CORE_CHARS;

function safeId(id) {
  const value = String(id ?? '').trim();
  if (!PERSONA_ID.test(value)) throw new Error('invalid persona id');
  return value;
}

function normalize(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').trim();
}

function fileStats(file, text) {
  let updatedAt = null;
  try {
    updatedAt = statSync(file).mtimeMs;
  } catch {}
  return {
    chars: text.length,
    lines: text.split('\n').filter((line) => line.trim()).length,
    updatedAt,
  };
}

function splitSections(text) {
  const raw = normalize(text);
  if (!raw) return [];
  const sections = [];
  let current = [];
  for (const line of raw.split('\n')) {
    if (/^##\s+/.test(line) && current.length) {
      sections.push(current.join('\n').trim());
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length) sections.push(current.join('\n').trim());
  return sections.filter(Boolean);
}

export class NotesStore {
  constructor(dir) {
    this.dir = dir;
    mkdirSync(this.dir, { recursive: true });
    this.#migrateLegacy();
  }

  #coreFile(id) {
    return join(this.dir, `${safeId(id)}.core.md`);
  }

  #historyFile(id) {
    return join(this.dir, `${safeId(id)}.history.md`);
  }

  #migrateLegacy() {
    let names = [];
    try {
      names = readdirSync(this.dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.endsWith('.md')) continue;
      if (name.endsWith('.core.md') || name.endsWith('.history.md')) continue;
      const base = name.slice(0, -3);
      let id;
      try {
        id = safeId(base);
      } catch {
        continue;
      }
      const legacy = join(this.dir, name);
      const core = this.#coreFile(id);
      if (existsSync(core)) continue;
      try {
        renameSync(legacy, core);
      } catch {}
    }
  }

  exists(id) {
    try {
      return existsSync(this.#coreFile(id)) || existsSync(this.#historyFile(id));
    } catch {
      return false;
    }
  }

  getCore(id) {
    try {
      return readFileSync(this.#coreFile(id), 'utf8');
    } catch {
      return '';
    }
  }

  setCore(id, text) {
    const value = normalize(text);
    const clipped = value.length > MAX_CORE_CHARS ? value.slice(0, MAX_CORE_CHARS).trim() : value;
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.#coreFile(id), clipped, 'utf8');
    return clipped;
  }

  getHistory(id) {
    try {
      return readFileSync(this.#historyFile(id), 'utf8');
    } catch {
      return '';
    }
  }

  setHistory(id, text) {
    const value = normalize(text);
    let clipped = value;
    if (value.length > MAX_HISTORY_CHARS) {
      const sections = splitSections(value);
      while (sections.length > 1 && sections.join('\n\n').length > MAX_HISTORY_CHARS) {
        sections.shift();
      }
      clipped = sections.join('\n\n');
      if (clipped.length > MAX_HISTORY_CHARS) {
        clipped = clipped.slice(-MAX_HISTORY_CHARS).trim();
      }
    }
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.#historyFile(id), clipped, 'utf8');
    return clipped;
  }

  appendHistory(id, entry) {
    const addition = normalize(entry);
    if (!addition) return this.getHistory(id);
    const existing = normalize(this.getHistory(id));
    return this.setHistory(id, existing ? `${existing}\n\n${addition}` : addition);
  }

  // 旧接口别名：get/set 指向核心笔记。
  get(id) {
    return this.getCore(id);
  }

  set(id, text) {
    return this.setCore(id, text);
  }

  stats(id) {
    const coreText = this.getCore(id);
    const historyText = this.getHistory(id);
    const core = fileStats(this.#coreFile(id), coreText);
    const history = fileStats(this.#historyFile(id), historyText);
    return {
      core,
      history,
      chars: core.chars,
      lines: core.lines,
      updatedAt: core.updatedAt,
    };
  }

  /**
   * 按当前话题从历史笔记里找相关片段。片段里的画面目录/通话编号会被提取出来，
   * 调用方可以再用 FrameStore 把旧画面取出来附给模型。
   */
  searchHistory(personaId, query, { limit = 2, maxChars = 2000 } = {}) {
    const history = this.getHistory(personaId).trim();
    if (!history) return { text: '', sections: [], frameEpisodeIds: [] };
    const sections = splitSections(history);
    const grams = keywordGrams(query);
    let picked = sections
      .map((section, index) => ({
        section,
        index,
        score: grams.reduce((score, gram) => score + (section.includes(gram) ? 1 : 0), 0),
      }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || b.index - a.index)
      .slice(0, Math.max(1, limit));

    const recallQuestion = /(上次|之前|以前|那次|记得|想起|回忆|曾经|过去|记不得|不记得)/.test(String(query ?? ''));
    if (!picked.length && recallQuestion) {
      picked = sections.slice(-Math.min(2, Math.max(1, limit))).map((section, index) => ({
        section,
        index,
        score: 0,
      }));
    }
    picked.sort((a, b) => a.index - b.index);

    const chosen = [];
    const chosenFull = [];
    let total = 0;
    for (const item of picked) {
      const remaining = maxChars - total;
      if (remaining <= 0) break;
      const piece = item.section.length > remaining ? item.section.slice(0, remaining) : item.section;
      if (!piece.trim()) break;
      chosen.push(piece);
      chosenFull.push(item.section);
      total += piece.length;
      if (piece.length < item.section.length) break;
    }

    const combined = chosen.join('\n\n');
    const episodeIds = new Set();
    for (const match of combined.matchAll(/frames\/(\d+)\//g)) episodeIds.add(match[1]);
    for (const section of chosenFull) {
      for (const match of section.matchAll(/通话\s*#(\d+)/g)) episodeIds.add(match[1]);
    }
    return {
      text: combined,
      sections: chosen,
      frameEpisodeIds: [...episodeIds],
    };
  }

  #combine(target, source, heading = '') {
    const a = normalize(target);
    const b = normalize(source);
    if (!b) return a;
    if (!a) return b;
    if (a.includes(b)) return a;
    return heading ? `${a}\n\n## ${heading}\n${b}` : `${a}\n\n${b}`;
  }

  /**
   * 把 from 的笔记合并进 to。keepSource=true 时只复制；
   * 默认移动，合并后清空来源人设的笔记。
   */
  merge(fromPersonaId, toPersonaId, { keepSource = false } = {}) {
    const from = safeId(fromPersonaId);
    const to = safeId(toPersonaId);
    if (from === to) throw new Error('来源和目标不能是同一个人设');
    const coreSource = this.getCore(from).trim();
    const historySource = this.getHistory(from).trim();
    if (!coreSource && !historySource) {
      return {
        merged: false,
        coreMerged: false,
        historyMerged: false,
        from,
        to,
        keepSource,
        chars: 0,
        historyChars: 0,
        sourceCleared: false,
      };
    }
    let coreMerged = false;
    let historyMerged = false;
    if (coreSource) {
      this.setCore(to, this.#combine(this.getCore(to), coreSource, '合并进来的笔记'));
      coreMerged = true;
    }
    if (historySource) {
      this.setHistory(to, this.#combine(this.getHistory(to), historySource));
      historyMerged = true;
    }
    if (!keepSource) {
      this.setCore(from, '');
      this.setHistory(from, '');
    }
    return {
      merged: true,
      coreMerged,
      historyMerged,
      from,
      to,
      keepSource,
      chars: this.getCore(to).length,
      historyChars: this.getHistory(to).length,
      sourceCleared: !keepSource,
    };
  }
}
