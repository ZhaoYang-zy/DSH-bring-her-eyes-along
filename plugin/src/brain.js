// 大脑：把人设 + 记忆 + 最近几轮 + 这句话，交给 DSH 的 LLM 路由，拿回一句话。
// 默认只做一次流式请求——电话要的是首字快；开了工具模式就先走 call-agent 的子会话，
// 子会话不可用/超时再退回这里的一次性请求，保证电话不会断。

import { buildSystemPrompt } from './persona.js';
import { characterPrompt, parseCharacterTag } from './character.js';

const MAX_CHARS = 90;

/** 模型实在不肯开口时，用这句话接住，避免手机端静音。 */
export const EMPTY_REPLY_FALLBACK = '嗯，我在听。';

export function createBrain({
  llm,
  personaStore,
  memory,
  notesStore = null,
  frameStore = null,
  provider = 'deepseek-official',
  model = 'deepseek-flash',
  saveImage = null,
  logger = console.log,
  // 子会话回复（call-agent.js）。返回 null = 这条链路没接上，退回一次普通请求。
  agentReply = null,
}) {
  return {
    available: Boolean(llm?.stream),

    /**
     * @param {{ text: string, sessionId?: string|number, episodeId?: number|null,
     *           place?: string|null, frame?: Buffer|null }} args
     * @returns {Promise<{text: string, usedMemories: number, sawImage: boolean}>}
     */
    async reply({ text, sessionId, episodeId, place = null, frame = null }) {
      if (!llm?.stream) throw new Error('llm-unavailable');

      const episodePersonaId = memory?.personaOfEpisode?.(episodeId) ?? null;
      const persona = (episodePersonaId && personaStore.getById?.(episodePersonaId)) || personaStore.get();
      const personaId = persona.id;
      const notes = notesStore?.getCore?.(personaId) ?? notesStore?.get?.(personaId) ?? '';
      const recentForQuery = memory ? memory.recentTurns(episodeId, 2) : [];
      const historyQuery = [text, ...recentForQuery.map((turn) => turn.text)].join(' ');
      const historyResult = notesStore?.searchHistory?.(personaId, historyQuery, {
        limit: 2,
        maxChars: 2000,
      }) ?? { text: '', frameEpisodeIds: [] };

      let imageRef = null;
      if (frame && saveImage) {
        try {
          imageRef = await saveImage(frame);
        } catch (err) {
          logger(`[brain] 图片附件保存失败，退回纯文字：${err?.message ?? err}`);
        }
      }

      const historyImageRefs = [];
      if (saveImage && frameStore && historyResult.frameEpisodeIds?.length) {
        const frames = frameStore.pick?.(historyResult.frameEpisodeIds, 2) ?? [];
        for (const frameInfo of frames) {
          try {
            const ref = await saveImage(frameInfo.data);
            if (ref) historyImageRefs.push(ref);
          } catch (err) {
            logger(`[brain] 历史画面附件保存失败：${err?.message ?? err}`);
          }
        }
      }

      // 子会话优先：一通电话一个 agent，工具调用和多轮回传由它自己处理。
      // 它返回 null / 抛错时，下面这条普通请求接住，保证电话不会断。
      if (agentReply) {
        try {
          const viaAgent = await agentReply({
            sessionId,
            text,
            place,
            imageRef,
            personaId,
            historyText: historyResult.text,
            historyImageRefs,
          });
          if (viaAgent) {
            const parsedAgent = parseCharacterTag(trimSpoken(viaAgent.text));
            const spoken = parsedAgent.text;
            return {
              text: spoken || EMPTY_REPLY_FALLBACK,
              expression: parsedAgent.expression,
              usedMemories: notes.trim() || historyResult.text.trim() ? 1 : 0,
              sawImage: Boolean(imageRef),
              fellBack: !spoken,
              toolCalls: viaAgent.toolCalls ?? 0,
              viaAgent: true,
            };
          }
        } catch (err) {
          logger(`[brain] 子会话回复失败，改用普通回复：${err?.message ?? err}`);
        }
      }

      const system = buildSystemPrompt(persona, {
        notes,
        history: historyResult.text,
        place,
        seesImage: Boolean(imageRef),
      });

      const recentTurns = memory ? memory.recentTurns(episodeId, 6) : [];
      const content = [{ type: 'text', text }];
      if (imageRef) content.push({ type: 'image', attachment: imageRef });
      if (historyImageRefs.length) {
        content.push({ type: 'text', text: '（下面是你更早的通话里保存的画面，用来回忆当时的场景）' });
        for (const ref of historyImageRefs) content.push({ type: 'image', attachment: ref });
      }

      const messages = [
        { role: 'system', content: [{ type: 'text', text: system }] },
        ...recentTurns.map((turn) => ({
          role: turn.role === 'me' ? 'user' : 'assistant',
          content: [{ type: 'text', text: turn.text }],
        })),
        { role: 'user', content },
      ];

      let out = '';
      let failure = null;

      const collect = async (msgs) => {
        let text = '';
        let lastFailure = null;
        for await (const chunk of llm.stream({ provider, model, messages: msgs })) {
          if (chunk.type === 'text-delta') text += chunk.text;
          else if (chunk.type === 'finish' && chunk.kind !== 'stop' && chunk.failure) lastFailure = chunk.failure;
        }
        return { text, failure: lastFailure };
      };

      let result = await collect(messages);
      out = result.text;
      failure = result.failure;

      if (failure && !out.trim()) {
        const err = new Error(failure.code ?? 'llm-failed');
        err.code = failure.code;
        throw err;
      }

      let parsedSpeech = parseCharacterTag(trimSpoken(out));
      let speech = parsedSpeech.text;
      let expression = parsedSpeech.expression;
      let fellBack = false;

      // 模型偶尔会回一个空串（或只剩标点），手机那边就静音了。
      // 先补一句催促再试一次，还不行就给一句兜底，绝不让通话出现"死寂"。
      if (!speech) {
        const retryContent = [...content, { type: 'text', text: '（你刚才没出声，随便说一句也行）' }];
        const retry = await collect([...messages.slice(0, -1), { role: 'user', content: retryContent }]);
        parsedSpeech = parseCharacterTag(trimSpoken(retry.text));
        speech = parsedSpeech.text;
        if (!expression) expression = parsedSpeech.expression;
        if (!speech) {
          speech = EMPTY_REPLY_FALLBACK;
          fellBack = true;
        }
        logger(`[brain] 空回复，${fellBack ? '已用兜底话术' : '重试成功'}`);
      }

      return {
        text: speech,
        expression,
        usedMemories: notes.trim() || historyResult.text.trim() ? 1 : 0,
        sawImage: Boolean(imageRef),
        fellBack,
        toolCalls: 0,
      };
    },
  };
}

const OBSERVE_PROMPT = `你在陪对方走路，手里有他刚拍的一张画面。
只有当画面里确实有值得说一句的东西（新出现的、变化的、和你记得的事有关的），才说一句。
要求：不超过 20 个字，像随口一说，不要提问，不要描述整个画面，不要客套。
如果没什么特别的，只输出 PASS 四个字母，不要输出其它任何内容。`;

/**
 * 主动性：看一眼画面，决定要不要先开口。
 * @returns {Promise<{text: string|null, skipped: boolean}>}
 */
export async function observe({
  llm,
  personaStore,
  memory,
  notesStore = null,
  saveImage,
  provider,
  model,
  frame,
  episodeId,
  logger = console.log,
}) {
  if (!llm?.stream || !frame || !saveImage) return { text: null, skipped: true };

  let imageRef = null;
  try {
    imageRef = await saveImage(frame);
  } catch {
    return { text: null, skipped: true };
  }

  const persona = personaStore.get();
  const notes = notesStore?.getCore?.(persona.id) ?? notesStore?.get?.(persona.id) ?? '';
  const recent = memory ? memory.recentTurns(episodeId, 4).map((t) => t.text).join(' / ') : '';
  const system = [
    `你是${persona.name}，性格：${persona.traits.map((t) => t.name).join('、')}。`,
    OBSERVE_PROMPT,
    characterPrompt(),
    notes.trim() ? `你自己的笔记：\n${notes.trim()}` : '',
    recent ? `你们刚聊到：${recent}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  let out = '';
  for await (const chunk of llm.stream({
    provider,
    model,
    messages: [
      { role: 'system', content: [{ type: 'text', text: system }] },
      { role: 'user', content: [{ type: 'text', text: '（这一帧是你此刻看到的）' }, { type: 'image', attachment: imageRef }] },
    ],
  })) {
    if (chunk.type === 'text-delta') out += chunk.text;
  }

  const parsed = parseCharacterTag(trimSpoken(out));
  const text = parsed.text;
  if (!text || /^PASS/i.test(text) || text.length > 40) {
    return { text: null, skipped: true };
  }
  return { text, expression: parsed.expression, skipped: false };
}

/** 口语化收尾：去掉 markdown、列表、多余空白，超长截断在句号处。 */
export function trimSpoken(text) {
  let value = String(text ?? '')
    .replace(/```[\s\S]*?```/g, '')
    // Markdown 链接/图片只留文字，别让 TTS 把 URL 念出来
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[\s>*#-]+/gm, '')
    .replace(/\*\*/g, '')
    .replace(/\n{2,}/g, '\n')
    .trim();

  if (value.length > MAX_CHARS) {
    const cut = value.slice(0, MAX_CHARS);
    const end = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'));
    value = end > 20 ? cut.slice(0, end + 1) : cut;
  }
  return value;
}
