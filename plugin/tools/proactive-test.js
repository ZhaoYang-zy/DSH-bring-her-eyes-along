// 主动性验证：持续送画面，看她会不会自己先开口。
// 用法：node tools/proactive-test.js [port] [图片路径]

import { readFileSync } from 'node:fs';

const port = Number(process.argv[2] ?? 8787);
const imagePath = process.argv[3] ?? process.env.EYES_TEST_IMAGE ?? '.tmp/vision-test.jpg';
const httpBase = `http://127.0.0.1:${port}`;

const token = JSON.parse(
  readFileSync(new URL('../.state/gateway.json', import.meta.url), 'utf8')
).token;

const jpeg = readFileSync(imagePath);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pack(tag, payload) {
  const buf = new Uint8Array(5 + payload.length);
  buf[0] = tag;
  new DataView(buf.buffer).setUint32(1, 1, true);
  buf.set(payload, 5);
  return buf.buffer;
}

async function main() {
  // 主动开口间隔缩到 15 秒，方便测试
  await fetch(`${httpBase}/api/settings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ proactiveIntervalSec: 15, proactive: true }),
  });
  console.log('主动开口间隔已设为 15 秒');

  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
  ws.binaryType = 'arraybuffer';

  ws.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') return;
    const msg = JSON.parse(event.data);
    if (msg.type === 'proactive') {
      console.log('\n她先开口：', msg.text);
      process.exit(0);
    }
    if (msg.type === 'error') console.log('错误：', msg.message);
  });

  await new Promise((r) => ws.addEventListener('open', r));
  ws.send(JSON.stringify({ type: 'hello', token }));
  await sleep(300);

  for (let i = 0; i < 25; i++) {
    ws.send(pack(2, jpeg));
    if (i % 5 === 0) console.log(`送第 ${i + 1} 帧…`);
    await sleep(2000);
  }

  console.log('\n45 秒内她没有主动开口');
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
