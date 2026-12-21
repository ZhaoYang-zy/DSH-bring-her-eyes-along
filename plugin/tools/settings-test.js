// 设置同步验证：连接时拿到设置；面板改设置后手机端收到广播；关掉画面后帧被丢弃。
// 用法：node tools/settings-test.js [port]

import { readFileSync } from 'node:fs';

const port = Number(process.argv[2] ?? 8787);
const httpBase = `http://127.0.0.1:${port}`;
const jpeg = readFileSync(process.env.EYES_TEST_IMAGE ?? '.tmp/vision-test.jpg');

const token = JSON.parse(
  readFileSync(new URL('../.state/gateway.json', import.meta.url), 'utf8')
).token;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pack(tag, payload) {
  const buf = new Uint8Array(5 + payload.length);
  buf[0] = tag;
  new DataView(buf.buffer).setUint32(1, 1, true);
  buf.set(payload, 5);
  return buf.buffer;
}

async function postSettings(patch) {
  const res = await fetch(`${httpBase}/api/settings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return (await res.json()).settings;
}

async function main() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
  ws.binaryType = 'arraybuffer';
  const seen = { readySettings: null, broadcasts: [], frameAcks: [] };

  ws.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') return;
    const msg = JSON.parse(event.data);
    if (msg.type === 'ready') seen.readySettings = msg.settings;
    if (msg.type === 'settings') seen.broadcasts.push(msg.settings);
    if (msg.type === 'frame') seen.frameAcks.push(msg);
  });

  await new Promise((r) => ws.addEventListener('open', r));
  ws.send(JSON.stringify({ type: 'hello', token }));
  await sleep(400);

  console.log('连接时收到设置：', JSON.stringify(seen.readySettings));

  // 1) 面板改设置 → 应该广播过来
  await postSettings({ videoEnabled: false, frameIntervalMs: 3000 });
  await sleep(600);
  console.log('收到广播：', JSON.stringify(seen.broadcasts.at(-1)));

  // 2) 关掉画面后再发帧 → 应该被丢弃
  ws.send(pack(2, jpeg));
  await sleep(600);
  console.log('帧回执：', JSON.stringify(seen.frameAcks.at(-1)));

  // 3) 打开画面、改成 0.5 秒
  await postSettings({ videoEnabled: true, frameIntervalMs: 500 });
  await sleep(600);
  ws.send(pack(2, jpeg));
  await sleep(800);
  console.log('再发一帧：', JSON.stringify(seen.frameAcks.at(-1)));

  const last = seen.frameAcks.at(-1) ?? {};
  const ok =
    seen.readySettings?.videoEnabled === true &&
    seen.broadcasts.length >= 2 &&
    seen.frameAcks.some((f) => f.ok === false && f.reason === 'video-disabled') &&
    last.ok === true;

  console.log(`\n结论：${ok ? '✅ 设置双向同步 + 服务端拦截都正常' : '❌ 不符合预期'}`);
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
