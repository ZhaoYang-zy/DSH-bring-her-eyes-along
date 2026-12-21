// 极简 WebSocket 服务端（RFC 6455），零依赖。
// 只实现我们需要的部分：文本帧、二进制帧、continuation、ping/pong、close。
// 手机端用的是浏览器/OkHttp 的标准实现，所以这里必须严格按协议来。

import { createHash } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 8 * 1024 * 1024;
const OP = { CONT: 0x0, TEXT: 0x1, BINARY: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xa };

export class Connection {
  constructor(socket, { onMessage, onClose } = {}) {
    this.socket = socket;
    this.onMessage = onMessage;
    this.onCloseCb = onClose;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.closed = false;
    this.isAlive = true;

    socket.setNoDelay(true);
    socket.on('data', (chunk) => this.#receive(chunk));
    socket.on('error', () => this.#teardown());
    socket.on('close', () => this.#teardown());
  }

  #teardown() {
    if (this.closed) return;
    this.closed = true;
    this.fragments = [];
    this.buffer = Buffer.alloc(0);
    try { this.socket.destroy(); } catch {}
    this.onCloseCb?.();
  }

  #receive(chunk) {
    if (this.closed) return;
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (!this.closed) {
      const frame = this.#readFrame();
      if (!frame) return;
      this.#dispatch(frame);
    }
  }

  /** 从缓冲区里切出一个完整帧；数据不够时返回 null。 */
  #readFrame() {
    const buf = this.buffer;
    if (buf.length < 2) return null;

    const b0 = buf[0];
    const b1 = buf[1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let length = b1 & 0x7f;
    let offset = 2;

    if (length === 126) {
      if (buf.length < 4) return null;
      length = buf.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (buf.length < 10) return null;
      const big = buf.readBigUInt64BE(2);
      if (big > BigInt(MAX_MESSAGE)) { this.close(1009, 'message too big'); return null; }
      length = Number(big);
      offset = 10;
    }

    // 控制帧不允许分片，长度也必须 <= 125
    if (opcode >= 0x8 && (!fin || length > 125)) { this.close(1002, 'bad control frame'); return null; }

    let mask = null;
    if (masked) {
      if (buf.length < offset + 4) return null;
      mask = buf.subarray(offset, offset + 4);
      offset += 4;
    }

    if (buf.length < offset + length) return null;

    let payload = buf.subarray(offset, offset + length);
    if (mask) {
      const copy = Buffer.allocUnsafe(length);
      for (let i = 0; i < length; i++) copy[i] = payload[i] ^ mask[i & 3];
      payload = copy;
    }

    this.buffer = buf.subarray(offset + length);
    return { fin, opcode, payload };
  }

  #dispatch({ fin, opcode, payload }) {
    if (opcode === OP.PING) { this.#sendFrame(OP.PONG, payload); return; }
    if (opcode === OP.PONG) { this.isAlive = true; return; }
    if (opcode === OP.CLOSE) {
      const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
      this.close(code === 1005 || code === 1006 ? 1000 : code, '');
      return;
    }

    if (opcode === OP.CONT) {
      if (!this.fragmentOpcode) { this.close(1002, 'unexpected continuation'); return; }
      this.fragments.push(payload);
      this.#flushFragments(fin);
      return;
    }

    if (opcode !== OP.TEXT && opcode !== OP.BINARY) { this.close(1002, 'unknown opcode'); return; }

    if (!fin) {
      this.fragmentOpcode = opcode;
      this.fragments = [payload];
      return;
    }

    this.#emit(opcode, payload);
  }

  #flushFragments(fin) {
    if (!fin) return;
    const opcode = this.fragmentOpcode;
    const payload = Buffer.concat(this.fragments);
    this.fragments = [];
    this.fragmentOpcode = 0;
    if (payload.length > MAX_MESSAGE) { this.close(1009, 'message too big'); return; }
    this.#emit(opcode, payload);
  }

  #emit(opcode, payload) {
    this.isAlive = true;
    if (opcode === OP.TEXT) {
      this.onMessage?.({ type: 'text', text: payload.toString('utf8') });
    } else {
      this.onMessage?.({ type: 'binary', data: payload });
    }
  }

  #sendFrame(opcode, payload) {
    if (this.closed || this.socket.destroyed) return false;
    const length = payload.length;
    let header;
    if (length < 126) {
      header = Buffer.allocUnsafe(2);
      header[1] = length;
    } else if (length < 65536) {
      header = Buffer.allocUnsafe(4);
      header[1] = 126;
      header.writeUInt16BE(length, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(length), 2);
    }
    header[0] = 0x80 | opcode;

    try {
      this.socket.write(header);
      if (length) this.socket.write(payload);
      return true;
    } catch {
      this.#teardown();
      return false;
    }
  }

  sendText(text) {
    return this.#sendFrame(OP.TEXT, Buffer.from(text, 'utf8'));
  }

  sendJSON(value) {
    return this.sendText(JSON.stringify(value));
  }

  sendBinary(data) {
    return this.#sendFrame(OP.BINARY, Buffer.from(data));
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const body = Buffer.alloc(2 + Buffer.byteLength(reason));
    body.writeUInt16BE(code, 0);
    body.write(reason, 2, 'utf8');
    this.#sendFrame(OP.CLOSE, body);
    this.#teardown();
  }
}

/**
 * 把 WebSocket 能力挂到已有的 http.Server 上。
 * @returns {{ connections: Set<Connection>, close: () => void }}
 */
export function attachWebSocket(server, { path = '/ws', onConnection } = {}) {
  const connections = new Set();

  const onUpgrade = (req, socket, head) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {}

    if (pathname !== path) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const key = req.headers['sec-websocket-key'];
    const version = req.headers['sec-websocket-version'];
    if (!key || version !== '13') {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const accept = createHash('sha1').update(key + GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    if (head && head.length) socket.unshift(head);

    let conn;
    conn = new Connection(socket, {
      onMessage: (msg) => onConnection?.message?.(conn, msg),
      onClose: () => {
        connections.delete(conn);
        onConnection?.close?.(conn);
      },
    });

    connections.add(conn);
    onConnection?.open?.(conn, req);
  };

  server.on('upgrade', onUpgrade);

  return {
    connections,
    close() {
      server.off('upgrade', onUpgrade);
      for (const conn of [...connections]) conn.close(1001, 'server shutting down');
      connections.clear();
    },
  };
}
