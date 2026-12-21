// 线路协议：手机 App 与网关之间的消息定义。
// 版本号写进第一个 ready 帧，客户端不兼容时直接提示升级。

export const PROTOCOL_VERSION = 1;
export const SERVER_NAME = 'companion-eyes';

/** 控制帧类型（JSON 文本帧） */
export const MSG = {
  HELLO: 'hello', // client -> server
  READY: 'ready', // server -> client
  PING: 'ping',
  PONG: 'pong',
  TEXT: 'text', // client -> server，一句话
  REPLY: 'reply', // server -> client，她的一句话
  STOP: 'stop', // client -> server，别说了（打断）
  INTERRUPTED: 'interrupted', // server -> client，已停下
  SETTINGS: 'settings', // 双向：手机/面板改设置，服务端广播
  CATALOG: 'catalog', // server -> client，人设列表、当前人设、可用音色
  SELECT_PERSONA: 'select-persona', // client -> server，切换当前人设
  CHARACTER: 'character', // server -> client，人物形象的表情/动作
  AUDIO: 'audio', // 客户端 -> 服务端的音频元信息（二进制帧另走）
  FRAME: 'frame', // 摄像头关键帧元信息（二进制帧另走）
  ERROR: 'error',
  BYE: 'bye',
};

export const BINARY_TAG = {
  AUDIO_PCM16: 1, // 16 kHz 单声道 Int16LE
  FRAME_JPEG: 2,
};

/**
 * 二进制帧布局：[tag:1][seq:4 LE][payload...]
 * seq 用来做回声测延迟与丢包统计。
 */
export function packBinary(tag, seq, payload) {
  const head = Buffer.allocUnsafe(5);
  head[0] = tag;
  head.writeUInt32LE(seq >>> 0, 1);
  return Buffer.concat([head, payload]);
}

export function unpackBinary(buf) {
  if (buf.length < 5) return null;
  return {
    tag: buf[0],
    seq: buf.readUInt32LE(1),
    payload: buf.subarray(5),
  };
}

export function errorFrame(code, message) {
  return { type: MSG.ERROR, code, message };
}
