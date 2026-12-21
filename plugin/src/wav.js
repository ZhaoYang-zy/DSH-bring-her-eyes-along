// 只认我们自己的音频格式：16-bit PCM WAV。
// 语音服务已经统一成 16 kHz 单声道，这里不做重采样，只做拆包。

export function parseWav(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, false) !== 0x52494646) throw new Error('not a RIFF file'); // "RIFF"

  let offset = 12;
  let sampleRate = 16000;
  let channels = 1;
  let bits = 16;
  let data = null;

  while (offset + 8 <= view.byteLength) {
    const id = view.getUint32(offset, false);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;

    if (id === 0x666d7420) {
      // "fmt "
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
    } else if (id === 0x64617461) {
      // "data"
      data = bytes.subarray(body, Math.min(body + size, view.byteLength));
    }

    offset = body + size + (size % 2);
  }

  if (!data) throw new Error('wav has no data chunk');
  if (bits !== 16) throw new Error(`unsupported bit depth: ${bits}`);
  return { sampleRate, channels, pcm: data };
}

/** 按 20 ms 切片，方便一路当音频帧发出去。 */
export function chunkPcm(pcm, sampleRate = 16000, ms = 20) {
  const frame = Math.max(2, Math.round((sampleRate * ms) / 1000));
  const step = frame % 2 === 0 ? frame : frame + 1;
  const out = [];
  for (let offset = 0; offset < pcm.length; offset += step) {
    out.push(pcm.subarray(offset, Math.min(offset + step, pcm.length)));
  }
  return out;
}
