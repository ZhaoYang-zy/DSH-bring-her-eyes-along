// 记忆提炼验证：说几句带个人信息的话，挂断，看有没有被记下来。
// 用法：node tools/memory-test.js [port]

import { readFileSync } from 'node:fs';

const port = Number(process.argv[2] ?? 8787);
const token = JSON.parse(
  readFileSync(new URL('../.state/gateway.json', import.meta.url), 'utf8')
).token;

const LINES = [
  '我住在杭州，最近老下雨。',
  '我特别喜欢桂花，闻到就走不动路。',
  '我家那只猫叫年糕，特别胖。',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
  let waiting = false;

  ws.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') return;
    const msg = JSON.parse(event.data);
    if (msg.type === 'reply') {
      console.log('她：', msg.text);
      waiting = false;
    }
  });

  await new Promise((r) => ws.addEventListener('open', r));
  ws.send(JSON.stringify({ type: 'hello', token }));
  await sleep(300);

  for (const line of LINES) {
    console.log('我：', line);
    ws.send(JSON.stringify({ type: 'text', text: line }));
    waiting = true;
    for (let i = 0; i < 60 && waiting; i++) await sleep(500);
    await sleep(200);
  }

  console.log('\n挂断，等提炼…');
  ws.close();
  await sleep(6000);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
