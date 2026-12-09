// 對齊拍子（量化）：把彈得、唱得不準的音符，對到拍子格線上。
// 支援直拍格線（1/2、1/4、1/8 拍）、三連音格線（1/3、1/6、2/3 拍），
// 以及「自動」：一拍一拍判斷這拍是直拍還是三連音。
// 只處理資料，不碰畫面，之後搬到 iPad 也能直接用。

export const GRID_OPTIONS = [
  { v: 'auto', label: '自動（直拍＋三連音混合）' },
  { v: '0.5', label: '1/2 拍（八分音符）' },
  { v: '0.25', label: '1/4 拍（十六分音符）' },
  { v: '0.125', label: '1/8 拍（三十二分音符）' },
  { v: '1/3', label: '1/3 拍（八分三連音）' },
  { v: '1/6', label: '1/6 拍（十六分三連音）' },
  { v: '2/3', label: '2/3 拍（四分三連音）' },
];

// "1/3" → 0.3333…，"0.25" → 0.25，"auto" → 'auto'
export function parseGrid(v) {
  if (v === 'auto' || v == null) return 'auto';
  if (typeof v === 'number') return v;
  const m = /^(\d+)\/(\d+)$/.exec(String(v));
  if (m) return +m[1] / +m[2];
  const n = parseFloat(v);
  return n > 0 ? n : 0;
}

const EPS = 1e-6;
const clean = (x) => Math.round(x * 1e6) / 1e6;
const snapTo = (x, g) => clean(Math.round(x / g) * g);

// 自動模式：決定每一拍要用哪一種格線
// 回傳一個函式 gridAt(beat) → 那一拍的格線
function autoGrids(onsets) {
  const byBeat = new Map();
  // 稍微往前算：剛好在拍子前一點點彈的音，算是下一拍的
  for (const o of onsets) {
    const k = Math.floor(o + 1 / 12);
    if (!byBeat.has(k)) byBeat.set(k, []);
    byBeat.get(k).push(o - k);
  }
  const choice = new Map();
  for (const [k, rel] of byBeat) {
    const uniq = [...new Set(rel.map(r => Math.round(r * 1000)))].map(r => r / 1000);
    const dense = uniq.length >= 5;
    const straight = dense ? 0.125 : 0.25, trip = dense ? 1 / 6 : 1 / 3;
    const cost = (g) => {
      let e = 0;
      const used = new Set();
      for (const r of uniq) {
        const s = Math.round(r / g);
        const d = (r - s * g) / g;   // 誤差（以格子大小為單位）
        e += d * d;
        if (used.has(s)) e += 0.6;   // 兩個音擠到同一格：不好
        used.add(s);
      }
      return e;
    };
    // 拍子上只有一個音、而且就在拍點附近 → 直拍
    const offBeat = uniq.filter(r => Math.abs(r - Math.round(r)) > 0.09);
    if (!offBeat.length) { choice.set(k, straight); continue; }
    const cs = cost(straight), ct = cost(trip);
    // 三連音要明顯比較準才選（避免把一般節奏誤判成三連音）
    choice.set(k, ct < cs * 0.55 ? trip : straight);
  }
  return (b) => {
    const k = Math.floor(b + 1 / 12);
    return choice.get(k) ?? 0.25;
  };
}

// 主要功能
// notes：[{ pitch, start, dur, vel }]（拍為單位）
// opts：{ grid: 'auto' | 數字, strength: 0~1, cleanup: bool }
// 回傳：{ result: [{ src, start, dur, removed }], notes: 新的音符陣列（不含被清掉的）}
export function quantizeNotes(notes, { grid = 'auto', strength = 1, cleanup = true } = {}) {
  const g = parseGrid(grid);
  const list = notes.map(n => ({ src: n, pitch: n.pitch, start: n.start, dur: n.dur, vel: n.vel, removed: false }));
  if (!list.length) return { result: [], notes: [] };
  const gridAt = g === 'auto' ? autoGrids(list.map(n => n.start)) : () => g;
  const k = Math.max(0, Math.min(1, strength));

  for (const n of list) {
    const gs = gridAt(n.start);
    const s = snapTo(n.start, gs);
    const endRaw = n.start + n.dur;
    const ge = gridAt(endRaw - EPS);
    let e = snapTo(endRaw, ge);
    if (e < s + Math.min(gs, ge) - EPS) e = s + gs;
    n.qs = s; n.qe = clean(e); n.g = gs;
    // 太短的碎音：原本的長度不到格子的 4 成，而且不到 0.12 拍
    if (cleanup && n.dur < Math.min(0.12, gs * 0.4)) n.removed = true;
  }

  let live = list.filter(n => !n.removed).sort((a, b) => a.qs - b.qs || a.pitch - b.pitch);

  if (cleanup) {
    // 同一個音高擠到同一個位置：留比較長的那個
    const seen = new Map();
    for (const n of live) {
      const key = n.pitch + ':' + n.qs;
      const o = seen.get(key);
      if (o) { if (n.qe - n.qs > o.qe - o.qs) { o.removed = true; seen.set(key, n); } else n.removed = true; }
      else seen.set(key, n);
    }
    live = live.filter(n => !n.removed);
    // 判斷是不是單音旋律（大部分的音都沒有跟別的音同時響）
    let overlapped = 0;
    for (let i = 1; i < live.length; i++) if (live[i].qs < live[i - 1].qe - EPS && live[i].qs > live[i - 1].qs + EPS) overlapped++;
    const melody = live.length < 3 || overlapped / live.length < 0.15;
    const onsets = [...new Set(live.map(n => n.qs))].sort((a, b) => a - b);
    const nextOnset = (s) => { for (const o of onsets) if (o > s + EPS) return o; return null; };
    for (const n of live) {
      const nx = nextOnset(n.qs);
      // 同一個音高重疊：前一個截到下一個開始
      const samePitchNext = live.find(m => m !== n && m.pitch === n.pitch && m.qs > n.qs + EPS && m.qs < n.qe - EPS);
      if (samePitchNext) n.qe = samePitchNext.qs;
      if (nx == null) continue;
      const gap = nx - n.qe;
      // 和下一個音之間只差一點點空隙 → 補滿（聽起來比較連貫）
      if (gap > EPS && gap < n.g * 0.55) n.qe = nx;
      // 單音旋律：和下一個音重疊一點點 → 截掉
      else if (melody && gap < -EPS && -gap < n.g * 0.55) n.qe = nx;
    }
  }

  for (const n of list) {
    if (n.removed) continue;
    const s = n.start + (n.qs - n.start) * k;
    const e = (n.start + n.dur) + (n.qe - (n.start + n.dur)) * k;
    n.newStart = clean(s);
    n.newDur = clean(Math.max(0.03, e - s));
  }
  const result = list.map(n => ({ src: n.src, start: n.removed ? n.start : n.newStart, dur: n.removed ? n.dur : n.newDur, removed: n.removed }));
  const out = list.filter(n => !n.removed).map(n => ({ ...n.src, start: n.newStart, dur: n.newDur }));
  out.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  return { result, notes: out };
}

// 給格線畫線用：這個格線是不是三連音
export const isTriplet = (g) => g > 0 && Math.abs(g * 3 - Math.round(g * 3)) < 1e-6 && Math.abs(g * 4 - Math.round(g * 4)) > 1e-6;
