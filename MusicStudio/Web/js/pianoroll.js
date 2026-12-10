// 鋼琴捲簾編輯器（滑鼠、觸控、觸控筆都能用）
import { quantizeNotes, isTriplet } from './quantize.js?v=2.7';
const LOW = 21, HIGH = 108, ROW = 14, KEYW = 56, RULER = 22;
const BLACK = new Set([1, 3, 6, 8, 10]);
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (p) => NAMES[p % 12] + (Math.floor(p / 12) - 1);

export class PianoRoll {
  constructor(scroller, opts) {
    this.sc = scroller;
    this.o = opts; // { getTrack, beatsPerBar, onChange(commit), onPreview(pitch), getPlayhead, onSeek }
    this.canvas = scroller.querySelector('canvas');
    this.spacer = scroller.querySelector('.spacer');
    this.g = this.canvas.getContext('2d');
    this.pxBeat = 64;
    this.snap = 0.25; // 以「拍」為單位
    this.sel = new Set();
    this.drag = null;
    this.lastLen = 0.5;
    this.followOn = true;    // 播放時跟著播放線翻頁
    this.followHold = false; // 播放中自己捲動 → 暫停跟隨，下次播放再恢復
    this._expectLeft = null;
    this.qPreview = null;    // 對齊拍子的預覽
    this.range = null;       // 在尺規上選的一段時間 { a, b }（拍）
    this.sc.addEventListener('scroll', () => {
      if (this._expectLeft != null && Math.abs(this.sc.scrollLeft - this._expectLeft) > 2 && this.o.isPlaying?.()) this.followHold = true;
      this._expectLeft = null;
      this.draw();
    });
    // 用滑鼠滾輪或觸控板左右捲動時，也算是自己捲
    this.sc.addEventListener('wheel', (e) => { if (this.o.isPlaying?.() && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) this.followHold = true; }, { passive: true });
    this.sc.addEventListener('pointerdown', (e) => { if (e.target === this.sc && this.o.isPlaying?.()) this.followHold = true; });
    new ResizeObserver(() => this.resize()).observe(this.sc);
    this.canvas.addEventListener('pointerdown', (e) => this.down(e));
    this.canvas.addEventListener('pointermove', (e) => this.move(e));
    this.canvas.addEventListener('pointerup', (e) => this.up(e));
    this.canvas.addEventListener('pointercancel', (e) => this.up(e));
    this.canvas.addEventListener('dblclick', (e) => this.dbl(e));
    this.canvas.style.touchAction = 'none';
  }
  get track() { return this.o.getTrack(); }
  get pre() { return this.o.preBeats ? this.o.preBeats() : 0; }
  get notes() { return this.track?.notes || []; }
  totalBeats() {
    let m = 0;
    for (const n of this.notes) m = Math.max(m, n.start + n.dur);
    const bpb = this.o.beatsPerBar();
    return Math.max(Math.ceil((m + bpb * 8) / bpb) * bpb, bpb * 32);
  }
  resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.sc.clientWidth, h = this.sc.clientHeight;
    this.canvas.width = w * dpr; this.canvas.height = h * dpr;
    this.canvas.style.width = w + 'px'; this.canvas.style.height = h + 'px';
    this.canvas.style.marginBottom = -h + 'px';
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.updateSize();
  }
  updateSize() {
    this.spacer.style.width = (KEYW + (this.totalBeats() + this.pre) * this.pxBeat) + 'px';
    this.spacer.style.height = (RULER + (HIGH - LOW + 1) * ROW) + 'px';
    this.draw();
  }
  scrollToNotes() {
    const ns = this.notes;
    let mid = 72;
    if (ns.length) mid = Math.round(ns.reduce((a, n) => a + n.pitch, 0) / ns.length);
    this.sc.scrollTop = Math.max(0, (HIGH - mid) * ROW - this.sc.clientHeight / 2);
    const first = ns.length ? Math.min(...ns.map(n => n.start)) : 0;
    this.sc.scrollLeft = Math.max(0, (first + this.pre) * this.pxBeat - 40);
    this.draw();
  }
  setSnap(v) {
    this.snap = v;
    // 新音符的預設長度跟著格線（例如三連音格線時，畫出來的音就是三連音的長度）
    if (v > 0) { const k = this.lastLen / v; if (Math.abs(k - Math.round(k)) > 1e-3) this.lastLen = v * Math.max(1, Math.round(k)); }
    this.draw();
  }
  // 播放中：播放線快跑出右邊（或跑到左邊外面）就翻頁，讓播放線回到左邊一點的位置
  followPlay() {
    if (!this.followOn || this.followHold || this.drag) return;
    const ph = this.o.getPlayhead();
    if (ph == null) return;
    const W = this.sc.clientWidth, x = this.xOf(ph);
    if (x > KEYW + (W - KEYW) * 0.85 || x < KEYW) {
      const target = Math.max(0, (ph + this.pre) * this.pxBeat - (W - KEYW) * 0.15);
      const max = this.sc.scrollWidth - W;
      const left = Math.min(Math.max(0, max), target);
      if (Math.abs(left - this.sc.scrollLeft) > 1) { this._expectLeft = left; this.sc.scrollLeft = left; }
    }
  }
  // 座標轉換
  xOf(beat) { return KEYW + (beat + this.pre) * this.pxBeat - this.sc.scrollLeft; }
  yOf(p) { return RULER + (HIGH - p) * ROW - this.sc.scrollTop; }
  beatAt(x) { return (x - KEYW + this.sc.scrollLeft) / this.pxBeat - this.pre; }
  pitchAt(y) { return HIGH - Math.floor((y - RULER + this.sc.scrollTop) / ROW); }
  snapB(b) { return this.snap ? Math.round(b / this.snap) * this.snap : b; }
  floorB(b) { return this.snap ? Math.floor(b / this.snap) * this.snap : b; }
  pos(e) { const r = this.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  hit(x, y) {
    const ns = this.notes;
    for (let i = ns.length - 1; i >= 0; i--) {
      const n = ns[i];
      const x0 = this.xOf(n.start), x1 = this.xOf(n.start + n.dur), y0 = this.yOf(n.pitch);
      if (x >= x0 && x <= x1 && y >= y0 && y <= y0 + ROW) return { n, edge: x1 - x < 7 && x1 - x0 > 10 };
    }
    return null;
  }

  down(e) {
    if (!this.track) return;
    this.canvas.setPointerCapture(e.pointerId);
    this._downPt = [e.clientX, e.clientY]; this._edgeOK = false;
    const [x, y] = this.pos(e);
    // 尺規：點一下移動播放線；左右拖曳選一段時間
    if (y < RULER) { this.drag = { mode: 'rsel', x0: x, b0: this.beatAt(x), moved: false }; return; }
    if (x < KEYW) { this.o.onPreview(this.pitchAt(y)); return; }
    if (this.range) this.setRange(null);
    const h = this.hit(x, y);
    // 觸控：一指在空白處拖動＝捲動，點一下才新增音符；「框選」模式打開時拖動＝框選
    // 用過 Apple Pencil 之後：筆負責畫音符，手指只負責移動畫面
    if (e.pointerType === 'touch' && (!h || this.o.penOnly?.()) && !e.shiftKey && !this.boxMode) {
      this.drag = { mode: 'tpan', cx: e.clientX, cy: e.clientY, sl: this.sc.scrollLeft, st: this.sc.scrollTop, x, y, moved: false };
      return;
    }
    if (h) {
      // Shift＋點，或「框選」模式下用手指點：加選／取消
      if (e.shiftKey || (this.boxMode && e.pointerType === 'touch')) { this.sel.has(h.n) ? this.sel.delete(h.n) : this.sel.add(h.n); }
      else if (!this.sel.has(h.n)) { this.sel.clear(); this.sel.add(h.n); }
      const items = [...this.sel].map(n => ({ n, start: n.start, pitch: n.pitch, dur: n.dur }));
      this.drag = { mode: h.edge ? 'resize' : 'move', items, b0: this.beatAt(x), p0: this.pitchAt(y), ref: h.n, moved: false };
      if (!h.edge) this.o.onPreview(h.n.pitch);
    } else if (e.shiftKey || this.boxMode) {
      this.drag = { mode: 'box', bx0: this.beatAt(x), vy0: y + this.sc.scrollTop, x1: x, y1: y };
    } else {
      this.sel.clear();
      const p = this.pitchAt(y);
      if (p < LOW || p > HIGH) return;
      const n = { pitch: p, start: Math.max(-this.pre, this.floorB(this.beatAt(x))), dur: this.lastLen, vel: 96 };
      this.track.notes = this.track.notes || [];
      this.track.notes.push(n);
      this.sel.add(n);
      this.o.onPreview(p);
      this.drag = { mode: 'resize', items: [{ n, start: n.start, pitch: p, dur: n.dur }], b0: n.start + n.dur, p0: p, ref: n, moved: true, created: true };
    }
    this.draw();
  }
  move(e) {
    const [x, y] = this.pos(e);
    if (!this.drag) {
      const h = (x > KEYW && y > RULER) ? this.hit(x, y) : null;
      this.canvas.style.cursor = h ? (h.edge ? 'ew-resize' : 'grab') : (y < RULER ? 'text' : 'crosshair');
      this.canvas.title = y < RULER ? '點一下：移動播放線　左右拖曳：選一段（可以只播這段、複製、重複、刪除）' : '';
      return;
    }
    const d = this.drag;
    if (d.mode === 'tpan') {
      const dx = e.clientX - d.cx, dy = e.clientY - d.cy;
      if (!d.moved && Math.hypot(dx, dy) < 8) return;
      d.moved = true;
      if (this.o.isPlaying?.()) this.followHold = true;
      this.sc.scrollLeft = d.sl - dx; this.sc.scrollTop = d.st - dy;
      return;
    }
    // 拖到邊緣時自動捲動
    this._lastEv = { clientX: e.clientX, clientY: e.clientY, altKey: e.altKey, shiftKey: e.shiftKey };
    if (!this._edgeOK && this._downPt && Math.hypot(e.clientX - this._downPt[0], e.clientY - this._downPt[1]) > 4) this._edgeOK = true;
    this.edgeScroll();
    if (d.mode === 'rsel') {
      if (!d.moved && Math.abs(x - d.x0) < 4) return;
      d.moved = true;
      const b1 = this.beatAt(x);
      const sn = (b) => Math.max(-this.pre, e.altKey ? b : this.snapB(b));
      const a = sn(Math.min(d.b0, b1)), b = sn(Math.max(d.b0, b1));
      this.setRange(b - a > 1e-3 ? { a, b } : null, true);
      return;
    }
    if (d.mode === 'box') { d.x1 = x; d.y1 = y; this.draw(); return; }
    const db = this.beatAt(x) - d.b0;
    if (d.mode === 'move') {
      const dp = this.pitchAt(y) - d.p0;
      const refStart = d.items.find(i => i.n === d.ref).start;
      const shift = this.snapB(refStart + db) - refStart;
      let changedPitch = false;
      for (const it of d.items) {
        it.n.start = Math.max(-this.pre, it.start + shift);
        const np = Math.min(HIGH, Math.max(LOW, it.pitch + dp));
        if (np !== it.n.pitch) changedPitch = true;
        it.n.pitch = np;
      }
      if (changedPitch) this.o.onPreview(d.ref.pitch);
      if (Math.abs(shift) > 0 || dp) d.moved = true;
    } else if (d.mode === 'resize') {
      const min = this.snap || 0.0625;
      for (const it of d.items) {
        const end = this.snapB(it.start + it.dur + db);
        it.n.dur = Math.max(min, end - it.n.start);
      }
      d.moved = true;
    }
    this.draw();
  }
  // 拖曳中滑鼠靠近（或超出）左右、上下邊緣：畫面往那個方向捲，越靠近越快
  edgeVel() {
    const ev = this._lastEv, d = this.drag;
    if (!ev || !d || !this._edgeOK) return [0, 0];
    const r = this.canvas.getBoundingClientRect();
    const x = ev.clientX - r.left, y = ev.clientY - r.top;
    const W = this.sc.clientWidth, H = this.sc.clientHeight, Z = 36;
    const sp = (dd) => Math.min(32, 3 + dd * 0.6);
    let vx = 0, vy = 0;
    if (x < KEYW + Z) vx = -sp(KEYW + Z - x); else if (x > W - Z) vx = sp(x - (W - Z));
    if (d.mode !== 'rsel') { if (y < RULER + Z && y >= 0) vy = -sp(RULER + Z - y); else if (y < 0) vy = -sp(RULER + Z - y); else if (y > H - Z) vy = sp(y - (H - Z)); }
    if (vx < 0 && this.sc.scrollLeft <= 0) vx = 0;
    if (vx > 0 && this.sc.scrollLeft >= this.sc.scrollWidth - W - 1) vx = 0;
    if (vy < 0 && this.sc.scrollTop <= 0) vy = 0;
    if (vy > 0 && this.sc.scrollTop >= this.sc.scrollHeight - H - 1) vy = 0;
    return [vx, vy];
  }
  edgeScroll() {
    if (this._edgeRAF) return;
    const [vx, vy] = this.edgeVel();
    if (!vx && !vy) return;
    this._edgeRAF = requestAnimationFrame(() => {
      this._edgeRAF = null;
      const [ax, ay] = this.edgeVel();
      if (!ax && !ay) return;
      this.sc.scrollLeft += ax; this.sc.scrollTop += ay;
      this.move(this._lastEv);   // 用最後的滑鼠位置重新算（選取範圍、框框、音符跟著延伸）
    });
  }
  up(e) {
    const d = this.drag;
    this.drag = null;
    this._edgeOK = false;
    if (this._edgeRAF) { cancelAnimationFrame(this._edgeRAF); this._edgeRAF = null; }
    if (!d) return;
    if (d.mode === 'tpan') {
      // 長按叫出選單後放開、或用 Apple Pencil 時的手指：不新增音符
      if (!d.moved && e.type === 'pointerup' && !this.o.isLongPress?.() && !this.o.penOnly?.()) this.addNoteAt(d.x, d.y);
      return;
    }
    if (d.mode === 'rsel') {
      if (!d.moved) { this.setRange(null); this.o.onSeek(Math.max(-this.pre, this.beatAt(d.x0))); }
      else if (this.range) this.o.onSeek(this.range.a);
      return;
    }
    if (d.mode === 'box') {
      const bx1 = this.beatAt(d.x1), y0 = d.vy0 - this.sc.scrollTop;
      const b0 = Math.min(d.bx0, bx1), b1 = Math.max(d.bx0, bx1);
      const p0 = this.pitchAt(Math.max(y0, d.y1)), p1 = this.pitchAt(Math.min(y0, d.y1));
      for (const n of this.notes) if (n.start + n.dur >= b0 && n.start <= b1 && n.pitch >= p0 && n.pitch <= p1) this.sel.add(n);
      this.draw(); return;
    }
    if ((d.mode === 'resize' || d.mode === 'move') && d.moved) {
      if (d.mode === 'resize') this.lastLen = d.ref.dur;
      this.track.notes.sort((a, b) => a.start - b.start);
      this.o.onChange(true);
      this.updateSize();
    }
  }
  dbl(e) {
    const [x, y] = this.pos(e);
    const h = this.hit(x, y);
    if (h) { this.deleteNotes([h.n]); }
  }
  deleteNotes(list) {
    const s = new Set(list);
    this.track.notes = this.track.notes.filter(n => !s.has(n));
    for (const n of list) this.sel.delete(n);
    this.o.onChange(true); this.draw();
  }
  deleteSelected() { if (this.sel.size) this.deleteNotes([...this.sel]); }
  selectAll() { this.sel = new Set(this.notes); this.draw(); }
  transpose(st) {
    if (!this.sel.size) return;
    for (const n of this.sel) n.pitch = Math.min(HIGH, Math.max(LOW, n.pitch + st));
    this.o.onChange(true); this.draw();
  }
  // 觸控點一下：在那裡新增一個音符
  addNoteAt(x, y) {
    const p = this.pitchAt(y);
    if (p < LOW || p > HIGH || !this.track) return;
    this.sel.clear();
    const n = { pitch: p, start: Math.max(-this.pre, this.floorB(this.beatAt(x))), dur: this.lastLen, vel: 96 };
    this.track.notes = this.track.notes || [];
    this.track.notes.push(n);
    this.sel.add(n);
    this.o.onPreview(p);
    this.o.onChange(true); this.updateSize(); this.draw();
  }
  // 兩指手勢開始時：取消第一根手指正在做的事（拖到一半的音符回到原位、剛新增的音符拿掉）
  cancelDrag() {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.items && (d.mode === 'move' || d.mode === 'resize')) {
      if (d.created) { this.track.notes = this.track.notes.filter(n => n !== d.ref); this.sel.clear(); }
      else for (const it of d.items) { it.n.start = it.start; it.n.pitch = it.pitch; it.n.dur = it.dur; }
    }
    if (this._edgeRAF) { cancelAnimationFrame(this._edgeRAF); this._edgeRAF = null; }
    this.draw();
  }
  // 選一段時間：這段裡（開頭落在這段）的音符會自動被選取
  inRange(n, r = this.range) { return !!r && n.start >= r.a - 1e-6 && n.start < r.b - 1e-6; }
  setRange(r, selectNotes = false) {
    this.range = r;
    if (r && selectNotes) this.sel = new Set(this.notes.filter(n => this.inRange(n, r)));
    this.o.onRange?.(r);
    this.draw();
  }
  // 刪除：有選一段時，刪掉這段裡的音符；ripple = 後面的往前補
  deleteRange(ripple) {
    const r = this.range;
    if (!r || !this.track) return 0;
    const span = r.b - r.a;
    const gone = this.notes.filter(n => this.inRange(n, r));
    this.track.notes = this.notes.filter(n => !this.inRange(n, r));
    if (ripple) for (const n of this.track.notes) if (n.start >= r.b - 1e-6) n.start = +(n.start - span).toFixed(6);
    this.sel.clear();
    this.o.onChange(true);
    this.setRange(ripple ? null : r);
    this.updateSize();
    return gone.length;
  }
  copy() {
    const r = this.range;
    const list = r ? this.notes.filter(n => this.inRange(n, r)) : [...this.sel];
    if (!list.length && !r) return 0;
    // 有選一段：以這段的開頭為準（前面的休止也會保留），長度就是這段的長度
    const s0 = r ? r.a : Math.min(...list.map(n => n.start));
    const e0 = r ? r.b : Math.max(...list.map(n => n.start + n.dur));
    PianoRoll.clipboard = { span: e0 - s0, fromRange: !!r, notes: list.map(n => ({ pitch: n.pitch, off: n.start - s0, dur: n.dur, vel: n.vel || 96 })) };
    return list.length || -1;
  }
  pasteAt(beat) {
    const cb = PianoRoll.clipboard;
    if (!cb || !this.track) return 0;
    this.track.notes = this.track.notes || [];
    this.sel.clear();
    for (const c of cb.notes) {
      const n = { pitch: c.pitch, start: beat + c.off, dur: c.dur, vel: c.vel };
      this.track.notes.push(n); this.sel.add(n);
    }
    this.track.notes.sort((a, b) => a.start - b.start);
    this.o.onChange(true); this.updateSize();
    return cb.notes.length;
  }
  duplicate() {
    const r = this.range;
    if (r) {
      // 接在這段後面，選取範圍也跟著移過去，再按一次就再接一次
      this.copy();
      const span = r.b - r.a;
      const n = this.pasteAt(r.b);
      this.setRange({ a: r.b, b: r.b + span });
      return n || -1;
    }
    if (!this.sel.size) return 0;
    const list = [...this.sel];
    const s0 = Math.min(...list.map(n => n.start));
    this.copy();
    const q = this.snap || 0.25;
    const span = Math.max(q, Math.ceil(PianoRoll.clipboard.span / q - 1e-6) * q);
    return this.pasteAt(s0 + span);
  }
  // 對齊拍子：先預覽（舊位置淡淡留著），按套用才真的改
  quantizeTargets() { return this.sel.size ? [...this.sel] : [...this.notes]; }
  previewQuantize(opts) {
    const list = this.quantizeTargets();
    if (!list.length) { this.qPreview = null; this.draw(); return null; }
    const q = quantizeNotes(list, opts);
    this.qPreview = { map: new Map(q.result.map(r => [r.src, r])), notes: q.notes, list, opts };
    this.draw();
    return { total: list.length, removed: q.result.filter(r => r.removed).length, moved: q.result.filter(r => !r.removed && (Math.abs(r.start - r.src.start) > 1e-3 || Math.abs(r.dur - r.src.dur) > 1e-3)).length };
  }
  cancelQuantize() { this.qPreview = null; this.draw(); }
  applyQuantize() {
    const p = this.qPreview;
    if (!p || !this.track) return 0;
    const old = new Set(p.list);
    this.track.notes = this.notes.filter(n => !old.has(n)).concat(p.notes).sort((a, b) => a.start - b.start);
    const wasSel = this.sel.size > 0;
    this.sel.clear();
    if (wasSel) for (const n of p.notes) this.sel.add(n);
    this.qPreview = null;
    this.o.onChange(true); this.updateSize();
    return p.notes.length;
  }

  draw() {
    const g = this.g, W = this.sc.clientWidth, H = this.sc.clientHeight;
    if (!W) return;
    const css = getComputedStyle(document.documentElement);
    const col = (v) => css.getPropertyValue(v).trim();
    g.clearRect(0, 0, W, H);
    g.fillStyle = col('--pr-bg'); g.fillRect(0, 0, W, H);
    // 列（黑鍵較暗）
    const pTop = this.pitchAt(RULER), pBot = this.pitchAt(H);
    for (let p = Math.min(HIGH, pTop); p >= Math.max(LOW, pBot); p--) {
      const y = this.yOf(p);
      if (BLACK.has(p % 12)) { g.fillStyle = col('--pr-black'); g.fillRect(KEYW, y, W, ROW); }
      if (p % 12 === 0) { g.fillStyle = col('--pr-c-row'); g.fillRect(KEYW, y + ROW - 1, W, 1); }
    }
    // 直線：拍、小節
    const bpb = this.o.beatsPerBar();
    const pre = this.pre;
    const b0 = Math.max(-pre, Math.floor(this.beatAt(KEYW))), b1 = Math.ceil(this.beatAt(W));
    const mod = (a, m) => ((a % m) + m) % m;
    if (pre) {
      const xa = Math.max(KEYW, this.xOf(-pre)), xb = this.xOf(0);
      if (xb > KEYW) { g.fillStyle = 'rgba(242,179,91,0.05)'; g.fillRect(xa, RULER, xb - xa, H); }
    }
    // 每一拍交錯底色（像斑馬線），一眼就看得出音符在第幾拍
    g.fillStyle = col('--pr-beat-alt');
    for (let b = b0; b <= b1; b++) {
      if (mod(b, 2) !== 1) continue;
      const xa = Math.max(KEYW, this.xOf(b)), xb = this.xOf(b + 1);
      if (xb > xa) g.fillRect(xa, RULER, xb - xa, H);
    }
    const sub = this.snap && this.snap * this.pxBeat >= 8 ? this.snap : 0;
    if (sub) {
      // 三連音格線用淡紫色，一眼就看得出來
      g.fillStyle = isTriplet(sub) ? 'rgba(169,139,245,0.32)' : col('--pr-line');
      for (let i = Math.ceil(b0 / sub - 1e-6); i * sub <= b1 + 1e-6; i++) { const x = Math.round(this.xOf(i * sub)); g.fillRect(x, RULER, 1, H); }
    }
    // 拍線（中等）、小節線（最亮、2px）
    for (let b = b0; b <= b1; b++) {
      const x = Math.round(this.xOf(b));
      if (x < KEYW) continue;
      const bar = mod(b, bpb) === 0;
      g.fillStyle = b === 0 ? col('--accent') : bar ? col('--pr-bar') : col('--pr-line-strong');
      g.fillRect(x, RULER, bar ? 2 : 1, H);
    }
    // 原始音高曲線（轉音符時抓到的實際音高，用來對照有沒有轉錯）
    const curve = this.o.getCurve ? this.o.getCurve() : null;
    if (curve?.length) {
      g.strokeStyle = 'rgba(120,200,255,0.75)'; g.lineWidth = 1.5;
      for (const seg of curve) {
        g.beginPath();
        let pen = false;
        for (let i = 0; i < seg.data.length; i++) {
          const m = seg.data[i];
          if (m == null) { pen = false; continue; }
          const x = this.xOf(this.o.secToBeat(seg.start + i * seg.step));
          if (x < KEYW - 20 || x > W + 20) { pen = false; continue; }
          const y = RULER + (HIGH - m) * ROW + ROW / 2 - this.sc.scrollTop;
          pen ? g.lineTo(x, y) : g.moveTo(x, y);
          pen = true;
        }
        g.stroke();
      }
    }
    // 選的一段時間（藍色）
    if (this.range) {
      const xa = Math.max(KEYW, this.xOf(this.range.a)), xb = this.xOf(this.range.b);
      if (xb > KEYW) {
        g.fillStyle = 'rgba(92,200,240,0.10)'; g.fillRect(xa, RULER, xb - xa, H);
        g.fillStyle = 'rgba(92,200,240,0.8)';
        if (this.xOf(this.range.a) >= KEYW) g.fillRect(Math.round(xa), RULER, 1, H);
        g.fillRect(Math.round(xb), RULER, 1, H);
      }
    }
    // 對齊拍子預覽：舊的位置畫成淡淡的虛線框，要被清掉的碎音畫成紅色
    const qp = this.qPreview;
    if (qp) {
      g.setLineDash([3, 3]); g.lineWidth = 1;
      for (const [n, r] of qp.map) {
        const x0 = this.xOf(n.start), x1 = this.xOf(n.start + n.dur), y = this.yOf(n.pitch);
        if (x1 < KEYW || x0 > W || y + ROW < RULER || y > H) continue;
        g.strokeStyle = r.removed ? 'rgba(255,110,120,0.95)' : 'rgba(255,255,255,0.35)';
        if (r.removed) { g.fillStyle = 'rgba(255,110,120,0.18)'; g.fillRect(x0 + 1, y + 1, Math.max(3, x1 - x0 - 2), ROW - 2); }
        g.strokeRect(x0 + 1.5, y + 1.5, Math.max(3, x1 - x0 - 3), ROW - 3);
      }
      g.setLineDash([]);
    }
    // 音符
    for (const n0 of this.notes) {
      const pr = qp?.map.get(n0);
      if (pr?.removed) continue;
      const n = pr ? { pitch: n0.pitch, start: pr.start, dur: pr.dur, vel: n0.vel } : n0;
      const x0 = this.xOf(n.start), x1 = this.xOf(n.start + n.dur), y = this.yOf(n.pitch);
      if (x1 < KEYW || x0 > W || y + ROW < RULER || y > H) continue;
      const selected = this.sel.has(n0);
      g.fillStyle = selected ? col('--note-sel') : col('--note');
      g.globalAlpha = 0.55 + 0.45 * (n.vel || 96) / 127;
      roundRect(g, x0 + 1, y + 1, Math.max(3, x1 - x0 - 2), ROW - 2, 3); g.fill();
      g.globalAlpha = 1;
      if (selected) { g.strokeStyle = col('--note-sel-border'); g.lineWidth = 1.5; g.stroke(); }
      if (x1 - x0 > 30) { g.fillStyle = '#fff'; g.font = '10px system-ui'; g.fillText(noteName(n.pitch), x0 + 4, y + ROW - 3); }
    }
    // 框選
    if (this.drag?.mode === 'box') {
      const d = this.drag;
      g.strokeStyle = col('--accent'); g.setLineDash([4, 3]); g.lineWidth = 1;
      const bx = this.xOf(d.bx0), by = d.vy0 - this.sc.scrollTop;
      g.strokeRect(Math.min(bx, d.x1), Math.min(by, d.y1), Math.abs(d.x1 - bx), Math.abs(d.y1 - by));
      g.setLineDash([]);
    }
    // 鍵盤
    for (let p = Math.min(HIGH, pTop); p >= Math.max(LOW, pBot); p--) {
      const y = this.yOf(p);
      const blk = BLACK.has(p % 12);
      g.fillStyle = blk ? '#24262C' : '#E8E6E1';
      g.fillRect(0, y, KEYW, ROW);
      g.fillStyle = '#0B0C0F'; g.fillRect(0, y + ROW - 1, KEYW, 1);
      if (p % 12 === 0) { g.fillStyle = '#555'; g.font = '10px system-ui'; g.fillText(noteName(p), 6, y + ROW - 3); }
    }
    g.fillStyle = col('--pr-line-strong'); g.fillRect(KEYW - 1, RULER, 1, H);
    // 尺規
    g.fillStyle = col('--panel-2'); g.fillRect(0, 0, W, RULER);
    g.fillStyle = col('--muted'); g.font = '11px system-ui';
    // 細分格的小刻度
    if (sub && sub * this.pxBeat >= 12) {
      g.fillStyle = 'rgba(255,255,255,0.22)';
      for (let i = Math.ceil(b0 / sub - 1e-6); i * sub <= b1 + 1e-6; i++) { const x = Math.round(this.xOf(i * sub)); if (x >= KEYW) g.fillRect(x, RULER - 3, 1, 3); }
    }
    for (let b = b0; b <= b1; b++) {
      const x = this.xOf(b);
      if (x < KEYW - 2) continue;
      const beatIn = mod(b, bpb);
      if (beatIn) {
        // 每一拍：小刻度＋小數字（2、3、4）
        g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(Math.round(x), RULER - 6, 1, 6);
        if (this.pxBeat >= 26) { g.font = '9px system-ui'; g.fillText(String(beatIn + 1), x + 3, RULER - 4); g.font = '11px system-ui'; }
        g.fillStyle = col('--muted');
        continue;
      }
      g.fillStyle = 'rgba(255,255,255,0.5)';
      g.fillRect(Math.round(x), 0, 2, RULER);
      if (b < 0) { g.fillStyle = col('--accent'); g.fillText('預備拍', x + 5, 12); }
      else { g.fillStyle = col('--text-2'); g.font = '600 11px system-ui'; g.fillText(String(b / bpb + 1), x + 5, 12); g.font = '11px system-ui'; }
      g.fillStyle = col('--muted');
    }
    // 拖曳音符時：對齊線＋位置
    const d = this.drag;
    if (d?.ref && (d.mode === 'move' || d.mode === 'resize')) {
      const n = d.ref, xs = this.xOf(n.start), xe = this.xOf(n.start + n.dur);
      g.fillStyle = col('--accent');
      if (xs >= KEYW) g.fillRect(Math.round(xs), 0, 1, H);
      if (xe >= KEYW) g.fillRect(Math.round(xe), 0, 1, H);
      const bb = d.mode === 'move' ? n.start : n.start + n.dur;
      const bar = Math.floor(bb / bpb + 1e-6), beat = +(bb - bar * bpb + 1).toFixed(2);
      const label = bb < -1e-6 ? '預備拍' : `${bar + 1} 小節 ${beat} 拍`;
      const lx = Math.max(KEYW + 2, (d.mode === 'move' ? xs : xe) + 4);
      g.font = '600 11px system-ui';
      const tw = g.measureText(label).width + 10;
      g.fillStyle = 'rgba(20,21,26,0.92)'; g.fillRect(lx, 2, tw, RULER - 4);
      g.fillStyle = col('--accent'); g.fillText(label, lx + 5, 14);
      g.font = '11px system-ui';
    }
    if (this.range) {
      const xa = Math.max(KEYW, this.xOf(this.range.a)), xb = this.xOf(this.range.b);
      if (xb > KEYW) { g.fillStyle = 'rgba(92,200,240,0.35)'; g.fillRect(xa, 0, xb - xa, RULER); }
    }
    g.fillStyle = col('--panel-2'); g.fillRect(0, 0, KEYW, RULER);
    // 播放線
    const ph = this.o.getPlayhead();
    if (ph != null) {
      const x = this.xOf(ph);
      if (x >= KEYW) { g.fillStyle = col('--playhead'); g.fillRect(Math.round(x), 0, 2, H); }
    }
  }
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  g.lineTo(x + r, y + h); g.quadraticCurveTo(x, y + h, x, y + h - r);
  g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y); g.closePath();
}
