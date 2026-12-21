// 和本地语音服务说话：健康检查、识别、合成。
// 服务不在时全部抛错，调用方决定降级方式（插件里是退回纯文字）。

const DEFAULT_TIMEOUT = 30_000;

export class VoiceClient {
  constructor({ baseUrl = 'http://127.0.0.1:8811', logger = console.log } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.logger = logger;
    this.status = { ready: false, asr: false, tts: null, checkedAt: 0 };
  }

  async health(timeout = 2000) {
    const res = await fetch(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(timeout) });
    if (!res.ok) throw new Error(`voice health ${res.status}`);
    const data = await res.json();
    this.status = {
      ready: Boolean(data.asr?.ready),
      asr: Boolean(data.asr?.ready),
      tts: data.tts?.backend ?? null,
      cuda: Boolean(data.cuda),
      checkedAt: Date.now(),
    };
    return data;
  }

  /** @param {Buffer} pcm 16 kHz 单声道 PCM16LE */
  async asr(pcm) {
    const res = await fetch(`${this.baseUrl}/asr`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: pcm,
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error ?? `asr ${res.status}`);
    return data;
  }

  /**
   * @param {string} text
   * @param {string|null} voice
   * @param {{ style?: string|null, speed?: number|null }} options style 是表情动作 id
   * @returns {Promise<Uint8Array>} WAV bytes
   */
  async tts(text, voice = null, { style = null, speed = null } = {}) {
    const body = { text };
    if (voice) body.voice = voice;
    if (style) body.style = style;
    if (typeof speed === 'number' && Number.isFinite(speed) && speed > 0) body.speed = speed;
    const res = await fetch(`${this.baseUrl}/tts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`tts ${res.status} ${detail.slice(0, 120)}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  async warmup() {
    const res = await fetch(`${this.baseUrl}/warmup`, { method: 'POST', signal: AbortSignal.timeout(120_000) });
    return res.json();
  }
}
