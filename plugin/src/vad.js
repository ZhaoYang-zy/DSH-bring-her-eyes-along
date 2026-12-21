// 极简能量 VAD：够用就好。
// 目的不是精确检测人声，而是"她什么时候该开口"——宁可晚 200 ms，也别打断人。

export class EnergyVad {
  constructor({
    threshold = 0.012,
    silenceMs = 600,
    minSpeechMs = 280,
    maxUtteranceMs = 12_000,
  } = {}) {
    this.threshold = threshold;
    this.silenceThresholdMs = silenceMs;
    this.minSpeechMs = minSpeechMs;
    this.maxUtteranceMs = maxUtteranceMs;
    this.reset();
  }

  reset() {
    this.speaking = false;
    this.speechMs = 0;
    this.silenceElapsedMs = 0;
    this.totalMs = 0;
    this.peakRms = 0;
  }

  /** @param {Int16Array} samples 16 kHz 单声道 */
  push(samples) {
    const frames = samples.length;
    const ms = (frames / 16000) * 1000;
    this.totalMs += ms;

    let sum = 0;
    for (let i = 0; i < frames; i++) {
      const value = samples[i] / 32768;
      sum += value * value;
    }
    const rms = frames ? Math.sqrt(sum / frames) : 0;
    if (rms > this.peakRms) this.peakRms = rms;

    if (rms >= this.threshold) {
      this.speaking = true;
      this.speechMs += ms;
      this.silenceElapsedMs = 0;
    } else if (this.speaking) {
      this.silenceElapsedMs += ms;
    }

    if (this.speaking && this.totalMs >= this.maxUtteranceMs) {
      this.reset();
      return 'end';
    }

    if (this.speaking && this.silenceElapsedMs >= this.silenceThresholdMs) {
      const longEnough = this.speechMs >= this.minSpeechMs;
      this.reset();
      return longEnough ? 'end' : 'discard';
    }

    return this.speaking ? 'speech' : 'silence';
  }
}
