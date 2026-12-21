// 打断验证：她开始说话后，手机端发 stop，看她会不会停下来。
// 用法：node tools/bargein-test.js [port]

import { readFileSync } from 'node:fs';
import { parseWav, chunkPcm } from '../src/wav.js';

const port = Number(process.argv[2] ?? 8787);
const voiceUrl = process.env.EYES_VOICE_URL ?? 'http://127.0.0.1:8811';
const SENTENCE = '跟我讲讲你现在最想做的事，多说两句。';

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
  const { pcm } = await synth(SENTENCE);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
  ws.binaryType = 'arraybuffer';

  let interrupted = false;
  let barged = false;
  let audioFrames = 0;

  ws.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') {
      audioFrames += 1;
      return;
    }
    const msg = JSON.parse(event.data);
    if (msg.type === 'reply') console.log('她说：', msg.text, `（${msg.text.length} 字）`);
    if (msg.type === 'speech_start') {
      if (!barged) {
        barged = true;
        console.log('她开始说话 → 手机端检测到你开口，发 stop');
        ws.send(JSON.stringify({ type: 'stop' }));
      }
    }
    if (msg.type === 'interrupted') {
      interrupted = true;
      console.log('收到 interrupted');
    }
    if (msg.type === 'speech_end') {
      console.log(`speech_end: frames=${msg.frames} interrupted=${msg.interrupted}`);
      const ok = interrupted && msg.interrupted;
      console.log(`\n结论：${ok ? '✅ 打断生效' : '❌ 没有打断'}`);
      process.exit(ok ? 0 : 1);
    }
  });

  await new Promise((r) => ws.addEventListener('open', r));
  ws.send(JSON.stringify({ type: 'hello', token }));
  await sleep(250);

  for (const frame of chunkPcm(pcm, 16000, 20)) {
    ws.send(pack(1, frame));
    await sleep(20);
  }
  const silence = new Uint8Array(32000);
  for (let i = 0; i < 50; i++) {
    ws.send(pack(1, silence.subarray(i * 640, (i + 1) * 640)));
    await sleep(20);
  }
  console.log('语音发完，等她说…');

  setTimeout(() => {
    console.log(`\n超时（audioFrames=${audioFrames}）`);
    process.exit(1);
  }, 60000);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
