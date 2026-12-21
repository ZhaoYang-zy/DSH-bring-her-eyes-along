// 视觉 + 语音端到端：先发一张画面，再"说"一句话，看她回答里有没有画面信息。
// 用法：node tools/vision-audio-test.js [port] [图片路径]

import { readFileSync } from 'node:fs';
import { parseWav, chunkPcm } from '../src/wav.js';

const port = Number(process.argv[2] ?? 8787);
const imagePath = process.argv[3] ?? process.env.EYES_TEST_IMAGE ?? '.tmp/vision-test.jpg';
const voiceUrl = process.env.EYES_VOICE_URL ?? 'http://127.0.0.1:8811';
const SENTENCE = '你看到什么了？';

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
  return parseWav(new Uint8Array(await res.arrayBuffer()));
}

function pack(tag, payload) {
  const buf = new Uint8Array(5 + payload.length);
  buf[0] = tag;
  new DataView(buf.buffer).setUint32(1, 1, true);
  buf.set(payload, 5);
  return buf.buffer;
}

async function main() {
  const jpeg = readFileSync(imagePath);
  const { pcm } = await synth(SENTENCE);
  console.log(`图片 ${(jpeg.length / 1024).toFixed(0)} KB · 语音 ${(pcm.length / 2 / 16000).toFixed(1)}s`);

  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
  ws.binaryType = 'arraybuffer';

  ws.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') return;
    const msg = JSON.parse(event.data);
    if (msg.type === 'reply') {
      console.log('\n她：', msg.text);
      console.log('耗时：', msg.latencyMs, 'ms');
      setTimeout(() => process.exit(0), 50);
    }
    if (msg.type === 'heard') console.log('听到：', msg.text);
    if (msg.type === 'error') console.log('错误：', msg.message);
  });

  await new Promise((r) => ws.addEventListener('open', r));
  ws.send(JSON.stringify({ type: 'hello', token }));
  await sleep(250);

  ws.send(pack(2, jpeg)); // 先给画面
  console.log('已发送画面');
  await sleep(300);

  for (const frame of chunkPcm(pcm, 16000, 20)) {
    ws.send(pack(1, frame));
    await sleep(20);
  }
  const silence = new Uint8Array(32000);
  for (let i = 0; i < 50; i++) {
    ws.send(pack(1, silence.subarray(i * 640, (i + 1) * 640)));
    await sleep(20);
  }
  console.log('语音发完，等她回答…');

  setTimeout(() => {
    console.log('\n超时');
    process.exit(1);
  }, 60000);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
