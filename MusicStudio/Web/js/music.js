// 樂理工具：和弦、調性、快速配和弦、伴奏產生器
export const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const LETTER = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

// ---------------------------------------------------------------- 和弦
const QUAL = [
  ['maj9', [0, 4, 7, 11, 14]], ['maj7', [0, 4, 7, 11]], ['M7', [0, 4, 7, 11]],
  ['m7b5', [0, 3, 6, 10]], ['mmaj7', [0, 3, 7, 11]], ['m9', [0, 3, 7, 10, 14]], ['m7', [0, 3, 7, 10]], ['m6', [0, 3, 7, 9]],
  ['madd9', [0, 3, 7, 14]], ['dim7', [0, 3, 6, 9]], ['dim', [0, 3, 6]], ['aug', [0, 4, 8]], ['+', [0, 4, 8]],
  ['sus2', [0, 2, 7]], ['sus4', [0, 5, 7]], ['sus', [0, 5, 7]], ['7sus4', [0, 5, 7, 10]],
  ['add9', [0, 4, 7, 14]], ['add2', [0, 2, 4, 7]], ['13', [0, 4, 7, 10, 14, 21]], ['11', [0, 4, 7, 10, 14, 17]], ['9', [0, 4, 7, 10, 14]],
  ['7', [0, 4, 7, 10]], ['6', [0, 4, 7, 9]], ['m', [0, 3, 7]], ['min', [0, 3, 7]], ['', [0, 4, 7]],
];
function parseRoot(s) {
  const m = /^([A-G])(#|b|♯|♭)?/.exec(s);
  if (!m) return null;
  let v = LETTER[m[1]];
  if (m[2] === '#' || m[2] === '♯') v++;
  if (m[2] === 'b' || m[2] === '♭') v--;
  return { pc: (v + 12) % 12, len: m[0].length };
}
export function parseChord(symbol) {
  if (!symbol) return null;
  const s = String(symbol).trim().replace(/\s+/g, '');
  const r = parseRoot(s);
  if (!r) return null;
  let rest = s.slice(r.len);
  let bass = null;
  const slash = rest.lastIndexOf('/');
  if (slash >= 0) {
    const b = parseRoot(rest.slice(slash + 1));
    if (b) bass = b.pc;
    rest = rest.slice(0, slash);
  }
  for (const [q, iv] of QUAL) if (rest === q) return { root: r.pc, intervals: iv, bass: bass ?? r.pc, symbol: s };
  for (const [q, iv] of QUAL) if (q && rest.startsWith(q)) return { root: r.pc, intervals: iv, bass: bass ?? r.pc, symbol: s };
  return { root: r.pc, intervals: [0, 4, 7], bass: bass ?? r.pc, symbol: s };
}
// 把和弦排在指定音域裡（low ~ high）
export function voiceChord(ch, low = 52, high = 76, maxNotes = 4) {
  const pcs = [...new Set(ch.intervals.map(i => (ch.root + i) % 12))].slice(0, maxNotes);
  const out = [];
  let base = low;
  for (const pc of pcs) {
    let p = base + ((pc - base) % 12 + 12) % 12;
    while (out.includes(p)) p += 12;
    if (p > high) p -= 12;
    out.push(p);
  }
  return out.sort((a, b) => a - b);
}
export function bassNote(ch, low = 33, high = 45) {
  let p = low + ((ch.bass - low) % 12 + 12) % 12;
  if (p > high) p -= 12;
  return p;
}

// ---------------------------------------------------------------- 調性
const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
export function detectKey(notes) {
  const h = new Array(12).fill(0);
  for (const n of notes) h[n.pitch % 12] += Math.max(0.1, n.dur);
  // 最後一個音、最低的音通常是主音附近 → 多給一點權重
  if (notes.length) {
    const last = notes.reduce((a, b) => (b.start > a.start ? b : a));
    h[last.pitch % 12] += 2;
  }
  if (!h.some(Boolean)) return { tonic: 0, mode: 'major' };
  let best = null;
  for (let t = 0; t < 12; t++) for (const [mode, prof] of [['major', MAJ], ['minor', MIN]]) {
    let s = 0;
    for (let i = 0; i < 12; i++) s += h[(i + t) % 12] * prof[i];
    if (!best || s > best.s) best = { tonic: t, mode, s };
  }
  return { tonic: best.tonic, mode: best.mode };
}
export const keyName = (k) => `${NOTE_NAMES[k.tonic]} ${k.mode === 'minor' ? '小調' : '大調'}`;
export const keySymbol = (k) => `${NOTE_NAMES[k.tonic]}${k.mode === 'minor' ? 'm' : ''}`;
// 這個調常用的和弦（給手動改和弦時挑）
export function diatonicChords(k) {
  const steps = k.mode === 'minor' ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  const quals = k.mode === 'minor' ? ['m', 'dim', '', 'm', 'm', '', ''] : ['', 'm', 'm', '', '', 'm', 'dim'];
  const sev = k.mode === 'minor' ? ['m7', 'm7b5', 'maj7', 'm7', 'm7', 'maj7', '7'] : ['maj7', 'm7', 'm7', 'maj7', '7', 'm7', 'm7b5'];
  const tri = steps.map((s, i) => NOTE_NAMES[(k.tonic + s) % 12] + quals[i]);
  const sevs = steps.map((s, i) => NOTE_NAMES[(k.tonic + s) % 12] + sev[i]);
  if (k.mode === 'minor') tri.push(NOTE_NAMES[(k.tonic + 7) % 12]); // 和聲小調的 V
  return { triads: tri, sevenths: sevs };
}

// ---------------------------------------------------------------- 快速配和弦（不用 AI）
// 每小節挑一個最符合旋律的調內和弦，偏好常見的進行
export function quickHarmonize(melody, k, bars, beatsPerBar, startBeat = 0) {
  const { triads } = diatonicChords(k);
  const cands = triads.map(parseChord);
  const pref = k.mode === 'minor' ? [1, 0.3, 0.8, 0.9, 0.8, 0.9, 0.8, 0.7] : [1, 0.75, 0.5, 0.95, 0.95, 0.85, 0.2];
  const out = [];
  let prev = -1;
  for (let b = 0; b < bars; b++) {
    const a = startBeat + b * beatsPerBar, e = a + beatsPerBar;
    const w = new Array(12).fill(0);
    for (const n of melody) {
      const ov = Math.min(e, n.start + n.dur) - Math.max(a, n.start);
      if (ov > 0) w[n.pitch % 12] += ov * (n.start >= a && n.start < a + 1 ? 1.5 : 1);
    }
    let best = 0, bs = -1e9;
    cands.forEach((c, i) => {
      const tones = new Set(c.intervals.map(x => (c.root + x) % 12));
      let s = 0;
      for (let pc = 0; pc < 12; pc++) s += tones.has(pc) ? w[pc] : -0.6 * w[pc];
      s += pref[i] * 0.8;
      if (i === prev) s -= 0.4;
      if (b === 0 && i === 0) s += 1;
      if (b === bars - 1 && i === 0) s += 0.8;
      if (s > bs) { bs = s; best = i; }
    });
    prev = best;
    out.push({ start: a, dur: beatsPerBar, symbol: triads[best] });
  }
  return out;
}

// ---------------------------------------------------------------- 伴奏產生器
export const STYLES = {
  ballad: { label: '抒情鋼琴', parts: { keys: 'acoustic_grand_piano', bass: 'acoustic_bass', pad: 'string_ensemble_1' }, defaults: { keys: true, bass: false, drums: false, pad: true } },
  pop: { label: '流行樂團', parts: { keys: 'acoustic_guitar_steel', bass: 'electric_bass_finger', pad: 'synth_strings_1' }, defaults: { keys: true, bass: true, drums: true, pad: true } },
  cinema: { label: '電影弦樂', parts: { keys: 'string_ensemble_1', bass: 'contrabass', pad: 'french_horn' }, defaults: { keys: true, bass: true, drums: true, pad: true } },
  lofi: { label: 'Lo-fi', parts: { keys: 'electric_piano_1', bass: 'electric_bass_finger', pad: 'pad_2_warm' }, defaults: { keys: true, bass: true, drums: true, pad: false } },
  guofeng: { label: '國風', parts: { keys: 'koto', bass: 'acoustic_bass', pad: 'pad_1_new_age' }, defaults: { keys: true, bass: true, drums: false, pad: true } },
  jazz: { label: '輕爵士', parts: { keys: 'acoustic_grand_piano', bass: 'acoustic_bass', pad: 'vibraphone' }, defaults: { keys: true, bass: true, drums: true, pad: false } },
};
export const PART_LABEL = { keys: '鋼琴／吉他', bass: '貝斯', drums: '鼓', pad: '弦樂鋪底' };
const SECTION_LEVEL = { intro: 0.45, verse: 0.65, chorus: 1, bridge: 0.75, outro: 0.45, custom: 0.7 };
const K = 36, SN = 38, HH = 42, OH = 46, CR = 49, RD = 51, TL = 45, TH = 50;

function rng(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

// chords: [{start, dur, symbol}] (拍)；sections: [{start, bars, kind}]；回傳 { keys:[], bass:[], drums:[], pad:[] } 音符
export function arrange({ chords, sections, beatsPerBar, style, parts, drumDensity = 0.5, energy = 0.6, seed = 1 }) {
  const R = rng(seed);
  const bpb = beatsPerBar;
  const out = { keys: [], bass: [], drums: [], pad: [] };
  const levelAt = (beat) => {
    const s = sections.find(x => beat >= x.start && beat < x.start + x.bars * bpb);
    return { lv: Math.min(1.25, (SECTION_LEVEL[s?.kind] ?? 0.7) * (0.55 + energy * 0.9)), sec: s };
  };
  const vel = (base, lv) => Math.max(25, Math.min(127, Math.round(base * (0.55 + 0.45 * lv) + (R() - 0.5) * 8)));
  const add = (arr, pitch, start, dur, v) => arr.push({ pitch, start: +start.toFixed(4), dur: +Math.max(0.05, dur).toFixed(4), vel: v });

  for (const c of chords) {
    const ch = parseChord(c.symbol);
    if (!ch) continue;
    // 一個和弦可能跨好幾小節 → 拆成小節來排
    for (let a = c.start; a < c.start + c.dur - 1e-6; a = Math.min(c.start + c.dur, (Math.floor(a / bpb + 1e-6) + 1) * bpb)) {
      const barEnd = Math.min(c.start + c.dur, (Math.floor(a / bpb + 1e-6) + 1) * bpb);
      const len = barEnd - a;
      const { lv, sec } = levelAt(a);
      const lastBarOfSec = sec && Math.abs(barEnd - (sec.start + sec.bars * bpb)) < 1e-6;
      const firstBarOfSec = sec && Math.abs(a - sec.start) < 1e-6;
      const v = voiceChord(ch, style === 'cinema' ? 55 : 53, style === 'cinema' ? 79 : 74, style === 'jazz' || style === 'lofi' ? 4 : 3);
      const bn = bassNote(ch, style === 'cinema' ? 31 : 33, 45);

      // ---- 鋼琴／吉他
      if (parts.keys) {
        if (style === 'ballad') {
          // 分解和弦：左手根音 + 右手八分音符琶音
          add(out.keys, bn + 12, a, len, vel(70, lv));
          const arp = [v[0], v[1], v[2] ?? v[0] + 12, v[1] + 12];
          for (let t = 0, i = 0; t < len - 1e-6; t += 0.5, i++) add(out.keys, arp[i % arp.length], a + t, 0.5, vel(i % 2 ? 58 : 66, lv));
        } else if (style === 'pop') {
          const hits = lv > 0.8 ? [0, 1, 1.5, 2.5, 3] : [0, 1.5, 2.5];
          for (const h of hits) if (h < len) for (const p of v) add(out.keys, p, a + h, 0.45, vel(72, lv));
        } else if (style === 'cinema') {
          for (const p of v) add(out.keys, p, a, len, vel(62, lv));
        } else if (style === 'lofi') {
          for (const p of v) add(out.keys, p, a, Math.min(1.5, len), vel(60, lv));
          if (len > 2.5) for (const p of v) add(out.keys, p, a + 2.5, len - 2.5, vel(52, lv));
        } else if (style === 'guofeng') {
          const pent = [v[0], v[1], v[2] ?? v[0] + 7, v[0] + 12, v[1] + 12];
          const step = lv > 0.8 ? 0.25 : 0.5;
          for (let t = 0, i = 0; t < len - 1e-6; t += step, i++) {
            const idx = Math.floor(i / 1) % 8;
            const seq = [0, 1, 2, 3, 4, 3, 2, 1];
            add(out.keys, pent[seq[idx]], a + t, step * 1.6, vel(i % 4 ? 55 : 70, lv));
          }
        } else if (style === 'jazz') {
          // Charleston 節奏：1、2 的後半拍
          for (const [h, d] of [[0, 1], [1.5, 0.5]]) if (h < len) for (const p of v) add(out.keys, p, a + h, d, vel(64, lv));
          if (lv > 0.8 && len > 3) for (const p of v) add(out.keys, p, a + 3, 0.5, vel(58, lv));
        }
      }
      // ---- 貝斯
      if (parts.bass) {
        const fifth = bn + 7 > 47 ? bn - 5 : bn + 7;
        if (style === 'jazz') {
          const tones = [bn, bn + ch.intervals[1], fifth, bn + ch.intervals[Math.min(2, ch.intervals.length - 1)]];
          for (let t = 0; t < len - 1e-6; t += 1) add(out.bass, tones[Math.floor(t) % 4], a + t, 0.95, vel(78, lv));
        } else if (style === 'pop') {
          const step = lv > 0.8 ? 0.5 : 1;
          for (let t = 0; t < len - 1e-6; t += step) add(out.bass, (t === 2 && lv > 0.8) ? fifth : bn, a + t, step * 0.9, vel(84, lv));
        } else if (style === 'lofi') {
          add(out.bass, bn, a, Math.min(1.5, len), vel(76, lv));
          if (len > 2.5) add(out.bass, fifth, a + 2.5, len - 2.5, vel(70, lv));
        } else if (style === 'cinema') {
          add(out.bass, bn, a, len, vel(70, lv));
        } else {
          add(out.bass, bn, a, len / (lv > 0.8 ? 2 : 1), vel(70, lv));
          if (lv > 0.8 && len >= 2) add(out.bass, fifth, a + len / 2, len / 2, vel(64, lv));
        }
      }
      // ---- 弦樂鋪底：副歌、間奏或比較熱鬧時才進來
      if (parts.pad && (lv >= 0.7 || style === 'cinema' || style === 'guofeng')) {
        const pv = voiceChord(ch, 60, 84, 3);
        for (const p of pv) add(out.pad, p, a, len, vel(style === 'cinema' ? 70 : 54, lv));
      }
      // ---- 鼓
      if (parts.drums && lv >= 0.5) {
        const d = drumDensity;
        if (firstBarOfSec && lv >= 0.8) add(out.drums, CR, a, 1, vel(96, lv));
        if (style === 'jazz') {
          for (let t = 0; t < len - 1e-6; t += 1) {
            add(out.drums, RD, a + t, 0.3, vel(68, lv));
            if (d > 0.3) add(out.drums, RD, a + t + 0.67, 0.2, vel(52, lv));
          }
          if (len >= 4) { add(out.drums, HH, a + 1, 0.2, vel(60, lv)); add(out.drums, HH, a + 3, 0.2, vel(60, lv)); }
          if (d > 0.6) add(out.drums, K, a, 0.3, vel(50, lv));
        } else if (style === 'cinema') {
          add(out.drums, TL, a, 0.5, vel(90, lv));
          if (lv > 0.8) { add(out.drums, TL, a + 2, 0.5, vel(80, lv)); if (d > 0.5) add(out.drums, TH, a + 3.5, 0.3, vel(70, lv)); }
          if (d > 0.7) add(out.drums, K, a, 0.5, vel(80, lv));
        } else {
          const hatStep = style === 'lofi' ? 0.5 : (d > 0.7 && lv > 0.8 ? 0.25 : 0.5);
          for (let t = 0; t < len - 1e-6; t += hatStep) {
            const sw = style === 'lofi' && (t % 1) > 0.25 ? 0.08 : 0;
            add(out.drums, lv > 0.95 && style === 'pop' && d > 0.5 && t % 1 === 0 && false ? OH : HH, a + t + sw, 0.1, vel(t % 1 === 0 ? 62 : 48, lv));
          }
          add(out.drums, K, a, 0.3, vel(100, lv));
          if (len > 2) add(out.drums, K, a + 2, 0.3, vel(92, lv));
          if (d > 0.5 && len > 2.5) add(out.drums, K, a + 2.5, 0.3, vel(80, lv));
          if (d > 0.75 && len > 1.5) add(out.drums, K, a + 1.5, 0.3, vel(70, lv));
          for (const sb of [1, 3]) if (sb < len) add(out.drums, SN, a + sb + (style === 'lofi' ? 0.03 : 0), 0.3, vel(style === 'lofi' ? 80 : 96, lv));
        }
        // 段落最後一小節：過門
        if (lastBarOfSec && d > 0.35 && style !== 'jazz' && len >= 4) {
          for (let t = 3; t < 4; t += d > 0.7 ? 0.25 : 0.5) add(out.drums, t < 3.5 ? SN : (style === 'cinema' ? TL : TH), a + t, 0.2, vel(70 + (t - 3) * 40, lv));
        }
      }
    }
  }
  return out;
}
