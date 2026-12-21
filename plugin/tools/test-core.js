// 不依赖 DSH 的单元检查：记忆、人设、拼 prompt、收流、截断。
// 跑法：node tools/test-core.js

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Memory, keywordGrams } from '../src/memory.js';
import { NotesStore } from '../src/notes.js';
import { FrameStore } from '../src/frames.js';
import { PersonaStore, buildSystemPrompt } from '../src/persona.js';
import { createBrain, trimSpoken, EMPTY_REPLY_FALLBACK } from '../src/brain.js';
import { splitSentences } from '../src/gateway.js';
import { summarizeEpisode, updateNotes, parseJson } from '../src/extract.js';
import { characterPrompt, parseCharacterTag } from '../src/character.js';

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push(['ok', name, '']);
  } catch (err) {
    results.push(['FAIL', name, err.message]);
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    results.push(['ok', name, '']);
  } catch (err) {
    results.push(['FAIL', name, err.message]);
  }
}

const dir = mkdtempSync(join(tmpdir(), 'eyes-test-'));
const memory = new Memory(join(dir, 'memory.db'));
const notesStore = new NotesStore(join(dir, 'notes'));
const frameStore = new FrameStore(join(dir, 'frames'));
const personaStore = new PersonaStore(join(dir, 'persona'));

check('人设默认加载', () => {
  const persona = personaStore.get();
  assert.equal(persona.name, '小满');
  assert.ok(persona.traits.length > 0);
});

check('人设可改并立即读到', () => {
  personaStore.save({ name: '阿岚', verbosity: 'medium' });
  assert.equal(personaStore.get().name, '阿岚');
  assert.equal(personaStore.get().verbosity, 'medium');
});

check('人设：可以新建、切换，预设不丢修改', () => {
  const created = personaStore.create({ name: '第二个她', verbosity: 'long' });
  assert.equal(personaStore.get().id, created.id);
  assert.equal(personaStore.get().name, '第二个她');
  assert.ok(personaStore.list().some((item) => item.id === 'xiaoman'));
  personaStore.save({ name: '第二个她（改）' });
  personaStore.use('xiaoman');
  assert.equal(personaStore.get().name, '阿岚');
  personaStore.use(created.id);
  assert.equal(personaStore.get().name, '第二个她（改）');
  personaStore.use('xiaoman');
});

check('记忆：开场、记轮次、结束', () => {
  const id = memory.startEpisode('河边');
  assert.ok(id > 0);
  memory.addTurn(id, 'me', '这花开得像爆米花');
  memory.addTurn(id, 'her', '是啊，爆米花。');
  const turns = memory.recentTurns(id, 10);
  assert.equal(turns.length, 2);
  assert.equal(turns[0].text, '这花开得像爆米花');
  memory.endEpisode(id, '通话 2 轮');
  assert.equal(memory.stats().episodes, 1);
});

check('记忆检索：命中关键词并带上置顶', () => {
  memory.addItem({ kind: 'preference', text: '你喜欢把花比作吃的', pinned: true });
  memory.addItem({ kind: 'fact', text: '你每天六点下班' });
  const hits = memory.search('这花', 4);
  assert.ok(hits.length >= 1);
  assert.ok(hits[0].text.includes('花'));
});

check('关键词切分去掉标点', () => {
  const grams = keywordGrams('这花，开得像爆米花！');
  assert.ok(grams.includes('这花'));
  assert.ok(!grams.some((g) => g.includes('，')));
});

check('prompt 含人设、边界、记忆', () => {
  const persona = personaStore.get();
  const prompt = buildSystemPrompt(persona, { memories: [{ text: '你怕狗' }], place: '河边' });
  assert.ok(prompt.includes('阿岚'));
  assert.ok(prompt.includes('你怕狗'));
  assert.ok(prompt.includes('河边'));
  assert.ok(prompt.includes('不追问工作细节'));
});

check('prompt 含人设自己的笔记', () => {
  const persona = personaStore.get();
  const prompt = buildSystemPrompt(persona, { notes: '# 我的笔记\n- 对方喜欢桂花' });
  assert.ok(prompt.includes('对方喜欢桂花'));
});

check('prompt 含检索到的历史片段', () => {
  const persona = personaStore.get();
  const prompt = buildSystemPrompt(persona, {
    notes: '# 核心笔记\n- 对方喜欢桂花',
    history: '## 2026-12-17 · 通话 #12\n去了桂花公园',
  });
  assert.ok(prompt.includes('去了桂花公园'));
});

check('人物形象：解析模型表情标签', () => {
  assert.ok(characterPrompt().includes('开心'));
  const a = parseCharacterTag('[表情:开心] 你好呀');
  assert.equal(a.text, '你好呀');
  assert.equal(a.expression, 'happy');
  const b = parseCharacterTag('[action:shy]\n再见');
  assert.equal(b.text, '再见');
  assert.equal(b.expression, 'shy');
  assert.equal(parseCharacterTag('[表情:喜欢]').expression, 'love');
  assert.equal(parseCharacterTag('[表情:害怕]').expression, 'scared');
  assert.equal(parseCharacterTag('[表情:期待]').expression, 'expect');
});

check('笔记：按人设保存、统计并可以移动或复制合并', () => {
  notesStore.set('note-a', '# 我的笔记\n- 甲的记忆');
  notesStore.set('note-b', '# 我的笔记\n- 乙的记忆');
  assert.ok(notesStore.get('note-a').includes('甲的记忆'));
  assert.equal(notesStore.stats('note-a').lines, 2);

  const moved = notesStore.merge('note-a', 'note-b');
  assert.equal(moved.merged, true);
  assert.equal(moved.sourceCleared, true);
  assert.ok(notesStore.get('note-b').includes('甲的记忆'));
  assert.equal(notesStore.get('note-a'), '');

  notesStore.set('note-c', '# 我的笔记\n- 丙的记忆');
  const copied = notesStore.merge('note-c', 'note-b', { keepSource: true });
  assert.equal(copied.merged, true);
  assert.equal(copied.sourceCleared, false);
  assert.ok(notesStore.get('note-b').includes('丙的记忆'));
  assert.ok(notesStore.get('note-c').includes('丙的记忆'));
});

check('历史笔记：按话题检索并带出画面引用', () => {
  notesStore.setHistory(
    'history-user',
    '## 2026-12-17 19:00 · 通话 #12\n去了桂花公园，看到一只白猫。\n画面：frames/12/（2 帧）\n\n'
    + '## 2026-12-17 19:10 · 通话 #13\n聊了键盘。',
  );
  const hit = notesStore.searchHistory('history-user', '桂花公园');
  assert.ok(hit.text.includes('桂花公园'));
  assert.ok(hit.frameEpisodeIds.includes('12'));
});

check('视频帧：按通话保存、读取并挑出代表帧', () => {
  const saved = frameStore.save(12, Buffer.from('jpeg-bytes'), 1000);
  assert.ok(saved.startsWith('frames/12/'));
  assert.equal(frameStore.read(saved).toString(), 'jpeg-bytes');
  assert.equal(frameStore.list(12).length, 1);
  const picked = frameStore.pick([12], 2);
  assert.equal(picked.length, 1);
  assert.equal(picked[0].data.toString(), 'jpeg-bytes');
});

check('截断：去掉 markdown 并在句号处收尾', () => {
  const long = '# 标题\n**很长的回答**。'.repeat(30);
  const out = trimSpoken(long);
  assert.ok(out.length <= 90);
  assert.ok(!out.includes('**'));
});

check('分句：按标点切开，短碎片并入后句', () => {
  assert.deepEqual(splitSentences('今天好。我们出去走走吧。'), ['今天好。', '我们出去走走吧。']);
  assert.deepEqual(splitSentences('嗯。风很舒服，我想多走一会儿！'), ['嗯。风很舒服，我想多走一会儿！']);
  assert.deepEqual(splitSentences(''), ['']);
});

check('分句：超长句按逗号再切', () => {
  const long = '第一段话说得比较长，'.repeat(6);
  const parts = splitSentences(long, { maxChars: 30 });
  assert.ok(parts.length > 1);
  for (const part of parts) assert.ok(part.length <= 32, `too long: ${part.length}`);
  assert.equal(parts.join(''), long);
});

await checkAsync('假 LLM 走完整条链路', async () => {
  const fake = {
    async *stream({ messages }) {
      assert.equal(messages[0].role, 'system');
      assert.ok(messages[0].content[0].text.includes('阿岚'));
      yield { type: 'text-delta', text: '这花' };
      yield { type: 'text-delta', text: '真好看。' };
      yield { type: 'finish', kind: 'stop' };
    },
  };
  const brain = createBrain({ llm: fake, personaStore, memory });
  const episodeId = memory.startEpisode();
  const { text, usedMemories } = await brain.reply({ text: '这花叫什么', episodeId });
  assert.equal(text, '这花真好看。');
  assert.ok(usedMemories >= 0);
});

await checkAsync('LLM 报错时抛出而不是返回空话', async () => {
  const broken = {
    async *stream() {
      yield { type: 'finish', kind: 'error', failure: { code: 'RATE_LIMIT' } };
    },
  };
  const brain = createBrain({ llm: broken, personaStore, memory });
  await assert.rejects(() => brain.reply({ text: '在吗', episodeId: null }), /RATE_LIMIT/);
});

await checkAsync('带画面时消息里出现 image 块', async () => {
  let captured = null;
  const fake = {
    async *stream({ messages }) {
      captured = messages;
      yield { type: 'text-delta', text: '嗯，看到了。' };
      yield { type: 'finish', kind: 'stop' };
    },
  };
  const saveImage = async () => ({ attachmentId: 'img_1', mediaType: 'image/jpeg', bytes: 3, width: 1, height: 1 });
  const brain = createBrain({ llm: fake, personaStore, memory, saveImage });
  const result = await brain.reply({ text: '你看见什么了', episodeId: null, frame: Buffer.from([1, 2, 3]) });

  const last = captured[captured.length - 1];
  assert.equal(last.role, 'user');
  assert.equal(last.content[0].type, 'text');
  assert.equal(last.content[1].type, 'image');
  assert.equal(last.content[1].attachment.attachmentId, 'img_1');
  assert.equal(result.sawImage, true);
  assert.ok(captured[0].content[0].text.includes('照片'), '系统提示应说明这一轮有画面');
});

await checkAsync('没有画面时保持纯文字', async () => {
  let captured = null;
  const fake = {
    async *stream({ messages }) {
      captured = messages;
      yield { type: 'text-delta', text: '好。' };
      yield { type: 'finish', kind: 'stop' };
    },
  };
  const brain = createBrain({ llm: fake, personaStore, memory, saveImage: async () => ({}) });
  const result = await brain.reply({ text: '在吗', episodeId: null });
  const last = captured[captured.length - 1];
  assert.equal(last.content.length, 1);
  assert.equal(result.sawImage, false);
});

await checkAsync('记忆提炼：解析摘要与条目', async () => {
  const fake = {
    async *stream() {
      yield { type: 'text-delta', text: '```json\n' };
      yield {
        type: 'text-delta',
        text: '{"summary":"河边散步","items":[{"kind":"preference","text":"对方喜欢把花比作吃的","confidence":0.9},{"kind":"weird","text":"对方住在杭州"}]}',
      };
      yield { type: 'text-delta', text: '\n```' };
      yield { type: 'finish', kind: 'stop' };
    },
  };
  const turns = [
    { role: 'me', text: '这花开得像爆米花' },
    { role: 'her', text: '你上次也这么说' },
  ];
  const result = await summarizeEpisode({ llm: fake, provider: 'x', model: 'y', turns });
  assert.equal(result.summary, '河边散步');
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].kind, 'preference');
  assert.equal(result.items[1].kind, 'fact', '未知 kind 应回落成 fact');
  assert.ok(result.items[0].confidence > 0.5);
});

await checkAsync('笔记更新：人设根据对话更新核心笔记和写历史记录', async () => {
  let capturedSystem = '';
  let capturedUser = '';
  const fake = {
    async *stream({ messages }) {
      capturedSystem = messages[0].content[0].text;
      capturedUser = messages[1].content[0].text;
      yield { type: 'text-delta', text: '```json\n' };
      yield {
        type: 'text-delta',
        text: '{"summary":"聊了桂花","core":"# 核心笔记\\n- 对方喜欢桂花","historyEntry":"这次聊到对方最喜欢桂花。"}',
      };
      yield { type: 'text-delta', text: '\n```' };
      yield { type: 'finish', kind: 'stop' };
    },
  };
  const turns = [
    { role: 'me', text: '我最喜欢桂花' },
    { role: 'her', text: '记住了。' },
  ];
  const result = await updateNotes({
    llm: fake,
    provider: 'x',
    model: 'y',
    persona: personaStore.get(),
    turns,
    existingCore: '# 核心笔记\n- 对方怕狗',
    logger: () => {},
  });
  assert.ok(capturedSystem.includes('两层记忆'));
  assert.ok(capturedSystem.includes('用第一人称'));
  assert.ok(capturedUser.includes('对方怕狗'));
  assert.ok(capturedUser.includes('我最喜欢桂花'));
  assert.equal(result.summary, '聊了桂花');
  assert.ok(result.core.includes('对方喜欢桂花'));
  assert.ok(result.historyEntry.includes('最喜欢桂花'));
});

await checkAsync('大脑回复会注入当前人设的笔记', async () => {
  notesStore.set('xiaoman', '# 我的笔记\n- 对方喜欢桂花');
  let capturedSystem = '';
  const fake = {
    async *stream({ messages }) {
      capturedSystem = messages[0].content[0].text;
      yield { type: 'text-delta', text: '记得。' };
      yield { type: 'finish', kind: 'stop' };
    },
  };
  const brain = createBrain({
    llm: fake,
    personaStore,
    memory,
    notesStore,
  });
  await brain.reply({ text: '还记得吗', episodeId: null });
  assert.ok(capturedSystem.includes('对方喜欢桂花'));
});

await checkAsync('大脑回复会解析人物表情标签', async () => {
  const fake = {
    async *stream() {
      yield { type: 'text-delta', text: '[表情:开心] 嗯。' };
      yield { type: 'finish', kind: 'stop' };
    },
  };
  const brain = createBrain({ llm: fake, personaStore, memory, notesStore });
  const result = await brain.reply({ text: '你好', episodeId: null });
  assert.equal(result.text, '嗯。');
  assert.equal(result.expression, 'happy');
});

await checkAsync('大脑回复会检索历史记录并附上旧画面', async () => {
  notesStore.setHistory(
    'xiaoman',
    '## 2026-12-17 19:00 · 通话 #12\n去了桂花公园，看到一只白猫。\n画面：frames/12/（1 帧）',
  );
  let capturedMessages = null;
  const fake = {
    async *stream({ messages }) {
      capturedMessages = messages;
      yield { type: 'text-delta', text: '记得。' };
      yield { type: 'finish', kind: 'stop' };
    },
  };
  let attached = 0;
  const saveImage = async () => {
    attached += 1;
    return { attachmentId: `hist_${attached}`, mediaType: 'image/jpeg' };
  };
  const brain = createBrain({
    llm: fake,
    personaStore,
    memory,
    notesStore,
    frameStore,
    saveImage,
  });
  await brain.reply({ text: '桂花公园', episodeId: null });
  const system = capturedMessages[0].content[0].text;
  assert.ok(system.includes('去了桂花公园'));
  const last = capturedMessages[capturedMessages.length - 1];
  assert.ok(last.content.some((item) => item.type === 'image'));
  assert.ok(attached >= 1);
});

check('记忆去重：同样内容不重复写', () => {
  memory.addItem({ kind: 'fact', text: '对方住在杭州' });
  assert.equal(memory.hasItem('对方住在杭州'), true);
  assert.equal(memory.hasItem('对方住在上海'), false);
});

check('记忆：按人设分开读写', () => {
  memory.addItem({ kind: 'fact', text: '甲人设记得杭州', personaId: 'persona-a' });
  memory.addItem({ kind: 'fact', text: '乙人设记得上海', personaId: 'persona-b' });
  const aHits = memory.search('杭州', 4, 'persona-a').map((item) => item.text);
  const bHits = memory.search('杭州', 4, 'persona-b').map((item) => item.text);
  assert.ok(aHits.includes('甲人设记得杭州'));
  assert.ok(!bHits.includes('甲人设记得杭州'));
  assert.equal(memory.hasItem('甲人设记得杭州', 'persona-b'), false);
  assert.equal(memory.stats('persona-a').items, 1);
  assert.equal(memory.stats('persona-b').items, 1);
});

check('记忆：可以移动或复制合并到另一个人设', () => {
  const episodeA = memory.startEpisode('河边', 'persona-a');
  memory.addTurn(episodeA, 'me', '合并测试');
  memory.addItem({ kind: 'fact', text: '来源人设记忆', personaId: 'persona-a' });
  const moved = memory.mergeMemories('persona-a', 'persona-b');
  assert.equal(moved.episodes, 1);
  assert.ok(moved.items >= 2);
  assert.equal(memory.stats('persona-a').items, 0);
  assert.equal(memory.stats('persona-a').episodes, 0);
  assert.equal(memory.hasItem('来源人设记忆', 'persona-b'), true);

  memory.addItem({ kind: 'fact', text: '复制用的记忆', personaId: 'persona-c' });
  const copied = memory.mergeMemories('persona-c', 'persona-b', { keepSource: true });
  assert.equal(copied.keepSource, true);
  assert.equal(copied.items, 1);
  assert.equal(memory.hasItem('复制用的记忆', 'persona-c'), true);
  assert.equal(memory.hasItem('复制用的记忆', 'persona-b'), true);
});

check('老记忆库会迁移到指定人设', () => {
  const legacyFile = join(dir, 'legacy-memory.db');
  const legacy = new DatabaseSync(legacyFile);
  legacy.exec(`
    CREATE TABLE episode (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at INTEGER NOT NULL, ended_at INTEGER, place TEXT, summary TEXT, turns INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE turn (id INTEGER PRIMARY KEY AUTOINCREMENT, episode_id INTEGER NOT NULL, ts INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL);
    CREATE TABLE memory_item (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, text TEXT NOT NULL, source_episode INTEGER, created_at INTEGER NOT NULL, last_used_at INTEGER, pinned INTEGER NOT NULL DEFAULT 0, confidence REAL NOT NULL DEFAULT 0.6);
    INSERT INTO episode (started_at, place, turns) VALUES (1, '河边', 1);
    INSERT INTO memory_item (kind, text, created_at) VALUES ('fact', '老记忆', 1);
  `);
  legacy.close();
  const migrated = new Memory(legacyFile, { defaultPersonaId: 'migrated-persona' });
  assert.equal(migrated.stats('migrated-persona').items, 1);
  assert.equal(migrated.stats('migrated-persona').episodes, 1);
  assert.equal(migrated.hasItem('老记忆', 'migrated-persona'), true);
  assert.equal(migrated.hasItem('老记忆', 'xiaoman'), false);
  migrated.close();
});

await checkAsync('通话按 episode 所属人设取笔记，不跟当前切换漂移', async () => {
  const persona = personaStore.create({ name: '测试人设甲' });
  const episodeId = memory.startEpisode(null, persona.id);
  notesStore.set(persona.id, '# 我的笔记\n- 我记得对方喜欢月饼');
  personaStore.use('xiaoman');
  let captured = '';
  const fake = {
    async *stream({ messages }) {
      captured = messages[0].content[0].text;
      yield { type: 'text-delta', text: '记得。' };
      yield { type: 'finish', kind: 'stop' };
    },
  };
  const brain = createBrain({ llm: fake, personaStore, memory, notesStore });
  await brain.reply({ text: '月饼', episodeId });
  assert.ok(captured.includes('测试人设甲'));
  assert.ok(captured.includes('记得对方喜欢月饼'));
});

await checkAsync('空回复：重试一次能救回来', async () => {
  let calls = 0;
  const fake = {
    async *stream() {
      calls += 1;
      if (calls === 1) {
        yield { type: 'finish', kind: 'stop' };
        return;
      }
      yield { type: 'text-delta', text: '嗯，我在听。' };
      yield { type: 'finish', kind: 'stop' };
    },
  };
  const brain = createBrain({ llm: fake, personaStore, memory });
  const result = await brain.reply({ text: '在吗', episodeId: null });
  assert.equal(calls, 2, '应该重试一次');
  assert.equal(result.text, '嗯，我在听。');
  assert.equal(result.fellBack, false);
});

await checkAsync('空回复：重试也无果时用兜底话术', async () => {
  const fake = {
    async *stream() {
      yield { type: 'text-delta', text: '   ' };
      yield { type: 'finish', kind: 'stop' };
    },
  };
  const brain = createBrain({ llm: fake, personaStore, memory });
  const result = await brain.reply({ text: '在吗', episodeId: null });
  assert.equal(result.text, EMPTY_REPLY_FALLBACK);
  assert.equal(result.fellBack, true);
});

for (const [status, name, message] of results) {
  console.log(`${status === 'ok' ? '✓' : '✗'} ${name}${message ? ' — ' + message : ''}`);
}
const failed = results.filter(([status]) => status !== 'ok').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
