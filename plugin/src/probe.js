// 探测当前 DSH 版本实际可用的 API：什么服务在、方法叫什么、llm.stream 能不能带 tools。
// 只在 /api/probe 被调用时执行一次，平时不参与运行。

function methodNames(value) {
  if (!value || typeof value !== 'object') return [];
  const names = new Set();
  let proto = Object.getPrototypeOf(value);
  while (proto && proto !== Object.prototype) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === 'constructor') continue;
      names.add(name);
    }
    proto = Object.getPrototypeOf(proto);
  }
  return [...names].sort();
}

function summarize(value) {
  if (value === null || value === undefined) return String(value);
  if (typeof value !== 'object') return typeof value;
  return Object.keys(value).slice(0, 20);
}

export async function probeServices(ctx) {
  const out = { services: {}, notes: [] };
  const candidates = ['tools', 'agent', 'agents', 'subagents', 'session', 'systemPrompt'];

  for (const name of candidates) {
    out.services[name] = await inspectService(ctx, name);
  }

  // llm 是必需的依赖，直接读
  try {
    out.services.llm = {
      present: true,
      methods: methodNames(ctx.llm),
    };
  } catch (err) {
    out.services.llm = { present: false, error: String(err?.message ?? err) };
  }
  return out;
}

/** 探测"工具调用后如何把结果喂回去"的消息形状。 */
export async function probeMessageShapes({ llm, provider, model }) {
  const base = [
    { role: 'system', content: [{ type: 'text', text: '你在执行一次工具调用流程。' }] },
    { role: 'user', content: [{ type: 'text', text: '调用 probe_noop 并告诉我结果。' }] },
  ];
  const assistantCall = {
    role: 'assistant',
    content: [{ type: 'tool-call', id: 'call_probe_1', name: 'probe_noop', arguments: '{}' }],
  };

  const variants = [
    {
      label: 'role=tool + tool-result(toolCallId)',
      messages: [
        ...base,
        assistantCall,
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'call_probe_1', name: 'probe_noop', content: 'ok' }] },
      ],
    },
    {
      label: 'role=user + tool-result(toolCallId)',
      messages: [
        ...base,
        assistantCall,
        { role: 'user', content: [{ type: 'tool-result', toolCallId: 'call_probe_1', name: 'probe_noop', content: 'ok' }] },
      ],
    },
    {
      label: 'role=tool + text',
      messages: [
        ...base,
        assistantCall,
        { role: 'tool', content: [{ type: 'text', text: 'ok' }] },
      ],
    },
  ];

  const results = [];
  for (const variant of variants) {
    let text = '';
    try {
      for await (const chunk of llm.stream({ provider, model, messages: variant.messages, tools: [] })) {
        if (chunk.type === 'text-delta') text += chunk.text;
      }
      results.push({ label: variant.label, ok: true, text: text.slice(0, 80) });
    } catch (err) {
      results.push({ label: variant.label, ok: false, error: String(err?.message ?? err).slice(0, 200) });
    }
  }
  return results;
}

/** 找出"第二轮回传"要用的参数名：先跑一次带工具的调用拿到 replayState，再逐个候选名重试。 */
export async function probeReplay({ llm, provider, model }) {
  const tools = [
    {
      name: 'probe_noop',
      description: 'Probe tool, call with no arguments.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  ];
  const baseMessages = [
    { role: 'system', content: [{ type: 'text', text: '你必须调用 probe_noop。' }] },
    { role: 'user', content: [{ type: 'text', text: '调用 probe_noop。' }] },
  ];

  // 第一轮：拿到 tool-call 和 replayState
  let call = null;
  let replayState = null;
  for await (const chunk of llm.stream({ provider, model, messages: baseMessages, tools })) {
    if (chunk.type === 'block-end' && chunk.block?.type === 'tool-call') call = chunk.block;
    if (chunk.type === 'finish') replayState = chunk.replayState ?? null;
  }
  if (!call) return { error: '第一轮没有产生 tool-call', replayStateKeys: replayState ? Object.keys(replayState) : null };

  const followUp = [
    ...baseMessages,
    { role: 'assistant', content: [{ type: 'tool-call', id: call.id, name: call.name, arguments: call.arguments ?? '{}' }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: call.id, name: call.name, content: 'ok' }] },
  ];

  const withReplay = {
    role: 'assistant',
    replayState,
    content: [{ type: 'tool-call', id: call.id, name: call.name, arguments: call.arguments ?? '{}' }],
  };
  const withReplayBlock = {
    role: 'assistant',
    content: [{ type: 'tool-call', id: call.id, name: call.name, arguments: call.arguments ?? '{}', replayState }],
  };
  const variants = [
    { label: 'assistant.replayState', extra: {}, messages: [...baseMessages, withReplay, { role: 'tool', content: [{ type: 'tool-result', toolCallId: call.id, content: 'ok' }] }] },
    { label: 'block.replayState', extra: {}, messages: [...baseMessages, withReplayBlock, { role: 'tool', content: [{ type: 'tool-result', toolCallId: call.id, content: 'ok' }] }] },
    { label: 'replayState', extra: { replayState } },
    { label: 'previousReplayState', extra: { previousReplayState: replayState } },
    { label: 'replay', extra: { replay: replayState } },
    { label: 'state', extra: { state: replayState } },
  ];

  const results = [];
  for (const variant of variants) {
    let text = '';
    let finishKind = null;
    try {
      for await (const chunk of llm.stream({ provider, model, messages: variant.messages ?? followUp, tools, ...variant.extra })) {
        if (chunk.type === 'text-delta') text += chunk.text;
        if (chunk.type === 'finish') finishKind = chunk.reason?.kind;
      }
      results.push({ label: variant.label, ok: true, finishKind, text: text.slice(0, 80) });
      if (text.trim()) break; // 成功就不试别的
    } catch (err) {
      results.push({ label: variant.label, ok: false, error: String(err?.message ?? err).slice(0, 160) });
    }
  }

  return { replayStateKeys: replayState ? Object.keys(replayState) : null, call: { id: call.id, name: call.name }, results };
}

/** 探测 subagents / agents：怎么创建子 agent、怎么喂 prompt。 */
export async function probeSubagents(ctx) {
  const describe = (fn) => {
    if (typeof fn !== 'function') return { type: typeof fn };
    return { arity: fn.length, source: String(fn).replace(/\s+/g, ' ').slice(0, 240) };
  };

  return new Promise((resolve) => {
    let settled = false;
    const disposers = [];
    const finish = (value) => {
      if (settled) return;
      settled = true;
      for (const d of disposers) {
        try {
          d?.();
        } catch {}
      }
      resolve(value);
    };

    const out = {};

    try {
      disposers.push(
        ctx.inject(['subagents'], async (scoped) => {
          const sub = scoped.subagents;
          out.subagents = { methods: methodNames(sub).map((name) => [name, describe(sub[name])?.arity]) };

          try {
            out.names = sub.namesOf();
          } catch (err) {
            out.namesError = String(err?.message ?? err);
          }

          // 拿第一个 provider 看它的方法
          try {
            const firstName = Array.isArray(out.names) ? out.names[0] : out.names?.providers?.[0];
            if (firstName) {
              const provider = sub.getProvider(firstName);
              out.provider = {
                name: firstName,
                keys: Object.keys(provider ?? {}).slice(0, 15),
                methods: methodNames(provider).map((name) => [name, describe(provider[name])?.arity]),
              };
            }
          } catch (err) {
            out.providerError = String(err?.message ?? err);
          }

          try {
            out.promptArity = sub.prompt?.length;
            out.promptSource = String(sub.prompt).replace(/\s+/g, ' ').slice(0, 220);
          } catch {}

          try {
            disposers.push(
              ctx.inject(['agents'], (s2) => {
                const agents = s2.agents;
                const fn = agents.create;
                out.agentsCreate = {
                  arity: typeof fn === 'function' ? fn.length : typeof fn,
                  source: typeof fn === 'function' ? String(fn).replace(/\s+/g, ' ').slice(0, 400) : null,
                  methods: methodNames(agents).slice(0, 20),
                };
                // create() 是 async，返回 Promise<{agent, dispose}>。真正的拆解在
                // /api/probe?agent=1（call-agent.selftest）：建会话、跑一轮、再拆掉。
                out.agentsCreateNote = 'create() 返回 Promise；用 /api/probe?agent=1 看 await 后的形状';
              }),
            );
          } catch (err) {
            out.agentsError = String(err?.message ?? err);
          }

          finish(out);
        }),
      );

      setTimeout(() => finish(out), 1500);
    } catch (err) {
      finish({ error: String(err?.message ?? err) });
    }
  });
}

/** 深挖 tools 服务：定义从哪来、execute 怎么调。 */
export async function probeTools(ctx, { execName = null } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let dispose = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      try {
        dispose?.();
      } catch {}
      resolve(value);
    };

    const describe = (fn) => {
      if (typeof fn !== 'function') return { type: typeof fn };
      const source = fn.toString().replace(/\s+/g, ' ').slice(0, 220);
      return { arity: fn.length, source };
    };

    try {
      dispose = ctx.inject(['tools'], async (scoped) => {
        const tools = scoped.tools;
        const out = { methods: {}, shapes: {} };

        for (const name of ['definitions', 'schemas', 'view', 'execute', 'restrict', 'get', 'resolve', 'executable']) {
          out.methods[name] = describe(tools[name]);
        }

        const call = async (name, ...args) => {
          try {
            const value = tools[name];
            const result = typeof value === 'function' ? await value.apply(tools, args) : value;
            return summarizeValue(result);
          } catch (err) {
            return { error: String(err?.message ?? err) };
          }
        };

        out.shapes.definitions = await call('definitions');
        out.shapes.schemas = await call('schemas');
        out.shapes.view = await call('view');

        // 每个工具的定义里自带 execute，看看签名长什么样
        try {
          const defs = tools.definitions();
          out.toolNames = defs.map((d) => d.name);
          const sample = defs.find((d) => d.name === (execName ?? defs[0]?.name));
          if (sample) {
            out.sampleTool = {
              name: sample.name,
              keys: Object.keys(sample),
              executeArity: typeof sample.execute === 'function' ? sample.execute.length : typeof sample.execute,
              executeSource: typeof sample.execute === 'function'
                ? String(sample.execute).replace(/\s+/g, ' ').slice(0, 160)
                : null,
            };

            if (execName) {
              const attempts = [];
              const shapes = [
                ['args-only', () => sample.execute({})],
                ['args+scope', () => sample.execute({}, scoped)],
                ['object-call', () => sample.execute({ name: sample.name, arguments: {} })],
                ['service-execute-object', () => tools.execute({ name: sample.name, arguments: {} })],
                ['service-execute-name', () => tools.execute(sample.name, {}, scoped)],
              ];
              for (const [label, run] of shapes) {
                try {
                  const value = await run();
                  attempts.push({ label, ok: true, result: summarizeValue(value) });
                  break;
                } catch (err) {
                  attempts.push({ label, ok: false, error: String(err?.message ?? err).slice(0, 160) });
                }
              }
              out.execAttempts = attempts;
            }
          }
        } catch (err) {
          out.sampleError = String(err?.message ?? err);
        }

        finish(out);
      });
      setTimeout(() => finish({ error: '注入超时' }), 1200);
    } catch (err) {
      finish({ error: String(err?.message ?? err) });
    }
  });
}

function summarizeValue(value) {
  if (value === null || value === undefined) return String(value);
  if (Array.isArray(value)) {
    return {
      kind: 'array',
      length: value.length,
      sample: value.slice(0, 3).map((item) =>
        item && typeof item === 'object' ? Object.keys(item).slice(0, 10) : typeof item,
      ),
      first: safeJson(value[0], 300),
    };
  }
  if (typeof value === 'object') {
    return { kind: 'object', keys: Object.keys(value).slice(0, 12), sample: safeJson(value, 300) };
  }
  return { kind: typeof value, value: String(value).slice(0, 120) };
}

function safeJson(value, limit) {
  try {
    return JSON.stringify(value).slice(0, limit);
  } catch {
    return '[无法序列化]';
  }
}
function inspectService(ctx, name) {
  return new Promise((resolve) => {
    let settled = false;
    let dispose = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      try {
        dispose?.();
      } catch {}
      resolve(value);
    };

    try {
      dispose = ctx.inject([name], (scoped) => {
        const service = scoped[name];
        finish({
          present: Boolean(service),
          methods: methodNames(service),
          ownKeys: service ? Object.keys(service).slice(0, 20) : [],
        });
      });
      setTimeout(() => finish({ present: false, error: '注入超时（服务不存在？）' }), 600);
    } catch (err) {
      finish({ present: false, error: String(err?.message ?? err) });
    }
  });
}

/**
 * 真正的未知：llm.stream 接不接受 tools 参数、tool call 长什么样。
 * 带一个空参数的工具，提示模型去调它，把收到的 chunk 全部记下来。
 */
export async function probeToolCall({ llm, provider, model }) {
  const chunks = [];
  const tools = [
    {
      name: 'probe_noop',
      description: 'Probe tool. Call it with no arguments. It does nothing.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  ];

  try {
    for await (const chunk of llm.stream({
      provider,
      model,
      tools,
      messages: [
        { role: 'system', content: [{ type: 'text', text: '你必须调用 probe_noop 工具，不要只用文字回答。' }] },
        { role: 'user', content: [{ type: 'text', text: '调用 probe_noop。' }] },
      ],
    })) {
      chunks.push({ type: chunk.type, keys: Object.keys(chunk), sample: shrink(chunk) });
      if (chunks.length > 40) break;
    }
    return { ok: true, chunks };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err), name: err?.name, chunks };
  }
}

function shrink(chunk) {
  const copy = {};
  for (const [key, value] of Object.entries(chunk)) {
    if (typeof value === 'string') copy[key] = value.slice(0, 120);
    else if (typeof value === 'number' || typeof value === 'boolean' || value === null) copy[key] = value;
    else if (Array.isArray(value)) copy[key] = `[array ${value.length}]`;
    else if (value && typeof value === 'object') copy[key] = summarize(value);
  }
  return copy;
}
