// 记忆提炼：把一段对话压成「摘要 + 值得记住的条目」。
// 只在挂断后跑一次，不阻塞通话。

import { MAX_CORE_CHARS } from './notes.js';

const MAX_HISTORY_ENTRY_CHARS = 1800;

const SYSTEM = `你是一个记忆整理器。给你一段两个人在手机上边走边聊的对话，你要做两件事：

1. 用一句话概括这次出门（不超过 30 字，像日记标题）。
2. 挑出真正值得长期记住的条目，最多 5 条。

只记这些类型：
- fact：关于对方的稳定事实（住在哪、做什么工作、养了什么）
- preference：对方的喜好与厌恶
- person：对方提到的人（名字、关系）
- event：具体发生过、以后可能被提起的事

不要记：天气、闲聊寒暄、你（助手）说了什么、一次性的情绪。
每条必须是能独立看懂的一句话，主语用"对方"或具体名字，不要出现"这次""刚才"这种指代。

只输出 JSON，不要解释：
{"summary":"...","items":[{"kind":"fact","text":"...","confidence":0.8}]}`;

export async function summarizeEpisode({ llm, provider, model, turns, logger = console.log }) {
  if (!llm?.stream) return null;
  if (!turns?.length) return null;

  const transcript = turns
    .map((turn) => `${turn.role === 'me' ? '对方' : '她'}：${turn.text}`)
    .join('\n');

  let out = '';
  for await (const chunk of llm.stream({
    provider,
    model,
    messages: [
      { role: 'system', content: [{ type: 'text', text: SYSTEM }] },
      { role: 'user', content: [{ type: 'text', text: transcript.slice(0, 6000) }] },
    ],
  })) {
    if (chunk.type === 'text-delta') out += chunk.text;
  }

  const parsed = parseJson(out);
  if (!parsed) {
    logger(`[extract] 没能解析出 JSON：${out.slice(0, 120)}`);
    return null;
  }

  const items = Array.isArray(parsed.items)
    ? parsed.items
        .filter((item) => item && typeof item.text === 'string' && item.text.trim())
        .slice(0, 5)
        .map((item) => ({
          kind: ['fact', 'preference', 'person', 'event'].includes(item.kind) ? item.kind : 'fact',
          text: item.text.trim().slice(0, 120),
          confidence: Math.min(1, Math.max(0.2, Number(item.confidence) || 0.6)),
        }))
    : [];

  return {
    summary: typeof parsed.summary === 'string' ? parsed.summary.trim().slice(0, 60) : null,
    items,
  };
}

/**
 * 人设自己记笔记：读旧的核心笔记 + 本轮对话，
 * 输出更新后的核心笔记、这次通话的历史记录和一句通话摘要。
 */
export async function updateNotes({
  llm,
  provider,
  model,
  persona,
  turns,
  existingCore = '',
  existingNotes = '',
  logger = console.log,
}) {
  if (!llm?.stream) return null;
  if (!turns?.length) return null;

  const traits = (persona.traits ?? [])
    .filter((trait) => trait?.name)
    .map((trait) => trait.name)
    .join('、') || '自然';
  const transcript = turns
    .map((turn) => `${turn.role === 'me' ? '对方' : '她'}：${turn.text}`)
    .join('\n');
  const current = (existingCore || existingNotes).trim() || '（还没有核心笔记）';
  const system = `你是${persona.name}，性格：${traits}。
你有一个只给自己看的两层记忆：
1. 核心笔记：长期稳定的事实、偏好、关系、约定，每次聊天都会带在身上。
2. 历史记录：某次通话具体发生了什么、去了哪、看到了什么、聊到了哪些细节，需要回忆时再查。
下面是你现在的核心笔记，以及你们刚才的一段对话。
请像真的在记笔记一样，完成三件事：

1. 用一句话概括这次通话，不超过 30 字。
2. 更新核心笔记：只保留长期稳定、以后聊天用得上的信息；删除重复、过时、一次性内容；
   把同一件事合并成简短具体的句子；总长度尽量不超过 1500 字（最多 2000 字）。
3. 写一段这次通话的历史记录：记录具体事件、细节、地点、看到/听到的东西和约定；
   比核心笔记更详细，但不要记寒暄和废话；尽量不超过 1000 字。

两层笔记都用第一人称"我"来记；提到对方时用"对方"或具体名字，不要用系统提示里的"你"。

只输出 JSON，不要解释：
{"summary":"...","core":"更新后的核心笔记","historyEntry":"这次通话的历史记录"}`;

  let out = '';
  for await (const chunk of llm.stream({
    provider,
    model,
    messages: [
      { role: 'system', content: [{ type: 'text', text: system }] },
      {
        role: 'user',
        content: [{
          type: 'text',
          text: `这是你现在的核心笔记：\n${current}\n\n这是你们刚才的对话：\n${transcript.slice(0, 6000)}\n\n请更新核心笔记并写下这次通话的历史记录。`,
        }],
      },
    ],
  })) {
    if (chunk.type === 'text-delta') out += chunk.text;
  }

  const parsed = parseJson(out);
  if (!parsed) {
    logger(`[notes] 没能解析出 JSON：${out.slice(0, 120)}`);
    return null;
  }
  const coreRaw = parsed.core ?? parsed.notes;
  const core = typeof coreRaw === 'string'
    ? coreRaw.trim().slice(0, MAX_CORE_CHARS)
    : '';
  const historyEntry = typeof parsed.historyEntry === 'string'
    ? parsed.historyEntry.trim().slice(0, MAX_HISTORY_ENTRY_CHARS)
    : '';
  const summary = typeof parsed.summary === 'string'
    ? parsed.summary.trim().slice(0, 60)
    : null;
  return { summary: summary || null, core, historyEntry };
}

/** 模型偶尔会包一层 ```json 或者加解释，这里尽量把 JSON 抠出来。 */
export function parseJson(text) {
  const raw = String(text ?? '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}
