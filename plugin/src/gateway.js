// 8787 网关：HTTP（静态页 + 配对接口）+ WebSocket（通话通道）。
// 不依赖 DSH，可以单独跑起来测（见 tools/dev-gateway.js）。

import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachWebSocket } from './ws.js';
import { PROTOCOL_VERSION, SERVER_NAME, MSG, BINARY_TAG, packBinary, unpackBinary, errorFrame } from './protocol.js';
import { EnergyVad } from './vad.js';
import { parseWav, chunkPcm } from './wav.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(here, '..', 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    // 手机浏览器直接打开的测试页和 App 都可能跨源来配对
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  });
  res.end(body);
}

/**
 * 把回复切成一句一句，好让第一句先合成先发。
 * 太短的碎片（"嗯。""好。"）并到后面，避免合成接口被短句刷爆。
 */
export function splitSentences(text, { maxChars = 28, minChars = 4 } = {}) {
  const raw = String(text ?? '')
    .split(/(?<=[。！？!?；;…])/u)
    .map((part) => part.trim())
    .filter(Boolean);

  const merged = [];
  let buffer = '';
  for (const part of raw) {
    buffer += part;
    if (buffer.length >= minChars) {
      merged.push(buffer);
      buffer = '';
    }
  }
  if (buffer) {
    if (merged.length) merged[merged.length - 1] += buffer;
    else merged.push(buffer);
  }

  // 超长的句子再按逗号切开，避免一句话合成太久
  const out = [];
  for (const sentence of merged) {
    if (sentence.length <= maxChars) {
      out.push(sentence);
      continue;
    }
    let rest = sentence;
    while (rest.length > maxChars) {
      const cut = rest.lastIndexOf('，', maxChars);
      const at = cut > 6 ? cut + 1 : maxChars;
      out.push(rest.slice(0, at));
      rest = rest.slice(at);
    }
    if (rest) out.push(rest);
  }
  return out.length ? out : [String(text ?? '')];
}

function isLoopback(address) {  if (!address) return false;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1' || address.startsWith('127.');
}

function safeEqual(a, b) {  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export class Gateway {
  constructor(options = {}) {
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port ?? 8787;
    this.statePath = options.statePath ?? null;
    this.logger = options.logger ?? ((...args) => console.log('[eyes]', ...args));
    this.onEvent = options.onEvent ?? (() => {});
    // 默认回声，插件里会换成真正的大脑
    this.reply = options.reply ?? (async ({ text }) => `（回声）${text}`);
    // 面板数据源（人设、记忆、模型），插件里注入；没有就只显示网关信息
    this.panel = options.panel ?? null;
    // 运行时设置（语音开关、音色、语音服务地址）
    this.settings = options.settings ?? null;
    // 主动性：回调由插件注入，这里只负责节奏
    this.observe = options.observe ?? null;
    this.proactiveIntervalMs = options.proactiveIntervalMs ?? null;
    // 本地语音服务；没有就退回"音频原样回声"
    this.voice = options.voice ?? null;
    this.vadOptions = options.vad ?? {};

    this.server = null;
    this.ws = null;
    this.sessions = new Map();
    this.nextSessionId = 1;
    this.pairingCode = this.#newCode();
    this.pairingCodeExpiresAt = Date.now() + 10 * 60 * 1000;
    this.token = options.token ?? null;
    this.stats = { connections: 0, messages: 0, audioBytes: 0, frames: 0 };
    this.pairAttempts = new Map();
    this.startedAt = Date.now();
  }

  #newCode() {
    return String(Math.floor(100000 + Math.random() * 900000));
  }

  /** 配对是 6 位数字，必须限速，否则同网段可以慢慢穷举。 */
  #allowPairAttempt(ip) {
    const now = Date.now();
    const windowMs = 60_000;
    const limit = 5;
    const entry = this.pairAttempts.get(ip) ?? { start: now, count: 0 };
    if (now - entry.start > windowMs) {
      entry.start = now;
      entry.count = 0;
    }
    entry.count += 1;
    this.pairAttempts.set(ip, entry);
    return entry.count <= limit;
  }

  /** 固定配对码优先；没设置时 10 分钟一换。 */
  currentPairingCode() {
    const fixed = this.settings?.get?.().fixedPairingCode;
    if (typeof fixed === 'string' && /^\d{6}$/.test(fixed)) {
      return { code: fixed, expiresAt: null, permanent: true };
    }
    if (Date.now() > this.pairingCodeExpiresAt) {
      this.pairingCode = this.#newCode();
      this.pairingCodeExpiresAt = Date.now() + 10 * 60 * 1000;
      this.onEvent({ type: 'pairing-code', code: this.pairingCode });
    }
    return { code: this.pairingCode, expiresAt: this.pairingCodeExpiresAt, permanent: false };
  }

  async #loadToken() {
    if (this.token) return this.token;
    if (this.statePath && existsSync(this.statePath)) {
      try {
        const raw = JSON.parse(await readFile(this.statePath, 'utf8'));
        if (raw?.token) {
          this.token = raw.token;
          return this.token;
        }
      } catch (err) {
        this.logger('state file unreadable, regenerating token', err.message);
      }
    }
    this.token = randomBytes(18).toString('base64url');
    await this.#saveState();
    return this.token;
  }

  async #saveState() {
    if (!this.statePath) return;
    try {
      await mkdir(path.dirname(this.statePath), { recursive: true });
      await writeFile(this.statePath, JSON.stringify({ token: this.token }, null, 2), 'utf8');
    } catch (err) {
      this.logger('failed to persist gateway state', err.message);
    }
  }

  async start() {
    await this.#loadToken();

    this.server = createServer((req, res) => {
      this.#handleHttp(req, res).catch((err) => {
        this.logger('http handler error', err?.message);
        if (!res.headersSent) json(res, 500, { ok: false, error: 'internal' });
      });
    });

    this.ws = attachWebSocket(this.server, {
      path: '/ws',
      onConnection: {
        open: (conn, req) => this.#onOpen(conn, req),
        message: (conn, msg) => this.#onMessage(conn, msg),
        close: (conn) => this.#onClose(conn),
      },
    });

    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, this.host, () => {
        this.server.off('error', reject);
        resolve();
      });
    });

    this.port = this.server.address().port;
    this.logger(`listening on http://${this.host}:${this.port}  pairing code ${this.currentPairingCode().code}`);
    return this;
  }

  async stop() {
    this.ws?.close();
    for (const session of this.sessions.values()) session.conn.close(1001, 'shutdown');
    this.sessions.clear();
    if (!this.server) return;
    await new Promise((resolve) => this.server.close(() => resolve()));
    this.server = null;
  }

  async #handleHttp(req, res) {
    const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);

    if (req.method === 'OPTIONS') {
      json(res, 204, {});
      return;
    }

    if (url.pathname === '/api/health') {
      json(res, 200, {
        ok: true,
        name: SERVER_NAME,
        protocol: PROTOCOL_VERSION,
        uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
        sessions: this.sessions.size,
        stats: this.stats,
      });
      return;
    }

    // 手机配对：拿配对码换长期 token
    if (url.pathname === '/api/pair' && req.method === 'POST') {
      const ip = req.socket.remoteAddress ?? 'unknown';
      if (!this.#allowPairAttempt(ip)) {
        json(res, 429, { ok: false, error: 'too many attempts, wait a minute' });
        return;
      }
      const body = await readJsonBody(req);
      const { code, device } = body ?? {};
      const current = this.currentPairingCode();
      if (!code || !safeEqual(String(code), current.code)) {
        json(res, 401, { ok: false, error: 'pairing code invalid or expired' });
        return;
      }
      this.logger(`paired device: ${device?.name ?? 'unknown'}`);
      this.onEvent({ type: 'paired', device: device ?? null });
      json(res, 200, {
        ok: true,
        token: this.token,
        server: { name: SERVER_NAME, protocol: PROTOCOL_VERSION, port: this.port },
      });
      return;
    }

    if (url.pathname === '/api/info') {
      // 只暴露非敏感信息：配对码不出现在这里，否则同网段的人可以直接自取。
      json(res, 200, { ok: true, name: SERVER_NAME, protocol: PROTOCOL_VERSION });
      return;
    }

    if (url.pathname === '/panel') {
      await this.#serveFile(res, path.join(PUBLIC_DIR, 'panel.html'));
      return;
    }

    if (url.pathname === '/api/panel/summary') {
      // 配对码只给本机看：从手机/局域网打开时不自曝
      const local = isLoopback(req.socket.remoteAddress);
      const settings = this.settings?.get?.() ?? null;
      json(res, 200, {
        ok: true,
        local,
        gateway: { host: this.host, port: this.port, protocol: PROTOCOL_VERSION, uptimeSec: Math.round((Date.now() - this.startedAt) / 1000) },
        pairing: local ? this.currentPairingCode() : { code: null, expiresAt: null, permanent: false },
        sessions: this.sessions.size,
        stats: this.stats,
        voice: await this.#voiceStatus(),
        persona: this.panel?.getPersona?.() ?? null,
        personas: this.panel?.personas?.() ?? [],
        memory: this.panel?.memoryStats?.() ?? null,
        notes: local ? (this.panel?.getNotes?.() ?? null) : null,
        model: this.panel?.model?.() ?? null,
        settings: local ? settings : settingsForClient(settings),
        dataDir: this.panel?.dataDir?.() ?? null,
        choices: {
          voices: this.panel?.voices?.() ?? [],
          frames: this.panel?.frames?.() ?? [],
          gears: this.panel?.gears?.() ?? [],
        },
      });
      return;
    }

    if (url.pathname === '/api/services/diag') {
      const info = await this.#spawnDiag(url.searchParams.get('script') === '1');
      json(res, 200, { ok: true, ...info });
      return;
    }

    if (url.pathname === '/api/services/status') {
      json(res, 200, { ok: true, ...(await this.#serviceStatus()) });
      return;
    }

    if (url.pathname === '/api/services/start' && req.method === 'POST') {
      if (!isLoopback(req.socket.remoteAddress)) {
        json(res, 403, { ok: false, error: 'services are local-only' });
        return;
      }
      try {
        const info = this.panel?.startServices?.() ?? {};
        this.logger(`启动语音服务（pid ${info.pid ?? '?'}）`);
        json(res, 200, { ok: true, ...info });
      } catch (err) {
        json(res, 500, { ok: false, error: String(err?.message ?? err) });
      }
      return;
    }

    if (url.pathname === '/api/probe') {
      if (!isLoopback(req.socket.remoteAddress)) {
        json(res, 403, { ok: false, error: 'probe is local-only' });
        return;
      }
      try {
        const info = (await this.panel?.probe?.({
          toolCall: url.searchParams.get('toolCall') === '1',
          deep: url.searchParams.get('deep') === '1',
          execName: url.searchParams.get('exec'),
          shapes: url.searchParams.get('shapes') === '1',
          sub: url.searchParams.get('sub') === '1',
          replay: url.searchParams.get('replay') === '1',
          agent: url.searchParams.get('agent') === '1',
          question: url.searchParams.get('q'),
          cleanup: url.searchParams.get('cleanup') === '1',
        })) ?? {};
        json(res, 200, { ok: true, ...info });
      } catch (err) {
        json(res, 500, { ok: false, error: String(err?.message ?? err) });
      }
      return;
    }

    if (url.pathname === '/api/tools') {
      if (!isLoopback(req.socket.remoteAddress)) {
        json(res, 403, { ok: false, error: 'tools is local-only' });
        return;
      }
      try {
        const tools = (await this.panel?.tools?.({
          refresh: url.searchParams.get('refresh') === '1',
        })) ?? [];
        json(res, 200, { ok: true, tools });
      } catch (err) {
        json(res, 500, { ok: false, error: String(err?.message ?? err) });
      }
      return;
    }

    if (url.pathname === '/api/install/status') {
      json(res, 200, { ok: true, ...(this.panel?.install?.() ?? {}) });
      return;
    }

    if (url.pathname === '/api/install' && req.method === 'POST') {
      if (!isLoopback(req.socket.remoteAddress)) {
        json(res, 403, { ok: false, error: 'install is local-only' });
        return;
      }
      const body = (await readJsonBody(req)) ?? {};
      try {
        const info = this.panel?.startInstall?.(body) ?? {};
        json(res, 200, { ok: true, ...info });
      } catch (err) {
        json(res, 500, { ok: false, error: String(err?.message ?? err) });
      }
      return;
    }

    if (url.pathname === '/api/services/restart' && req.method === 'POST') {
      if (!isLoopback(req.socket.remoteAddress)) {
        json(res, 403, { ok: false, error: 'services are local-only' });
        return;
      }
      try {
        const info = (await this.panel?.restartServices?.()) ?? {};
        json(res, 200, { ok: true, ...info });
      } catch (err) {
        json(res, 500, { ok: false, error: String(err?.message ?? err) });
      }
      return;
    }

    if (url.pathname === '/api/services/stop' && req.method === 'POST') {
      if (!isLoopback(req.socket.remoteAddress)) {
        json(res, 403, { ok: false, error: 'services are local-only' });
        return;
      }
      try {
        const info = (await this.panel?.stopServices?.()) ?? {};
        json(res, 200, { ok: true, ...info });
      } catch (err) {
        json(res, 500, { ok: false, error: String(err?.message ?? err) });
      }
      return;
    }

    if (url.pathname === '/api/calls' && req.method === 'GET') {
      if (!isLoopback(req.socket.remoteAddress)) {
        json(res, 403, { ok: false, error: 'call history is local-only' });
        return;
      }
      try {
        const idParam = url.searchParams.get('id');
        const limitParam = url.searchParams.get('limit');
        const info = this.panel?.calls?.({
          id: idParam === null ? null : Number(idParam),
          limit: limitParam === null ? 20 : Number(limitParam),
        }) ?? { ok: false, error: 'calls unavailable' };
        json(res, 200, info);
      } catch (err) {
        json(res, 500, { ok: false, error: String(err?.message ?? err) });
      }
      return;
    }

    if (url.pathname === '/api/serve' && req.method === 'GET') {
      if (!isLoopback(req.socket.remoteAddress)) {
        json(res, 403, { ok: false, error: 'serve config is local-only' });
        return;
      }
      try {
        const info = (await this.panel?.serve?.()) ?? { ok: false, configured: false, status: 'serve 不可用' };
        json(res, 200, info);
      } catch (err) {
        json(res, 500, { ok: false, error: String(err?.message ?? err) });
      }
      return;
    }

    if (url.pathname === '/api/serve/start' && req.method === 'POST') {
      if (!isLoopback(req.socket.remoteAddress)) {
        json(res, 403, { ok: false, error: 'serve config is local-only' });
        return;
      }
      try {
        const info = (await this.panel?.startServe?.()) ?? { ok: false, error: 'serve 不可用' };
        this.logger(`Tailscale Serve 启动：${info.ok ? info.url ?? 'ok' : info.error}`);
        json(res, 200, info);
      } catch (err) {
        json(res, 500, { ok: false, error: String(err?.message ?? err) });
      }
      return;
    }

    if (url.pathname === '/api/serve/stop' && req.method === 'POST') {
      if (!isLoopback(req.socket.remoteAddress)) {
        json(res, 403, { ok: false, error: 'serve config is local-only' });
        return;
      }
      try {
        const info = (await this.panel?.stopServe?.()) ?? { ok: false, error: 'serve 不可用' };
        this.logger(`Tailscale Serve 停止：${info.ok ? 'ok' : info.error}`);
        json(res, 200, info);
      } catch (err) {
        json(res, 500, { ok: false, error: String(err?.message ?? err) });
      }
      return;
    }

    if (url.pathname === '/api/voice-config') {
      if (req.method === 'GET') {
        json(res, 200, { ok: true, ...(this.panel?.voiceConfig?.() ?? {}) });
        return;
      }
      if (req.method === 'POST') {
        if (!isLoopback(req.socket.remoteAddress)) {
          json(res, 403, { ok: false, error: 'voice config is local-only' });
          return;
        }
        const patch = await readJsonBody(req);
        if (!patch || typeof patch !== 'object') {
          json(res, 400, { ok: false, error: 'invalid body' });
          return;
        }
        try {
          this.panel?.saveVoiceConfig?.(patch);
          const info = this.panel?.voiceConfig?.() ?? {};
          this.broadcastCatalog();
          json(res, 200, {
            ok: true,
            config: info.config,
            check: info.check,
            restart: info.restart ?? null,
            restartRequired: info.restart?.script
              ? `重启语音服务：${info.restart.script}`
              : '重启语音服务后生效（没找到启动脚本，请手动重启）',
          });
        } catch (err) {
          json(res, 400, { ok: false, error: String(err?.message ?? err) });
        }
        return;
      }
    }

    if (url.pathname === '/api/data-dir') {
      if (req.method === 'GET') {
        json(res, 200, { ok: true, ...(this.panel?.dataDir?.() ?? {}) });
        return;
      }
      if (req.method === 'POST') {
        if (!isLoopback(req.socket.remoteAddress)) {
          json(res, 403, { ok: false, error: 'data dir is local-only' });
          return;
        }
        const body = await readJsonBody(req);
        const dir = String(body?.dataDir ?? '').trim();
        if (!dir) {
          json(res, 400, { ok: false, error: 'dataDir is required' });
          return;
        }
        try {
          this.panel?.setDataDir?.(dir);
          json(res, 200, { ok: true, dataDir: dir, restartRequired: true });
        } catch (err) {
          json(res, 400, { ok: false, error: String(err?.message ?? err) });
        }
        return;
      }
    }

    if (url.pathname === '/api/settings' && req.method === 'POST') {
      if (!isLoopback(req.socket.remoteAddress)) {
        json(res, 403, { ok: false, error: 'settings are local-only' });
        return;
      }
      const patch = await readJsonBody(req);
      if (!patch || typeof patch !== 'object') {
        json(res, 400, { ok: false, error: 'invalid body' });
        return;
      }
      if (!this.settings) {
        json(res, 503, { ok: false, error: 'settings not available' });
        return;
      }
      if ('fixedPairingCode' in patch) {
        const raw = patch.fixedPairingCode;
        if (raw === null || raw === '') {
          patch.fixedPairingCode = null;
        } else if (typeof raw === 'string' && /^\d{6}$/.test(raw.trim())) {
          patch.fixedPairingCode = raw.trim();
        } else {
          json(res, 400, { ok: false, error: '固定配对码必须是 6 位数字，留空表示自动轮换' });
          return;
        }
      }
      // 切换 TTS 后端后，settings 里可能还留着上一个后端的音色 ID。
      // 保存时按当前后端能提供的音色纠正一次，避免界面显示 A、实际用 B。
      if (typeof patch.ttsVoice === 'string' && patch.ttsVoice) {
        const voices = this.panel?.voices?.() ?? [];
        if (voices.length && !voices.some((item) => item.id === patch.ttsVoice)) {
          patch.ttsVoice = voices[0].id;
        }
      }
      const saved = this.settings.save(patch);
      this.broadcastSettings(saved);
      json(res, 200, { ok: true, settings: saved });
      return;
    }

    if (url.pathname === '/api/panel/persona' && req.method === 'POST') {
      if (!isLoopback(req.socket.remoteAddress)) {
        json(res, 403, { ok: false, error: 'panel is local-only' });
        return;
      }
      const patch = await readJsonBody(req);
      if (!patch || typeof patch !== 'object') {
        json(res, 400, { ok: false, error: 'invalid body' });
        return;
      }
      try {
        const persona = this.panel?.savePersona?.(patch) ?? null;
        this.broadcastCatalog();
        json(res, 200, { ok: true, persona });
      } catch (err) {
        json(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (url.pathname === '/api/panel/notes' && req.method === 'POST') {
      if (!isLoopback(req.socket.remoteAddress)) {
        json(res, 403, { ok: false, error: 'panel is local-only' });
        return;
      }
      const body = await readJsonBody(req);
      const hasCore = body && typeof body === 'object'
        && (typeof body.core === 'string' || typeof body.text === 'string');
      const hasHistory = body && typeof body === 'object' && typeof body.history === 'string';
      if (!body || typeof body !== 'object' || (!hasCore && !hasHistory)) {
        json(res, 400, { ok: false, error: 'invalid body' });
        return;
      }
      try {
        const notes = this.panel?.saveNotes?.({
          core: typeof body.core === 'string' ? body.core : (typeof body.text === 'string' ? body.text : undefined),
          history: typeof body.history === 'string' ? body.history : undefined,
        }) ?? null;
        json(res, 200, { ok: true, notes });
      } catch (err) {
        json(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (url.pathname === '/api/panel/persona/select' && req.method === 'POST') {
      if (!isLoopback(req.socket.remoteAddress)) {
        json(res, 403, { ok: false, error: 'panel is local-only' });
        return;
      }
      const body = await readJsonBody(req);
      if (!body || typeof body !== 'object' || !body.id) {
        json(res, 400, { ok: false, error: '缺少人设 id' });
        return;
      }
      try {
        const persona = this.panel?.usePersona?.(String(body.id)) ?? null;
        this.#announcePersonaChange();
        json(res, 200, { ok: true, persona });
      } catch (err) {
        json(res, 404, { ok: false, error: err.message });
      }
      return;
    }

    if (url.pathname === '/api/panel/persona/create' && req.method === 'POST') {
      if (!isLoopback(req.socket.remoteAddress)) {
        json(res, 403, { ok: false, error: 'panel is local-only' });
        return;
      }
      const patch = await readJsonBody(req);
      if (!patch || typeof patch !== 'object') {
        json(res, 400, { ok: false, error: 'invalid body' });
        return;
      }
      try {
        const persona = this.panel?.createPersona?.(patch) ?? null;
        this.#announcePersonaChange();
        json(res, 200, { ok: true, persona });
      } catch (err) {
        json(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (url.pathname === '/api/panel/memory/merge' && req.method === 'POST') {
      if (!isLoopback(req.socket.remoteAddress)) {
        json(res, 403, { ok: false, error: 'panel is local-only' });
        return;
      }
      const body = await readJsonBody(req);
      if (!body || typeof body !== 'object') {
        json(res, 400, { ok: false, error: 'invalid body' });
        return;
      }
      try {
        const result = this.panel?.mergeMemories?.({
          from: body.from,
          to: body.to,
          keepSource: body.keepSource === true,
        }) ?? { ok: false, error: 'merge unavailable' };
        json(res, result.ok ? 200 : 400, result);
      } catch (err) {
        json(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      await this.#serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
      return;
    }

    if (req.method === 'GET' && url.pathname.startsWith('/public/')) {
      const rel = url.pathname.slice('/public/'.length);
      const target = path.join(PUBLIC_DIR, path.normalize(rel));
      if (!target.startsWith(PUBLIC_DIR)) {
        json(res, 403, { ok: false, error: 'forbidden' });
        return;
      }
      await this.#serveFile(res, target);
      return;
    }

    json(res, 404, { ok: false, error: 'not found' });
  }

  async #serveFile(res, file) {
    try {
      const body = await readFile(file);
      res.writeHead(200, {
        'content-type': MIME[path.extname(file)] ?? 'application/octet-stream',
        'content-length': body.length,
        'cache-control': 'no-store',
      });
      res.end(body);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
    }
  }

  #onOpen(conn, req) {
    const url = new URL(req.url, 'http://localhost');
    const token = url.searchParams.get('token');
    conn.authed = Boolean(token) && safeEqual(token, this.token);
    conn.sessionId = null;
    conn.remote = req.socket.remoteAddress;
    conn.audioSeq = 0;
    this.stats.connections += 1;
    this.logger(`ws open from ${conn.remote}${conn.authed ? '' : ' (unauthenticated)'}`);
    this.onEvent({ type: 'ws-open', authed: conn.authed, remote: conn.remote });
  }

  #onClose(conn) {
    conn.pendingUtterances = [];
    if (conn.sessionId) {
      this.sessions.delete(conn.sessionId);
      this.onEvent({ type: 'session-end', sessionId: conn.sessionId });
    }
    this.logger('ws closed');
  }

  #onMessage(conn, msg) {
    if (!conn.authed) {
      if (msg.type === 'text') {
        const frame = safeParse(msg.text);
        if (frame?.type === MSG.HELLO && safeEqual(frame.token ?? '', this.token)) {
          conn.authed = true;
          this.#ready(conn, frame);
          return;
        }
      }
      conn.close(4001, 'unauthorized');
      return;
    }

    if (msg.type === 'binary') {
      this.#onBinary(conn, msg.data);
      return;
    }

    const frame = safeParse(msg.text);
    if (!frame) {
      conn.sendJSON(errorFrame('bad_json', 'frame is not valid JSON'));
      return;
    }
    this.stats.messages += 1;
    this.#onControl(conn, frame);
  }

  #onControl(conn, frame) {
    switch (frame.type) {
      case MSG.HELLO:
        this.#ready(conn, frame);
        return;

      case MSG.PING:
        conn.sendJSON({ type: MSG.PONG, t: frame.t ?? null });
        return;

      case MSG.TEXT: {
        const text = String(frame.text ?? '').slice(0, 2000);
        this.#handleText(conn, frame, text);
        return;
      }

      case MSG.BYE:
        conn.close(1000, 'bye');
        return;

      case MSG.STOP:
        // 手机端本地检测到你开口了，主动叫停
        if (conn.busy && !conn.interruptSent) {
          conn.interruptSent = true;
          conn.speechGen = (conn.speechGen ?? 0) + 1;
          // 别把她自己的尾音继续录进下一句
          conn.vad?.reset();
          conn.utterance = [];
          conn.utteranceBytes = 0;
          conn.sendJSON({ type: MSG.INTERRUPTED });
          this.onEvent({ type: 'interrupt', sessionId: conn.sessionId, source: 'client' });
        }
        return;

      case MSG.SETTINGS: {
        const patch = frame.patch ?? frame.settings ?? {};
        const saved = this.settings?.save?.(patch);
        if (saved) this.broadcastSettings(saved);
        return;
      }

      case MSG.SELECT_PERSONA: {
        const id = String(frame.id ?? '').trim();
        if (!id) {
          conn.sendJSON(errorFrame('persona_failed', '缺少人设 id'));
          return;
        }
        try {
          const persona = this.panel?.usePersona?.(id);
          if (!persona) throw new Error(`人设不存在：${id}`);
          this.#announcePersonaChange();
        } catch (err) {
          conn.sendJSON(errorFrame('persona_failed', String(err?.message ?? err)));
        }
        return;
      }

      default:
        conn.sendJSON(errorFrame('unknown_type', `unknown message type: ${frame.type}`));
    }
  }

  #replyParts(result) {
    if (result && typeof result === 'object') {
      return { text: String(result.text ?? ''), expression: result.expression ?? null };
    }
    return { text: String(result ?? ''), expression: null };
  }

  async #handleText(conn, frame, text) {
    const started = Date.now();

    // 打字也算"开口"：她正说着就先让她停下，别两条回复撞在一起
    if (conn.busy) {
      conn.speechGen = (conn.speechGen ?? 0) + 1;
      conn.interruptSent = true;
      for (let i = 0; i < 20 && conn.busy; i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }

    conn.busy = true;
    conn.interruptHits = 0;
    const gen = this.#beginSpeech(conn);

    try {
      const replyResult = await this.reply({
        text,
        sessionId: conn.sessionId,
        conn,
        frame: this.#freshFrame(conn),
      });
      const { text: answer, expression } = this.#replyParts(replyResult);
      if (expression) {
        conn.characterExpression = expression;
        conn.sendJSON({ type: MSG.CHARACTER, action: expression, source: 'model' });
      }
      conn.sendJSON({
        type: MSG.REPLY,
        text: String(answer ?? ''),
        seq: frame.seq ?? null,
        latencyMs: Date.now() - started,
      });
      this.onEvent({ type: 'text', text, sessionId: conn.sessionId });

      const settings = this.settings?.get?.() ?? {};
      if (settings.voiceEnabled === false || !this.voice || !answer) return;

      const result = await this.#speak(
        conn,
        answer,
        started,
        settings,
        gen,
        conn.characterExpression ?? null,
      );
      conn.sendJSON({
        type: 'speech_end',
        frames: result.frames,
        sentences: result.sentences,
        firstAudioMs: result.firstAudioMs,
        interrupted: conn.speechGen !== gen,
        latencyMs: Date.now() - started,
      });
    } catch (err) {
      this.logger(`reply failed: ${err?.code ?? err?.message ?? err}`);
      conn.sendJSON({
        type: MSG.REPLY,
        text: '（她那边没接上，再说一次？）',
        error: String(err?.stack ?? err?.message ?? err?.code ?? 'reply-failed').slice(0, 1500),
        seq: frame.seq ?? null,
        latencyMs: Date.now() - started,
      });
    } finally {
      conn.busy = false;
    }
  }

  #handleAudioChunk(conn, payload) {
    // 她正在说的时候也继续听：一旦你开口，就把她打断（barge-in）。
    // 打断之后不能把音频扔掉，否则你这句话根本不会进 ASR / 记忆库。
    if (conn.busy && !conn.interruptSent) {
      const samples = new Int16Array(
        payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.length)
      );
      if (!this.#isUserSpeaking(conn, samples)) return;
      conn.interruptSent = true;
      conn.speechGen = (conn.speechGen ?? 0) + 1;
      conn.vad?.reset();
      conn.utterance = [];
      conn.utteranceBytes = 0;
      conn.sendJSON({ type: MSG.INTERRUPTED });
      this.onEvent({ type: 'interrupt', sessionId: conn.sessionId });
      // 不 return：从这一帧开始把你说的话收进 VAD，等这轮结束后再处理。
    }

    conn.vad ??= new EnergyVad(this.vadOptions);
    conn.utterance ??= [];
    conn.utteranceBytes ??= 0;

    const samples = new Int16Array(
      payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.length)
    );
    const state = conn.vad.push(samples);

    if (state === 'silence' && conn.utterance.length === 0) return;

    conn.utterance.push(Buffer.from(payload));
    conn.utteranceBytes += payload.length;

    // 兜底：VAD 卡住时最多留 15 秒音频
    if (conn.utteranceBytes > 15 * 16000 * 2) {
      conn.utterance = [];
      conn.utteranceBytes = 0;
      conn.vad.reset();
      return;
    }

    if (state === 'end') {
      const pcm = Buffer.concat(conn.utterance);
      conn.utterance = [];
      conn.utteranceBytes = 0;
      this.#runUtterance(conn, pcm);
    } else if (state === 'discard') {
      conn.utterance = [];
      conn.utteranceBytes = 0;
    }
  }

  /**
   * 判断"她说话时你是不是开口了"：连续 4 帧（约 80 ms）超过阈值才算，
   * 避免一声咳嗽或键盘声就把她打断。
   */
  #isUserSpeaking(conn, samples) {
    let sum = 0;
    for (let i = 0; i < samples.length; i++) {
      const value = samples[i] / 32768;
      sum += value * value;
    }
    const rms = samples.length ? Math.sqrt(sum / samples.length) : 0;
    const threshold = this.vadOptions.threshold ?? 0.012;
    conn.interruptHits = rms >= threshold ? (conn.interruptHits ?? 0) + 1 : 0;
    return conn.interruptHits >= 4;
  }

  /** 设置变了就推给所有在线的手机/面板，两边永远一致。 */
  broadcastSettings(settings = this.settings?.get?.()) {
    if (!settings) return;
    const payload = settingsForClient(settings);
    for (const session of this.sessions.values()) {
      try {
        session.conn.sendJSON({ type: MSG.SETTINGS, settings: payload });
      } catch {}
    }
  }

  #catalog() {
    const personas = (this.panel?.personas?.() ?? []).map(({ id, name, active }) => ({
      id,
      name,
      active: Boolean(active),
    }));
    const voices = (this.panel?.voices?.() ?? []).map(({ id, label }) => ({ id, label }));
    const activePersonaId = personas.find((persona) => persona.active)?.id
      ?? this.panel?.getPersona?.()?.id
      ?? null;
    return { personas, voices, activePersonaId };
  }

  /** 把人设列表/当前人设/音色列表推给所有在线手机。 */
  broadcastCatalog() {
    const catalog = this.#catalog();
    for (const session of this.sessions.values()) {
      try {
        session.conn.sendJSON({ type: MSG.CATALOG, ...catalog });
      } catch {}
    }
    return catalog;
  }

  #announcePersonaChange() {
    const catalog = this.broadcastCatalog();
    this.onEvent({
      type: 'persona-change',
      personaId: catalog.activePersonaId,
      persona: this.panel?.getPersona?.() ?? null,
    });
    return catalog;
  }

  /** 只认新鲜画面：8 秒内抓到的帧才算"她此刻看见的"。 */
  #freshFrame(conn) {
    const latest = conn.latestFrame;
    if (!latest) return null;
    return Date.now() - latest.at < 8000 ? latest.data : null;
  }

  /** 诊断：能不能从插件进程里拉起子进程（面板"一键启动"失败时用）。 */
  async #spawnDiag(withScript = false) {
    const { spawn } = await import('node:child_process');
    const run = (cmd, args) =>
      new Promise((resolve) => {
        let out = '';
        let err = '';
        let child;
        try {
          child = spawn(cmd, args, { windowsHide: true });
        } catch (e) {
          resolve({ ok: false, error: String(e?.message ?? e) });
          return;
        }
        const timer = setTimeout(() => {
          try {
            child.kill();
          } catch {}
          resolve({ ok: false, error: 'timeout', out, err });
        }, 8000);
        child.stdout?.on('data', (d) => (out += String(d)));
        child.stderr?.on('data', (d) => (err += String(d)));
        child.on('error', (e) => {
          clearTimeout(timer);
          resolve({ ok: false, error: String(e?.message ?? e), out, err });
        });
        child.on('exit', (code) => {
          clearTimeout(timer);
          resolve({ ok: code === 0, code, out: out.trim().slice(0, 400), err: err.trim().slice(0, 400) });
        });
      });

    const result = {
      where: process.env.SystemRoot ?? null,
      path: (process.env.PATH ?? '').slice(0, 200),
      cmd: await run('cmd', ['/c', 'ver']),
      powershell: await run('powershell', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()']),
      fetch: {},
    };

    // 直接看 fetch 拿到了什么（面板状态不对时用）
    for (const [key, url] of Object.entries(this.panel?.services?.() ?? {})) {
      if (!String(url).startsWith('http')) continue;
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
        result.fetch[key] = { status: res.status, body: (await res.text()).slice(0, 200) };
      } catch (err) {
        result.fetch[key] = { error: String(err?.message ?? err) };
      }
    }

    if (withScript) {
      const script = this.panel?.services?.()?.script;
      if (!script) {
        result.script = { ok: false, error: '没有脚本路径' };
      } else {
        result.scriptPath = script;
        result.scriptTest = await run('powershell', ['-NoProfile', '-Command', `Test-Path "${script}"`]);
        result.scriptRun = await run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script]);
      }
    }
    return result;
  }

  /** 两个语音服务的存活状态，面板上一键启动时看这个。 */
  async #serviceStatus() {
    const svc = this.panel?.services?.() ?? {};
    const ping = async (url) => {
      if (!url) return null;
      try {
        const res = await fetch(`${url.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(800) });
        if (!res.ok) return null;
        return await res.json();
      } catch {
        return null;
      }
    };
    const [voice, cosy] = await Promise.all([ping(svc.voiceUrl), ping(svc.cosyUrl)]);
    return {
      script: svc.script ?? null,
      urls: { voice: svc.voiceUrl ?? null, cosy: svc.cosyUrl ?? null },
      voice: voice
        ? { up: true, asr: Boolean(voice.asr?.ready), tts: voice.tts?.backend ?? null, cuda: Boolean(voice.cuda) }
        : { up: false },
      cosy: cosy ? { up: true, ready: Boolean(cosy.ready) } : { up: false },
    };
  }

  /** 语音服务状态，缓存 5 秒，避免面板轮询把服务打爆。 */  async #voiceStatus() {
    if (!this.voice) return { ready: false };
    const now = Date.now();
    if (this.voiceCache && now - this.voiceCache.at < 5000) return this.voiceCache.value;
    let value;
    try {
      const health = await this.voice.health(800);
      value = {
        ready: Boolean(health.asr?.ready && health.tts?.ready),
        asr: Boolean(health.asr?.ready),
        tts: health.tts?.backend ?? null,
        cuda: Boolean(health.cuda),
      };
    } catch {
      value = { ready: false, error: 'voice service unreachable' };
    }
    this.voiceCache = { at: now, value };
    return value;
  }

  async #runUtterance(conn, pcm) {
    if (conn.busy) {
      // 她还在回复/说话：先把这句话排上，等这一轮结束再跑，
      // 不要像以前那样直接 return 把音频丢掉。
      conn.pendingUtterances ??= [];
      if (conn.pendingUtterances.length < 4) conn.pendingUtterances.push(pcm);
      return;
    }
    conn.busy = true;
    conn.interruptHits = 0;
    const started = Date.now();

    try {
      conn.sendJSON({ type: 'thinking' });
      const heard = await this.voice.asr(pcm);
      const text = String(heard.text ?? '').trim();
      if (!text) {
        conn.sendJSON({ type: 'heard', text: '', ms: heard.ms ?? null });
        return;
      }

      conn.sendJSON({ type: 'heard', text, ms: heard.ms ?? null });

      // 只带"新鲜"的画面：超过 8 秒的帧不拿来说事，免得她描述几分钟前的场景
      const frame = this.#freshFrame(conn);

      const replyResult = await this.reply({ text, sessionId: conn.sessionId, conn, frame });
      const { text: answer, expression } = this.#replyParts(replyResult);
      if (expression) {
        conn.characterExpression = expression;
        conn.sendJSON({ type: MSG.CHARACTER, action: expression, source: 'model' });
      }
      conn.sendJSON({ type: MSG.REPLY, text: answer, latencyMs: Date.now() - started });

      const settings = this.settings?.get?.() ?? {};
      if (settings.voiceEnabled === false) {
        conn.sendJSON({ type: 'speech_end', frames: 0, sentences: 0, firstAudioMs: null, latencyMs: Date.now() - started, muted: true });
        this.onEvent({ type: 'utterance', text, answer, latencyMs: Date.now() - started, muted: true });
        return;
      }

      // 按句合成：第一句好了就先发出去，别等整段
      const gen = this.#beginSpeech(conn);
      const result = await this.#speak(
        conn,
        answer,
        started,
        settings,
        gen,
        conn.characterExpression ?? null,
      );
      conn.sendJSON({
        type: 'speech_end',
        frames: result.frames,
        sentences: result.sentences,
        firstAudioMs: result.firstAudioMs,
        interrupted: conn.speechGen !== gen,
        latencyMs: Date.now() - started,
      });
      this.onEvent({
        type: 'utterance',
        text,
        answer,
        latencyMs: Date.now() - started,
        firstAudioMs: result.firstAudioMs,
        interrupted: conn.speechGen !== gen,
      });
    } catch (err) {
      this.logger(`utterance failed: ${err?.message ?? err}`);
      conn.sendJSON(errorFrame('voice_failed', String(err?.message ?? err)));
    } finally {
      conn.busy = false;
      const next = conn.pendingUtterances?.shift();
      if (next) {
        setImmediate(() => {
          this.#runUtterance(conn, next).catch((err) => {
            this.logger(`queued utterance failed: ${err?.message ?? err}`);
          });
        });
      }
    }
  }

  /**
   * 开一段新的"她在说话"。每次递增 speechGen，旧的发送循环发现自己过期就停。
   * 这样打字插话和语音打断不会互相把标志位改乱。
   */
  #beginSpeech(conn) {
    conn.speechGen = (conn.speechGen ?? 0) + 1;
    conn.interruptSent = false;
    return conn.speechGen;
  }

  /** 把一句话变成音频发出去，按句并行合成、先好先发。 */
  async #speak(conn, text, started, settings = {}, gen = conn.speechGen, style = null) {
    const cancelled = () => conn.speechGen !== gen;
    const sentences = splitSentences(text);
    // 音色要属于当前后端：切换后端后 settings 里可能还留着上一个后端的 ID
    let voice = settings.ttsVoice ?? null;
    const known = this.panel?.voices?.() ?? [];
    if (voice && known.length && !known.some((item) => item.id === voice)) {
      this.logger(`音色 ${voice} 不属于当前后端，用默认`);
      voice = null;
    }
    const pending = sentences.map((sentence) => this.voice.tts(sentence, voice, { style }));
    let seq = 0;
    let frames = 0;
    let firstAudioMs = null;

    for (const task of pending) {
      let wav;
      try {
        wav = await task;
      } catch (err) {
        this.logger(`tts sentence failed: ${err?.message ?? err}`);
        continue;
      }
      const { pcm: speech } = parseWav(wav);
      if (firstAudioMs === null) {
        firstAudioMs = Date.now() - started;
        conn.sendJSON({ type: 'speech_start', latencyMs: firstAudioMs });
      }
      for (const frame of chunkPcm(speech)) {
        if (cancelled()) break;
        if (!conn.sendBinary(packBinary(BINARY_TAG.AUDIO_PCM16, seq++, frame))) break;
        frames += 1;
      }
      if (cancelled()) break;
    }
    return { frames, sentences: sentences.length, firstAudioMs };
  }

  /**
   * 主动性：拿到新画面时，按间隔和"她有多主动"决定要不要先开口。
   * 由工具体（index.js）提供 observe 回调，这里只管节奏。
   */
  async #maybeObserve(conn) {
    if (!this.observe || conn.busy) return;
    const settings = this.settings?.get?.() ?? {};
    if (settings.voiceEnabled === false) return;
    if (settings.proactive === false) return;

    const initiative = Number(settings.initiative ?? 0.35);
    const intervalSec = Number(settings.proactiveIntervalSec);
    const configuredInterval = this.proactiveIntervalMs
      ?? (Number.isFinite(intervalSec) && intervalSec > 0
        ? intervalSec * 1000
        : 60000 - 45000 * initiative);
    const interval = Math.max(3000, Math.round(configuredInterval));
    const now = Date.now();
    if (now - (conn.lastProactiveAt ?? 0) < interval) return;
    conn.lastProactiveAt = now;

    const frame = this.#freshFrame(conn);
    if (!frame) return;

    conn.busy = true;
    conn.interruptHits = 0;
    const started = Date.now();
    const gen = this.#beginSpeech(conn);
    try {
      const result = await this.observe({ frame, sessionId: conn.sessionId, conn });
      if (!result?.text) return;

      if (result.expression) {
        conn.characterExpression = result.expression;
        conn.sendJSON({ type: MSG.CHARACTER, action: result.expression, source: 'model' });
      }
      conn.sendJSON({ type: 'proactive', text: result.text });
      await this.#speak(
        conn,
        result.text,
        started,
        settings,
        gen,
        conn.characterExpression ?? null,
      );
      conn.sendJSON({
        type: 'speech_end',
        proactive: true,
        interrupted: conn.speechGen !== gen,
        latencyMs: Date.now() - started,
      });
      this.onEvent({ type: 'proactive', text: result.text, sessionId: conn.sessionId });
    } catch (err) {
      this.logger(`proactive failed: ${err?.message ?? err}`);
    } finally {
      conn.busy = false;
    }
  }

  #onBinary(conn, data) {
    const frame = unpackBinary(data);
    if (!frame) return;

    if (frame.tag === BINARY_TAG.AUDIO_PCM16) {
      this.stats.audioBytes += frame.payload.length;
      this.stats.messages += 1;
      this.onEvent({ type: 'audio', seq: frame.seq, bytes: frame.payload.length });

      if (!this.voice) {
        // 没有语音服务：原样回声，只验证线路
        conn.sendBinary(packBinary(BINARY_TAG.AUDIO_PCM16, frame.seq, frame.payload));
        return;
      }

      this.#handleAudioChunk(conn, frame.payload);
      return;
    }

    if (frame.tag === BINARY_TAG.FRAME_JPEG) {
      const settings = this.settings?.get?.() ?? {};
      if (settings.videoEnabled === false) {
        // 关掉画面时直接丢弃，不占内存也不触发主动性
        conn.sendJSON({ type: MSG.FRAME, ok: false, seq: frame.seq, reason: 'video-disabled' });
        return;
      }
      this.stats.frames += 1;
      // 留下最新一帧，回答时按需带上（她"看见"的就是这一张）
      const at = Date.now();
      conn.latestFrame = { data: Buffer.from(frame.payload), at };
      this.onEvent({
        type: 'frame',
        seq: frame.seq,
        bytes: frame.payload.length,
        sessionId: conn.sessionId,
        data: conn.latestFrame.data,
        at,
      });
      conn.sendJSON({ type: MSG.FRAME, ok: true, seq: frame.seq, bytes: frame.payload.length });
      this.#maybeObserve(conn);
      return;
    }
  }

  #ready(conn, frame) {
    if (conn.sessionId === null) {
      conn.sessionId = this.nextSessionId++;
      this.sessions.set(conn.sessionId, { conn, client: frame.client ?? null, since: Date.now() });
      this.onEvent({ type: 'session-start', sessionId: conn.sessionId, client: frame.client ?? null });
    }
    const catalog = this.#catalog();
    conn.sendJSON({
      type: MSG.READY,
      protocol: PROTOCOL_VERSION,
      server: SERVER_NAME,
      sessionId: conn.sessionId,
      pairingCode: this.currentPairingCode().code,
      audio: { sampleRate: 16000, channels: 1, format: 'pcm16le' },
      frame: { maxEdge: 1024, format: 'jpeg' },
      personas: catalog.personas,
      voices: catalog.voices,
      activePersonaId: catalog.activePersonaId,
      settings: settingsForClient(this.settings?.get?.() ?? null),
    });
  }
}

/** 配对码只在本机面板里显示，不随设置广播给已连接的手机。 */
function settingsForClient(settings) {
  if (!settings || typeof settings !== 'object') return settings ?? null;
  const { fixedPairingCode, ...rest } = settings;
  return rest;
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function readJsonBody(req, limit = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('body too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return null;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}
