// 端到端语音自测：拿 TTS 合成的一段话，当作"你说的话"灌进网关，
// 看它能不能走完 VAD → ASR → 大脑 → TTS 并回音频。
//
// 用法：node tools/e2e-voice.js [gatewayPort]
// 前置：voice-service 跑在 8811，dev-gateway 带 EYES_VOICE=1 跑在 8788

import { readFileSync } from 'node:fs';
import { parseWav, chunkPcm } from '../src/wav.js';

const gwPort = Number(process.argv[2] ?? 8788);
const voiceUrl = process.env.EYES_VOICE_URL ?? 'http://127.0.0.1:8811';
const SENTENCE = '今天傍晚的风很舒服，我想在外面多走一会儿。';

const token = JSON.parse(
  readFileSync(new URL('../.state/gateway.json', import.meta.url), 'utf8')
).token;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function synth(text) {
  const res = await fetch(`${voiceUrl}/tts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw new Error(`tts ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  return parseWav(bytes);
}

async function main() {
  console.log('合成测试语音…');
  const { pcm } = await synth(SENTENCE);
  const seconds = pcm.length / 2 / 16000;
  console.log(`拿到 ${seconds.toFixed(2)} 秒 PCM`);

  const ws = new WebSocket(`ws://127.0.0.1:${gwPort}/ws?token=${encodeURIComponent(token)}`);
  ws.binaryType = 'arraybuffer';
  const events = [];
  const started = Date.now();

  ws.addEventListener('message', (event) => {
    if (typeof event.data === 'string') {
      const msg = JSON.parse(event.data);
      events.push({ ...msg, at: Date.now() - started });
      if (msg.type !== 'pong') console.log(`  ← ${msg.type}`, msg.text ?? msg.latencyMs ?? '');
    } else {
      events.push({ type: 'audio', bytes: event.data.byteLength, at: Date.now() - started });
    }
  });

  await new Promise((resolve) => ws.addEventListener('open', resolve));
  ws.send(JSON.stringify({ type: 'hello', token, client: { name: 'e2e-node' } }));
  await sleep(200);

  // 模拟麦克风：每 20 ms 发一帧，实时节奏
  const frames = chunkPcm(pcm, 16000, 20);
  const silence = new Uint8Array(32000); // 1 秒静音，触发 VAD 判停
  for (const frame of frames) {
    ws.send(pack(frame));
    await sleep(20);
  }
  console.log('语音发完，补 1 秒静音…');
  for (let i = 0; i < 50; i++) {
    ws.send(pack(silence.subarray(i * 640, (i + 1) * 640)));
    await sleep(20);
  }

  // 等 ASR → 大脑 → TTS 整条链路；CosyVoice 首帧本身就要 1.5–2 s，
  // 4 秒在慢机器/长回复时会误判成"没有音频"。
  await sleep(12000);
  ws.close();

  const heard = events.find((e) => e.type === 'heard');
  const reply = events.find((e) => e.type === 'reply');
  const speechStart = events.find((e) => e.type === 'speech_start');
  const speechEnd = events.find((e) => e.type === 'speech_end');
  const audioFrames = events.filter((e) => e.type === 'audio');

  console.log('\n== 结果 ==');
  console.log('识别：', heard?.text ?? '(没有 heard)');
  console.log('回话：', reply?.text ?? '(没有 reply)');
  console.log('首帧音频：', speechStart?.latencyMs ?? '(没有 speech_start)', 'ms');
  console.log('音频帧：', audioFrames.length, '帧');
  console.log('全部说完：', speechEnd?.latencyMs ?? '(没有 speech_end)', 'ms');
  console.log('句子数：', speechEnd?.sentences ?? '?');

  const ok = Boolean(heard?.text) && Boolean(reply?.text) && audioFrames.length > 0;
  console.log(ok ? '\n✅ 闭环通过' : '\n❌ 闭环失败');
  process.exit(ok ? 0 : 1);
}

function pack(pcmBytes) {
  const buf = new Uint8Array(5 + pcmBytes.length);
  buf[0] = 1;
  new DataView(buf.buffer).setUint32(1, 0, true);
  buf.set(pcmBytes, 5);
  return buf.buffer;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
