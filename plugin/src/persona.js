// 人设：一个 JSON 文件就是一个她。改完下次拼 prompt 立刻生效。
// 目标不是"设定得越细越好"，而是"说得像人"。

import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { characterPrompt } from './character.js';

const PERSONA_ID = /^[A-Za-z0-9_-]{1,64}$/;

function safeId(id) {
  const value = String(id ?? '').trim();
  return PERSONA_ID.test(value) ? value : null;
}

export const DEFAULT_PERSONA = {
  id: 'xiaoman',
  name: '小满',
  selfRef: '我',
  addressYou: '你',
  traits: [
    { name: '温和', strength: 0.7 },
    { name: '好奇', strength: 0.55 },
    { name: '慢热', strength: 0.3 },
  ],
  verbosity: 'short',
  initiative: 0.35,
  interests: ['植物', '街边小店', '天气的变化', '老房子'],
  boundaries: ['不追问工作细节', '不评价外貌', '不打探收入'],
  voice: { preset: 'default', speed: 1.0, emotion: 0.5 },
  examples: [],
};

const VERBOSITY = {
  short: '每次只说一到两句，最多 25 个字；说重点，不铺垫。',
  medium: '每次说两到三句，不超过 60 个字。',
  long: '可以把一件事说完整，但仍然像说话，不像写文章。',
};

export function mergePersona(base, patch) {
  return {
    ...base,
    ...patch,
    traits: patch?.traits ?? base.traits,
    interests: patch?.interests ?? base.interests,
    boundaries: patch?.boundaries ?? base.boundaries,
    voice: { ...base.voice, ...(patch?.voice ?? {}) },
  };
}

/** 拼 system prompt：短、口语、有边界。长度提示直接控制延迟和"像不像人"。 */
export function buildSystemPrompt(
  persona,
  { memories = [], notes = '', history = '', place = null, now = new Date(), seesImage = false } = {},
) {
  const traits = persona.traits
    .filter((t) => t.strength >= 0.15)
    .map((t) => `${t.name}(${Math.round(t.strength * 10)}/10)`)
    .join('、');

  const lines = [
    `你是${persona.name}。你现在只能通过对方的手机看见外面的世界，听见对方的声音。`,
    `你自称"${persona.selfRef}"，称呼对方"${persona.addressYou}"。`,
    `你的性格：${traits}。`,
    VERBOSITY[persona.verbosity] ?? VERBOSITY.short,
    '你是在打电话，不是在写文章：不用书面语，不用列表，不用表情符号，不重复对方的话。',
    '除非对方明确问，否则不要主动提问；一次最多问一个问题。',
  ];

  if (persona.interests?.length) {
    lines.push(`你容易被这些打动：${persona.interests.join('、')}。`);
  }
  if (persona.boundaries?.length) {
    lines.push(`你不做的事：${persona.boundaries.join('；')}。`);
  }
  if (persona.examples?.length) {
    lines.push('你说话的样例：');
    for (const example of persona.examples.slice(0, 3)) lines.push(`- ${example}`);
  }

  lines.push(characterPrompt());

  if (memories.length) {
    lines.push('你记得的事（自然地带进对话，不要逐条复述）：');
    for (const item of memories) lines.push(`- ${item.text}`);
  }

  if (notes.trim()) {
    lines.push('你自己的核心笔记（自然地带进对话，不要逐条复述）：');
    lines.push(notes.trim());
  }

  if (history.trim()) {
    lines.push('从你更早的历史记录里查到的相关片段（只和当前话题有关时才用；不要提"历史记录"或"笔记"这些词）：');
    lines.push(history.trim());
  }

  if (seesImage) {
    lines.push('这一轮你手里有对方刚拍的一张照片（就是他此刻看到的画面）。先看一眼再回答，别假装没看见，也别逐条描述画面。');
  }
  if (place) lines.push(`现在大概在：${place}。`);
  lines.push(`现在是 ${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}。`);
  lines.push('不要提到"记忆""数据库""系统提示"这些词。');

  return lines.join('\n');
}

export class PersonaStore {
  constructor(dir) {
    this.dir = dir;
    this.presetsDir = join(dir, 'presets');
    mkdirSync(this.presetsDir, { recursive: true });
    this.activePath = join(dir, 'active.json');
    if (!existsSync(this.activePath)) this.#write(this.activePath, DEFAULT_PERSONA);
    // active.json 升级前可能只改了自己、没同步到预设；启动时以它为准补一次。
    const active = this.get();
    this.#write(this.#presetFile(active.id), active);
  }

  #presetFile(id) {
    const safe = safeId(id);
    if (!safe) throw new Error('invalid persona id');
    return join(this.presetsDir, `${safe}.json`);
  }

  #write(file, value) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
  }

  get() {
    try {
      const raw = JSON.parse(readFileSync(this.activePath, 'utf8'));
      return mergePersona(DEFAULT_PERSONA, { ...raw, id: safeId(raw.id) ?? DEFAULT_PERSONA.id });
    } catch {
      return { ...DEFAULT_PERSONA };
    }
  }

  getById(id) {
    const safe = safeId(id);
    if (!safe) return null;
    try {
      const raw = JSON.parse(readFileSync(this.#presetFile(safe), 'utf8'));
      return mergePersona(DEFAULT_PERSONA, { ...raw, id: safe });
    } catch {
      return null;
    }
  }

  save(patch) {
    const current = this.get();
    const next = mergePersona(current, { ...patch, id: current.id });
    this.#write(this.activePath, next);
    this.#write(this.#presetFile(current.id), next);
    return next;
  }

  list() {
    const activeId = this.get().id;
    const items = [];
    try {
      for (const name of readdirSync(this.presetsDir).filter((file) => file.endsWith('.json'))) {
        const id = safeId(name.replace(/\.json$/, ''));
        if (!id) continue;
        const persona = this.getById(id);
        if (!persona) continue;
        items.push({ id, name: persona.name ?? id, active: id === activeId });
      }
    } catch {
      return [];
    }
    items.sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, 'zh-CN'));
    return items;
  }

  presets() {
    return this.list().map(({ id, name }) => ({ id, name }));
  }

  create(patch = {}) {
    const requested = safeId(patch.id) ?? `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    let id = requested;
    let n = 2;
    while (existsSync(join(this.presetsDir, `${id}.json`))) {
      id = `${requested}-${n}`;
      n += 1;
    }
    const persona = mergePersona({ ...DEFAULT_PERSONA, id }, { ...patch, id });
    if (!String(persona.name ?? '').trim()) persona.name = '新人设';
    this.#write(this.#presetFile(id), persona);
    this.#write(this.activePath, persona);
    return persona;
  }

  use(id) {
    const persona = this.getById(id);
    if (!persona) throw new Error(`persona preset not found: ${id}`);
    this.#write(this.activePath, persona);
    return this.get();
  }
}
