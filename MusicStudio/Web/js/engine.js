// 音訊引擎：音色、播放、節拍器、錄音
export const INSTRUMENTS = [
  ['acoustic_grand_piano', 0, '平台鋼琴'],
  ['bright_acoustic_piano', 1, '明亮鋼琴'],
  ['electric_piano_1', 4, '電鋼琴'],
  ['harpsichord', 6, '大鍵琴'],
  ['celesta', 8, '鋼片琴'],
  ['music_box', 10, '音樂盒'],
  ['vibraphone', 11, '顫音琴'],
  ['church_organ', 19, '管風琴'],
  ['accordion', 21, '手風琴'],
  ['acoustic_guitar_nylon', 24, '古典吉他'],
  ['acoustic_guitar_steel', 25, '民謠吉他'],
  ['electric_guitar_clean', 27, '電吉他（乾淨）'],
  ['acoustic_bass', 32, '低音提琴（撥奏）'],
  ['electric_bass_finger', 33, '電貝斯'],
  ['violin', 40, '小提琴'],
  ['viola', 41, '中提琴'],
  ['cello', 42, '大提琴'],
  ['contrabass', 43, '低音大提琴'],
  ['pizzicato_strings', 45, '弦樂撥奏'],
  ['orchestral_harp', 46, '豎琴'],
  ['string_ensemble_1', 48, '弦樂團'],
  ['synth_strings_1', 50, '合成弦樂'],
  ['choir_aahs', 52, '合唱'],
  ['trumpet', 56, '小號'],
  ['trombone', 57, '長號'],
  ['french_horn', 60, '法國號'],
  ['alto_sax', 65, '中音薩克斯風'],
  ['oboe', 68, '雙簧管'],
  ['clarinet', 71, '單簧管'],
  ['flute', 73, '長笛'],
  ['pan_flute', 75, '排笛'],
  ['shakuhachi', 77, '尺八（簫近似）'],
  ['koto', 107, '箏（古箏近似）'],
  ['pad_1_new_age', 88, '新世紀鋪底'],
  ['pad_2_warm', 89, '溫暖鋪底'],
  ['drums', -1, '鼓組（錄音室）'],
  ['drums_brush', -1, '鼓組（刷子）'],
  ['drums_808', -1, '鼓組（電子 808）'],
];
export const isDrumKit = (name) => typeof name === 'string' && name.startsWith('drums');
export const INST_BY_NAME = Object.fromEntries(INSTRUMENTS.map(([n, p, l]) => [n, { program: p, label: l }]));

const NOTE_IDX = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function nameToMidi(k) {
  const m = /^([A-G])(b|#)?(-?\d)$/.exec(k);
  if (!m) return null;
  let v = NOTE_IDX[m[1]] + (m[2] === 'b' ? -1 : m[2] === '#' ? 1 : 0);
  return (parseInt(m[3]) + 1) * 12 + v;
}

class Sampler {
  constructor(engine, name) {
    this.engine = engine;
    this.name = name;
    this.buffers = new Map();
    this.fallback = false;
    // 最多等 30 秒：網路卡住時不要讓播放、錄音一直等下去（用已經下載好的部分，或先用合成音）
    this.ready = Promise.race([this.load(), new Promise(r => setTimeout(r, 30000))]).then(() => {
      if (!this.done && !this.buffers.size && !this.fallback) {
        this.fallback = true;
        this.engine.onWarn?.(`「${INST_BY_NAME[this.name]?.label || this.name}」音色下載太久，暫時用合成音代替`);
      }
    });
  }
  async load() {
    const ctx = this.engine.ctx;
    // iOS 的 decodeAudioData 有時候不回應：用舊的回呼寫法，再加上逾時
    const decode = (buf) => new Promise((res, rej) => {
      const to = setTimeout(() => rej(new Error('decode timeout')), 8000);
      try {
        const p = ctx.decodeAudioData(buf, (b) => { clearTimeout(to); res(b); }, (e) => { clearTimeout(to); rej(e || new Error('decode')); });
        p?.catch?.(() => {});
      } catch (e) { clearTimeout(to); rej(e); }
    });
    try {
      const r = await fetch(`/api/samples/${this.name}`);
      if (!r.ok) throw new Error('download');
      const txt = await r.text();
      const at = txt.indexOf('{', txt.indexOf(`MIDI.Soundfont.${this.name}`));
      const body = txt.slice(at, txt.lastIndexOf('}') + 1).replace(/,\s*}$/, '}');
      const obj = JSON.parse(body);
      await Promise.all(Object.entries(obj).map(async ([k, uri]) => {
        const midi = nameToMidi(k);
        if (midi == null) return;
        const b64 = uri.slice(uri.indexOf(',') + 1);
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        try {
          this.buffers.set(midi, await decode(bytes.buffer));
        } catch { /* 單一音壞掉就略過 */ }
      }));
      if (!this.buffers.size) throw new Error('empty');
      this.done = true;
    } catch (e) {
      this.fallback = true;
      this.engine.onWarn?.(`「${INST_BY_NAME[this.name]?.label || this.name}」音色下載失敗，暫時用合成音代替（連上網路後重開即可）`);
    }
  }
  nearest(p) {
    if (this.buffers.has(p)) return [this.buffers.get(p), 1];
    let best = null, bd = 1e9;
    for (const k of this.buffers.keys()) { const d = Math.abs(k - p); if (d < bd) { bd = d; best = k; } }
    return best == null ? [null, 1] : [this.buffers.get(best), Math.pow(2, (p - best) / 12)];
  }
  play(pitch, when, dur, vel, dest, ctx = this.engine.ctx) {
    const g = ctx.createGain();
    const amp = Math.pow(Math.max(1, vel) / 127, 1.6) * 0.9;
    const rel = 0.25;
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(amp, when + 0.005);
    g.gain.setValueAtTime(amp, when + Math.max(0.01, dur));
    g.gain.linearRampToValueAtTime(0, when + Math.max(0.01, dur) + rel);
    g.connect(dest);
    let src;
    if (this.fallback || !this.buffers.size) {
      src = ctx.createOscillator();
      src.type = 'triangle';
      src.frequency.value = 440 * (this.engine.tune || 1) * Math.pow(2, (pitch - 69) / 12);
    } else {
      const [buf, rate] = this.nearest(pitch);
      src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = rate * (this.engine.tune || 1);
    }
    src.connect(g);
    src.start(when);
    src.stop(when + dur + rel + 0.05);
    return src;
  }
}

// 鼓組：用合成的方式做（不用下載音色），大鼓 36、小鼓 38、腳踏鈸 42/46、銅鈸 49、疊音鈸 51、中鼓 45/50
const noiseCache = new WeakMap();
function noiseBuf(ctx) {
  if (!noiseCache.has(ctx)) {
    const b = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    noiseCache.set(ctx, b);
  }
  return noiseCache.get(ctx);
}
class DrumKit {
  // kind: 'drums' 錄音室、'drums_brush' 刷子、'drums_808' 電子
  constructor(engine, kind = 'drums') { this.engine = engine; this.kind = kind; this.fallback = false; this.ready = Promise.resolve(); this.name = kind; }
  play(pitch, when, dur, vel, dest, ctx = this.engine.ctx) {
    const kind = this.kind;
    const T = this.engine.tune || 1;   // 432Hz 時整組鼓一起調低
    const amp = Math.pow(Math.max(1, vel) / 127, 1.5);
    const out = ctx.createGain();
    out.connect(dest);
    const nodes = [];
    const env = (g, peak, decay, attack = 0.001) => {
      g.gain.setValueAtTime(0.0001, when);
      g.gain.linearRampToValueAtTime(Math.max(0.0002, peak), when + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, when + attack + decay);
    };
    const noise = (filterType, freq, peak, decay, q = 0.7, attack = 0.001, to = out) => {
      const n = ctx.createBufferSource(); n.buffer = noiseBuf(ctx);
      const f = ctx.createBiquadFilter(); f.type = filterType; f.frequency.value = freq * T; f.Q.value = q;
      const g = ctx.createGain(); env(g, peak, decay, attack);
      n.connect(f); f.connect(g); g.connect(to);
      n.start(when, Math.random() * 0.5); n.stop(when + attack + decay + 0.05);
      nodes.push(n); return n;
    };
    const tone = (f0, f1, peak, decay, type = 'sine', sweep = 0.6) => {
      const o = ctx.createOscillator(); o.type = type;
      o.frequency.setValueAtTime(f0 * T, when); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1 * T), when + decay * sweep);
      const g = ctx.createGain(); env(g, peak, decay);
      o.connect(g); g.connect(out); o.start(when); o.stop(when + decay + 0.05);
      nodes.push(o); return o;
    };
    // 金屬聲（鈸、腳踏鈸）：六個方波疊在一起再濾波，類似經典鼓機的做法
    const metal = (peak, decay, hp = 7000, attack = 0.001) => {
      const bus = ctx.createGain(); env(bus, peak, decay, attack);
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 10000 * T; bp.Q.value = 0.6;
      const h = ctx.createBiquadFilter(); h.type = 'highpass'; h.frequency.value = hp * T;
      for (const r of [2, 3, 4.16, 5.43, 6.79, 8.21]) {
        const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = 40 * r * 1.3 * T;
        const og = ctx.createGain(); og.gain.value = 0.16;
        o.connect(og); og.connect(bp); o.start(when); o.stop(when + attack + decay + 0.05); nodes.push(o);
      }
      bp.connect(h); h.connect(bus); bus.connect(out);
      noise('highpass', hp + 1000, peak * 0.5, decay * 0.7, 0.7, attack);
    };
    const p = pitch;
    if (p === 35 || p === 36) {                                   // 大鼓
      if (kind === 'drums_808') { tone(120, 42, 1.1 * amp, 0.9, 'sine', 0.25); noise('lowpass', 3000, 0.12 * amp, 0.012); }
      else { tone(kind === 'drums_brush' ? 110 : 150, 48, (kind === 'drums_brush' ? 0.8 : 1.05) * amp, 0.38, 'sine', 0.35); tone(320, 120, 0.25 * amp, 0.03, 'triangle'); noise('bandpass', 2500, 0.18 * amp, 0.015, 1.2); }
    } else if (p === 38 || p === 40) {                            // 小鼓
      if (kind === 'drums_brush') { noise('bandpass', 3200, 0.35 * amp, 0.22, 0.5, 0.012); tone(200, 170, 0.12 * amp, 0.08, 'triangle'); }
      else if (kind === 'drums_808') { tone(240, 180, 0.35 * amp, 0.11, 'triangle'); noise('highpass', 1800, 0.5 * amp, 0.16, 0.5); }
      else { tone(190, 160, 0.42 * amp, 0.09, 'triangle'); tone(330, 280, 0.18 * amp, 0.06, 'triangle'); noise('bandpass', 4200, 0.55 * amp, 0.2, 0.6); noise('highpass', 7000, 0.2 * amp, 0.12); }
    } else if (p === 37) {                                        // 邊擊
      tone(1750, 1600, 0.35 * amp, 0.035, 'triangle'); tone(520, 480, 0.25 * amp, 0.05, 'square'); noise('bandpass', 3500, 0.2 * amp, 0.03, 2);
    } else if (p === 39) {                                        // 拍手
      for (const d of [0, 0.011, 0.022]) { const n = ctx.createBufferSource(); n.buffer = noiseBuf(ctx); const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1300 * T; f.Q.value = 1.2; const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, when + d); g.gain.linearRampToValueAtTime(0.5 * amp, when + d + 0.001); g.gain.exponentialRampToValueAtTime(0.0001, when + d + (d === 0.022 ? 0.18 : 0.01)); n.connect(f); f.connect(g); g.connect(out); n.start(when + d); n.stop(when + d + 0.25); nodes.push(n); }
    } else if (p === 42 || p === 44) {                            // 腳踏鈸（閉）
      if (kind === 'drums_brush') noise('highpass', 6000, 0.14 * amp, 0.05, 0.6, 0.004);
      else metal((kind === 'drums_808' ? 0.32 : 0.26) * amp, p === 44 ? 0.04 : 0.055);
    } else if (p === 46) {                                        // 腳踏鈸（開）
      metal(0.24 * amp, kind === 'drums_808' ? 0.3 : 0.42);
    } else if (p === 49 || p === 57 || p === 55) {                // 碎音鈸
      metal(0.3 * amp, kind === 'drums_brush' ? 1.6 : 1.9, 4500, 0.003); noise('highpass', 3500, 0.2 * amp, 1.6, 0.5, 0.003);
    } else if (p === 51 || p === 59 || p === 53) {                // 叮叮鈸
      if (kind === 'drums_brush') { metal(0.12 * amp, 0.7, 5000); }
      else { metal(0.13 * amp, 0.8, 5500); tone(4800, 4700, 0.035 * amp, 0.6, 'sine'); tone(3150, 3100, 0.025 * amp, 0.5, 'sine'); }
    } else if (p >= 41 && p <= 50) {                              // 筒鼓
      const f = 72 + (p - 41) * 17;
      tone(f * 1.9, f, 0.85 * amp, kind === 'drums_808' ? 0.55 : 0.4, 'sine', 0.4); noise('lowpass', 1800, 0.12 * amp, 0.05);
    } else if (p === 69 || p === 70 || p === 82) {                // 沙鈴
      noise('highpass', 6500, 0.22 * amp, 0.05, 0.8, 0.012);
    } else if (p === 60 || p === 61 || p === 62 || p === 63 || p === 64) { // 康加、邦哥
      const f = { 60: 420, 61: 330, 62: 360, 63: 300, 64: 210 }[p];
      tone(f * 1.15, f, 0.6 * amp, p === 62 ? 0.06 : 0.22, 'sine', 0.2); noise('bandpass', 2200, 0.08 * amp, 0.02, 2);
    } else if (p === 56) {                                        // 牛鈴
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900 * T; bp.Q.value = 2;
      const g = ctx.createGain(); env(g, 0.3 * amp, 0.25); bp.connect(g); g.connect(out);
      for (const f of [540, 800]) { const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = f * T; o.connect(bp); o.start(when); o.stop(when + 0.32); nodes.push(o); }
    } else if (p === 75 || p === 76 || p === 77) {                // 木魚、梆子
      tone(p === 75 ? 2500 : p === 76 ? 1300 : 900, 800, 0.4 * amp, 0.05, 'sine', 0.3);
    } else noise('bandpass', 3000, 0.3 * amp, 0.1);
    // 回傳一個可以 stop() 的物件（停止時全部一起停）
    return { stop: (t) => { for (const n of nodes) { try { n.stop(t); } catch {} } } };
  }
}

export class Engine {
  constructor() {
    this.ctx = null;
    this.samplers = new Map();
    this.onWarn = null;
    this.tune = 1;                       // 1 = A440；432/440 = A432
  }
  async init() {
    if (this.ctx) return;
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.master = this.ctx.createGain();
    this.master.connect(this.ctx.destination);
    this.metroGain = this.ctx.createGain();
    this.metroGain.gain.value = 0.6;
    this.metroGain.connect(this.ctx.destination);
    // 錄音用的音訊模組：只有「麥克風錄音」需要。iPad／iPhone App 裡的網頁不算「安全網頁」，
    // 系統不提供這個模組；載入失敗也不能影響聲音和音符錄音，所以失敗就跳過。
    this.workletOk = false;
    try {
      if (this.ctx.audioWorklet) {
        await Promise.race([
          this.ctx.audioWorklet.addModule('/static/js/recorder-worklet.js?v=2.6.1'),
          new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000)),
        ]);
        this.workletOk = true;
      }
    } catch (e) { console.warn('recorder worklet unavailable', e); }
  }
  // 確保聲音在跑：iOS 會把聲音暫停（suspended／interrupted），resume() 有時候永遠不回應，
  // 所以最多等一下就繼續，不要讓播放、錄音卡住。
  async ensureRunning(ms = 800) {
    if (!this.ctx) await this.init();
    if (this.ctx.state === 'running') return true;
    try { await Promise.race([this.ctx.resume(), new Promise(r => setTimeout(r, ms))]); } catch {}
    return this.ctx.state === 'running';
  }
  // 在手指碰到畫面的當下（使用者手勢）叫醒聲音：iOS 只在這個時候允許開始出聲
  unlock() {
    const ctx = this.ctx;
    if (!ctx || ctx.state === 'running' || ctx.state === 'closed') return;
    try { ctx.resume(); } catch {}
    try { const b = ctx.createBuffer(1, 1, ctx.sampleRate); const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start(0); } catch {}
  }
  // 自我檢查：真的播一個音，量量看有沒有聲音訊號出來（不靠喇叭）
  async selfTest() {
    const ok = await this.ensureRunning(1500);
    const ctx = this.ctx;
    const an = ctx.createAnalyser(); an.fftSize = 2048;
    const mute = ctx.createGain(); mute.gain.value = 0;
    an.connect(mute); mute.connect(ctx.destination);
    const s = this.sampler('acoustic_grand_piano');
    s.play(69, ctx.currentTime + 0.02, 0.6, 110, an);
    await new Promise(r => setTimeout(r, 350));
    const d = new Float32Array(an.fftSize); an.getFloatTimeDomainData(d);
    let m = 0; for (const v of d) m = Math.max(m, Math.abs(v));
    try { an.disconnect(); mute.disconnect(); } catch {}
    return { state: ctx.state, running: ok, level: m, sampleRate: ctx.sampleRate, worklet: this.workletOk };
  }
  sampler(name) {
    if (isDrumKit(name)) { if (!this.samplers.has(name)) this.samplers.set(name, new DrumKit(this, name)); return this.samplers.get(name); }
    if (!this.samplers.has(name)) this.samplers.set(name, new Sampler(this, name));
    return this.samplers.get(name);
  }
  preview(name, pitch, vel = 100) {
    const s = this.sampler(name);
    s.ready.then(() => s.play(pitch, this.ctx.currentTime + 0.01, 0.4, vel, this.master));
  }
  click(when, accent) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = accent ? 1600 : 1050;
    g.gain.setValueAtTime(accent ? 1 : 0.6, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + 0.04);
    o.connect(g); g.connect(this.metroGain);
    o.start(when); o.stop(when + 0.05);
    return o;
  }

  // ---------- 錄音輸入（關掉瀏覽器為視訊通話做的降噪、回音消除、自動音量）
  async openInput(deviceId) {
    if (!this.workletOk || !navigator.mediaDevices?.getUserMedia) throw new Error('這個版本還不能用麥克風錄音（下一版加入）');
    const audio = {
      echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      channelCount: { ideal: 1 },
    };
    if (deviceId) audio.deviceId = { exact: deviceId };
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio });
    } catch (e) {
      if (deviceId) { delete audio.deviceId; stream = await navigator.mediaDevices.getUserMedia({ audio }); }
      else throw e;
    }
    const src = this.ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(this.ctx, 'rec-worklet', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    src.connect(node); node.connect(mute); mute.connect(this.ctx.destination);
    // 輸入音量表
    const an = this.ctx.createAnalyser();
    an.fftSize = 1024;
    src.connect(an);
    return {
      stream, node, analyser: an,
      level() { const d = new Float32Array(an.fftSize); an.getFloatTimeDomainData(d); let m = 0; for (const v of d) m = Math.max(m, Math.abs(v)); return m; },
      close() { try { src.disconnect(); node.disconnect(); mute.disconnect(); } catch {} stream.getTracks().forEach(t => t.stop()); },
    };
  }

  // ---------- 延遲校正：喇叭播放 6 下，麥克風收回來，量出時間差
  async calibrate(deviceId) {
    const input = await this.openInput(deviceId);
    const ctx = this.ctx;
    const sr = ctx.sampleRate;
    const chunks = [];
    const t0 = ctx.currentTime + 0.3;
    const done = new Promise((res) => {
      input.node.port.onmessage = (e) => {
        if (e.data.type === 'chunk') chunks.push(e.data.data);
        else if (e.data.type === 'done') res();
      };
    });
    input.node.port.postMessage({ cmd: 'start', startFrame: Math.round(t0 * sr) });
    const clicks = [];
    for (let k = 0; k < 6; k++) {
      const t = t0 + 0.4 + k * 0.5;
      clicks.push(t - t0);
      const len = Math.round(sr * 0.01);
      const b = ctx.createBuffer(1, len, sr);
      const d = b.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start(t);
    }
    const end = t0 + 0.4 + 6 * 0.5 + 0.3;
    input.node.port.postMessage({ cmd: 'stop', stopFrame: Math.round(end * sr) });
    await done;
    input.close();
    const all = new Float32Array(chunks.reduce((a, c) => a + c.length, 0));
    let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
    let max = 0; for (const v of all) max = Math.max(max, Math.abs(v));
    if (max < 0.01) throw new Error('收不到聲音');
    const th = max * 0.35;
    const offs = [];
    for (const ct of clicks) {
      const a = Math.round(ct * sr), b = Math.min(all.length, a + Math.round(0.45 * sr));
      for (let i = a; i < b; i++) if (Math.abs(all[i]) > th) { offs.push((i - a) / sr); break; }
    }
    if (offs.length < 4) throw new Error('偵測不到足夠的聲音');
    offs.sort((x, y) => x - y);
    return Math.round(offs[Math.floor(offs.length / 2)] * 1000);
  }
}

export function computePeaks(buffer, perSec = 200) {
  const d = buffer.getChannelData(0);
  const step = Math.max(1, Math.floor(buffer.sampleRate / perSec));
  const n = Math.ceil(d.length / step);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let m = 0; const e = Math.min(d.length, (i + 1) * step);
    for (let j = i * step; j < e; j++) { const v = Math.abs(d[j]); if (v > m) m = v; }
    out[i] = m;
  }
  return { data: out, perSec };
}

// 把 AudioBuffer 存成 16-bit WAV
export function encodeWav(buf) {
  const ch = buf.numberOfChannels, sr = buf.sampleRate, n = buf.length;
  const out = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const w = (o, str) => { for (let i = 0; i < str.length; i++) out.setUint8(o + i, str.charCodeAt(i)); };
  w(0, 'RIFF'); out.setUint32(4, 36 + n * ch * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true);
  out.setUint32(24, sr, true); out.setUint32(28, sr * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true);
  w(36, 'data'); out.setUint32(40, n * ch * 2, true);
  const data = []; for (let c = 0; c < ch; c++) data.push(buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) {
    const v = Math.max(-1, Math.min(1, data[c][i]));
    out.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true); o += 2;
  }
  return new Blob([out.buffer], { type: 'audio/wav' });
}
