// 不装进 DSH 也能跑：node tools/dev-gateway.js [port]
// 加 EYES_FAKE_BRAIN=1 会用假 LLM 走完整的「人设 + 记忆 + 拼接」路径，
// 用来在重启 DSH 之前验证接线是否正确。

import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Gateway } from '../src/gateway.js';
import { Memory } from '../src/memory.js';
import { NotesStore } from '../src/notes.js';
import { PersonaStore } from '../src/persona.js';
import { createBrain } from '../src/brain.js';
import { VoiceClient } from '../src/voice.js';

const port = Number(process.argv[2] ?? process.env.EYES_PORT ?? 8787);
const host = process.env.EYES_HOST ?? '127.0.0.1';
const stateDir = fileURLToPath(new URL('../.state', import.meta.url));
const useFakeBrain = process.env.EYES_FAKE_BRAIN === '1';
const useVoice = process.env.EYES_VOICE === '1';

const personaStore = new PersonaStore(fileURLToPath(new URL('../persona', import.meta.url)));
const memory = new Memory(join(stateDir, 'memory.db'), { defaultPersonaId: personaStore.get().id });
const notesStore = new NotesStore(join(stateDir, 'notes'));

/** 假 LLM：把 prompt 的关键信息编进回复，方便肉眼确认人设和记忆真的进去了。 */
const fakeLlm = {
  async *stream({ messages }) {
    const system = messages[0].content[0].text;
    const memoryLines = system.split('\n').filter((line) => line.startsWith('- ') && !line.includes('说话'));
    const userText = messages[messages.length - 1].content[0].text;
    const reply = `（假大脑）你说「${userText}」。我记得 ${Math.max(0, memoryLines.length)} 条，人设长度 ${system.length} 字。`;
    for (const piece of reply.match(/.{1,6}/gsu) ?? []) {
      await new Promise((r) => setTimeout(r, 12));
      yield { type: 'text-delta', text: piece };
    }
    yield { type: 'finish', kind: 'stop' };
  },
};

const brain = createBrain({
  llm: useFakeBrain ? fakeLlm : null,
  personaStore,
  memory,
  notesStore,
  provider: 'fake',
  model: 'fake',
});

const episodes = new Map();
const voice = useVoice
  ? new VoiceClient({ baseUrl: process.env.EYES_VOICE_URL ?? 'http://127.0.0.1:8811', logger: console.log })
  : null;

const gw = new Gateway({
  host,
  port,
  statePath: join(stateDir, 'gateway.json'),
  voice,
  panel: {
    getPersona: () => personaStore.get(),
    savePersona: (patch) => personaStore.save(patch),
    usePersona: (id) => personaStore.use(id),
    createPersona: (patch) => personaStore.create(patch),
    personas: () => personaStore.list().map((persona) => ({
      ...persona,
      memory: { ...memory.stats(persona.id), notes: notesStore.stats(persona.id) },
    })),
    mergeMemories: ({ from, to, keepSource = false } = {}) => {
      const result = memory.mergeMemories(from, to, { keepSource });
      const notes = notesStore.merge(from, to, { keepSource });
      return { ...result, notes };
    },
    getNotes: () => {
      const personaId = personaStore.get().id;
      return {
        personaId,
        core: notesStore.getCore(personaId),
        history: notesStore.getHistory(personaId),
        stats: notesStore.stats(personaId),
      };
    },
    saveNotes: ({ core, history, text } = {}) => {
      const personaId = personaStore.get().id;
      if (typeof core === 'string' || typeof text === 'string') {
        notesStore.setCore(personaId, core ?? text);
      }
      if (typeof history === 'string') notesStore.setHistory(personaId, history);
      return {
        personaId,
        core: notesStore.getCore(personaId),
        history: notesStore.getHistory(personaId),
        stats: notesStore.stats(personaId),
      };
    },
    memoryStats: () => {
      const personaId = personaStore.get().id;
      return {
        ...memory.stats(personaId),
        notes: notesStore.stats(personaId),
        recent: memory.recentEpisodes(5, personaId),
      };
    },
    model: () => ({ provider: 'fake', model: 'fake', brain: brain.available }),
  },
  reply: async ({ text, sessionId }) => {
    const episodeId = episodes.get(sessionId) ?? null;
    if (episodeId) memory.addTurn(episodeId, 'me', text);
    const answer = brain.available ? (await brain.reply({ text, episodeId })).text : `（回声）${text}`;
    if (episodeId && answer) memory.addTurn(episodeId, 'her', answer);
    return answer;
  },
  onEvent: (event) => {
    if (event.type === 'audio' || event.type === 'frame') return;
    if (event.type === 'session-start') {
      episodes.set(event.sessionId, memory.startEpisode(null, personaStore.get().id));
    }
    if (event.type === 'session-end') {
      const id = episodes.get(event.sessionId);
      if (id) memory.endEpisode(id, '开发测试通话');
      episodes.delete(event.sessionId);
    }
    console.log('[event]', JSON.stringify(event));
  },
});

await gw.start();
console.log('');
console.log('  测试页： http://localhost:' + gw.port + '/');
console.log('  配对码： ' + gw.currentPairingCode().code);
console.log('  大脑：   ' + (brain.available ? '假 LLM（含人设与记忆）' : '回声'));
console.log('  记忆库： ' + JSON.stringify(memory.stats()));
console.log('');

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    console.log('\n[eyes] shutting down…');
    await gw.stop();
    memory.close();
    process.exit(0);
  });
}
