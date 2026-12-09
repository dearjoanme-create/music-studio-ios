// 混音：每一軌的「聲音」效果、整首歌的最後修飾、淡入淡出、自動變化、琶音
// 所有參數都用白話的 0～1（或 -1～1）表示，介面上不出現專業術語

export const FX_DEFAULT = { preset: 'none', tone: 0, smooth: 0, space: 0, echo: 0, pan: 0 };

// 一鍵風格：選一個就好，想要再微調下面的拉桿
export const TRACK_PRESETS = {
  none:          { label: '不加效果',           group: '通用', fx: { tone: 0, smooth: 0, space: 0, echo: 0 } },
  violin_hall:   { label: '溫暖音樂廳',         group: '小提琴', fx: { tone: -0.15, smooth: 0.35, space: 0.6, echo: 0 } },
  violin_close:  { label: '貼近清楚',           group: '小提琴', fx: { tone: 0.2, smooth: 0.3, space: 0.22, echo: 0 } },
  violin_dream:  { label: '夢幻空靈',           group: '小提琴', fx: { tone: 0.05, smooth: 0.4, space: 0.85, echo: 0.3 } },
  voice_pop:     { label: '清楚流行',           group: '人聲', fx: { tone: 0.3, smooth: 0.6, space: 0.28, echo: 0.12 } },
  voice_ballad:  { label: '抒情有空間',         group: '人聲', fx: { tone: 0.12, smooth: 0.5, space: 0.55, echo: 0.25 } },
  voice_radio:   { label: '說話旁白',           group: '人聲', fx: { tone: 0.15, smooth: 0.7, space: 0.05, echo: 0 } },
  hum_soft:      { label: '柔和溫暖',           group: '哼唱', fx: { tone: -0.25, smooth: 0.45, space: 0.45, echo: 0.1 } },
  piano_bright:  { label: '明亮',               group: '鋼琴', fx: { tone: 0.25, smooth: 0.2, space: 0.35, echo: 0 } },
  piano_warm:    { label: '溫暖',               group: '鋼琴', fx: { tone: -0.2, smooth: 0.2, space: 0.42, echo: 0 } },
  drums_punch:   { label: '有力集中',           group: '鼓', fx: { tone: 0.1, smooth: 0.55, space: 0.12, echo: 0 } },
  drums_room:    { label: '房間感',             group: '鼓', fx: { tone: 0, smooth: 0.35, space: 0.35, echo: 0 } },
  bass_tight:    { label: '穩穩的低音',         group: '貝斯', fx: { tone: -0.2, smooth: 0.6, space: 0.03, echo: 0 } },
  pad_wide:      { label: '寬廣鋪底',           group: '弦樂／鋪底', fx: { tone: -0.05, smooth: 0.2, space: 0.75, echo: 0.15 } },
};

// 依照音軌種類，建議用哪一個
export function suggestPreset(t) {
  if (t.type === 'audio') return ({ violin: 'violin_hall', voice: 'voice_pop', hum: 'hum_soft', piano: 'piano_bright' })[t.kind] || 'none';
  if (String(t.instrument || '').startsWith('drums')) return 'drums_punch';
  if (/bass/.test(t.instrument || '')) return 'bass_tight';
  if (/piano|epiano|keys/.test(t.instrument || '')) return 'piano_warm';
  if (/string|pad|choir/.test(t.instrument || '')) return 'pad_wide';
  if (/violin|cello|viola/.test(t.instrument || '')) return 'violin_hall';
  return 'none';
}

export const MASTER_MODES = {
  off:     { label: '不修飾',             desc: '保持原本的聲音' },
  natural: { label: '自然',               desc: '輕輕整理，聲音更整齊，不會改變感覺' },
  youtube: { label: '適合 YouTube',        desc: '音量和其他影片差不多，不會比別人小聲' },
  warm:    { label: '溫暖飽滿',           desc: '低音厚一點、高音柔一點，適合抒情、鋼琴、弦樂' },
};

// ---------- 殘響（大廳空間）：用程式產生的空間聲音
const irCache = new WeakMap();
function reverbIR(ctx) {
  if (irCache.has(ctx)) return irCache.get(ctx);
  const sr = ctx.sampleRate, len = Math.floor(sr * 2.8), pre = Math.floor(sr * 0.018);
  const b = ctx.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    let lp = 0;
    for (let i = pre; i < len; i++) {
      const t = (i - pre) / sr;
      const decay = Math.exp(-t * 2.6);
      const damp = 0.25 + 0.7 * Math.exp(-t * 3.5);      // 越後面越悶
      lp += damp * ((Math.random() * 2 - 1) - lp);
      d[i] = lp * decay * (i - pre < sr * 0.004 ? (i - pre) / (sr * 0.004) : 1);
    }
  }
  irCache.set(ctx, b);
  return b;
}
export function createReverb(ctx, out) {
  const input = ctx.createGain();
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 220;
  const conv = ctx.createConvolver(); conv.buffer = reverbIR(ctx);
  const ret = ctx.createGain(); ret.gain.value = 0.8;
  input.connect(hp); hp.connect(conv); conv.connect(ret); ret.connect(out);
  return { input, nodes: [input, hp, conv, ret] };
}

// ---------- 每一軌的效果鏈
// input →（原音 / 加效果）→ 音量 → 自動變化 → 左右 → out，另外送一份到殘響、回音
export function buildTrackChain(ctx, fxIn, out, reverbIn, beatSec = 0.5) {
  const fx = { ...FX_DEFAULT, ...(fxIn || {}) };
  const input = ctx.createGain();
  const dryG = ctx.createGain();
  const low = ctx.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 220;
  const high = ctx.createBiquadFilter(); high.type = 'highshelf'; high.frequency.value = 3800;
  const pres = ctx.createBiquadFilter(); pres.type = 'peaking'; pres.frequency.value = 2600; pres.Q.value = 0.8;
  const comp = ctx.createDynamicsCompressor();
  comp.attack.value = 0.006; comp.release.value = 0.18; comp.knee.value = 10;
  const makeup = ctx.createGain();
  const wetG = ctx.createGain();
  const post = ctx.createGain();
  const volG = ctx.createGain();
  const autoG = ctx.createGain();
  const pan = ctx.createStereoPanner();
  const revSend = ctx.createGain();
  const dlySend = ctx.createGain();
  const dly = ctx.createDelay(2);
  const dlyFb = ctx.createGain();
  const dlyLp = ctx.createBiquadFilter(); dlyLp.type = 'lowpass'; dlyLp.frequency.value = 3200;
  const dlyOut = ctx.createGain(); dlyOut.gain.value = 0.7;
  input.connect(dryG); dryG.connect(post);
  input.connect(low); low.connect(high); high.connect(pres); pres.connect(comp); comp.connect(makeup); makeup.connect(wetG); wetG.connect(post);
  post.connect(volG); volG.connect(autoG); autoG.connect(pan); pan.connect(out);
  autoG.connect(revSend); revSend.connect(reverbIn);
  autoG.connect(dlySend); dlySend.connect(dly); dly.connect(dlyLp); dlyLp.connect(dlyFb); dlyFb.connect(dly); dlyLp.connect(dlyOut); dlyOut.connect(out);
  const nodes = [input, dryG, low, high, pres, comp, makeup, wetG, post, volG, autoG, pan, revSend, dlySend, dly, dlyFb, dlyLp, dlyOut];
  let comparing = false;
  const set = (param, v, now) => { if (now == null) param.value = v; else param.setTargetAtTime(v, now, 0.03); };
  const apply = (f, now) => {
    const flat = !comparing && (f.tone || f.smooth || f.space || f.echo);
    set(low.gain, -f.tone * 6, now);
    set(high.gain, f.tone * 7, now);
    set(pres.gain, Math.max(0, f.tone) * 2.5, now);
    comp.threshold.value = -6 - f.smooth * 28;
    comp.ratio.value = 1 + f.smooth * 5;
    set(makeup.gain, Math.pow(10, (f.smooth * 9) / 20), now);
    set(dryG.gain, flat ? 0 : 1, now);
    set(wetG.gain, flat ? 1 : 0, now);
    set(revSend.gain, comparing ? 0 : Math.pow(f.space, 1.3) * 0.95, now);
    set(dlySend.gain, comparing ? 0 : f.echo * 0.55, now);
    set(dlyFb.gain, 0.22 + f.echo * 0.33, now);
    dly.delayTime.value = Math.min(1.9, beatSec * 0.75);      // 附點八分音符的回音，跟著速度
  };
  apply(fx);
  return {
    input, volG, autoG, pan, nodes,
    update(f, now) { Object.assign(fx, f); apply(fx, now); },
    setPan(v, now) { set(pan.pan, Math.max(-1, Math.min(1, v)), now); },
    compare(on, now) { comparing = on; apply(fx, now); },
    disconnect() { for (const n of nodes) { try { n.disconnect(); } catch {} } },
  };
}

// ---------- 整首歌的最後修飾
export function buildMaster(ctx, mode, out) {
  const input = ctx.createGain();
  const fade = ctx.createGain();
  const nodes = [input, fade];
  let last = input;
  const chain = (n) => { last.connect(n); last = n; nodes.push(n); return n; };
  const shelf = (type, f, g) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.gain.value = g; return chain(b); };
  const compr = (th, ratio, att = 0.01, rel = 0.25, knee = 8) => { const c = ctx.createDynamicsCompressor(); c.threshold.value = th; c.ratio.value = ratio; c.attack.value = att; c.release.value = rel; c.knee.value = knee; return chain(c); };
  const gain = (v) => { const g = ctx.createGain(); g.gain.value = v; return chain(g); };
  if (mode === 'natural') { compr(-16, 1.8); gain(1.15); compr(-1.5, 20, 0.002, 0.1, 0); }
  else if (mode === 'youtube') { shelf('lowshelf', 110, 1.5); shelf('highshelf', 9000, 2); compr(-24, 3, 0.008, 0.2); gain(2.1); compr(-1, 20, 0.001, 0.08, 0); }
  else if (mode === 'warm') { shelf('lowshelf', 180, 3); shelf('highshelf', 7000, -1.5); compr(-20, 2.2); gain(1.45); compr(-1.5, 20, 0.002, 0.1, 0); }
  last.connect(fade); fade.connect(out);
  return { input, fade, nodes, disconnect() { for (const n of nodes) { try { n.disconnect(); } catch {} } } };
}

// ---------- 淡入淡出：每一段錄音前面加一個音量控制
// c.fadeIn / c.fadeOut：秒。from：從時間軸哪裡開始播；at(tl)：時間軸 → 播放時間；startNow：from 那一刻的播放時間
export function clipFadeNode(ctx, c, dest, from, at, startNow) {
  const fi = Math.min(c.fadeIn || 0, c.length), fo = Math.min(c.fadeOut || 0, c.length - fi);
  if (!fi && !fo) return dest;
  const g = ctx.createGain();
  g.connect(dest);
  const s = c.start, e = c.start + c.length;
  const valAt = (tl) => {
    let v = 1;
    if (fi && tl < s + fi) v = Math.max(0, (tl - s) / fi);
    if (fo && tl > e - fo) v = Math.min(v, Math.max(0, (e - tl) / fo));
    return v;
  };
  const t0 = Math.max(from, s);
  const when0 = s >= from ? at(s) : startNow;
  g.gain.setValueAtTime(valAt(t0), when0);
  if (fi && s + fi > t0) g.gain.linearRampToValueAtTime(1, at(s + fi));
  if (fo) {
    if (e - fo > t0) g.gain.setValueAtTime(1, at(e - fo));
    g.gain.linearRampToValueAtTime(0, at(e));
  }
  return g;
}

// ---------- 自動變化（音量、左右）：點 [{ b: 拍, v }]，點和點之間是直線
export function autoValueAt(points, b, def) {
  if (!points?.length) return def;
  if (b <= points[0].b) return points[0].v;
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1], q = points[i];
    if (b <= q.b) return p.v + (q.v - p.v) * (b - p.b) / Math.max(1e-9, q.b - p.b);
  }
  return points[points.length - 1].v;
}
export function scheduleAuto(param, points, def, fromBeat, beatToCtx, startNow) {
  if (!points?.length) { param.setValueAtTime(def, startNow); return; }
  param.setValueAtTime(autoValueAt(points, fromBeat, def), startNow);
  for (const p of points) if (p.b > fromBeat) param.linearRampToValueAtTime(p.v, beatToCtx(p.b));
}

// ---------- 琶音：同時按著的音，自動一個一個輪流彈
export const ARP_MODES = { up: '由低到高', down: '由高到低', updown: '上去再下來', random: '隨機' };
export const ARP_RATES = { 0.5: '八分音符（慢）', 0.333333: '三連音', 0.25: '十六分音符（快）' };
export function arpeggiate(notes, arp) {
  if (!arp?.on || !notes?.length) return notes;
  const rate = +arp.rate || 0.25, oct = Math.max(1, Math.min(3, arp.octaves || 1)), gate = arp.gate ?? 0.85;
  const mode = arp.mode || 'up';
  const sorted = [...notes].sort((a, b) => a.start - b.start);
  const t0 = Math.floor(sorted[0].start / rate + 1e-6) * rate;
  const tEnd = Math.max(...notes.map(n => n.start + n.dur));
  const out = [];
  let lastKey = '', idx = 0, seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  for (let t = t0; t < tEnd - 1e-6; t += rate) {
    const held = notes.filter(n => n.start <= t + 1e-6 && n.start + n.dur > t + 1e-6);
    if (!held.length) { lastKey = ''; continue; }
    const base = [...new Set(held.map(n => n.pitch))].sort((a, b) => a - b);
    const key = base.join(',');
    if (key !== lastKey) { idx = 0; lastKey = key; }
    let seq = [];
    for (let o = 0; o < oct; o++) for (const p of base) seq.push(p + 12 * o);
    seq = seq.filter(p => p <= 127);
    if (mode === 'down') seq.reverse();
    else if (mode === 'updown' && seq.length > 2) seq = seq.concat(seq.slice(1, -1).reverse());
    const p = mode === 'random' ? seq[Math.floor(rnd() * seq.length)] : seq[idx % seq.length];
    idx++;
    const src = held.find(n => n.pitch === p - 12 * Math.floor((p - base[0]) / 12)) || held[0];
    out.push({ pitch: p, start: +t.toFixed(5), dur: +(rate * gate).toFixed(5), vel: Math.round((src.vel || 90) * (idx % 4 === 1 ? 1 : 0.86)) });
  }
  return out;
}
