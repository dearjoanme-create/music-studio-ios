// 錄音處理器：在音訊執行緒上精準地從指定的 frame 開始擷取，每約 0.1 秒送一包出去。
class RecWorklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this.startFrame = -1;
    this.stopFrame = -1;
    this.active = false;
    this.buf = new Float32Array(4096);
    this.len = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.cmd === 'start') {
        this.startFrame = m.startFrame;
        this.stopFrame = -1;
        this.active = true;
        this.len = 0;
      } else if (m.cmd === 'stop') {
        this.stopFrame = m.stopFrame ?? currentFrame;
      }
    };
  }
  flush() {
    if (this.len > 0) {
      const out = this.buf.slice(0, this.len);
      this.port.postMessage({ type: 'chunk', data: out }, [out.buffer]);
      this.len = 0;
    }
  }
  push(arr, from, to) {
    for (let i = from; i < to; i++) {
      this.buf[this.len++] = arr[i];
      if (this.len === this.buf.length) this.flush();
    }
  }
  process(inputs, outputs) {
    if (!this.active) return true;
    const input = inputs[0];
    const n = 128;
    const f0 = currentFrame;
    const ch = input && input.length ? input : null;
    // 混成單聲道
    let mono = new Float32Array(n);
    if (ch) {
      for (let c = 0; c < ch.length; c++) {
        const d = ch[c];
        for (let i = 0; i < d.length; i++) mono[i] += d[i] / ch.length;
      }
    }
    let a = Math.max(0, this.startFrame - f0);
    let b = n;
    if (this.stopFrame >= 0) b = Math.min(n, this.stopFrame - f0);
    if (a < b) this.push(mono, a, b);
    if (this.stopFrame >= 0 && f0 + n >= this.stopFrame) {
      this.flush();
      this.active = false;
      this.port.postMessage({ type: 'done' });
    }
    return true;
  }
}
registerProcessor('rec-worklet', RecWorklet);
