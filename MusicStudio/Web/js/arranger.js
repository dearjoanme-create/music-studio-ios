// v2.6 伴奏引擎：猜調、配和弦（整句一起考慮）、讓開旋律的和弦排法、有人味的節奏
// 只處理音符資料，不碰畫面。
import { NOTE_NAMES, parseChord, diatonicChords } from './music.js?v=2.6.2';

const pcOf = (p) => ((p % 12) + 12) % 12;
function rng(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

// ---------------------------------------------------------------- 猜調性（回傳最可能的前幾名）
const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
// 旋律的句子：停頓至少 1 拍就算換句
export function phrasesOf(ns) {
  const out = [];
  let cur = [];
  let prevEnd = -1e9;
  for (const n of ns) {
    if (cur.length && n.start - prevEnd >= 0.95) { out.push(cur); cur = []; }
    cur.push(n); prevEnd = Math.max(prevEnd, n.start + n.dur);
  }
  if (cur.length) out.push(cur);
  return out;
}
export function rankKeys(notes, bpb = 4) {
  const ns = notes.filter(n => n.dur > 0.01).slice().sort((a, b) => a.start - b.start);
  const h = new Array(12).fill(0);
  if (!ns.length) return [{ tonic: 0, mode: 'major', score: 1 }];
  for (const n of ns) {
    let w = Math.min(2, Math.max(0.15, n.dur));
    if (Math.abs(n.start / bpb - Math.round(n.start / bpb)) < 0.02) w *= 1.4;   // 小節第一拍
    h[pcOf(n.pitch)] += w;
  }
  // 句尾的音（尤其整首最後一個音）最能說明調性；開頭的音、最低的音也加一點
  const ph = phrasesOf(ns);
  ph.forEach((p, i) => { const last = p[p.length - 1]; h[pcOf(last.pitch)] += i === ph.length - 1 ? 3 : 1.2; });
  h[pcOf(ns[0].pitch)] += 0.8;
  const low = ns.reduce((a, n) => (n.pitch < a.pitch ? n : a), ns[0]);
  h[pcOf(low.pitch)] += 0.5;
  const res = [];
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const mh = mean(h);
  for (let t = 0; t < 12; t++) for (const [mode, prof] of [['major', MAJ], ['minor', MIN]]) {
    // 相關係數（比單純相加更準）
    const mp = mean(prof);
    let num = 0, dx = 0, dy = 0;
    for (let i = 0; i < 12; i++) { const x = h[(i + t) % 12] - mh, y = prof[i] - mp; num += x * y; dx += x * x; dy += y * y; }
    let s = num / Math.sqrt(dx * dy || 1);
    // 最後一個音是主音 → 加分；是主音的三度、五度 → 小加分
    const lastPc = pcOf(ns[ns.length - 1].pitch);
    const rel = (lastPc - t + 12) % 12;
    if (rel === 0) s += 0.12; else if (rel === 7 || rel === (mode === 'minor' ? 3 : 4)) s += 0.03;
    res.push({ tonic: t, mode, score: s });
  }
  res.sort((a, b) => b.score - a.score);
  // 去掉重複的關係大小調只留比較高的那個？—— 不去，讓使用者看得到「C 大調 / A 小調」兩種選擇
  return res;
}
export const keyLabel = (k) => `${NOTE_NAMES[k.tonic]} ${k.mode === 'minor' ? '小調' : '大調'}`;

// ---------------------------------------------------------------- 和弦候選（調內＋常見的調外和弦）
function chordPool(k) {
  const t = k.tonic, N = (s) => NOTE_NAMES[(t + s) % 12];
  const dia = diatonicChords(k).triads;   // 大調 7 個；小調 7 個＋和聲小調的 V
  const pool = [];
  if (k.mode === 'major') {
    const fn = ['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii'];
    const prior = [1, 0.7, 0.35, 0.9, 0.9, 0.8, -0.6];
    dia.forEach((s, i) => pool.push({ sym: s, fn: fn[i], prior: prior[i] }));
    // 借用和弦：bVII、iv、V/V（II）、V/vi（III）
    pool.push({ sym: N(10), fn: 'bVII', prior: -0.25, borrowed: true });
    pool.push({ sym: N(5) + 'm', fn: 'iv', prior: -0.3, borrowed: true });
    pool.push({ sym: N(2), fn: 'V/V', prior: -0.35, borrowed: true });
    pool.push({ sym: N(4), fn: 'V/vi', prior: -0.35, borrowed: true });
  } else {
    const fn = ['i', 'ii°', 'III', 'iv', 'v', 'VI', 'VII', 'V'];
    const prior = [1, -0.6, 0.6, 0.85, 0.2, 0.75, 0.7, 0.75];
    dia.forEach((s, i) => pool.push({ sym: s, fn: fn[i], prior: prior[i] }));
    pool.push({ sym: N(5), fn: 'IV', prior: -0.3, borrowed: true });     // 多利安的大四級
    pool.push({ sym: N(1), fn: 'bII', prior: -0.6, borrowed: true });
  }
  for (const c of pool) { c.p = parseChord(c.sym); c.tones = new Set(c.p.intervals.map(x => (c.p.root + x) % 12)); }
  return pool;
}
// 常見又好聽的走法（加分）
const MOVES_MAJ = { 'V>I': 1.0, 'IV>V': 0.55, 'ii>V': 0.8, 'vi>IV': 0.5, 'I>IV': 0.35, 'I>V': 0.35, 'I>vi': 0.4, 'IV>I': 0.4, 'iii>vi': 0.45, 'vi>ii': 0.45,
  'V>vi': 0.35, 'IV>ii': 0.2, 'vi>V': 0.25, 'bVII>I': 0.5, 'iv>I': 0.5, 'IV>iv': 0.45, 'V/V>V': 0.7, 'V/vi>vi': 0.7, 'I>iii': 0.15, 'ii>IV': 0.1,
  'V>IV': -0.25, 'ii>I': -0.15, 'iii>IV': 0.1 };
const MOVES_MIN = { 'V>i': 1.0, 'v>i': 0.5, 'iv>V': 0.6, 'iv>i': 0.4, 'i>iv': 0.4, 'i>VI': 0.45, 'VI>VII': 0.55, 'VII>i': 0.6, 'VII>III': 0.55, 'III>VI': 0.4,
  'VI>iv': 0.35, 'i>VII': 0.4, 'i>v': 0.2, 'VI>V': 0.5, 'iv>VII': 0.4, 'III>iv': 0.3, 'IV>i': 0.3, 'bII>V': 0.5, 'i>III': 0.3, 'V>VI': 0.35,
  'V>iv': -0.2 };
// 旋律在 [a, b) 這段裡每個音高類別的份量（重拍、長音比較重）
function melWeights(ns, a, b, bpb) {
  const w = new Array(12).fill(0);
  for (const n of ns) {
    const ov = Math.min(b, n.start + n.dur) - Math.max(a, n.start);
    if (ov <= 0) continue;
    const on = n.start >= a - 1e-6;
    const strong = on && Math.abs(n.start - Math.round(n.start)) < 0.05 && (Math.round(n.start) % (bpb >= 4 ? 2 : bpb) === 0);
    w[pcOf(n.pitch)] += ov * (strong ? 1.6 : on ? 1.15 : 0.8);
  }
  return w;
}
function fitScore(tones, w) {
  let s = 0;
  for (let pc = 0; pc < 12; pc++) if (w[pc]) s += tones.has(pc) ? w[pc] : -0.75 * w[pc];
  return s;
}
// 這個和弦跟旋律合不合（0～1；越高越搭）
export function chordFit(symbol, ns, a, b, bpb) {
  const p = parseChord(symbol); if (!p) return 1;
  const tones = new Set(p.intervals.map(x => (p.root + x) % 12));
  const w = melWeights(ns, a, b, bpb);
  let tot = 0, good = 0;
  for (let pc = 0; pc < 12; pc++) { tot += w[pc]; if (tones.has(pc)) good += w[pc]; }
  return tot ? good / tot : 1;
}

// ---------------------------------------------------------------- 配和弦（整首一起想：維特比演算法）
// 每小節可以一個和弦，旋律需要時拆成前後兩半各一個
export function harmonize(ns, k, { startBeat, bars, bpb, style = 'pop' }) {
  const pool = chordPool(k);
  const MOVES = k.mode === 'minor' ? MOVES_MIN : MOVES_MAJ;
  const half = bpb % 2 === 0 ? bpb / 2 : 0;   // 3/4 拍不拆
  const slots = [];
  for (let b = 0; b < bars; b++) {
    const a = startBeat + b * bpb;
    if (half) { slots.push({ a, b: a + half, bar: b, half: 0 }); slots.push({ a: a + half, b: a + bpb, bar: b, half: 1 }); }
    else slots.push({ a, b: a + bpb, bar: b, half: 0 });
  }
  // 句尾：每句最後一個音落在哪一格 → 那格偏好主和弦，前一格偏好屬和弦
  const phr = phrasesOf(ns);
  const cadAt = new Set();
  for (const p of phr) { const e = p[p.length - 1].start; const i = slots.findIndex(s => e >= s.a - 1e-6 && e < s.b - 1e-6); if (i >= 0) cadAt.add(i); }
  const W = slots.map(s => melWeights(ns, s.a, s.b, bpb));
  const tonicFn = k.mode === 'minor' ? 'i' : 'I', domFns = k.mode === 'minor' ? ['V', 'v', 'VII'] : ['V', 'IV'];
  const local = (si, ci) => {
    const c = pool[ci], s = slots[si];
    let v = fitScore(c.tones, W[si]) * 1.0 + c.prior * 0.55;
    if (si === 0 || si === 1 && half && !W[0].some(Boolean)) v += c.fn === tonicFn ? 0.9 : 0;
    if (si >= slots.length - 2) v += c.fn === tonicFn ? 1.6 : -0.3;
    if (cadAt.has(si)) v += c.fn === tonicFn ? 0.7 : 0;
    if (cadAt.has(si + 1) && domFns.includes(c.fn)) v += 0.35;
    if (!W[si].some(Boolean)) v += c.prior * 0.3;   // 旋律沒有音 → 靠常用程度
    return v;
  };
  const trans = (pi, ci, si) => {
    const s = slots[si];
    const same = pi === ci;
    if (s.half === 1) return same ? 0.55 : MOVES[pool[pi].fn + '>' + pool[ci].fn] ?? 0;   // 小節中間換和弦要有理由
    if (same) return -0.35;                                   // 每小節都同一個和弦會很單調
    return (MOVES[pool[pi].fn + '>' + pool[ci].fn] ?? 0) * 0.9;
  };
  const n = slots.length, m = pool.length;
  const dp = Array.from({ length: n }, () => new Array(m).fill(-1e9));
  const bk = Array.from({ length: n }, () => new Array(m).fill(0));
  for (let c = 0; c < m; c++) dp[0][c] = local(0, c);
  for (let i = 1; i < n; i++) for (let c = 0; c < m; c++) {
    const l = local(i, c);
    for (let p = 0; p < m; p++) { const v = dp[i - 1][p] + trans(p, c, i) + l; if (v > dp[i][c]) { dp[i][c] = v; bk[i][c] = p; } }
  }
  let best = 0; for (let c = 1; c < m; c++) if (dp[n - 1][c] > dp[n - 1][best]) best = c;
  const pick = new Array(n);
  for (let i = n - 1; i >= 0; i--) { pick[i] = best; best = bk[i][best]; }
  // 合併：同一小節前後一樣 → 一個和弦
  const out = [];
  for (let i = 0; i < n; i++) {
    const s = slots[i], sym = pool[pick[i]].sym;
    const prev = out[out.length - 1];
    if (prev && s.half === 1 && prev.symbol === sym) { prev.dur += s.b - s.a; continue; }
    out.push({ start: s.a, dur: s.b - s.a, symbol: sym });
  }
  return colorChords(out, ns, k, style, bpb);
}
// 依風格加一點色彩（七和弦、九和弦、掛留），但不跟旋律打架
function colorChords(chords, ns, k, style, bpb) {
  const R = rng(chords.length * 7 + 3);
  return chords.map((c, i) => {
    const p = parseChord(c.symbol);
    const minor = p.intervals[1] === 3, dim = p.intervals[2] === 6;
    if (dim) return c;
    const root = NOTE_NAMES[p.root];
    const opts = [];
    if (style === 'jazz') opts.push(minor ? 'm7' : (isDominant(p.root, k) ? '7' : 'maj7'));
    else if (style === 'lofi') opts.push(minor ? 'm9' : (isDominant(p.root, k) ? '9' : 'maj7'), minor ? 'm7' : 'maj7');
    else if (style === 'ballad' || style === 'cinema') { if (R() < 0.35) opts.push(minor ? 'madd9' : 'add9'); }
    else if (style === 'pop') { if (!minor && R() < 0.25 && i < chords.length - 1) opts.push('sus2'); }
    else if (style === 'guofeng') { if (R() < 0.3) opts.push(minor ? 'm7' : 'sus2'); }
    for (const q of opts) {
      const sym = root + q;
      const np = parseChord(sym);
      const extra = np.intervals.map(x => (np.root + x) % 12).filter(pc => !p.intervals.map(x => (p.root + x) % 12).includes(pc));
      // 旋律有音離加進來的音只差半音 → 會刺耳，不加
      const w = melWeights(ns, c.start, c.start + c.dur, bpb);
      const clash = extra.some(pc => (w[(pc + 1) % 12] + w[(pc + 11) % 12]) > 0.4);
      // 換上去之後不能比原本更不搭（例如掛留和弦拿掉了旋律正在唱的三度音）
      const worse = chordFit(sym, ns, c.start, c.start + c.dur, bpb) < chordFit(c.symbol, ns, c.start, c.start + c.dur, bpb) - 0.01;
      if (!clash && !worse) return { ...c, symbol: sym };
    }
    return c;
  });
}
function isDominant(root, k) { return (root - k.tonic + 12) % 12 === 7; }
// 某一格比較搭的和弦（給和弦列的「換一個」）
export function suggestChords(ns, k, a, b, bpb, exclude = null, n = 3) {
  const pool = chordPool(k);
  const w = melWeights(ns, a, b, bpb);
  return pool.map(c => ({ sym: c.sym, s: fitScore(c.tones, w) + c.prior * 0.3 }))
    .filter(x => x.sym !== exclude).sort((x, y) => y.s - x.s).slice(0, n).map(x => x.sym);
}

// ---------------------------------------------------------------- 讓開旋律的和弦排法＋聲部連接
function pcsOf(p, max) {
  let pcs = p.intervals.map(i => (p.root + i) % 12);
  pcs = [...new Set(pcs)];
  if (pcs.length > max) {
    // 太多音：先丟五度，再丟根音（貝斯會彈根音）
    const fifth = (p.root + 7) % 12;
    if (pcs.includes(fifth) && pcs.length > max) pcs = pcs.filter(x => x !== fifth);
    if (pcs.length > max) pcs = pcs.filter(x => x !== p.root);
    pcs = pcs.slice(0, max);
  }
  return pcs;
}
// 所有在 [lo, hi] 裡的密集排法，挑跟上一個和弦距離最近的
function voiceLead(pcs, lo, hi, prev) {
  const cands = [];
  for (let base = lo; base <= hi; base++) {
    if (!pcs.includes(pcOf(base))) continue;
    const v = [base];
    let ok = true;
    for (let i = 1; i < pcs.length; i++) {
      let nx = v[v.length - 1] + 1;
      while (!pcs.includes(pcOf(nx)) || v.some(x => pcOf(x) === pcOf(nx))) { nx++; if (nx > hi) { ok = false; break; } }
      if (!ok) break;
      v.push(nx);
    }
    if (ok && v.length === pcs.length && v[v.length - 1] <= hi) cands.push(v);
  }
  if (!cands.length) {
    // 範圍太窄：退一步，往下找
    return voiceLead(pcs, lo - 12, hi, prev);
  }
  if (!prev) {
    const mid = (lo + hi) / 2;
    cands.sort((a, b) => Math.abs(avg(a) - mid) - Math.abs(avg(b) - mid));
    return cands[0];
  }
  const cost = (v) => {
    let c = 0;
    const a = v.slice().sort((x, y) => x - y), b = prev.slice().sort((x, y) => x - y);
    const L = Math.min(a.length, b.length);
    for (let i = 0; i < L; i++) c += Math.abs(a[a.length - 1 - i] - b[b.length - 1 - i]);
    c += Math.abs(avg(a) - avg(b)) * 0.5;
    return c;
  };
  cands.sort((a, b) => cost(a) - cost(b));
  return cands[0];
}
const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;

// ---------------------------------------------------------------- 伴奏
export const STYLE_LEVEL = { intro: 0.45, verse: 0.65, chorus: 1, bridge: 0.7, outro: 0.45, custom: 0.7 };
// chords: [{start, dur, symbol}]；melody: 主旋律（含前奏、間奏、尾奏那一軌也可以）；sections: [{start, bars, kind}]
export function arrangeV2({ chords, melody, sections = [], bpb = 4, style = 'pop', parts, energy = 0.6, seed = 1 }) {
  const R = rng(seed);
  const out = { keys: [], bass: [], pad: [] };
  const mel = (melody || []).filter(n => n.dur > 0.01).slice().sort((a, b) => a.start - b.start);
  const levelAt = (beat) => {
    const s = sections.find(x => beat >= x.start - 1e-6 && beat < x.start + x.bars * bpb - 1e-6);
    return Math.min(1.2, (STYLE_LEVEL[s?.kind] ?? 0.7) * (0.6 + energy * 0.7));
  };
  // 人味：時間前後幾毫秒、力度起伏
  const J = style === 'lofi' ? 0.025 : 0.012;
  const hum = (t) => t + (R() - 0.5) * 2 * J + (style === 'lofi' ? 0.02 : 0);
  const vv = (base, lv, accent = 0) => Math.max(22, Math.min(118, Math.round(base * (0.6 + 0.4 * lv) + accent + (R() - 0.5) * 10)));
  // 人味的時間偏移不能讓音跑到第一個和弦之前（不然會跑進預備拍）
  const first = chords.length ? chords[0].start : 0;
  const add = (arr, pitch, start, dur, v) => { if (dur > 0.03) arr.push({ pitch, start: +Math.max(first, start).toFixed(4), dur: +dur.toFixed(4), vel: v }); };
  // 每一段時間旋律的最低音、有幾個音
  const melIn = (a, b) => mel.filter(n => n.start < b - 1e-6 && n.start + n.dur > a + 1e-6);
  let prevKeys = null, prevPad = null, prevBass = null;
  const KEYS_RANGE = { ballad: [48, 76], pop: [45, 69], cinema: [48, 74], lofi: [50, 74], guofeng: [52, 79], jazz: [50, 74] }[style] || [48, 74];
  const MAXN = style === 'jazz' || style === 'lofi' ? 4 : 3;
  for (let ci = 0; ci < chords.length; ci++) {
    const c = chords[ci];
    const p = parseChord(c.symbol); if (!p) continue;
    const next = chords[ci + 1] ? parseChord(chords[ci + 1].symbol) : null;
    const a = c.start, len = c.dur, e = a + len;
    const lv = levelAt(a);
    const inMel = melIn(a, e);
    const floor = inMel.length ? Math.min(...inMel.map(n => n.pitch)) : 84;
    const onsets = inMel.filter(n => n.start >= a - 1e-6).length;
    const busy = onsets / Math.max(1, len) > 1.4;        // 旋律很忙
    const quiet = onsets === 0 || inMel.every(n => n.dur >= 1.5);  // 旋律停下來或拉長音
    // 伴奏最高音一定在旋律最低音下面（至少差 3 個半音）
    let hi = Math.min(KEYS_RANGE[1], floor - 3);
    let lo = KEYS_RANGE[0];
    if (hi - lo < 9) lo = Math.max(36, hi - 12);
    const pcs = pcsOf(p, MAXN);
    // 爵士：無根音排法（3、7、9 度），貝斯負責根音
    let voicePcs = pcs;
    if (style === 'jazz' && p.intervals.length >= 4) voicePcs = [p.intervals[1], p.intervals[3], 14].map(x => (p.root + x) % 12);
    const v = voiceLead(voicePcs, lo, hi, prevKeys);
    prevKeys = v;
    const bn = (() => {   // 貝斯：找離上一個貝斯音最近的根音（不要一直大跳）
      const target = prevBass ?? 40;
      let best = null;
      for (let q = 28; q <= 52; q++) if (pcOf(q) === p.bass && (best == null || Math.abs(q - target) < Math.abs(best - target))) best = q;
      return best;
    })();
    prevBass = bn;
    const barIdx = Math.round(a / bpb);
    const varB = Math.floor(barIdx / 4) % 2 === 1;   // 每 4 小節換一點變化
    const lastChord = ci === chords.length - 1;

    // ---- 鋼琴／吉他
    if (parts.keys) {
      if (lastChord) {
        // 最後一個和弦：好好地停住
        const lh = bn + 12 <= v[0] - 3 ? bn + 12 : bn;
        add(out.keys, lh, hum(a), len, vv(64, lv));
        v.forEach((q, i) => add(out.keys, q, hum(a) + i * 0.03, len, vv(58, lv)));
      } else if (style === 'ballad') {
        // 左手低音＋右手分解和弦，踩著踏板（音延續到換和弦）
        const lh = bn + 12 <= v[0] - 2 ? bn + 12 : bn;
        add(out.keys, lh, hum(a), len, vv(66, lv, 4));
        if (len >= 2 && lv > 0.75) add(out.keys, lh + 7 <= v[0] - 1 ? lh + 7 : lh + 12, hum(a + len / 2), len / 2, vv(54, lv));
        const step = busy ? 1 : 0.5;
        const up = [v[0], v[1], v[2] ?? v[0] + 12, v[1] + 12 < floor - 2 ? v[1] + 12 : v[0] + 12];
        const seq = varB ? [0, 1, 2, 3, 2, 1, 2, 3] : [0, 1, 2, 1, 3, 1, 2, 1];
        for (let t = step === 1 ? 1 : 0.5, i = 0; t < len - 1e-6; t += step, i++) {
          const q = up[seq[i % seq.length]];
          add(out.keys, q, hum(a + t), Math.min(len - t + 0.1, 2.5), vv(i % 2 ? 46 : 54, lv));
        }
      } else if (style === 'pop') {
        // 木吉他刷弦：下刷由低到高、上刷由高到低；音延續到下一刷
        const gv = guitarVoicing(p, Math.min(66, floor - 2));
        const pat = quiet ? [[0, 'D'], [2, 'D'], [2.5, 'U'], [3.5, 'U']]
          : lv > 0.85 ? [[0, 'D'], [1, 'D'], [1.5, 'U'], [2.5, 'U'], [3, 'D'], [3.5, 'U']]
          : busy ? [[0, 'D'], [2, 'D']] : [[0, 'D'], [1.5, 'U'], [2.5, 'U'], [3, 'D']];
        const hits = pat.filter(([t]) => t < len - 1e-6);
        hits.forEach(([t, dir], i) => {
          const nt = hits[i + 1]?.[0] ?? len;
          const strings = dir === 'D' ? gv : gv.slice(Math.max(0, gv.length - 4)).reverse();
          const base = vv(dir === 'D' ? 70 : 52, lv, t === 0 ? 8 : 0);
          strings.forEach((q, k) => add(out.keys, q, hum(a + t) + k * 0.022, Math.max(0.2, nt - t), Math.max(20, base - k * 2)));
        });
      } else if (style === 'cinema') {
        // 弦樂：長音，聲部連接，力度慢慢起來
        v.forEach((q, i) => add(out.keys, q, a + i * 0.02, len + 0.05, vv(56, lv)));
        if (!busy && len >= 4 && lv > 0.6) add(out.keys, v[v.length - 1] + (p.intervals.includes(2) ? 0 : 2) <= floor - 3 ? v[v.length - 1] : v[0], a + len / 2, len / 2, vv(44, lv));
      } else if (style === 'lofi') {
        // 電鋼琴：慵懶的切分，稍微晚一點進來
        const hits = busy ? [[0, len]] : varB ? [[0, 1.5], [2.5, 1.5]] : [[0, 2.25], [2.75, 1.25]];
        for (const [t, d] of hits) if (t < len - 1e-6) v.forEach((q, i) => add(out.keys, q, hum(a + t) + i * 0.012, Math.min(d, len - t), vv(54, lv, t === 0 ? 4 : 0)));
      } else if (style === 'guofeng') {
        // 古箏：五聲音階的流動分解，句頭偶爾一個刮奏
        const scale = [0, 2, 4, 7, 9].map(x => (pcOf(p.root) + x) % 12);
        const notes = [];
        for (let q = lo; q <= hi; q++) if (scale.includes(pcOf(q)) || v.includes(q)) notes.push(q);
        const step = busy ? 1 : 0.5;
        const path = [0, 2, 4, 3, 5, 4, 2, 1];
        const baseIdx = Math.max(0, notes.findIndex(q => q >= v[0]));
        for (let t = 0, i = 0; t < len - 1e-6; t += step, i++) {
          const q = notes[Math.min(notes.length - 1, baseIdx + path[i % path.length])];
          add(out.keys, q, hum(a + t), step * 1.8, vv(i % 4 ? 44 : 58, lv));
        }
        if (barIdx % 4 === 0 && !busy) for (let i = 0; i < 5 && i < notes.length; i++) add(out.keys, notes[Math.min(notes.length - 1, baseIdx + i)], a - 0.3 + i * 0.05, 0.6, 36 + i * 3);
      } else if (style === 'jazz') {
        // 爵士伴奏：幾種常見的 comping 節奏隨機換
        const comps = [[[0, 0.9], [1.5, 0.5]], [[0.5, 0.4], [2, 0.9], [3.5, 0.4]], [[1, 0.6], [2.5, 0.9]], [[0, 1.4], [2.5, 0.5]]];
        const hits = busy ? [[0, Math.min(2, len)]] : comps[Math.floor(R() * comps.length)];
        for (const [t, d] of hits) if (t < len - 1e-6) v.forEach((q, i) => add(out.keys, q, hum(a + t) + i * 0.008, Math.min(d, len - t), vv(52, lv, t % 1 ? 6 : 0)));
      }
    }
    // ---- 貝斯
    if (parts.bass) {
      const nb = next ? (() => { let best = null; for (let q = 28; q <= 52; q++) if (pcOf(q) === next.bass && (best == null || Math.abs(q - bn) < Math.abs(best - bn))) best = q; return best; })() : null;
      const fifth = bn + 7 <= 52 ? bn + 7 : bn - 5;
      // 走向下一個根音的經過音（音階上一步或半音）
      const approach = (nb != null && nb !== bn) ? (nb > bn ? nb - (R() < 0.5 ? 1 : 2) : nb + (R() < 0.5 ? 1 : 2)) : null;
      if (style === 'jazz') {
        const third = bn + p.intervals[1];
        const steps = Math.max(1, Math.round(len));
        for (let s = 0; s < steps; s++) {
          let q = s === 0 ? bn : s === steps - 1 && approach != null ? approach : [third, fifth, bn + 12 <= 55 ? bn + 12 : third][(s - 1) % 3];
          add(out.bass, q, hum(a + s), 0.9, vv(72, lv, s === 0 ? 6 : 0));
        }
      } else if (style === 'cinema') {
        add(out.bass, bn, a, len, vv(62, lv));
      } else if (style === 'lofi') {
        add(out.bass, bn, hum(a), Math.min(1.6, len), vv(74, lv));
        if (len >= 3) add(out.bass, approach != null && lv > 0.5 ? approach : fifth, hum(a + 2.5), Math.min(1.4, len - 2.5), vv(64, lv));
      } else if (style === 'pop') {
        const pat = lv > 0.85 ? [[0, 1], [1.5, 0.5], [2, 1], [3, 0.5], [3.5, 0.5]] : busy ? [[0, 2], [2, 2]] : [[0, 1.5], [1.5, 0.5], [2, 2]];
        const hits = pat.filter(([t]) => t < len - 1e-6);
        hits.forEach(([t, d], i) => {
          let q = bn;
          if (t === 2 && lv > 0.85) q = fifth;
          if (i === hits.length - 1 && t >= len - 1 && approach != null) q = approach;
          add(out.bass, q, hum(a + t), Math.min(d, len - t) * 0.92, vv(78, lv, t === 0 ? 8 : 0));
        });
      } else {
        // 抒情、國風：長音根音，熱鬧時加五度和經過音
        add(out.bass, bn, hum(a), lv > 0.8 && len >= 3 ? len / 2 : len, vv(66, lv, 4));
        if (lv > 0.8 && len >= 3) add(out.bass, approach ?? fifth, hum(a + len / 2), len / 2, vv(58, lv));
      }
    }
    // ---- 鋪底（弦樂／Pad）：很輕、放在伴奏下方或旋律上面很遠的地方，旋律停下來時稍微浮出來
    if (parts.pad && (lv >= 0.6 || style === 'cinema' || style === 'guofeng' || quiet)) {
      const padPcs = pcsOf(p, 3);
      const topAbove = inMel.length ? Math.max(...inMel.map(n => n.pitch)) : 72;
      let pv;
      if (topAbove + 7 <= 88 && style !== 'guofeng' && lv >= 0.9) pv = voiceLead(padPcs.slice(0, 2), topAbove + 7, 91, prevPad);   // 副歌：高處一層很輕的光
      else pv = voiceLead(padPcs, Math.max(43, (prevKeys?.[0] ?? 55) - 10), Math.max(50, Math.min(64, (prevKeys?.[0] ?? 60) + 2)), prevPad);
      prevPad = pv;
      pv.forEach((q, i) => add(out.pad, q, a + i * 0.03, len + 0.08, vv(quiet ? 50 : 40, lv)));
    }
  }
  for (const k of Object.keys(out)) out[k].sort((x, y) => x.start - y.start || x.pitch - y.pitch);
  return out;
}
// 吉他的和弦按法（低音弦是根音，往上 4～5 個音，最高不超過 top）
function guitarVoicing(p, top) {
  const pcs = [...new Set(p.intervals.map(i => (p.root + i) % 12))];
  let root = 40; while (pcOf(root) !== p.root) root++;
  if (root > 47) root -= 12;
  const v = [root];
  // 依照常見的開放和弦形狀：根音、五度、八度、三度、五度…
  for (const off of [7, 12, p.intervals[1] + 12, 19, p.intervals[1] + 24]) {
    const q = root + off;
    if (q <= top && pcs.includes(pcOf(q))) v.push(q);
  }
  // 七和弦、掛留：把特別的音補進去
  for (const i of p.intervals.slice(2)) { const pc = (p.root + i) % 12; if (!v.some(q => pcOf(q) === pc)) { let q = root + 12; while (pcOf(q) !== pc) q++; if (q <= top) v.push(q); } }
  return [...new Set(v)].sort((a, b) => a - b).slice(0, 6);
}
