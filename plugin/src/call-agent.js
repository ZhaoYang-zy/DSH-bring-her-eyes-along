// 「一通电话一个子会话」：每次通话在 DSH 里建一个子 agent，她的回复走 agent 自己的
// 循环，工具调用、多轮回传、replayState 都由 agent-loop 处理，不再手工拼 llm.stream。
//
// 三件事在这里落地：
//   1. 会话：session-start 预建、挂断 dispose；同一次通话的多轮共用同一个 agent。
//   2. 白名单：setup 里用 ctx.tools.restrict({ allow }) 只放出面板勾选的工具。
//   3. 档位：GEARS 的 reasoningEffort + 最多几步工具（写进人设，软约束）。

import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { gearOf } from './settings.js';

/** 子会话挂的标准 preset：自带 web / 提问 / 待办等工具，不需要我们自己注册。 */
export const CALL_PRESET = 'standard';

/** 这个 section 名和 dsh-system-prompt 的部署人设同名，注册在 agent 作用域就会覆盖它。 */
const PERSONA_SECTION = 'deployment:persona-prefix';

const CREATE_TIMEOUT_MS = 10_000;
const TURN_TIMEOUT_MS = 45_000;

/** 取一条消息里的纯文本（assistant 消息可能还带 tool-call 块）。 */
function textOf(message) {
  if (!message) return '';
  return (message.content ?? [])
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
    .trim();
}

function countToolCalls(messages) {
  let calls = 0;
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const block of message.content ?? []) {
      if (block?.type === 'tool-call') calls += 1;
    }
  }
  return calls;
}

function timeout(ms) {
  let timer;
  const promise = new Promise((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return { promise, cancel: () => clearTimeout(timer) };
}

/** 面板上工具列表的分组顺序。 */
const TOOL_GROUP_ORDER = ['联网', '浏览器', '文件', '命令', '协作', 'Office', '后台任务', '定时', '目标', '其它'];

/** 会动本机文件、执行命令、派子 agent 或改 DSH 本身的工具，面板上要标出来。 */
const DANGER_TOOLS = new Set([
  'write', 'edit', 'apply_patch', 'pwsh', 'bash',
  'plugin_manager', 'subagent', 'subagent_fork', 'workflow',
  'browser_install', 'browser_eval',
]);

function toolGroupOf(name) {
  if (name.startsWith('browser_')) return '浏览器';
  if (name.startsWith('web_')) return '联网';
  if (['read', 'write', 'edit', 'apply_patch', 'glob', 'grep'].includes(name)) return '文件';
  if (name === 'pwsh' || name === 'bash') return '命令';
  if (name.startsWith('subagent') || name === 'workflow' || name.startsWith('team_task')
    || ['list_agents', 'send_message', 'wait_agent', 'list_subagent_models'].includes(name)) return '协作';
  if (name.startsWith('office_')) return 'Office';
  if (name.startsWith('job_')) return '后台任务';
  if (name.startsWith('schedule_')) return '定时';
  if (name.startsWith('goal_') || ['update_goal', 'get_goal', 'create_goal'].includes(name)) return '目标';
  return '其它';
}

function describeTool(tool) {
  return {
    name: tool.name,
    description: String(tool.description ?? '').replace(/\s+/g, ' ').slice(0, 220),
    group: toolGroupOf(tool.name),
    danger: DANGER_TOOLS.has(tool.name) || tool.name.startsWith('office_'),
  };
}

export function createCallAgents({
  agents,
  llm,
  provider,
  model,
  personaStore,
  memory,
  notesStore = null,
  settings,
  buildSystemPrompt,
  cwd,
  getGlobalTools = null,
  getPersistence = null,
  logger = console.log,
}) {
  /** sessionId -> Promise<Call> */
  const calls = new Map();
  let disposed = false;
  /** 面板工具列表缓存：建探测子会话有点重，30 秒内复用。 */
  let toolsCache = { at: 0, tools: [] };
  const TOOLS_CACHE_MS = 30_000;

  if (cwd) {
    try {
      mkdirSync(cwd, { recursive: true });
    } catch {}
  }

  function enabled() {
    const current = settings.get();
    if (!current.agentMode) return false;
    if (!Array.isArray(current.toolWhitelist) || current.toolWhitelist.length === 0) return false;
    return gearOf(current).maxToolRounds > 0;
  }

  /** 档位 -> 适配器真正接受的 reasoningEffort；模型不支持就退回它的默认值。 */
  async function resolveEffort(gear) {
    if (!gear.reasoningEffort || !llm?.resolveModelInfo) return undefined;
    try {
      const info = await llm.resolveModelInfo(provider, model);
      const efforts = info?.reasoning?.efforts ?? [];
      if (!efforts.length) return undefined;
      const ids = efforts.map((item) => item.id);
      if (ids.includes(gear.reasoningEffort)) return gear.reasoningEffort;
      return info.reasoning?.defaultEffort ?? undefined;
    } catch (err) {
      logger(`[call-agent] 读取模型档位失败，用适配器默认值：${err?.message ?? err}`);
      return undefined;
    }
  }

  async function create(sessionId, personaId = null) {
    const current = settings.get();
    const gear = gearOf(current);
    const allow = [...new Set(current.toolWhitelist ?? [])];
    const effort = await resolveEffort(gear);
    const boundPersonaId = personaId || personaStore.get().id;

    // 这一通电话里每轮都会更新的上下文：人设 section 在被组装时读它，
    // 所以"现在几点、记起了什么、这轮有没有照片"不需要再塞进用户消息。
    const state = { text: '', place: null, seesImage: false, personaId: boundPersonaId, historyText: '' };

    const agentSessionId = `eyes-${sessionId}-${randomUUID()}`;
    const handle = await agents.create({
      sessionId: agentSessionId,
      meta: {
        origin: 'subagent',
        ...(cwd ? { cwd } : {}),
      },
      agentOptions: {
        provider,
        model,
        ...(effort ? { reasoningEffort: effort } : {}),
      },
      setup: async (agentCtx) => {
        // 先把标准 preset 挂进子会话：工具都在 preset 的子作用域里。
        const presets = agentCtx.get?.('agentPresets');
        if (presets?.mount) {
          try {
            await presets.mount(agentCtx, CALL_PRESET);
          } catch (err) {
            logger(`[call-agent] 挂 preset「${CALL_PRESET}」失败，这次通话退回普通回复：${err?.message ?? err}`);
          }
        }

        // 完整人设：complete=true 会让它成为唯一的 system prompt，
        // 把 DSH 默认的"编程助手"提示和运行时上下文全部压掉。
        agentCtx.systemPrompt.section({
          name: PERSONA_SECTION,
          order: agentCtx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
           complete: true,
           text: () => {
            const persona = personaStore.getById?.(state.personaId) ?? personaStore.get();
            const base = buildSystemPrompt(persona, {
              notes: notesStore?.getCore?.(state.personaId) ?? notesStore?.get?.(state.personaId) ?? '',
              history: state.historyText ?? '',
              place: state.place,
              seesImage: state.seesImage,
            });
            const budget = gear.maxToolRounds > 0
              ? `\n你手边有工具，这一轮最多用 ${gear.maxToolRounds} 步。能直接回答就先直接说；要查的话先说一句"我看一下"。`
                + '\n工具结果里的数字和事实要照着说，别自己猜；拿不准就说"我没查到"，不要编。'
              : '';
            return base + budget;
          },
        });
        agentCtx.systemPrompt.suppressRuntimeContext();

        // 更稳的一层：同名 scoped context 会把 preset / 全局里的运行上下文直接顶掉。
        // 必须是 required:false 的空文本，refreshContext 才不会把它们加回来。
        try {
          agentCtx.systemPrompt.context({
            name: 'subagent:identity',
            order: agentCtx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION'),
            text: () => '',
          });
          agentCtx.systemPrompt.context({
            name: 'working-directory:current',
            order: agentCtx.systemPrompt.getContextOrder('WORKING_DIRECTORY'),
            text: () => '',
          });
        } catch {}

        // required 的运行上下文（工作目录 / 子 agent 身份）不会被 suppress 掉，
        // 而且 working-directory 会在外层监听器里再加回来；我们在最外层等 next()
        // 全部跑完再摘掉它们，只留下人设。
        agentCtx.on('system-prompt/assemble', async (_assembly, _context, next) => {
          const result = await next();
          const contexts = Array.isArray(result?.contexts) ? result.contexts : [];
          const kept = contexts.filter(
            (entry) => entry?.name !== 'working-directory:current' && entry?.name !== 'subagent:identity',
          );
          return kept.length === contexts.length ? result : { ...result, contexts: kept };
        }, { prepend: true });

        // time-context / agent-instructions 都是 agent/pre-step 里追加的用户消息，
        // 它们不在 system prompt 里。注册成 prepend，保证我们在它们后面跑，
        // 能把这些与"打电话"无关的上下文摘掉（人设里已经有时间）。
        agentCtx.on('agent/pre-step', async (_payload, next) => {
          const decision = await next();
          if (decision?.kind !== 'enter') return decision;
          const kept = decision.messages.filter((message) => {
            const kind = message?.source?.kind;
            return kind !== 'time-context' && kind !== 'agent-instructions';
          });
          return kept.length === decision.messages.length ? decision : { ...decision, messages: kept };
        }, { prepend: true });

        // 白名单：restrict 会按 agent 作用域解析 preset 里的工具。
        // 名字对不上就让创建失败——宁可退回普通回复，也不要把 preset 的整套工具漏出去。
        try {
          agentCtx.tools.restrict({ allow });
        } catch (err) {
          const error = new Error(`工具白名单不匹配：${err?.message ?? err}`);
          error.code = 'tool-whitelist-mismatch';
          throw error;
        }
      },
    });

    logger(`[call-agent] 会话 #${sessionId} 的子 agent 已建：${agentSessionId}（档位 ${gear.id}，白名单 ${allow.join(',') || '无'}）`);
    return { handle, state, agentSessionId, gear, allow, text: '', closed: false };
  }

  /** 预建：通话一开始就建，等第一句话时不用再等建会话。 */
  function prefetch(sessionId, personaId = null) {
    if (disposed || !enabled() || calls.has(sessionId)) return;
    const promise = create(sessionId, personaId);
    promise.catch(() => {}); // 失败留给第一轮兜底，prefetch 自己不要变成未处理拒绝
    calls.set(sessionId, promise);
  }

  async function ensure(sessionId, personaId = null) {
    if (calls.has(sessionId)) {
      const existing = calls.get(sessionId);
      try {
        return await existing;
      } catch {
        calls.delete(sessionId);
      }
    }
    const promise = create(sessionId, personaId);
    calls.set(sessionId, promise);
    try {
      return await promise;
    } catch (err) {
      calls.delete(sessionId);
      throw err;
    }
  }

  /**
   * 她的一轮回复。
   * @returns {Promise<{text: string, toolCalls: number}|null>} null = 这条链路不可用，交给普通大脑
   */
  async function reply({
    sessionId,
    text,
    place = null,
    imageRef = null,
    personaId = null,
    historyText = '',
    historyImageRefs = [],
  }) {
    if (disposed || !enabled()) {
      await dispose(sessionId);
      return null;
    }

    const guard = timeout(CREATE_TIMEOUT_MS);
    let call;
    try {
      call = await Promise.race([
        ensure(sessionId, personaId),
        guard.promise.then(() => {
          throw new Error('create-timeout');
        }),
      ]);
    } catch (err) {
      logger(`[call-agent] 会话 #${sessionId} 建子 agent 失败，退回普通回复：${err?.message ?? err}`);
      // 建得慢的那个晚点还会回来：别把它留在内存里。
      const pending = calls.get(sessionId);
      calls.delete(sessionId);
      pending?.then((late) => late?.handle?.dispose?.()).catch(() => {});
      return null;
    } finally {
      guard.cancel();
    }
    if (call.closed) return null;

    const { handle, state } = call;
    state.text = text;
    state.place = place ?? null;
    state.seesImage = Boolean(imageRef);
    state.historyText = historyText;

    const content = [];
    if (imageRef) content.push({ type: 'image', attachment: imageRef });
    if (historyImageRefs.length) {
      content.push({ type: 'text', text: '（下面是你更早的通话里保存的画面，用来回忆当时的场景）' });
      for (const ref of historyImageRefs) content.push({ type: 'image', attachment: ref });
    }
    content.push({ type: 'text', text: String(text ?? '') });

    const before = safeMessageCount(handle.agent);

    try {
      handle.agent.followup({
        id: randomUUID(),
        role: 'user',
        content,
        source: { kind: 'user' },
      });
    } catch (err) {
      logger(`[call-agent] 投递失败，退回普通回复：${err?.message ?? err}`);
      return null;
    }

    let timedOut = false;
    const turnGuard = timeout(TURN_TIMEOUT_MS);
    try {
      await Promise.race([
        handle.agent.whenIdle(),
        turnGuard.promise.then(() => {
          timedOut = true;
        }),
      ]);
    } catch (err) {
      logger(`[call-agent] 子 agent 这一轮失败：${err?.message ?? err}`);
      return null;
    } finally {
      turnGuard.cancel();
    }

    if (timedOut) {
      logger(`[call-agent] 会话 #${sessionId} 这一轮超过 ${TURN_TIMEOUT_MS / 1000}s，打断它`);
      try {
        handle.agent.cancel({ kind: 'hook', reason: 'call-turn-timeout' });
      } catch {}
    }

    let messages = [];
    try {
      messages = handle.agent.session.deriveMessages().slice(before);
    } catch (err) {
      logger(`[call-agent] 读子会话消息失败：${err?.message ?? err}`);
    }

    const answer = [...messages].reverse().find((message) => message.role === 'assistant' && textOf(message));
    const speech = textOf(answer);
    if (!speech && !timedOut) {
      logger('[call-agent] 这一轮没有文字，交给普通回复兜底');
      return null;
    }
    return { text: speech, toolCalls: countToolCalls(messages), timedOut };
  }

  function safeMessageCount(agent) {
    try {
      return agent.session.deriveMessages().length;
    } catch {
      return 0;
    }
  }

  const PROBE_PREFIXES = ['eyes-selftest-', 'tool-list-'];

  function isProbeSession(id) {
    return typeof id === 'string' && PROBE_PREFIXES.some((prefix) => id.startsWith(prefix));
  }

  /**
   * 只删探针会话（selftest / tool-list）的持久化目录。
   * handle.dispose() 只从运行中的 store 移除，磁盘上的 session.v4.jsonl.zstd 不会自己消失；
   * 真实通话的 eyes-<n>-* 不在这里删，保留给排查。
   */
  async function removeStoredSession(sessionId) {
    if (!isProbeSession(sessionId)) return false;
    const persistence = getPersistence?.();
    if (!persistence?.stat) return false;
    try {
      const snapshot = await persistence.stat(sessionId);
      const path = snapshot?.location?.path;
      if (!path) return false;
      const dir = dirname(path);
      // 双保险：只删"目录名正好是 sessionId"的那一层，避免路径规则变了误删
      if (basename(dir) !== sessionId) {
        logger(`[call-agent] 不删 ${sessionId}：路径目录名不匹配（${path}）`);
        return false;
      }
      await rm(dir, { recursive: true, force: true });
      logger(`[call-agent] 已清理探针会话 ${sessionId}`);
      return true;
    } catch (err) {
      logger(`[call-agent] 清理探针会话 ${sessionId} 失败：${err?.message ?? err}`);
      return false;
    }
  }

  /** 插件启动时扫一遍持久化列表，把上一次运行留下的探针会话清掉。 */
  async function cleanupProbeSessions() {
    const persistence = getPersistence?.();
    if (!persistence?.list) return { ok: false, error: 'persistence-unavailable' };
    try {
      const sessions = await persistence.list();
      const ids = [];
      let removed = 0;
      for (const snapshot of sessions) {
        const id = snapshot?.header?.id;
        if (!isProbeSession(id)) continue;
        ids.push(id);
        if (await removeStoredSession(id)) removed += 1;
      }
      if (removed) logger(`[call-agent] 启动清理：删除 ${removed} 个探针会话目录`);
      return { ok: true, listed: sessions.length, probes: ids.length, removed, ids: ids.slice(0, 20) };
    } catch (err) {
      logger(`[call-agent] 启动清理探针会话失败：${err?.message ?? err}`);
      return { ok: false, error: String(err?.message ?? err) };
    }
  }

  /**
   * 列出一通电话里"可以白名单"的工具：全局 Host 工具 + standard preset 工具。
   * 做法是建一个临时子会话（不设人设、不加 restrict），让 systemPrompt 组装一次，
   * 从 assembly.tools 拿真实模型工具清单，然后立刻拆掉。结果缓存 30 秒。
   * @param {{refresh?: boolean}} [options]
   * @returns {Promise<Array<{name: string, description: string, group: string, danger: boolean}>>}
   */
  async function listTools({ refresh = false } = {}) {
    if (!refresh && toolsCache.tools.length && Date.now() - toolsCache.at < TOOLS_CACHE_MS) {
      return toolsCache.tools;
    }

    let raw = [];
    let handle = null;
    const sessionId = `tool-list-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      handle = await agents.create({
        sessionId,
        meta: {
          origin: 'subagent',
          ...(cwd ? { cwd } : {}),
        },
        setup: async (agentCtx) => {
          const presets = agentCtx.get?.('agentPresets');
          if (presets?.mount) {
            try {
              await presets.mount(agentCtx, CALL_PRESET);
            } catch (err) {
              logger(`[call-agent] 列工具时挂 preset「${CALL_PRESET}」失败：${err?.message ?? err}`);
            }
          }
        },
      });
      const assembly = await handle.agent.ctx.systemPrompt.assemble({
        scope: handle.agent,
        agent: handle.agent,
      });
      raw = Array.isArray(assembly?.tools) ? assembly.tools : [];
    } catch (err) {
      logger(`[call-agent] 读取可用工具失败，退回全局工具：${err?.message ?? err}`);
      try {
        raw = getGlobalTools?.() ?? [];
      } catch {}
    } finally {
      if (handle) {
        try {
          await handle.dispose();
        } catch {}
      }
      await removeStoredSession(sessionId);
    }

    const seen = new Set();
    const tools = [];
    for (const tool of raw) {
      if (!tool?.name || tool.name === 'run_code' || seen.has(tool.name)) continue;
      seen.add(tool.name);
      tools.push(describeTool(tool));
    }
    tools.sort((a, b) => {
      const group = TOOL_GROUP_ORDER.indexOf(a.group) - TOOL_GROUP_ORDER.indexOf(b.group);
      return group || a.name.localeCompare(b.name);
    });
    toolsCache = { at: Date.now(), tools };
    return tools;
  }

  async function dispose(sessionId) {
    const promise = calls.get(sessionId);
    if (!promise) return;
    calls.delete(sessionId);
    try {
      const call = await promise;
      call.closed = true;
      await call.handle.dispose();
    } catch {
      // 建到一半就挂断、或已经自己退出：不需要再做什么
    }
  }

  function disposeAll() {
    disposed = true;
    const all = [...calls.keys()];
    return Promise.all(all.map((sessionId) => dispose(sessionId)));
  }

  /**
   * 现场自检：真的建一个子 agent、问一句、读出回复、拆掉。
   * 只给 /api/probe?agent=1 用，平时不跑。
   */
  async function selftest(question = '你好，用一句话告诉我你现在是谁。') {
    const sessionId = `selftest-${Date.now()}`;
    const startedAt = Date.now();
    let probeSessionId = null;
    try {
      const call = await ensure(sessionId);
      probeSessionId = call.agentSessionId;
      const handle = call.handle;
      const agent = handle.agent;
      const describe = (value) => {
        if (value === null || value === undefined) return String(value);
        const proto = Object.getPrototypeOf(value);
        const names = [];
        for (let cursor = proto; cursor && cursor !== Object.prototype; cursor = Object.getPrototypeOf(cursor)) {
          for (const name of Object.getOwnPropertyNames(cursor)) {
            if (name !== 'constructor' && !names.includes(name)) names.push(name);
          }
        }
        return {
          typeof: typeof value,
          constructor: value.constructor?.name ?? null,
          ownKeys: Object.keys(value).slice(0, 20),
          protoMethods: names.slice(0, 40),
        };
      };

      const before = safeMessageCount(agent);
      agent.followup({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: question }],
        source: { kind: 'user' },
      });
      await agent.whenIdle();

      let messages = [];
      try {
        messages = agent.session.deriveMessages().slice(before);
      } catch (err) {
        messages = [{ error: String(err?.message ?? err) }];
      }

      let offeredTools = [];
      try {
        offeredTools = (agent.session.requestHeader?.()?.tools ?? []).map((tool) => tool.name);
      } catch {}

      const answer = [...messages].reverse().find((message) => message.role === 'assistant' && textOf(message));
      return {
        ok: true,
        ms: Date.now() - startedAt,
        handle: describe(handle),
        agent: describe(agent),
        has: {
          session: Boolean(agent.session),
          inject: typeof agent.inject,
          followup: typeof agent.followup,
          steer: typeof agent.steer,
          whenIdle: typeof agent.whenIdle,
          cancel: typeof agent.cancel,
          ctx: Boolean(agent.ctx),
          model: Boolean(agent.model),
          inbox: Boolean(agent.inbox),
        },
        allow: call.allow,
        offeredTools,
        toolCalls: countToolCalls(messages),
        answer: textOf(answer),
        lastEvents: messages.slice(-4),
      };
    } catch (err) {
      return { ok: false, ms: Date.now() - startedAt, error: String(err?.message ?? err), stack: String(err?.stack ?? '').slice(0, 1200) };
    } finally {
      await dispose(sessionId);
      if (probeSessionId) await removeStoredSession(probeSessionId);
    }
  }

  return { enabled, prefetch, reply, dispose, disposeAll, selftest, listTools, cleanupProbeSessions, resolveEffort };
}
