// 觸控操作（iPad／iPhone）：一指拖空白處＝捲動、兩指＝捲動＋縮放、長按＝右鍵選單
// 用滑鼠時這些都不會觸發，電腦版不受影響。

export const isTouch = (e) => e && e.pointerType === 'touch';
export const gesture = { on: false, lpFired: false };

// 一指在空白處：拖動＝捲動畫面，沒拖動就放開＝點一下（onTap）
export function touchPan(e, el, scroller, onTap) {
  const x0 = e.clientX, y0 = e.clientY, sl = scroller.scrollLeft, st = scroller.scrollTop;
  let moved = false;
  el.setPointerCapture?.(e.pointerId);
  const move = (ev) => {
    if (ev.pointerId !== e.pointerId || gesture.on) return;
    const dx = ev.clientX - x0, dy = ev.clientY - y0;
    if (!moved && Math.hypot(dx, dy) < 8) return;
    moved = true;
    scroller.scrollLeft = sl - dx;
    scroller.scrollTop = st - dy;
  };
  const up = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
    if (!moved && !gesture.on && !gesture.lpFired && ev.type === 'pointerup') onTap?.();
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
}

// 兩指：捲動＋縮放。第二根手指放下時，取消第一根手指正在做的事（cancel）
export function touchSurface(scroller, { zoom, cancel } = {}) {
  const pts = new Map();
  let base = null;
  const center = () => { const a = [...pts.values()]; return { x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2, d: Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) }; };
  scroller.addEventListener('pointerdown', (e) => {
    if (!isTouch(e)) return;
    pts.set(e.pointerId, { id: e.pointerId, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, target: e.target });
    if (pts.size === 2) {
      gesture.on = true;
      const [first] = [...pts.entries()];
      try { cancel?.(first[1]); } catch {}
      const c = center();
      base = { ...c, sl: scroller.scrollLeft, st: scroller.scrollTop };
      e.stopPropagation(); e.preventDefault();
    } else if (pts.size > 2) { e.stopPropagation(); }
  }, true);
  scroller.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    const p = pts.get(e.pointerId); p.x = e.clientX; p.y = e.clientY;
    if (!gesture.on || pts.size < 2 || !base) return;
    e.stopPropagation();
    const c = center();
    scroller.scrollLeft = base.sl - (c.x - base.x);
    scroller.scrollTop = base.st - (c.y - base.y);
    const r = c.d / (base.d || 1);
    if (zoom && (r > 1.12 || r < 0.89)) {
      zoom(r, c.x);
      Object.assign(base, center(), { sl: scroller.scrollLeft + 0, st: scroller.scrollTop });
      base.x = c.x; base.y = c.y;
    }
  }, true);
  const end = (e) => {
    if (!e.isTrusted || !pts.has(e.pointerId)) return;   // 程式自己送出的「放開」（取消第一指）不算
    pts.delete(e.pointerId);
    if (gesture.on) {
      e.stopPropagation();
      if (pts.size === 0) setTimeout(() => { gesture.on = false; }, 0);
      base = null;
    }
  };
  scroller.addEventListener('pointerup', end, true);
  scroller.addEventListener('pointercancel', end, true);
}

// 長按＝右鍵選單（iPad 沒有右鍵）；長按按鈕＝顯示這個按鈕的說明（iPad 沒有滑鼠移過去的提示）
let tipEl = null;
function showTip(el) {
  hideTip();
  const text = el.getAttribute('title') || el.getAttribute('aria-label');
  if (!text) return false;
  tipEl = document.createElement('div');
  tipEl.className = 'tipbubble';
  tipEl.textContent = text;
  document.body.appendChild(tipEl);
  const r = el.getBoundingClientRect(), w = tipEl.offsetWidth, h = tipEl.offsetHeight;
  let x = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2));
  let y = r.top - h - 8; if (y < 8) y = r.bottom + 8;
  tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px';
  setTimeout(hideTip, 3500);
  return true;
}
function hideTip() { tipEl?.remove(); tipEl = null; }
export function enableLongPress() {
  let timer = 0, start = null;
  document.addEventListener('pointerdown', (e) => {
    gesture.lpFired = false;
    hideTip();
    if (!isTouch(e)) return;
    const ctl = e.target.closest?.('button, select, input[type=range], .tbtn');
    // 自己處理長按的地方（音軌名稱區）；裡面的按鈕還是可以長按看說明
    if (!ctl && e.target.closest?.('[data-own-longpress]')) return;
    start = { x: e.clientX, y: e.clientY, target: e.target, ctl };
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!start || gesture.on) return;
      if (start.ctl) { if (showTip(start.ctl)) { gesture.lpFired = true; gesture.lpAt = Date.now(); } start = null; return; }
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: start.x, clientY: start.y });
      gesture.lpFired = true; gesture.lpAt = Date.now();
      start.target.dispatchEvent(ev);
      navigator.vibrate?.(10);
      window.studioNative?.haptic?.();
      start = null;
    }, 550);
  }, true);
  document.addEventListener('pointermove', (e) => { if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) { clearTimeout(timer); start = null; } }, true);
  const stop = () => { clearTimeout(timer); start = null; };
  document.addEventListener('pointerup', stop, true);
  // iPad 長按時系統可能把觸控「取消」：手指沒移動的話，長按照樣算數（計時器不取消）
  document.addEventListener('pointercancel', (e) => { if (!start || gesture.on) stop(); }, true);
  // 擋掉 iPad 自己的長按動作（放大鏡、選字），按鈕和輸入框照常
  if (document.body.classList.contains('ios')) document.addEventListener('touchstart', (e) => {
    if (e.touches.length === 1 && e.target.closest?.('.hdr, .lane, #rollScroller, #ruler, #chordLane, #secLane') && !e.target.closest('button, input, select, a')) e.preventDefault();
  }, { passive: false });
  // 長按看完說明（或叫出選單）之後放開，不要順便按到那個按鈕
  document.addEventListener('click', (e) => {
    if (gesture.lpFired && Date.now() - (gesture.lpAt || 0) < 3000) { e.stopPropagation(); e.preventDefault(); gesture.lpFired = false; }
  }, true);
}
