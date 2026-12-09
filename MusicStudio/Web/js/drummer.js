// 自動鼓手：不需要和弦，依照風格、複雜度、力度、段落產生鼓的音符（單位：拍）
// 音高用 General MIDI 鼓組編號
export const DR = { K: 36, S: 38, R: 37, CL: 39, H: 42, P: 44, O: 46, D: 51, C: 49, T: 45, M: 47, F: 50, SH: 70, CH: 63, CLo: 64, CB: 56 };

export const DRUM_STYLES = {
  pop:    { label: '流行',       hint: '穩定', swing: 0 },
  rock:   { label: '搖滾',       hint: '有力', swing: 0 },
  ballad: { label: '抒情',       hint: '輕柔', swing: 0 },
  lofi:   { label: 'Lo-fi',      hint: '慵懶', swing: 0.35 },
  jazz:   { label: '爵士',       hint: '搖擺', swing: 0.65 },
  latin:  { label: '拉丁',       hint: '熱情', swing: 0 },
  bossa:  { label: 'Bossa Nova', hint: '輕快', swing: 0 },
};
export const DRUM_KITS = [
  ['drums', '錄音室鼓組'],
  ['drums_brush', '刷子鼓組（輕柔、爵士）'],
  ['drums_808', '電子鼓組（808）'],
];

// 16 格 = 一小節 4/4 的 16 分音符。x = 一般、X = 重音、g = 輕（鬼音）
const P44 = {
  pop: [
    { K: 'x.......x.......', S: '....x.......x...', H: 'x.x.x.x.x.x.x.x.' },
    { K: 'x......xx.x.....', S: '....x.......x...', H: 'x.x.x.x.x.x.x.x.' },
    { K: 'x..x...xx.x...x.', S: '....x..g.g..x..g', H: 'xgxgxgxgxgxgxgxg' },
  ],
  rock: [
    { K: 'x.......x.x.....', S: '....X.......X...', H: 'x.x.x.x.x.x.x.x.' },
    { K: 'x.x.....x.x.....', S: '....X.......X...', H: 'x.x.x.x.x.x.x.x.' },
    { K: 'x.x....xx.x..x..', S: '....X.......X.g.', H: 'x.x.x.x.x.x.x.x.' },
  ],
  ballad: [
    { K: 'x...............', S: '........x.......', H: 'x...x...x...x...' },
    { K: 'x......x..x.....', S: '....x.......x...', H: 'x.x.x.x.x.x.x.x.' },
    { K: 'x......x..x...x.', S: '....x.....g.x...', H: 'x.x.x.x.x.x.x.xg' },
  ],
  lofi: [
    { K: 'x.........x.....', S: '....x.......x...', H: 'x.x.x.x.x.x.x.x.' },
    { K: 'x......x..x.....', S: '....x.......x..g', H: 'x.x.x.x.x.x.x.x.' },
    { K: 'x..x...x..x..x..', S: '....x..g....x.g.', H: 'x.xgx.x.x.xgx.x.' },
  ],
  jazz: [
    { D: 'x...x.x.x...x.x.', P: '....x.......x...', K: 'g...g...g...g...' },
    { D: 'x...x.x.x...x.x.', P: '....x.......x...', K: 'g...g...g...g...', S: '..........g.....' },
    { D: 'x...x.x.x...x.x.', P: '....x.......x...', K: 'g...g...g..xg...', S: '......g...g...g.' },
  ],
  latin: [
    { K: 'x..x....x..x....', R: 'x..x..x...x.x...', SH: 'xgxgxgxgxgxgxgxg' },
    { K: 'x..x....x..x....', R: 'x..x..x...x.x...', SH: 'xgxgxgxgxgxgxgxg', CH: '......x.x.....xx', CLo: '..x.........x...' },
    { K: 'x..x....x..x....', R: 'x..x..x...x.x...', SH: 'xgxgxgxgxgxgxgxg', CH: '......x.x.....xx', CLo: '..x.........x...', CB: 'x.x.x.x.x.x.x.x.' },
  ],
  bossa: [
    { K: 'x.......x.......', R: 'x..x..x...x..x..', H: 'g.g.g.g.g.g.g.g.' },
    { K: 'x..xx..xx..xx..x', R: 'x..x..x...x..x..', H: 'g.g.g.g.g.g.g.g.' },
    { K: 'x..xx..xx..xx..x', R: 'x..x..x...x..x..', H: 'g.g.g.g.g.g.g.g.', SH: 'xgxgxgxgxgxgxgxg' },
  ],
};

function rng(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const SECTION_LEVEL = { intro: 0.45, verse: 0.65, chorus: 1, bridge: 0.75, outro: 0.5, custom: 0.7 };

// 其他拍號：用通用的節奏型態
function genericPattern(style, bpb, level) {
  const steps = bpb * 4;
  const grp = bpb % 3 === 0 ? 3 : 2;          // 3/4、6/8 → 三拍一組
  const p = {};
  const set = (k, i, c = 'x') => { p[k] = p[k] || '.'.repeat(steps).split(''); if (i < steps) p[k][i] = c; };
  const back = style === 'ballad' || style === 'bossa' || style === 'latin' ? 'R' : 'S';
  for (let b = 0; b < bpb; b++) {
    const pos = b % grp;
    const i = b * 4;
    if (style === 'jazz') { set('D', i); if (level > 0) set('D', i + 2, 'g'); if (pos !== 0) set('P', i); if (b % grp === 0) set('K', i, 'g'); continue; }
    if (pos === 0) set('K', i); else set(back, i, grp === 3 && bpb !== 3 ? 'g' : 'x');
    set(style === 'latin' || style === 'bossa' ? 'SH' : 'H', i);
    if (level > 0) set(style === 'latin' || style === 'bossa' ? 'SH' : 'H', i + 2, 'g');
    if (level > 1 && pos === grp - 1) set('K', i + 2, 'g');
  }
  if (grp === 3 && bpb >= 6 && style !== 'jazz') { p[back] = p[back] || '.'.repeat(steps).split(''); p[back][3 * 4] = 'x'; }
  for (const k in p) p[k] = p[k].join('');
  return p;
}

export function barPattern(style, bpb, complexity, loudness) {
  const level = complexity < 0.34 ? 0 : complexity < 0.67 ? 1 : 2;
  let p;
  if (bpb === 4 && P44[style]) p = { ...P44[style][level] };
  else if (bpb === 2 && P44[style]) { p = {}; for (const [k, v] of Object.entries(P44[style][level])) p[k] = v.slice(0, 8); }
  else p = genericPattern(style, bpb, level);
  // 力度調整：抒情、輕柔時小鼓改成邊擊；大聲時搖滾改用叮叮鈸、流行加開放鈸
  if (style === 'ballad' && loudness < 0.45 && p.S) { p.R = p.S; delete p.S; }
  if (style === 'rock' && loudness > 0.75 && p.H) { p.D = p.H; delete p.H; }
  if (style === 'pop' && loudness > 0.75 && p.H && p.H.length === 16) { p.O = '..............x.'; p.H = p.H.slice(0, 14) + '..'; }
  return p;
}

// 預覽用：大鼓、小鼓、鈸三排
export function previewLanes(style, bpb, complexity, loudness) {
  const p = barPattern(style, bpb, complexity, loudness);
  const steps = bpb * 4;
  const merge = (...keys) => Array.from({ length: steps }, (_, i) => keys.some(k => p[k] && p[k][i] && p[k][i] !== '.') ? (keys.some(k => p[k]?.[i] === 'g') ? 'g' : 'x') : '.');
  return [
    { name: '鈸', steps: merge('H', 'D', 'O', 'SH', 'CB') },
    { name: '小鼓', steps: merge('S', 'R', 'CH', 'CLo') },
    { name: '大鼓', steps: merge('K') },
  ];
}

// 產生整首的鼓
// sections: [{start(拍), bars, kind}]（可以是空的）；totalBars：沒有段落時要打幾小節
// 分析主旋律：每小節有幾個音、哪些位置有音、哪裡是換句（停頓後重新開始）、哪裡是空檔
export function analyzeMelody(notes, bpb) {
  const ns = (notes || []).filter(n => n.dur > 0.01).slice().sort((a, b) => a.start - b.start);
  if (!ns.length) return null;
  const start = ns[0].start;
  const end = Math.max(...ns.map(n => n.start + n.dur));
  const last = ns.reduce((a, n) => (n.start > a.start ? n : a), ns[0]);
  const onsets = new Map();     // 16 分音符格 → 力度
  for (const n of ns) { const k = Math.round(n.start * 4); onsets.set(k, Math.max(onsets.get(k) || 0, n.vel || 90)); }
  // 每一格是不是有音在響
  const sounding = new Set();
  for (const n of ns) for (let k = Math.round(n.start * 4); k < Math.round((n.start + n.dur) * 4); k++) sounding.add(k);
  // 換句：前面休息至少 1 拍後重新開始
  const phrases = [];
  let prevEnd = -1e9;
  for (const n of ns) { if (n.start - prevEnd >= 0.95) phrases.push(n.start); prevEnd = Math.max(prevEnd, n.start + n.dur); }
  const avgVel = ns.reduce((a, n) => a + (n.vel || 90), 0) / ns.length;
  return { start, end, last, onsets, sounding, phrases, avgVel, bpb };
}
// 主旋律占了哪幾小節（鼓就打這幾小節）
export function melodyBars(notes, bpb) {
  const m = analyzeMelody(notes, bpb);
  if (!m) return null;
  return { startBar: Math.floor(m.start / bpb + 1e-6), endBeat: m.end };
}

export function generateDrums({ style = 'pop', complexity = 0.5, loudness = 0.6, fills = 0.4, swing = null, follow = true,
                                sections = [], bpb = 4, totalBars = 8, seed = 1, melody = null, followMel = true }) {
  const R = rng(seed);
  const out = [];
  const sw = swing ?? DRUM_STYLES[style]?.swing ?? 0;
  const M = melody ? analyzeMelody(melody, bpb) : null;
  // 把整首切成小節，每小節知道自己屬於哪個段落
  let bars = [];
  let stopAt = Infinity, endHit = null;
  if (M) {
    // 跟著主旋律：從旋律開始的那一小節打到旋律結束
    const b0 = Math.floor(M.start / bpb + 1e-6);
    // 收尾鈸：最後一個音是長音就打在它上面，否則打在旋律結束後的下一拍
    endHit = M.last.dur >= 1 ? Math.round(M.last.start * 2) / 2 : Math.ceil(M.end - 1e-6);
    stopAt = endHit;
    const b1 = Math.floor((endHit - 1e-6) / bpb);
    const kindAt = (beat) => sections.find(sc => beat >= sc.start - 1e-6 && beat < sc.start + sc.bars * bpb - 1e-6)?.kind ?? null;
    for (let b = b0; b <= b1; b++) bars.push({ start: b * bpb, kind: kindAt(b * bpb), idx: (b - b0) % 4, n: 4 });
  } else if (sections.length) {
    for (const s of sections) for (let i = 0; i < s.bars; i++) bars.push({ start: s.start + i * bpb, kind: s.kind, idx: i, n: s.bars });
    const last = bars.length ? bars[bars.length - 1].start / bpb + 1 : 0;
    for (let b = last; b < totalBars; b++) bars.push({ start: b * bpb, kind: 'custom', idx: b - last, n: totalBars - last });
  } else {
    for (let b = 0; b < totalBars; b++) bars.push({ start: b * bpb, kind: null, idx: b % 4, n: 4 });
  }
  const add = (pitch, beat, v, dur = 0.25, exact = false) => out.push({
    pitch, start: +Math.max(0, beat + (exact ? 0 : (R() - 0.5) * 0.012)).toFixed(4), dur, vel: Math.max(12, Math.min(127, Math.round(v + (R() - 0.5) * 10))),
  });
  const swingOff = (step) => {
    // 8 分音符的後半拍（第 2、6、10、14 格）往後推；16 分音符的奇數格推少一點
    if (step % 4 === 2) return sw * (1 / 6);
    if (step % 2 === 1) return sw * 0.06;
    return 0;
  };
  const CH_KEYS = ['H', 'D', 'O', 'SH', 'CB'];
  for (let bi = 0; bi < bars.length; bi++) {
    const bar = bars[bi];
    const lv = follow && bar.kind ? (SECTION_LEVEL[bar.kind] ?? 0.7) : 0.7;
    const cx = clamp(complexity + (lv - 0.7) * 0.6);
    const ly = clamp(loudness + (lv - 0.7) * 0.5);
    const velScale = 0.45 + ly * 0.7;
    const isLastBar = bi === bars.length - 1;
    const sectionEnd = bar.idx === bar.n - 1 && !isLastBar;
    const sectionStart = bar.idx === 0 && bi > 0;
    const fillHere = fills > 0.05 && (sectionEnd || (!follow || !bar.kind ? (bar.idx === 3 && fills > 0.3) : false)) && bpb >= 3;
    // 尾奏最後一小節：只打一下收尾
    if (!M && isLastBar && bars.length > 1) {
      add(DR.K, bar.start, 110 * velScale, 1, true);
      add(style === 'jazz' ? DR.D : DR.C, bar.start, 112 * velScale, bpb, true);   // 收尾的鈸響滿一整個小節
      continue;
    }
    const steps = bpb * 4;
    const s0 = Math.round(bar.start * 4);
    let cxB = cx, fillB = fillHere;
    if (M && followMel) {
      // 旋律密的小節打滿一點，稀疏或長音的小節打簡單一點
      let cnt = 0;
      for (let i = 0; i < steps; i++) if (M.onsets.has(s0 + i)) cnt++;
      if (cnt >= steps / 2.5) cxB = clamp(cx + 0.18); else if (cnt <= 2) cxB = clamp(cx - 0.22);
      // 過門放在旋律的空檔：這小節最後一拍旋律沒有在響，而且下一小節開頭附近是新的一句
      const tailFree = (n) => { for (let i = steps - n; i < steps; i++) if (M.sounding.has(s0 + i) || M.onsets.has(s0 + i)) return false; return true; };
      const nextStart = bar.start + bpb;
      const newPhrase = M.phrases.some(p => p >= nextStart - 0.5 && p < nextStart + 1);
      const lastBeforeEnd = nextStart >= stopAt - 1e-6;
      fillB = fills > 0.05 && !lastBeforeEnd && bpb >= 3 && tailFree(4) && (newPhrase || (fills > 0.6 && tailFree(8)));
    }
    const pat = barPattern(style, bpb, cxB, ly);
    const fillFrom = fillB ? (fills > 0.6 && (!M || !followMel || (() => { for (let i = steps - 8; i < steps; i++) if (M.sounding.has(s0 + i)) return false; return true; })()) ? steps - 8 : steps - 4) : steps;
    // 安靜的前奏：只留鈸和輕的大鼓
    const sparse = follow && bar.kind === 'intro' && loudness < 0.7;
    for (const [k, str] of Object.entries(pat)) {
      for (let i = 0; i < Math.min(steps, str.length); i++) {
        const ch = str[i];
        if (ch === '.') continue;
        if (i >= fillFrom && !CH_KEYS.includes(k) && k !== 'K') continue;   // 過門那幾格讓給過門
        if (i >= fillFrom && CH_KEYS.includes(k)) continue;
        if (sparse && (k === 'S' || (k === 'K' && i % 8 !== 0))) continue;
        let v = ch === 'X' ? 118 : ch === 'g' ? 52 : 90;
        if (CH_KEYS.includes(k)) v *= (i % 4 === 0 ? 0.92 : 0.72);
        if (k === 'K' && ch !== 'g') v = ch === 'X' ? 120 : 104;
        // 複雜一點時隨機加鬼音
        add(DR[k], bar.start + i / 4 + swingOff(i), v * velScale, k === 'O' ? 0.4 : 0.25);
      }
    }
    // 大鼓跟著旋律的重音：旋律在反拍、切分的地方有比較長或比較重的音，大鼓跟著打
    if (M && followMel && pat.K && style !== 'jazz' && !sparse) {
      let extra = 0;
      for (let i = 1; i < fillFrom && extra < 2; i++) {
        if (i % 4 === 0) continue;
        const v = M.onsets.get(s0 + i);
        if (!v) continue;
        const accent = v >= M.avgVel + 6 || [...(melody || [])].some(n => Math.round(n.start * 4) === s0 + i && n.dur >= 0.5);
        if (!accent) continue;
        if (pat.K[i - 1] !== '.' || pat.K[i] !== '.' || (pat.K[i + 1] && pat.K[i + 1] !== '.')) continue;
        add(DR.K, bar.start + i / 4 + swingOff(i), 96 * velScale);
        extra++;
      }
    }
    if (cxB > 0.8 && style !== 'jazz' && !sparse && pat.S) {
      for (let i = 1; i < fillFrom; i += 2) if (R() < (cxB - 0.8) * 0.8 && pat.S[i] === '.') add(DR.S, bar.start + i / 4 + swingOff(i), 34 * velScale);
    }
    // 旋律換句：在新的一句開始的地方打鈸（太近的不重複打）
    if (M && followMel && ly > 0.3 && !sparse) {
      for (const p of M.phrases) {
        if (p < bar.start - 1e-6 || p >= bar.start + bpb - 1e-6 || p >= stopAt - 1e-6) continue;
        if (M._lastCrash != null && p - M._lastCrash < bpb * 2 - 1e-6) continue;
        const at = Math.round(p * 2) / 2;
        add(style === 'jazz' ? DR.D : DR.C, at, 104 * velScale, 1.5, true);
        if (!pat.K || pat.K[Math.round((at - bar.start) * 4)] === '.') add(DR.K, at, 100 * velScale, 0.25, true);
        M._lastCrash = p;
      }
    }
    // 段落開頭：鈸
    if (!M && follow && sectionStart && ly > 0.35 && !sparse) add(style === 'jazz' ? DR.D : DR.C, bar.start, 108 * velScale, 1.5);
    // 過門
    if (fillB) {
      const n = steps - fillFrom;
      const toms = style === 'jazz' || style === 'bossa' ? [DR.S] : style === 'latin' ? [DR.CH, DR.CH, DR.CLo, DR.CLo] : [DR.F, DR.F, DR.M, DR.M, DR.T, DR.T, DR.T, DR.T];
      const dense = fills > 0.75 ? 1 : 2;   // 1 = 16 分音符，2 = 8 分音符
      for (let j = 0; j < n; j += dense) {
        const i = fillFrom + j;
        const pitch = n <= 4 ? DR.S : toms[Math.floor(j / n * toms.length)];
        add(pitch, bar.start + i / 4 + swingOff(i), (70 + (j / n) * 45) * velScale);
      }
      add(DR.K, bar.start + fillFrom / 4, 96 * velScale);
    }
  }
  let res = out;
  if (M) {
    // 旋律結束：後面的鼓拿掉，打一下收尾
    res = out.filter(n => n.start < stopAt - 0.05);
    if (endHit != null) {
      const v = 0.45 + clamp(loudness) * 0.7;
      res.push({ pitch: DR.K, start: endHit, dur: 1, vel: Math.round(110 * v) });
      res.push({ pitch: style === 'jazz' ? DR.D : DR.C, start: endHit, dur: bpb, vel: Math.round(112 * v) });
    }
  }
  res.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  return res;
}
