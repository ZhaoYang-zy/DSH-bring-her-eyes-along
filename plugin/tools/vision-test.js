// 视觉端到端：发一张真实 JPEG 过去，再问"你看到什么"，看她的回答是否基于画面。
// 用法：node tools/vision-test.js [port] [图片路径]

import { readFileSync } from 'node:fs';

const port = Number(process.argv[2] ?? 8787);
const imagePath = process.argv[3] ?? process.env.EYES_TEST_IMAGE ?? '.tmp/vision-test.jpg';

const token = JSON.parse(
  readFileSync(new URL('../.state/gateway.json', import.meta.url), 'utf8')
).token;

const jpeg = readFileSync(imagePath);
console.log(`图片 ${imagePath} · ${(jpeg.length / 1024).toFixed(0)} KB`);

const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
ws.binaryType = 'arraybuffer';

const events = [];
ws.addEventListener('message', (event) => {
  if (typeof event.data !== 'string') return;
  const msg = JSON.parse(event.data);
  if (msg.type === 'pong') return;
  events.push(msg);
  if (msg.type === 'reply') {
    console.log('\n她：', msg.text);
    console.log('耗时：', msg.latencyMs, 'ms');
    process.exit(0);
  }
  if (msg.type === 'error') console.log('错误：', msg.message);
});

ws.addEventListener('open', async () => {
  ws.send(JSON.stringify({ type: 'hello', token }));
  await new Promise((r) => setTimeout(r, 300));

  // 发帧：tag=2，seq 随意
  const frame = new Uint8Array(5 + jpeg.length);
  frame[0] = 2;
  new DataView(frame.buffer).setUint32(1, 1, true);
  frame.set(jpeg, 5);
  ws.send(frame.buffer);
  console.log('已发送画面');

  await new Promise((r) => setTimeout(r, 400));
  ws.send(JSON.stringify({ type: 'text', text: '你看到什么了？', seq: 2 }));
});

setTimeout(() => {
  console.log('\n超时，没有收到回复');
  process.exit(1);
}, 60000);
