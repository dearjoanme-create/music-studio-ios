import { Engine, INSTRUMENTS, INST_BY_NAME, computePeaks, encodeWav, isDrumKit } from './engine.js?v=2.7';
import { generateDrums, previewLanes, DRUM_STYLES, DRUM_KITS, melodyBars } from './drummer.js?v=2.7';
import { PianoRoll } from './pianoroll.js?v=2.7';
import { quantizeNotes, parseGrid, GRID_OPTIONS } from './quantize.js?v=2.7';
import { rankKeys, harmonize, arrangeV2, chordFit, suggestChords, keyLabel } from './arranger.js?v=2.7';
import { touchSurface, touchPan, enableLongPress, gesture } from './touch.js?v=2.7';
const IS_IOS = !!window.STUDIO_IOS;
import { FX_DEFAULT, TRACK_PRESETS, MASTER_MODES, suggestPreset, createReverb, buildTrackChain, buildMaster, clipFadeNode, scheduleAuto, autoValueAt, arpeggiate, ARP_MODES, ARP_RATES } from './mix.js?v=2.7';
import { parseChord, voiceChord, detectKey, keyName, keySymbol, diatonicChords, quickHarmonize, arrange, STYLES, PART_LABEL, NOTE_NAMES } from './music.js?v=2.7';

const $ = (id) => document.getElementById(id);
const engine = new Engine();
// 叫醒聲音；叫不醒（iOS 把聲音暫停了）就提示點一下畫面
let wakeWarned = 0;
async function wakeAudio() {
  const ok = await engine.ensureRunning();
  if (!ok && Date.now() - wakeWarned > 8000) { wakeWarned = Date.now(); toast('聲音被系統暫停了，請再點一下畫面或琴鍵就會恢復。', 'err', 6000); }
  return ok;
}
// 手指一碰到畫面（或按鍵）就順便叫醒聲音：iOS 只在使用者手勢的當下允許開始出聲
for (const ev of ['pointerdown', 'touchend', 'keydown']) document.addEventListener(ev, () => engine.unlock(), { capture: true, passive: true });
document.addEventListener('visibilitychange', () => { if (!document.hidden) engine.unlock(); });
// 兩指點一下＝復原、三指點一下＝重做（跟 Procreate 等 iPad App 一樣）；彈觸控鋼琴時不算
{
  const pts = new Map(); let maxN = 0, t0 = 0, bad = false;
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    if (!pts.size) { maxN = 0; t0 = performance.now(); bad = false; }
    if (e.target.closest?.('#typingPanel, input, select, .modal, .menu')) bad = true;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    maxN = Math.max(maxN, pts.size);
  }, true);
  document.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId);
    if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 14) bad = true;
  }, true);
  const end = (e) => {
    if (!e.isTrusted || !pts.delete(e.pointerId) || pts.size) return;
    if (bad || e.type === 'pointercancel' || performance.now() - t0 > 350 || S.recording) return;
    if (maxN === 2 && S.undo.length) { undo(); toast('↶ 已復原（兩指點一下）', '', 1300); }
    else if (maxN === 3 && S.redo.length) { redo(); toast('↷ 已重做（三指點一下）', '', 1300); }
  };
  document.addEventListener('pointerup', end, true);
  document.addEventListener('pointercancel', end, true);
}
// Apple Pencil：第一次用筆就切換成「筆畫音符、手指移動畫面」
document.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'pen' || S.penSeen) return;
  S.penSeen = true;
  toast('偵測到 Apple Pencil：之後在音符編輯器裡用筆新增、拖曳音符；手指只用來移動和縮放畫面，不會誤加音符。', 'ok', 7000);
}, true);
const S = {
  projects: [], pid: null, proj: null, settings: {},
  pxSec: 60, playhead: 0,
  playing: false, recording: null, playSoloId: null,
  armedId: null, input: null, meterRaf: 0,
  selectedId: null, selIds: new Set(), editorId: null,
  buffers: new Map(),      // 檔名 → { buffer, peaks }
  undo: [], redo: [], lastSnap: '',
  saveTimer: 0, dirty: false,
  sched: null, dragInfo: null, hpShown: false, selClip: null,
};
const LANE_H = IS_IOS ? 113 : 89, ROW_H = IS_IOS ? 114 : 90, RULER_H = 30, META_H = 27;   // iPad 的音軌高一點：按鈕要給手指按
const TRACK_COLORS = ['#5CC8F0', '#A98BF5', '#F2B35B', '#5DD39E', '#FF7A90', '#8FB3FF', '#E3CF6E'];
// 舊版的顏色 → 新版的顏色（v2.3 換新介面）
const OLD_COLORS = { '#5aa0e6': '#5CC8F0', '#c78be8': '#A98BF5', '#e8a54b': '#F2B35B', '#6cc49a': '#5DD39E', '#e57d8c': '#FF7A90', '#8fb3ff': '#8FB3FF', '#d9c36a': '#E3CF6E' };
const svg = (d, size = 14, extra = '') => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
const ICON_PLAY = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15l12.5-7.5L7 4.5Z"></path></svg>';
const ICON_STOP = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2"></rect></svg>';
const IC = {
  speaker: svg('<path d="M11 5 6 9H2v6h4l5 4V5Z"></path><path d="M15.5 8.5a5 5 0 0 1 0 7"></path>'),
  muted: svg('<path d="M11 5 6 9H2v6h4l5 4V5Z"></path><path d="m22 9-6 6M16 9l6 6"></path>'),
  phones: svg('<path d="M3 18v-6a9 9 0 0 1 18 0v6"></path><path d="M21 19a2 2 0 0 1-2 2h-1v-6h3ZM3 19a2 2 0 0 0 2 2h1v-6H3Z"></path>'),
  more: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"></circle><circle cx="12" cy="12" r="1.8"></circle><circle cx="19" cy="12" r="1.8"></circle></svg>',
  pencil: svg('<path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path>', 12),
  grip: '<svg aria-hidden="true" width="10" height="16" viewBox="0 0 10 16" fill="currentColor"><circle cx="3" cy="3" r="1.3"></circle><circle cx="7" cy="3" r="1.3"></circle><circle cx="3" cy="8" r="1.3"></circle><circle cx="7" cy="8" r="1.3"></circle><circle cx="3" cy="13" r="1.3"></circle><circle cx="7" cy="13" r="1.3"></circle></svg>',
  notes: svg('<path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle>', 13),
  wand: svg('<path d="M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8 19 13M17.8 6.2 19 5M3 21l9-9M12.2 6.2 11 5"></path>', 12),
  sliders: svg('<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"></path>', 13),
};
// 音軌左邊的小標籤（兩個字母）
function trackTag(t) {
  if (t.source === 'drummer' || (t.source === 'ai' && t.role === 'drums')) return 'DR';
  if (t.type === 'audio') return ({ violin: 'VN', voice: 'VO', hum: 'HM', piano: 'PN', other: 'MC' })[t.kind] || 'MC';
  if (t.source === 'ai') return ({ keys: 'KY', bass: 'BS', pad: 'PD' })[t.role] || 'AI';
  if (t.source === 'usb') return 'KB';
  return 'MI';
}
document.getElementById('btnPlay').innerHTML = ICON_PLAY;
const KINDS = {
  violin: { label: '🎻 小提琴', name: '小提琴', icon: '🎻', conv: 'violin', inst: 'violin' },
  voice: { label: '🎤 人聲', name: '人聲', icon: '🎤', conv: 'voice', inst: 'flute' },
  hum: { label: '🎵 哼唱', name: '哼唱', icon: '🎵', conv: 'voice', inst: 'flute' },
  piano: { label: '🎹 鋼琴（用麥克風錄）', name: '鋼琴', icon: '🎹', conv: 'other', inst: 'acoustic_grand_piano' },
  other: { label: '✏️ 其他（自己取名）', name: '錄音', icon: '🎙', conv: 'other', inst: 'flute' },
};

// ------------------------------------------------------------ 小工具
const uid = () => Math.random().toString(36).slice(2, 10);
const spb = () => 60 / S.proj.bpm;                    // 每拍秒數（歌曲開頭的速度）
const bpb = () => S.proj.timeSig[0];                  // 每小節拍數
// 速度表：歌曲中途可以換速度（只在小節線上換）。S.proj.tempos = [{ bar: 從 0 開始的小節, bpm }]
let _tmKey = '', _tm = null;
function tempoMap() {
  const key = S.proj.bpm + '|' + bpb() + '|' + JSON.stringify(S.proj.tempos || []);
  if (key === _tmKey) return _tm;
  const segs = [{ beat: 0, sec: 0, spb: 60 / S.proj.bpm }];
  const ch = [...(S.proj.tempos || [])].filter(x => x.bar > 0 && x.bpm >= 20).sort((a, b) => a.bar - b.bar);
  for (const c of ch) {
    const last = segs[segs.length - 1], beat = c.bar * bpb();
    if (beat <= last.beat) { last.spb = 60 / c.bpm; continue; }
    segs.push({ beat, sec: last.sec + (beat - last.beat) * last.spb, spb: 60 / c.bpm });
  }
  _tmKey = key; _tm = segs;
  return segs;
}
function beatToSec(b) {
  const m = tempoMap();
  if (b <= 0 || m.length === 1) return b * m[0].spb;
  let i = m.length - 1; while (i > 0 && m[i].beat > b) i--;
  return m[i].sec + (b - m[i].beat) * m[i].spb;
}
function secToBeat(s) {
  const m = tempoMap();
  if (s <= 0 || m.length === 1) return s / m[0].spb;
  let i = m.length - 1; while (i > 0 && m[i].sec > s) i--;
  return m[i].beat + (s - m[i].sec) / m[i].spb;
}
const bpmAtBeat = (b) => { const m = tempoMap(); let i = m.length - 1; while (i > 0 && m[i].beat > b) i--; return Math.round(600 / m[i].spb) / 10; };
const preSec = () => (S.settings.count_in ? beatToSec(bpb()) : 0); // 「預備拍」開著時，第 1 小節前面多一小節
const X = (sec) => (sec + preSec()) * S.pxSec;        // 時間 → 音軌上的 x
const SEC = (x) => x / S.pxSec - preSec();            // 音軌上的 x → 時間
const mod = (a, m) => ((a % m) + m) % m;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const modeSound = () => (S.settings.metro_mode || 'both') !== 'visual';
const modeVisual = () => (S.settings.metro_mode || 'both') !== 'sound';

// iPad 上把電腦用語換成觸控用語（提示、說明文字都會經過這裡）
const IOS_TEXT = [
  [/按 Delete（或按右鍵）就會刪除/g, '長按它選「刪除」'],
  [/（(?:按\s*)?(?:Ctrl|Shift|Home|空白鍵|Delete|Enter)[^）]*）/g, ''],
  [/（[ERS]）/g, ''],
  [/按\s*Ctrl\s*\+\s*Z/g, '按 ↶'], [/Ctrl\s*\+\s*Z/g, '↶'],
  [/Shift\s*\+\s*拖曳框選/g, '「⬚ 框選」模式拖曳'], [/・Shift\+拖曳框選/g, '・用「⬚ 框選」選好幾個'],
  [/雙擊刪除/g, '長按可以刪除'], [/在點上按右鍵刪除/g, '長按點可以刪除'], [/按右鍵/g, '長按'], [/右鍵/g, '長按'],
  [/用滑鼠點/g, '用手指點'], [/滑鼠也可以直接點琴鍵。/g, ''],
];
function iosText(s) {
  if (!IS_IOS || !s) return s;
  for (const [a, b] of IOS_TEXT) s = s.replace(a, b);
  return s;
}
function iosFixDom(root) {
  if (!IS_IOS || !root) return;
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) { const v = iosText(n.nodeValue); if (v !== n.nodeValue) n.nodeValue = v; }
  root.querySelectorAll?.('[title]').forEach(el => { const v = iosText(el.title); if (v !== el.title) el.title = v; });
}
// 提示訊息：提到「復原」的，直接附一個「↶ 復原」按鈕（只在這之後沒有別的修改時才有效）
function toast(msg, type = '', ms = 4200) {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  const canUndo = /Ctrl\+Z|↶ 復原/.test(msg) && S.undo?.length;
  const span = document.createElement('span');
  span.textContent = iosText(msg);
  el.appendChild(span);
  if (canUndo) {
    const depth = S.undo.length;
    const b = document.createElement('button');
    b.className = 'toast-undo'; b.textContent = '↶ 復原';
    b.onclick = () => {
      el.remove();
      if (S.undo.length === depth) undo();
      else toast('這之後又有新的修改了，請用上方的 ↶ 一步一步復原。', '', 4000);
    };
    el.appendChild(b);
    ms = Math.max(ms, 6000);
  }
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}
engine.onWarn = (m) => toast(m, 'err', 7000);

function busy(text) {
  if (text) { $('busyText').textContent = text; $('busy').hidden = false; }
  else $('busy').hidden = true;
}

// alt：第三個按鈕（例如「整軌刪除」），按下去會回傳 'alt'
function dialog(text, { input = null, okText = '確定', cancel = true, alt = null } = {}) {
  return new Promise((res) => {
    $('dlgText').textContent = text;
    const inp = $('dlgInput');
    inp.hidden = input == null;
    if (input != null) inp.value = input;
    $('dlgOk').textContent = okText;
    $('dlgCancel').hidden = !cancel;
    $('dlgAlt').hidden = !alt;
    if (alt) $('dlgAlt').textContent = alt;
    $('dialog').hidden = false;
    if (input != null) setTimeout(() => { inp.focus(); inp.select(); }, 30);
    // 沒有輸入框時：Enter = 確定，Esc = 取消
    const key = (e) => {
      if (input != null) return;
      if (e.key === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); done(true); }
      else if (e.key === 'Escape' && cancel) { e.preventDefault(); e.stopImmediatePropagation(); done(false); }
    };
    document.addEventListener('keydown', key, true);
    const done = (v) => {
      $('dialog').hidden = true;
      $('dlgOk').onclick = $('dlgCancel').onclick = $('dlgAlt').onclick = inp.onkeydown = null;
      document.removeEventListener('keydown', key, true);
      res(v);
    };
    $('dlgOk').onclick = () => done(input != null ? inp.value : true);
    $('dlgCancel').onclick = () => done(input != null ? null : false);
    $('dlgAlt').onclick = () => done('alt');
    inp.onkeydown = (e) => { if (e.key === 'Enter') done(inp.value); if (e.key === 'Escape') done(null); };
  });
}

async function api(path, opts = {}) {
  const r = await fetch(path, opts);
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).detail || msg; } catch {}
    throw new Error(msg);
  }
  const ct = r.headers.get('content-type') || '';
  return ct.includes('json') ? r.json() : r;
}
const jsonOpts = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

function showMenu(x, y, items) {
  const m = $('menu');
  m.innerHTML = '';
  for (const it of items) {
    if (!it) continue;
    const b = document.createElement('button');
    b.textContent = it.label;
    if (it.danger) b.className = 'danger';
    b.onclick = () => { m.hidden = true; it.action(); };
    m.appendChild(b);
  }
  m.hidden = false;
  placePopup(m, x, y);
}
function placePopup(el, x, y) {
  const r = el.getBoundingClientRect();
  el.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
  el.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
}
document.addEventListener('pointerdown', (e) => {
  if (!$('menu').contains(e.target)) $('menu').hidden = true;
  if (!$('metroPanel').contains(e.target) && e.target !== $('btnMetro')) $('metroPanel').hidden = true;
});

// ------------------------------------------------------------ 存檔、復原
function commit(undoable = true) {
  refitDrummers();
  const snap = JSON.stringify(S.proj);
  if (undoable && snap !== S.lastSnap) {
    S.undo.push(S.lastSnap);
    if (S.undo.length > 80) S.undo.shift();
    S.redo = [];
  }
  S.lastSnap = snap;
  scheduleSave();
  updateUndoButtons();
}
function scheduleSave() {
  S.dirty = true;
  setSaveState('儲存中…');
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(saveNow, 600);
}
async function saveNow() {
  if (!S.pid || !S.dirty) return;
  S.dirty = false;
  try {
    await api(`/api/projects/${S.pid}`, jsonOpts('PUT', S.proj));
    setSaveState(S.dirty ? '儲存中…' : '已儲存');
  } catch (e) {
    S.dirty = true;
    setSaveState('儲存失敗', true);
    clearTimeout(S.saveTimer);
    S.saveTimer = setTimeout(saveNow, 3000);
  }
}
function setSaveState(t, err = false) { const el = $('saveState'); el.textContent = t; el.classList.toggle('err', err); }
window.addEventListener('beforeunload', () => {
  if (S.dirty && S.pid) fetch(`/api/projects/${S.pid}`, { ...jsonOpts('PUT', S.proj), keepalive: true });
});
function undo() {
  if (!S.undo.length || S.recording) return;
  S.redo.push(S.lastSnap);
  S.lastSnap = S.undo.pop();
  S.proj = JSON.parse(S.lastSnap);
  afterHistory();
}
function redo() {
  if (!S.redo.length || S.recording) return;
  S.undo.push(S.lastSnap);
  S.lastSnap = S.redo.pop();
  S.proj = JSON.parse(S.lastSnap);
  afterHistory();
}
function afterHistory() {
  roll.sel.clear();
  if (!$('quantPanel').hidden) closeQuantPanel();
  for (const id of [...S.selIds]) if (!getTrack(id)) S.selIds.delete(id);
  if (S.editorId && !getTrack(S.editorId)) closeEditor();
  if (S.armedId && !getTrack(S.armedId)) disarm();
  renderAll();
  scheduleSave();
  updateUndoButtons();
}
function updateUndoButtons() { $('btnUndo').disabled = !S.undo.length; $('btnRedo').disabled = !S.redo.length; }

// ------------------------------------------------------------ 專案
async function refreshProjects() {
  S.projects = await api('/api/projects');
  const sel = $('projSelect');
  sel.innerHTML = S.projects.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  if (S.pid) sel.value = S.pid;
}
async function openProject(pid) {
  if (S.playing || S.recording) stopAll();
  await saveNow();
  disarm();
  closeEditor();
  S.pid = pid;
  try { localStorage.setItem('lastProject', pid); } catch {}
  S.proj = await api(`/api/projects/${pid}`);
  S.proj.tracks ||= [];
  for (const t of S.proj.tracks) { const nc = OLD_COLORS[String(t.color || '').toLowerCase()]; if (nc) t.color = nc; }
  S.undo = []; S.redo = []; S.lastSnap = JSON.stringify(S.proj);
  S.playhead = 0;
  S.selIds = new Set();
  S.selectedId = null;
  S.selClip = null;
  updateUndoButtons();
  $('projSelect').value = pid;
  renderAll();
  const recovered = S.proj.tracks.flatMap(t => t.clips || []).filter(c => c.recovered);
  if (recovered.length) {
    toast(`已自動救回 ${recovered.length} 段上次中斷的錄音`, 'ok', 7000);
    recovered.forEach(c => delete c.recovered);
    commit(false);
  }
  loadAllAudio();
  preloadInstruments();
}
async function newProject() {
  const name = await dialog('新歌曲的名稱：', { input: '新的歌' });
  if (name == null) return;
  const { id } = await api('/api/projects', jsonOpts('POST', { name: name.trim() || '未命名歌曲' }));
  await refreshProjects();
  await openProject(id);
}

// ------------------------------------------------------------ 音軌
const getTrack = (id) => S.proj?.tracks.find(t => t.id === id);
function uniqueName(base) {
  const names = new Set(S.proj.tracks.map(t => t.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}
function addTrack(t, afterId = null) {
  const base = { id: uid(), volume: 0.9, mute: false, solo: false, color: TRACK_COLORS[S.proj.tracks.length % TRACK_COLORS.length] };
  const track = { ...base, ...t };
  if (afterId) {
    const i = S.proj.tracks.findIndex(x => x.id === afterId);
    S.proj.tracks.splice(i + 1, 0, track);
  } else S.proj.tracks.push(track);
  // 伴奏、鼓手這種自動產生的音軌不搶走選取：才不會按錄音時錄到伴奏軌去
  const auto = track.source === 'ai' || track.source === 'drummer';
  if (!auto || !getTrack(S.selectedId)) selectOnly(track.id, false);
  commit();
  renderAll();
  return track;
}
function trackIcon(t) {
  if (t.type === 'audio') return KINDS[t.kind]?.icon || '🎙';
  if (t.source === 'drummer') return '🥁';
  if (t.source === 'ai') return t.role === 'drums' ? '🥁' : '✨';
  return t.source === 'usb' ? '🎹' : '🎵';
}
function instOptions(sel) {
  return INSTRUMENTS.map(([n, , l]) => `<option value="${n}" ${n === sel ? 'selected' : ''}>${l}</option>`).join('');
}

function renderAll() {
  updateMasterLabel();
  if (!S.proj) return;
  $('bpm').value = S.proj.bpm;
  $('timeSig').value = S.proj.timeSig.join('/');
  $('btnCountIn').classList.toggle('on', !!S.settings.count_in);
  applyTune();
  $('rippleChk').checked = !!S.settings.ripple;
  renderBeatDots();
  renderTracks();
  layout();
  updateClock();
  if (S.editorId) openEditor(S.editorId, false);
}

// ------------------------------------------------------------ 錄到哪一軌：選到哪條就錄哪條（不用再按紅點）
const canRecInto = (t) => !!t && (t.type === 'audio' ? t.source === 'mic' : t.type === 'midi');
function recTarget() {
  if (!S.proj) return null;
  const sel = S.selIds.has(S.selectedId) ? getTrack(S.selectedId) : null;
  if (canRecInto(sel)) return sel;
  const recs = S.proj.tracks.filter(canRecInto);
  return recs.length === 1 ? recs[0] : null;   // 只有一條可以錄的音軌：直接錄那一條
}
// 依照目前的選取，決定「準備錄音」的是哪一軌（錄音中不換）
function syncArm() {
  if (!S.proj) return;
  if (S.recording) { document.querySelectorAll('.track').forEach(r => r.classList.toggle('rectarget', r.dataset.id === S.armedId)); return; }
  const t = recTarget();
  const id = t?.id ?? null;
  if (S.armedId !== id) {
    if (S.input) { S.input.close(); S.input = null; cancelAnimationFrame(S.meterRaf); }
    S.armedId = id;
  }
  if (TYPING.on && t?.type === 'midi' && TYPING.trackId !== t.id) { TYPING.trackId = t.id; renderTyping(); }
  const el = $('recTarget');
  if (el) {
    el.textContent = t ? t.name : (S.proj.tracks.length ? '未選音軌' : '');
    el.classList.toggle('none', !t);
    el.style.setProperty('--tc', t?.color || 'transparent');
  }
  document.querySelectorAll('.track').forEach(r => r.classList.toggle('rectarget', r.dataset.id === id));
}

function renderTracks() {
  const rows = $('trackRows');
  rows.innerHTML = '';
  $('emptyHint').hidden = S.proj.tracks.length > 0;
  const multi = S.selIds.size > 1;
  for (const t of S.proj.tracks) {
    const row = document.createElement('div');
    const sel = S.selIds.has(t.id);
    row.className = 'row track' + (sel ? ' selected' : '') + (sel && multi ? ' multi' : '');
    row.dataset.id = t.id;
    const isAudio = t.type === 'audio';
    const armed = S.armedId === t.id;
    const canRec = isAudio ? t.source === 'mic' : (t.source !== 'ai' && t.source !== 'drummer');
    const isDrummer = t.source === 'drummer';
    const instCtl = isAudio
      ? (t.clips?.length ? `<button class="btn-convert" title="把錄音轉成可編輯的音符">${IC.notes} 轉音符</button>` : '<span class="t-kind">錄音</span>')
      : isDrummer
        ? `<button class="btn-drummer" title="調整鼓手的風格、複雜度、力度">${IC.sliders} 調整鼓手</button>`
        : `<select class="t-inst" title="音色">${instOptions(t.instrument)}</select>`;
    row.innerHTML = `
      <div class="hdr" data-own-longpress title="點一下選取；按住拖曳可以框選好幾軌；要換位置請拖左邊的 ⠿" style="--tc:${t.color}">
        <div class="t-top">
          <span class="t-grip" title="按住這裡上下拖曳換位置">${IC.grip}</span>
          <span class="t-tag" title="${esc(trackIcon(t))}">${trackTag(t)}</span>
          <input class="t-name" value="${esc(t.name)}" maxlength="40" title="點這裡修改名稱">
          <button class="t-edit" title="修改名稱">${IC.pencil}</button>
          ${t.type === 'midi' ? `<button class="t-open ${S.editorId === t.id ? 'on' : ''}" title="打開／關閉音符編輯器（E）">🎹</button>` : `<button class="t-open" title="把錄音轉成音符">🎵</button>`}
          ${canMagic(t) ? `<button class="t-magic" title="用這一軌當主旋律：一鍵配伴奏，或完成整首歌（前奏、間奏、尾奏）">✨</button>` : ''}
          <button class="icon btn-menu" title="更多">${IC.more}</button>
        </div>
        <div class="t-bottom">
          <button class="btn-mute ${t.mute ? 'on' : ''}" title="${t.mute ? '目前靜音，按一下恢復聲音' : '按一下靜音'}">${t.mute ? IC.muted : IC.speaker}</button>
          <button class="btn-solo ${t.solo ? 'on' : ''}" title="獨奏：只聽這一軌（再按一次取消）">${IC.phones}</button>
          <input type="range" class="t-vol" min="0" max="1.5" step="0.01" value="${t.volume}" title="音量" style="--v:${Math.round(t.volume / 1.5 * 100)}%">
          <button class="btn-fx ${fxActive(t) ? 'on' : ''}" title="聲音效果：空間感、明亮度、回音、左右…">${IC.wand}聲音</button>
          ${instCtl}
        </div>
        ${armed && isAudio ? '<div class="meter"><div></div></div>' : ''}
      </div>
      <canvas class="lane" height="${LANE_H}"></canvas>`;
    rows.appendChild(row);
    const q = (s) => row.querySelector(s);
    const nameInp = q('.t-name');
    nameInp.onchange = (e) => { t.name = e.target.value.trim() || t.name; commit(); if (S.editorId === t.id) $('edTitle').textContent = t.name; };
    nameInp.onkeydown = (e) => { if (e.key === 'Enter') e.target.blur(); e.stopPropagation(); };
    q('.t-edit').onclick = () => { nameInp.focus(); nameInp.select(); };
    q('.btn-menu').onclick = (e) => trackMenu(t, e);
    q('.t-open').onclick = () => openTrackEditor(t, true);
    q('.t-magic')?.addEventListener('click', () => openOneClick(t));
    q('.btn-mute').onclick = () => setFlag(t, 'mute');
    q('.btn-solo').onclick = () => setFlag(t, 'solo');
    q('.t-vol').oninput = (e) => { t.volume = +e.target.value; e.target.style.setProperty('--v', Math.round(t.volume / 1.5 * 100) + '%'); applyMix(); };
    q('.btn-drummer')?.addEventListener('click', () => openDrummer(t));
    q('.btn-fx').onclick = (e) => openFx(t, e);
    q('.t-vol').onchange = () => commit();
    q('.btn-convert')?.addEventListener('click', () => openConvert(t));
    q('.t-inst')?.addEventListener('change', (e) => {
      t.instrument = e.target.value; t.program = INST_BY_NAME[t.instrument].program;
      commit(); engine.sampler(t.instrument); engine.preview(t.instrument, 67);
      if (S.editorId === t.id) $('edInstrument').value = t.instrument;
    });
    setupHeaderDrag(row, t);
    setupLane(q('.lane'), t);
  }
  syncArm();
  renderSelBar();
}

// 靜音／獨奏：如果這一軌在多選裡，就一起套用
function setFlag(t, key) {
  const group = S.selIds.has(t.id) && S.selIds.size > 1 ? [...S.selIds].map(getTrack).filter(Boolean) : [t];
  const v = !t[key];
  for (const g of group) g[key] = v;
  commit(); applyMix(); renderTracks(); layout();
}

// ------------------------------------------------------------ 選取
function selectOnly(id, render = true) {
  S.selIds = new Set(id ? [id] : []);
  S.selectedId = id; S.anchorId = id;
  if (render) refreshSelection();
}
function toggleSel(id) {
  S.selIds.has(id) ? S.selIds.delete(id) : S.selIds.add(id);
  S.selectedId = id; S.anchorId = id;
  refreshSelection();
}
// Shift＋點：從上一次點的那一軌，一路選到這一軌（像檔案總管）
function rangeSelect(id, add = false) {
  const ids = S.proj.tracks.map(t => t.id);
  const a = ids.indexOf(S.anchorId ?? S.selectedId), b = ids.indexOf(id);
  if (a < 0) { selectOnly(id); return; }
  const set = add ? new Set(S.selIds) : new Set();
  for (let i = Math.min(a, b); i <= Math.max(a, b); i++) set.add(ids[i]);
  S.selIds = set; S.selectedId = id;
  refreshSelection();
}
function pasteTracks() {
  const list = S.trackClipboard || [];
  let lastId = null;
  for (const src of list) {
    const c = JSON.parse(JSON.stringify(src));
    c.id = uid(); c.name = uniqueName(`${src.name}（複製）`); c.solo = false;
    for (const cl of c.clips || []) cl.id = uid();
    delete c.fromTrack;
    if (c.source === 'ai') { c.source = 'blank'; delete c.role; }
    S.proj.tracks.push(c); lastId = c.id;
  }
  if (!lastId) return;
  S.selIds = new Set(S.proj.tracks.slice(-list.length).map(t => t.id)); S.selectedId = lastId;
  commit(); renderAll();
  toast(`已貼上 ${list.length} 軌（放在最下面）`, 'ok');
}
function selectAllTracks() {
  S.selIds = new Set(S.proj.tracks.map(t => t.id));
  refreshSelection();
}
function refreshSelection() {
  const multi = S.selIds.size > 1;
  document.querySelectorAll('.track').forEach(r => {
    const s = S.selIds.has(r.dataset.id);
    r.classList.toggle('selected', s);
    r.classList.toggle('multi', s && multi);
  });
  syncArm();
  renderSelBar();
}
function renderSelBar() {
  const n = S.selIds.size;
  $('selBar').hidden = n < 2;
  $('selCount').textContent = `已選 ${n} 軌：`;
}
const selTracks = () => [...S.selIds].map(getTrack).filter(Boolean);
$('selMute').onclick = () => { const g = selTracks(); const v = !g.every(t => t.mute); g.forEach(t => t.mute = v); commit(); applyMix(); renderTracks(); layout(); };
$('selSolo').onclick = () => { const g = selTracks(); const v = !g.every(t => t.solo); g.forEach(t => t.solo = v); commit(); applyMix(); renderTracks(); layout(); };
$('selDelete').onclick = () => deleteTracks(selTracks());
$('selDup').onclick = () => duplicateTracks(selTracks());
$('selClear').onclick = () => { S.multiPick = false; selectOnly(null); };
$('selAll').onclick = () => selectAllTracks();

// 清空內容：音符或錄音全部清掉，軌道本身（名稱、樂器、聲音設定、音量）留著，可以直接重錄
function clearTracks(list) {
  for (const t of list) { if (t.type === 'midi') t.notes = []; else t.clips = []; }
  S.selClip = null;
  if (list.some(t => t.id === S.editorId)) { roll.sel.clear(); roll.range = null; renderEdRange(null); }
  commit(); renderAll();
  toast(list.length === 1 ? `已清空「${list[0].name}」，可以直接重錄（Ctrl+Z 可以復原）` : `已清空 ${list.length} 軌，可以直接重錄（Ctrl+Z 可以復原）`, 'ok', 3500);
}
async function clearTracksAsk(list) {
  const who = list.length === 1 ? `「${list[0].name}」` : `選取的 ${list.length} 軌`;
  if (await dialog(`要清空${who}的內容嗎？\n樂器和聲音設定會保留，可以直接重錄。（可以用 ↶ 復原救回）`, { okText: '清空內容' })) clearTracks(list);
}
// 選整軌按 Delete：問要清空內容還是整軌刪除（預設清空，按 Enter 就是清空）
async function deleteTracksAsk(list) {
  if (!list.length) return;
  const who = list.length === 1 ? `「${list[0].name}」` : `選取的 ${list.length} 軌`;
  const r = await dialog(`要怎麼處理${who}？\n「清空內容」會清掉音符或錄音，保留這一軌和它的樂器、聲音設定，可以直接重錄。\n兩種都可以用 ↶ 復原救回。`, { okText: '清空內容', alt: '整軌刪除' });
  if (r === true) clearTracks(list);
  else if (r === 'alt') deleteTracks(list, false);
}
async function deleteTracks(list, ask = true) {
  if (!list.length) return;
  const msg = list.length === 1 ? `要刪除「${list[0].name}」嗎？` : `要刪除選取的 ${list.length} 軌嗎？`;
  if (ask && !await dialog(msg + '（可以用 ↶ 復原救回）')) return;
  const ids = new Set(list.map(t => t.id));
  if (ids.has(S.armedId)) disarm();
  if (ids.has(S.editorId)) closeEditor();
  S.proj.tracks = S.proj.tracks.filter(t => !ids.has(t.id));
  S.selIds = new Set(); S.multiPick = false;
  commit(); renderAll();
  toast(list.length === 1 ? `已刪除「${list[0].name}」（Ctrl+Z 可以復原）` : `已刪除 ${list.length} 軌（Ctrl+Z 可以復原）`, 'ok', 6000);
}

const inGroupDup = (t) => S.selIds.has(t.id) && S.selIds.size > 1;
function trackMenu(t, e) {
  const r = (e.currentTarget || e.target).getBoundingClientRect();
  const items = [];
  items.push({ label: '✏️ 改名', action: () => renameTrack(t) });
  if (t.source === 'drummer') items.push({ label: '🥁 調整鼓手（風格、複雜度、力度）', action: () => openDrummer(t) });
  if (t.type === 'midi') {
    items.push({ label: '✏️ 編輯音符（E）', action: () => openEditor(t.id) });
  } else if (t.clips?.length) {
    items.push({ label: '🎵 轉成音符', action: () => openConvert(t) });
  }
  if (t.notes?.length || t.clips?.length) items.push({ label: '🧹 清空內容（保留這一軌，可以直接重錄）', action: () => clearTracksAsk(inGroupDup(t) ? selTracks() : [t]) });
  if (t.type === 'midi' && t.notes?.length && !isDrumKit(t.instrument)) items.push({ label: '🎚 這一軌移調（升降 Key）', action: () => transposeMenu(r, t) });
  if (t.type === 'audio' && t.clips?.length) items.push({ label: '⏱ 從這段錄音偵測速度', action: () => detectTempo(t) });
  items.push({ label: '🎛 聲音效果（空間感、明亮度、回音、左右）', action: () => openFx(t, e) });
  items.push({ label: `📈 畫音量變化${t.auto?.vol?.length ? '（已設定）' : ''}`, action: () => startAuto(t, 'vol') });
  items.push({ label: `↔ 畫左右變化${t.auto?.pan?.length ? '（已設定）' : ''}`, action: () => startAuto(t, 'pan') });
  items.push({ label: inGroupDup(t) ? `⧉ 複製選取的 ${S.selIds.size} 軌` : '⧉ 複製這一軌', action: () => duplicateTracks(inGroupDup(t) ? selTracks() : [t]) });
  items.push({ label: inGroupDup(t) ? `📋 複製選取的 ${S.selIds.size} 軌（可以貼到別首歌）` : '📋 複製（可以貼到別首歌）', action: () => {
    S.trackClipboard = JSON.parse(JSON.stringify(inGroupDup(t) ? selTracks() : [t]));
    toast(`已複製 ${S.trackClipboard.length} 軌。到要放的歌裡長按任何一軌（或空白處），選「貼上音軌」`, 'ok', 5000);
  } });
  if (S.trackClipboard?.length) items.push({ label: `📌 貼上音軌（${S.trackClipboard.length} 軌，放在最下面）`, action: () => pasteTracks() });
  if (S.multiPick || S.selIds.size > 1) items.push({ label: '☐ 結束多選', action: () => { S.multiPick = false; selectOnly(t.id); } });
  else items.push({ label: '☑ 一起選取好幾軌（多選）', action: () => {
    S.multiPick = true; selectOnly(t.id);
    toast('多選：點其他音軌就會加選或取消。選好後可以在下方一起刪除、複製；按「取消選取」結束。', 'ok', 6000);
  } });
  items.push({ label: '⬆ 往上移', action: () => moveTrack(t, -1) });
  items.push({ label: '⬇ 往下移', action: () => moveTrack(t, 1) });
  const inGroup = S.selIds.has(t.id) && S.selIds.size > 1;
  items.push({ label: inGroup ? `❌ 刪除選取的 ${S.selIds.size} 軌` : '❌ 刪除音軌', danger: true,
    action: () => deleteTracks(inGroup ? selTracks() : [t]) });
  showMenu(r.left, r.bottom + 4, items);
}
async function renameTrack(t) {
  const n = await dialog('這一軌要叫什麼名字？', { input: t.name });
  if (n == null || !n.trim()) return;
  t.name = n.trim().slice(0, 40);
  commit(); renderTracks(); layout();
  if (S.editorId === t.id) $('edTitle').textContent = t.name;
}
function duplicateTracks(list) {
  if (!list.length) return;
  let lastId = null;
  // 由下往上插入，順序才不會亂
  for (const t of [...list].reverse()) {
    const c = JSON.parse(JSON.stringify(t));
    c.id = uid();
    c.name = uniqueName(`${t.name}（複製）`);
    c.solo = false;
    for (const cl of c.clips || []) cl.id = uid();
    delete c.fromTrack;
    if (c.source === 'ai') { c.source = 'blank'; delete c.role; }
    const i = S.proj.tracks.indexOf(t);
    S.proj.tracks.splice(i + 1, 0, c);
    lastId = c.id;
  }
  S.selIds = new Set([lastId]); S.selectedId = lastId;
  commit(); renderAll();
  toast(list.length > 1 ? `已複製 ${list.length} 軌` : `已複製「${list[0].name}」`, 'ok');
}
function moveTrack(t, d) {
  const a = S.proj.tracks, i = a.indexOf(t), j = i + d;
  if (j < 0 || j >= a.length) return;
  [a[i], a[j]] = [a[j], a[i]];
  commit(); renderAll();
}

// 按住名稱區塊：點一下選取，上下拖曳換位置
function setupHeaderDrag(row, t) {
  const hdr = row.querySelector('.hdr');
  hdr.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (S.selClip) { S.selClip = null; layout(); }
    if (e.target.closest('input, button, select')) {
      if (!S.selIds.has(t.id)) selectOnly(t.id);
      else S.selectedId = t.id;
      return;
    }
    if (e.shiftKey) { rangeSelect(t.id, e.ctrlKey || e.metaKey); return; }
    if (e.ctrlKey || e.metaKey) { toggleSel(t.id); return; }
    if (!e.target.closest('.t-grip') && isDoubleClick(e, t.id)) { openTrackEditor(t); return; }
    // 觸控：拖動＝上下捲動，點一下＝選取
    if (e.pointerType === 'touch') { touchHeader(e, row, t, hdr); return; }
    // 名稱區塊的空白處：點一下選取，拖曳就框選多軌（像檔案總管）；換位置用左邊的 ⠿
    if (!e.target.closest('.t-grip')) { startBoxSelect(e, t.id); return; }
    if (!S.selIds.has(t.id)) selectOnly(t.id);
    S.selectedId = t.id;
    const sy = e.clientY;
    let dragging = false, target = -1;
    hdr.setPointerCapture(e.pointerId);
    const rows = () => [...document.querySelectorAll('.track')];
    hdr.onpointermove = (ev) => {
      if (!dragging && Math.abs(ev.clientY - sy) < 6) return;
      if (!dragging) { dragging = true; row.classList.add('dragging'); }
      rows().forEach(r => r.classList.remove('drop-before', 'drop-after'));
      const list = rows();
      target = list.length;
      for (let i = 0; i < list.length; i++) {
        const rc = list[i].getBoundingClientRect();
        if (ev.clientY < rc.top + rc.height / 2) { target = i; break; }
      }
      if (target < list.length) list[target].classList.add('drop-before');
      else list[list.length - 1]?.classList.add('drop-after');
    };
    hdr.onpointerup = () => {
      hdr.onpointermove = hdr.onpointerup = null;
      rows().forEach(r => r.classList.remove('drop-before', 'drop-after', 'dragging'));
      if (!dragging) { if (S.selIds.size > 1) selectOnly(t.id); return; }
      const a = S.proj.tracks, from = a.indexOf(t);
      let to = target > from ? target - 1 : target;
      if (to === from || to < 0) return;
      a.splice(from, 1);
      a.splice(to, 0, t);
      commit(); renderAll();
    };
  });
}

// 音軌下面的空白處長按（右鍵）：貼上音軌、新增音軌
$('arrange').addEventListener('contextmenu', (e) => {
  if (e.defaultPrevented || e.target.closest('.track, .menu, #ruler, .ruler-row, .meta-row')) return;
  e.preventDefault();
  const items = [];
  if (S.trackClipboard?.length) items.push({ label: `📌 貼上音軌（${S.trackClipboard.length} 軌）`, action: () => pasteTracks() });
  items.push({ label: '✏️ 新增空白音符軌', action: () => $('addBlank').click() });
  items.push({ label: '🥁 自動鼓手', action: () => $('addDrummer')?.click() });
  showMenu(e.clientX, e.clientY + 4, items);
});
// iPad 的習慣：點一下＝選取；按住半秒（音軌浮起來）放開＝選單；浮起來後上下拖＝換位置；一開始就拖＝捲動畫面
function touchHeader(e, row, t, hdr) {
  const sc = $('arrange');
  const x0 = e.clientX, y0 = e.clientY, sl = sc.scrollLeft, st = sc.scrollTop;
  let mode = 'wait', target = -1, lastY = y0, scrollAcc = 0;
  hdr.setPointerCapture?.(e.pointerId);
  const rows = () => [...document.querySelectorAll('.track')];
  const timer = setTimeout(() => {
    if (mode !== 'wait' || gesture.on) return;
    mode = 'lift';
    if (!S.selIds.has(t.id)) selectOnly(t.id);
    row.classList.add('lifted');
    window.studioNative?.haptic?.(); navigator.vibrate?.(10);
  }, 450);
  const cleanup = () => {
    clearTimeout(timer);
    hdr.removeEventListener('pointermove', move);
    hdr.removeEventListener('pointerup', up);
    hdr.removeEventListener('pointercancel', up);
    rows().forEach(r => { r.classList.remove('drop-before', 'drop-after', 'dragging', 'lifted'); r.style.transform = ''; });
  };
  const move = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    if (gesture.on) { if (mode !== 'pan') { mode = 'cancel'; cleanup(); } return; }
    const dx = ev.clientX - x0, dy = ev.clientY - y0;
    if (mode === 'wait') {
      if (Math.hypot(dx, dy) < 8) return;
      clearTimeout(timer); mode = 'pan';
    }
    if (mode === 'pan') { sc.scrollLeft = sl - dx; sc.scrollTop = st - dy; return; }
    if (mode === 'lift' && Math.abs(dy) > 6) { mode = 'drag'; row.classList.add('dragging'); }
    if (mode !== 'drag') return;
    // 手指靠近上下邊緣：自動捲動
    const ar = sc.getBoundingClientRect();
    const edge = ev.clientY < ar.top + 50 ? -8 : ev.clientY > ar.bottom - 50 ? 8 : 0;
    if (edge) { const b = sc.scrollTop; sc.scrollTop += edge; scrollAcc += sc.scrollTop - b; }
    row.style.transform = `translateY(${dy + scrollAcc}px)`;
    lastY = ev.clientY;
    const list = rows();
    list.forEach(r => r.classList.remove('drop-before', 'drop-after'));
    target = list.length;
    for (let i = 0; i < list.length; i++) {
      if (list[i] === row) continue;
      const rc = list[i].getBoundingClientRect();
      if (ev.clientY < rc.top + rc.height / 2) { target = i; break; }
    }
    if (target < list.length) list[target].classList.add('drop-before');
    else list[list.length - 1]?.classList.add('drop-after');
  };
  const up = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    const m = mode;
    cleanup();
    // iPad 有時候在長按時把這次觸控「取消」：已經浮起來了就照樣跳出選單
    if (ev.type === 'pointercancel' && m === 'lift' && !gesture.on) { trackMenu(t, { currentTarget: hdr }); return; }
    if (ev.type !== 'pointerup' || gesture.on) return;
    if (m === 'wait') { S.multiPick ? toggleSel(t.id) : selectOnly(t.id); return; }
    if (m === 'lift') { trackMenu(t, { currentTarget: hdr }); return; }
    if (m === 'drag' && target >= 0) {
      const a = S.proj.tracks, from = a.indexOf(t);
      const to = target > from ? target - 1 : target;
      if (to === from || to < 0) return;
      a.splice(from, 1); a.splice(to, 0, t);
      commit(); renderAll();
    }
  };
  hdr.addEventListener('pointermove', move);
  hdr.addEventListener('pointerup', up);
  hdr.addEventListener('pointercancel', up);
}

// ------------------------------------------------------------ 音軌上的操作：拖播放線、拖錄音／音符、框選
function trackSpan(t) {
  if (t.type === 'audio' && t.clips?.length) {
    let a = Infinity, b = -Infinity;
    for (const c of t.clips) { a = Math.min(a, c.start); b = Math.max(b, c.start + c.length); }
    return [a, b];
  }
  if (t.type === 'midi' && t.notes?.length) {
    let a = Infinity, b = -Infinity;
    for (const n of t.notes) { a = Math.min(a, n.start); b = Math.max(b, n.start + n.dur); }
    return [beatToSec(a), beatToSec(b)];
  }
  return null;
}
// 找出滑鼠下面是哪一段錄音、是不是在邊緣（可以拖曳修剪）
function clipAt(t, sec) {
  if (t.type !== 'audio' || !t.clips?.length) return null;
  const tol = 7 / S.pxSec;
  for (let i = t.clips.length - 1; i >= 0; i--) {
    const c = t.clips[i];
    const a = c.start, b = c.start + c.length;
    if (sec < a - tol || sec > b + tol) continue;
    const wide = c.length * S.pxSec > 28;
    const edge = wide && Math.abs(sec - a) < tol ? 'l' : wide && Math.abs(sec - b) < tol ? 'r' : null;
    if (!edge && (sec < a || sec > b)) continue;
    return { clip: c, edge };
  }
  return null;
}
function notesHit(t, sec) {
  if (t.type !== 'midi') return false;
  const sp = trackSpan(t);
  return !!sp && sec >= sp[0] - 0.15 && sec <= sp[1] + 0.15;
}
function lowestBeat() { return S.settings.count_in ? -bpb() : 0; }

function setupLane(lane, t) {

  lane.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (S.recording) return;
    // 畫音量／左右變化時：長按（右鍵）點＝刪掉那個點
    if (S.autoView) { if (S.autoView.trackId === t.id) autoPointer(lane, t, e, true); return; }
    laneMenu(lane, t, e);
  });
  lane.addEventListener('pointermove', (e) => {
    if (e.buttons) return;
    const r = lane.getBoundingClientRect();
    if (S.autoView?.trackId === t.id) { lane.style.cursor = 'crosshair'; lane.title = ''; return; }
    const hd = handleAt(t, e.clientX - r.left, e.clientY - r.top);
    if (hd) {
      lane.style.cursor = hd.type === 'rep' ? 'e-resize' : 'ew-resize';
      lane.title = hd.type === 'rep' ? '往右拖曳：重複這一段' : hd.type === 'fi' ? '左右拖曳：淡入（開頭慢慢變大聲）' : '左右拖曳：淡出（結尾慢慢變小聲）';
      return;
    }
    lane.title = '';
    const sec = SEC(e.clientX - r.left);
    const hit = clipAt(t, sec);
    lane.style.cursor = hit?.edge ? 'ew-resize' : (hit || notesHit(t, sec)) ? 'grab' : 'col-resize';
  });
  lane.addEventListener('pointerdown', (e) => {
    if (S.recording || e.button !== 0) return;
    if (S.autoView) {
      if (S.autoView.trackId === t.id) autoPointer(lane, t, e);
      else toast('正在畫自動變化，請先按下方的「完成」。', '', 2500);
      return;
    }
    if (e.shiftKey) { startBoxSelect(e, t.id); return; }
    if (isDoubleClick(e, t.id)) { openTrackEditor(t); return; }
    const r = lane.getBoundingClientRect();
    const sec = SEC(e.clientX - r.left);
    const hd = handleAt(t, e.clientX - r.left, e.clientY - r.top);
    if (hd) { handleDrag(lane, t, hd, e); return; }
    if (e.ctrlKey || e.metaKey) { toggleSel(t.id); return; }
    const hit = clipAt(t, sec);
    const onNotes = notesHit(t, sec);
    if (!S.selIds.has(t.id)) selectOnly(t.id);
    S.selectedId = t.id;
    S.selClip = hit ? { trackId: t.id, clipId: hit.clip.id } : onNotes ? { trackId: t.id, notes: true } : null;
    if (S.playing) stopTransport();
    layout();
    lane.setPointerCapture(e.pointerId);
    const sx = e.clientX;
    let moved = false;
    const redraw = (list) => list.forEach(tt => drawLane(tt, document.querySelector(`.track[data-id="${tt.id}"] .lane`)));

    if (hit?.edge) {
      // 拖曳邊緣：修剪頭尾
      const c = hit.clip;
      const o = { start: c.start, offset: c.offset, length: c.length };
      const fileDur = c.fileDur ?? S.buffers.get(c.file)?.buffer?.duration ?? (c.offset + c.length);
      lane.onpointermove = (ev) => {
        const dx = ev.clientX - sx;
        if (!moved && Math.abs(dx) < 3) return;
        moved = true;
        const d = dx / S.pxSec;
        if (hit.edge === 'l') {
          const dd = Math.max(-o.offset, Math.min(o.length - 0.05, d));
          c.start = o.start + dd; c.offset = o.offset + dd; c.length = o.length - dd;
        } else {
          c.length = Math.max(0.05, Math.min(fileDur - o.offset, o.length + d));
        }
        redraw([t]);
      };
      lane.onpointerup = () => { lane.onpointermove = lane.onpointerup = null; if (moved) { commit(); layout(); } };
      return;
    }

    if (hit || onNotes) {
      // 拖曳整段：多選時選到的音軌一起動，否則只動這一段
      const multi = S.selIds.size > 1 && S.selIds.has(t.id);
      const items = [];
      if (multi) {
        for (const g of selTracks()) {
          for (const c of g.clips || []) items.push({ c, start: c.start });
          if (g.type === 'midi' && g.notes?.length) items.push({ t: g, starts: g.notes.map(n => n.start) });
        }
      } else if (hit) items.push({ c: hit.clip, start: hit.clip.start });
      else items.push({ t, starts: t.notes.map(n => n.start) });
      let dMin = -Infinity;
      for (const it of items) {
        if (it.c) dMin = Math.max(dMin, Math.min(0, -preSec() - it.start));
        else dMin = Math.max(dMin, Math.min(0, beatToSec(lowestBeat() - Math.min(...it.starts))));
      }
      const touched = multi ? selTracks() : [t];
      lane.onpointermove = (ev) => {
        const dx = ev.clientX - sx;
        if (!moved && Math.abs(dx) < 4) return;
        moved = true;
        lane.style.cursor = 'grabbing';
        const d = Math.max(dMin, dx / S.pxSec);
        const db = Math.round(secToBeat(d) * 16) / 16;
        for (const it of items) {
          if (it.c) it.c.start = it.start + d;
          else it.t.notes.forEach((n, i) => { n.start = it.starts[i] + db; });
        }
        S.dragInfo = { d, trackIds: new Set(touched.map(x => x.id)) };
        redraw(touched);
        if (S.editorId) roll.draw();
      };
      lane.onpointerup = () => {
        lane.onpointermove = lane.onpointerup = null;
        lane.style.cursor = '';
        S.dragInfo = null;
        if (moved) { commit(); layout(); }
        else if (!gesture.lpFired) setPlayhead(sec, { follow: false });
      };
      return;
    }

    // 觸控：空白處拖動＝捲動畫面，點一下＝移動播放線
    if (e.pointerType === 'touch') { touchPan(e, lane, $('arrange'), () => setPlayhead(sec, { follow: false })); return; }
    // 空白處：拖曳播放線
    setPlayhead(sec, { follow: false });
    lane.onpointermove = (ev) => { if (Math.abs(ev.clientX - sx) >= 2) { edgeScroll(ev.clientX); setPlayhead(SEC(ev.clientX - lane.getBoundingClientRect().left), { follow: false }); } };
    lane.onpointerup = () => { lane.onpointermove = lane.onpointerup = null; };
  });
}

// 拖曳把手：淡入、淡出、重複
function handleDrag(lane, t, hd, e) {
  if (S.playing) stopTransport();
  const r = lane.getBoundingClientRect();
  lane.setPointerCapture(e.pointerId);
  let moved = false;
  if (hd.type === 'fi' || hd.type === 'fo') {
    const c = hd.clip, x0 = X(c.start), x1 = x0 + c.length * S.pxSec;
    lane.onpointermove = (ev) => {
      moved = true;
      const px = ev.clientX - r.left;
      let v = hd.type === 'fi' ? (px - x0) / S.pxSec : (x1 - px) / S.pxSec;
      const other = hd.type === 'fi' ? (c.fadeOut || 0) : (c.fadeIn || 0);
      v = Math.max(0, Math.min(c.length - other, v));
      if (v * S.pxSec < 12) v = 0;
      c[hd.type === 'fi' ? 'fadeIn' : 'fadeOut'] = +v.toFixed(3);
      drawLane(t, lane);
      lane.title = v ? `${hd.type === 'fi' ? '淡入' : '淡出'} ${v.toFixed(1)} 秒` : '沒有淡入淡出';
    };
    lane.onpointerup = () => { lane.onpointermove = lane.onpointerup = null; if (moved) commit(); };
    return;
  }
  // 重複
  let unitPx, startX, copies;
  if (t.type === 'audio') {
    const c = hd.clip;
    unitPx = c.length * S.pxSec; startX = X(c.start + c.length);
    copies = (n) => { const out = []; for (let k = 1; k <= n; k++) out.push({ ...c, id: uid(), start: c.start + c.length * k }); return out; };
  } else {
    const rg = midiRegion(t);
    const L = rg.b1 - rg.b0;
    unitPx = (beatToSec(rg.b1) - beatToSec(rg.b0)) * S.pxSec; startX = X(beatToSec(rg.b1));
    const src = t.notes.filter(n => n.start >= rg.b0 - 1e-6 && n.start < rg.b1 - 1e-6);
    copies = (n) => { const out = []; for (let k = 1; k <= n; k++) for (const nt of src) out.push({ ...nt, start: +(nt.start + L * k).toFixed(4) }); return out; };
  }
  S.repeatGhost = { trackId: t.id, x: startX, w: unitPx, n: 0 };
  drawLane(t, lane);
  lane.onpointermove = (ev) => {
    const n = Math.max(0, Math.min(64, Math.round((ev.clientX - r.left - startX) / unitPx)));
    if (n !== S.repeatGhost.n) { S.repeatGhost.n = n; layout(); }
  };
  lane.onpointerup = () => {
    lane.onpointermove = lane.onpointerup = null;
    const n = S.repeatGhost?.n || 0;
    S.repeatGhost = null;
    if (n > 0) {
      if (t.type === 'audio') t.clips.push(...copies(n)); else t.notes.push(...copies(n));
      commit(); toast(IS_IOS ? `已重複 ${n} 次。不要的那段，長按它選「刪除這一段」（或按 ↶ 復原）。` : `已重複 ${n} 次。不要的那段，點一下按 Delete 就能刪掉（或按 Ctrl+Z 復原）。`, 'ok', 5000);
    }
    layout();
  };
}

// 音軌上長按（右鍵）：點在錄音片段上＝這一段的選單；其他地方＝這一軌的選單
function laneMenu(lane, t, e) {
  const r = lane.getBoundingClientRect();
  const sec = SEC(e.clientX - r.left);
  const hit = clipAt(t, sec);
  if (!hit) {
    if (!S.selIds.has(t.id)) selectOnly(t.id);
    trackMenu(t, { currentTarget: { getBoundingClientRect: () => ({ left: e.clientX, bottom: e.clientY, top: e.clientY }) } });
    return;
  }
  const c = hit.clip;
  if (!S.selIds.has(t.id)) selectOnly(t.id);
  S.selectedId = t.id;
  S.selClip = { trackId: t.id, clipId: c.id };
  layout();
  const inside = S.playhead > c.start + 0.02 && S.playhead < c.start + c.length - 0.02;
  const items = [
    { label: '❌ 刪除這一段', danger: true, action: () => { S.selClip = { trackId: t.id, clipId: c.id }; if (deleteSelectedClip()) toast('已刪除這一段錄音（Ctrl+Z 可以復原）', 'ok', 5000); } },
  ];
  if (inside) items.push({ label: '✂ 從播放線的位置切開', action: () => { S.selClip = { trackId: t.id, clipId: c.id }; splitAtPlayhead(); } });
  else items.push({ label: '✂ 切開（先點一下要切的位置，讓播放線停在那裡）', action: () => toast('先在這段錄音上點一下要切開的位置（播放線會移過去），再長按選「切開」', '', 6000) });
  items.push({ label: '⧉ 在後面複製一份', action: () => {
    const end = Math.max(...t.clips.map(x => x.start + x.length));
    t.clips.push({ ...c, id: uid(), start: Math.max(end, c.start + c.length) });
    t.clips.sort((a, b) => a.start - b.start);
    commit(); layout(); toast('已在後面複製一份（Ctrl+Z 可以復原）', 'ok', 4000);
  } });
  items.push({ label: '🧹 清空整軌的錄音', action: () => clearTracksAsk([t]) });
  items.push({ label: '🎵 把錄音轉成音符', action: () => openConvert(t) });
  showMenu(e.clientX, e.clientY + 4, items);
}

// ✂ 在播放線的位置把錄音切開
function splitAtPlayhead() {
  if (S.recording) return;
  const at = S.playhead;
  const inside = (c) => at > c.start + 0.02 && at < c.start + c.length - 0.02;
  let targets = [];
  if (S.selClip) {
    const t = getTrack(S.selClip.trackId);
    const c = t?.clips?.find(x => x.id === S.selClip.clipId);
    if (c && inside(c)) targets.push([t, c]);
  }
  if (!targets.length) for (const t of selTracks()) for (const c of t.clips || []) if (inside(c)) targets.push([t, c]);
  if (!targets.length) { toast('先把播放線移到要切的地方，再點一下那段錄音（或選取那一軌），然後按 ✂', 'err', 6500); return; }
  for (const [t, c] of targets) {
    const left = at - c.start;
    const right = { ...c, id: uid(), start: at, offset: c.offset + left, length: c.length - left };
    c.length = left;
    t.clips.splice(t.clips.indexOf(c) + 1, 0, right);
    S.selClip = { trackId: t.id, clipId: right.id };
  }
  commit(); layout();
  toast(IS_IOS ? '已切開。長按要刪掉的那一段，選「刪除這一段」。' : '已切開。點一下要刪掉的那一段，按 Delete（或按右鍵）就會刪除。', 'ok', 5000);
}
// 自己判斷「點兩下」：兩下之間手稍微動一點（觸控板輕點兩下）也算
let lastTap = null;
function isDoubleClick(e, id) {
  const now = performance.now(), p = lastTap;
  lastTap = { t: now, x: e.clientX, y: e.clientY, id };
  if (p && p.id === id && now - p.t < 450 && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 10) { lastTap = null; return true; }
  return false;
}
// 打開這一軌的編輯：音符軌 → 音符編輯器；錄音軌 → 轉音符。toggle = 已經開著就關掉
function openTrackEditor(t, toggle = false) {
  if (S.autoView || S.recording) return;
  if (t.type === 'midi') {
    if (toggle && S.editorId === t.id) closeEditor();
    else openEditor(t.id);
  } else if (t.clips?.length) openConvert(t);
  else toast('這一軌還沒有錄音，先錄一段再轉成音符', '', 3000);
}
function deleteSelectedClip() {
  if (S.selClip?.notes) {
    // 音符軌選了那一塊：只清掉音符，軌道留著
    const t = getTrack(S.selClip.trackId);
    S.selClip = null;
    if (!t) return false;
    t.notes = [];
    if (S.editorId === t.id) { roll.sel.clear(); roll.range = null; renderEdRange(null); }
    commit(); renderTracks(); layout();
    toast(`已清掉「${t.name}」的音符，這一軌留著，可以直接重錄（Ctrl+Z 可以復原）`, 'ok', 3500);
    return true;
  }
  const t = getTrack(S.selClip?.trackId);
  const c = t?.clips?.find(x => x.id === S.selClip.clipId);
  if (!c) { S.selClip = null; return false; }
  t.clips = t.clips.filter(x => x !== c);
  if (S.settings.ripple) for (const o of t.clips) if (o.start >= c.start + c.length - 0.001) o.start -= c.length;
  S.selClip = null;
  commit(); renderTracks(); layout();
  return true;
}
// 從錄音的時間範圍裡挖掉 [a, b]（重錄某一段時用）
function carve(clips, a, b) {
  const out = [];
  for (const c of clips) {
    const cs = c.start, ce = c.start + c.length;
    if (ce <= a + 0.001 || cs >= b - 0.001) { out.push(c); continue; }
    if (cs < a) out.push({ ...c, length: a - cs });
    if (ce > b) out.push({ ...c, id: uid(), start: b, offset: c.offset + (b - cs), length: ce - b });
  }
  return out;
}

// 框選：在空白處拖曳，或 Shift + 在音軌上拖曳
function startBoxSelect(e, clickId = null) {
  const content = $('arrangeContent');
  const cr = content.getBoundingClientRect();
  const box = $('boxSel');
  const x0 = e.clientX - cr.left, y0 = e.clientY - cr.top;
  const add = e.ctrlKey || e.metaKey || (e.shiftKey && !clickId);
  const base = add ? new Set(S.selIds) : new Set();
  let moved = false;
  const el = e.target;
  el.setPointerCapture?.(e.pointerId);
  const move = (ev) => {
    const x1 = ev.clientX - cr.left, y1 = ev.clientY - cr.top;
    if (!moved && Math.hypot(x1 - x0, y1 - y0) < 5) return;
    moved = true;
    box.hidden = false;
    Object.assign(box.style, { left: Math.min(x0, x1) + 'px', top: Math.min(y0, y1) + 'px', width: Math.abs(x1 - x0) + 'px', height: Math.abs(y1 - y0) + 'px' });
    const top = Math.min(e.clientY, ev.clientY), bot = Math.max(e.clientY, ev.clientY);
    S.selIds = new Set(base);
    document.querySelectorAll('.track').forEach(r => {
      const rc = r.getBoundingClientRect();
      if (rc.bottom > top && rc.top < bot) S.selIds.add(r.dataset.id);
    });
    refreshSelection();
  };
  const up = () => {
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    box.hidden = true;
    if (!moved) {
      if (clickId && e.shiftKey) rangeSelect(clickId);
      else if (clickId) selectOnly(clickId);
      else if (!add) selectOnly(null);
    } else if (S.selIds.size > 1) toast(`已選 ${S.selIds.size} 軌：可以一起刪除（Delete）、複製（Ctrl+D），或在下方的工具列操作`, '', 3500);
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
}
$('arrange').addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || S.recording) return;
  const t = e.target;
  if (t.id === 'arrange' || t.id === 'arrangeContent' || t.id === 'trackRows' || t.classList.contains('add-row') || t.classList.contains('add-hdr') || t.id === 'emptyHint') startBoxSelect(e);
});


// ------------------------------------------------------------ 時間軸繪製
function songSeconds(onlyId = null) {
  let end = 0;
  for (const t of S.proj.tracks) {
    if (onlyId && t.id !== onlyId) continue;
    const sp = trackSpan(t);
    if (sp) end = Math.max(end, sp[1]);
  }
  if (!onlyId) for (const c of S.proj.chords || []) end = Math.max(end, beatToSec(c.start + c.dur));
  if (S.recording) end = Math.max(end, S.playhead);
  return end;
}
function contentStart(onlyId = null) {
  let s = 0;
  for (const t of S.proj.tracks) {
    if (onlyId && t.id !== onlyId) continue;
    const sp = trackSpan(t);
    if (sp) s = Math.min(s, sp[0]);
  }
  return Math.max(-preSec(), s);
}
function laneWidth() {
  const sec = Math.max(90, songSeconds() + 40, S.playhead + 20);
  return Math.min(32000, Math.ceil(X(sec)));
}
function layout() {
  const w = laneWidth();
  const dpr = window.devicePixelRatio || 1;
  for (const c of document.querySelectorAll('.lane, #ruler, #secLane, #chordLane')) {
    const h = c.id === 'ruler' ? 28 : (c.id === 'secLane' || c.id === 'chordLane') ? 26 : LANE_H;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr); c.style.width = w + 'px'; c.height = Math.round(h * dpr); c.style.height = h + 'px';
    }
  }
  drawRuler();
  drawSecLane(); drawChordLane();
  document.querySelectorAll('.track').forEach(row => drawLane(getTrack(row.dataset.id), row.querySelector('.lane')));
  positionPlayhead();
}
function cssVar(v) { return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }
function drawPreRegion(g, h) {
  const xb = X(0);
  g.fillStyle = 'rgba(242,179,91,0.035)';
  g.fillRect(0, 0, xb, h);
}
function drawGrid(g, w, h) {
  drawPreRegion(g, h);
  for (let b = -bpb(); ; b++) {
    const x = Math.round(X(beatToSec(b))) + 0.5;
    if (x > w) break;
    const isBar = mod(b, bpb()) === 0;
    if (!isBar && (beatToSec(b + 1) - beatToSec(b)) * S.pxSec < 10) continue;
    g.fillStyle = b === 0 ? 'rgba(242,179,91,.5)' : isBar ? 'rgba(255,255,255,0.075)' : 'rgba(255,255,255,0.03)';
    g.fillRect(x, 0, 1, h);
  }
}
function drawRuler() {
  const c = $('ruler'), g = c.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = c.width / dpr, h = 28;
  g.fillStyle = cssVar('--panel-2'); g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(242,179,91,0.07)'; g.fillRect(0, 0, X(0), h);
  g.fillStyle = '#C99A55'; g.font = '500 10px Inter, "Noto Sans TC", system-ui';
  g.fillText('預備拍', 6, 14);
  g.fillStyle = '#7A7F89'; g.font = '500 10px "JetBrains Mono", ui-monospace, monospace';
  const barSec = beatToSec(bpb());
  const every = Math.max(1, Math.ceil(40 / (barSec * S.pxSec)));
  for (let bar = 0; X(beatToSec(bar * bpb())) < w; bar++) {
    const x = Math.round(X(beatToSec(bar * bpb())));
    g.fillRect(x, 18, 1, 10);
    if (bar % every === 0) g.fillText(String(bar + 1), x + 4, 14);
  }
  // 中途換速度的標記
  for (const tc of S.proj.tempos || []) {
    const x = Math.round(X(beatToSec(tc.bar * bpb())));
    const label = `♩${tc.bpm}`;
    g.font = '600 10px "JetBrains Mono", ui-monospace, monospace';
    const tw = g.measureText(label).width + 10;
    g.fillStyle = 'rgba(93,211,158,0.16)'; roundRect(g, x + 1, 2, tw, 14, 4); g.fill();
    g.fillStyle = '#5DD39E'; g.fillRect(x, 0, 2, h);
    g.fillText(label, x + 6, 13);
  }
}
function drawHatch(g, x0, x1, h, label) {
  if (x1 <= x0) return;
  g.save();
  g.beginPath(); g.rect(x0, 4, x1 - x0, h - 8); g.clip();
  g.fillStyle = 'rgba(242,179,91,0.06)'; g.fillRect(x0, 4, x1 - x0, h - 8);
  g.strokeStyle = 'rgba(242,179,91,0.2)'; g.lineWidth = 1;
  for (let x = x0 - h; x < x1; x += 8) { g.beginPath(); g.moveTo(x, h); g.lineTo(x + h, 0); g.stroke(); }
  g.restore();
  if (x1 - x0 > 40) { g.fillStyle = cssVar('--accent-2'); g.font = 'bold 11px system-ui'; g.fillText(label, x0 + 5, 17); }
}
function drawWave(g, data, perSec, x0, cw, h, color, offSec = 0, top = 0) {
  g.fillStyle = color;
  const mid = h / 2 + top, amp = (h - 14 - top * 2) / 2;
  const off = offSec * perSec;
  for (let px = 0; px < cw; px++) {
    const i0 = Math.floor(off + px / S.pxSec * perSec), i1 = Math.max(i0 + 1, Math.floor(off + (px + 1) / S.pxSec * perSec));
    let m = 0; for (let i = i0; i < i1 && i < data.length; i++) m = Math.max(m, data[i]);
    const y = Math.max(0.5, Math.min(1, m * 1.4) * amp);
    g.fillRect(x0 + px, mid - y, 1, y * 2);
  }
}
function hexA(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}
function roundRect(g, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
// 一段錄音或音符區塊：圓角色塊 + 上方的名稱條
function drawRegion(g, x0, cw, h, color, sel, label, isAudio) {
  if (cw < 2) return;
  const y = 4, rh = h - 8;
  roundRect(g, x0, y, cw, rh, 7);
  const grad = g.createLinearGradient(0, y, 0, y + rh);
  grad.addColorStop(0, hexA(color, isAudio ? (sel ? 0.28 : 0.17) : (sel ? 0.18 : 0.09)));
  grad.addColorStop(1, hexA(color, isAudio ? (sel ? 0.16 : 0.06) : (sel ? 0.1 : 0.05)));
  g.fillStyle = grad; g.fill();
  g.save(); g.clip();
  g.fillStyle = hexA(color, 0.13); g.fillRect(x0, y, cw, 15);
  if (cw > 44) { g.fillStyle = color; g.font = '600 10px Inter, "Noto Sans TC", system-ui'; g.fillText(label, x0 + 7, y + 11, cw - 12); }
  g.restore();
  roundRect(g, x0 + 0.5, y + 0.5, cw - 1, rh - 1, 7);
  g.strokeStyle = sel ? '#ffffff' : hexA(color, isAudio ? 0.5 : 0.36); g.lineWidth = sel ? 2 : 1; g.stroke();
}
// 淡入淡出：在錄音上畫出斜斜的暗色區域
function drawFades(g, c, x0, cw, h, color) {
  const fi = Math.min(c.fadeIn || 0, c.length) * S.pxSec, fo = Math.min(c.fadeOut || 0, c.length) * S.pxSec;
  g.save(); roundRect(g, x0, 4, cw, h - 8, 7); g.clip();
  g.fillStyle = 'rgba(8,9,11,0.62)';
  if (fi > 1) { g.beginPath(); g.moveTo(x0, 4); g.lineTo(x0 + fi, 4); g.lineTo(x0, h - 4); g.closePath(); g.fill(); }
  if (fo > 1) { const x1 = x0 + cw; g.beginPath(); g.moveTo(x1, 4); g.lineTo(x1 - fo, 4); g.lineTo(x1, h - 4); g.closePath(); g.fill(); }
  g.strokeStyle = hexA(color, 0.9); g.lineWidth = 1.2;
  if (fi > 1) { g.beginPath(); g.moveTo(x0, h - 4); g.lineTo(x0 + fi, 4); g.stroke(); }
  if (fo > 1) { const x1 = x0 + cw; g.beginPath(); g.moveTo(x1 - fo, 4); g.lineTo(x1, h - 4); g.stroke(); }
  g.restore();
}
const fadeHandleX = (c, x0, cw) => [x0 + Math.max((c.fadeIn || 0) * S.pxSec, 12), x0 + cw - Math.max((c.fadeOut || 0) * S.pxSec, 22)];
function drawClipHandles(g, c, x0, cw, color) {
  const [fx, ox] = fadeHandleX(c, x0, cw);
  for (const x of [fx, ox]) {
    g.beginPath(); g.arc(x, 11, 4, 0, Math.PI * 2);
    g.fillStyle = '#F2F0EC'; g.fill(); g.strokeStyle = hexA(color, 0.9); g.lineWidth = 1.5; g.stroke();
  }
  drawRepeatHandle(g, x0 + cw, color);
}
// 右上角的「重複」把手（↻）
function drawRepeatHandle(g, x1, color) {
  g.fillStyle = hexA(color, 0.9);
  roundRect(g, x1 - 12, 5, 11, 13, 3); g.fill();
  g.strokeStyle = '#0B0C0F'; g.lineWidth = 1.4;
  g.beginPath(); g.arc(x1 - 6.5, 11.5, 3, -Math.PI * 0.2, Math.PI * 1.5); g.stroke();
  g.beginPath(); g.moveTo(x1 - 6.5, 7.2); g.lineTo(x1 - 4.4, 8.4); g.lineTo(x1 - 6.6, 9.8); g.stroke();
}
// 滑鼠在哪一個把手上：fi 淡入、fo 淡出、rep 重複
function handleAt(t, px, py) {
  if (py > 22 || S.autoView) return null;
  if (t.type === 'audio') {
    for (let i = (t.clips || []).length - 1; i >= 0; i--) {
      const c = t.clips[i], x0 = X(c.start), cw = c.length * S.pxSec;
      if (cw <= 50 || px < x0 - 2 || px > x0 + cw + 2) continue;
      if (!(S.selIds.has(t.id) || S.selClip?.clipId === c.id)) continue;
      if (px >= x0 + cw - 13) return { type: 'rep', clip: c };
      const [fx, ox] = fadeHandleX(c, x0, cw);
      if (Math.abs(px - fx) < 7) return { type: 'fi', clip: c };
      if (Math.abs(px - ox) < 7) return { type: 'fo', clip: c };
    }
  } else if (t.type === 'midi' && t.notes?.length && S.selIds.has(t.id)) {
    const sp = midiRegion(t);
    const x1 = X(beatToSec(sp.end));
    if (px >= x1 - 13 && px <= x1 + 2) return { type: 'rep' };
  }
  return null;
}
function midiRegion(t) {
  let s0 = Infinity, s1 = -Infinity;
  for (const n of t.notes) { s0 = Math.min(s0, n.start); s1 = Math.max(s1, n.start + n.dur); }
  const b0 = Math.min(Math.floor(s0 / bpb() + 1e-6) * bpb(), s0);
  return { b0, end: s1, b1: Math.max(b0 + bpb(), Math.ceil(s1 / bpb() - 1e-6) * bpb()) };
}
function regionLabel(t) {
  if (t.source === 'drummer') return `鼓手 · ${DRUM_STYLES[t.drummer?.style]?.label || ''}`;
  if (t.source === 'ai') return `AI 伴奏 · ${STYLES[S.proj.arrange?.style]?.label || ''}`;
  if (t.fromTrack) return '從錄音轉出的音符';
  return t.name;
}
function drawLane(t, c) {
  if (!t || !c) return;
  const g = c.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = c.width / dpr, h = LANE_H;
  g.fillStyle = t.mute ? '#0B0C0F' : '#0D0E11';
  g.fillRect(0, 0, w, h);
  drawGrid(g, w, h);
  const dim = t.mute || (S.proj.tracks.some(x => x.solo) && !t.solo);
  g.globalAlpha = dim ? 0.35 : 1;
  const rec = S.recording?.trackId === t.id ? S.recording : null;
  if (t.type === 'audio' && t.clips?.length) {
    for (const c of t.clips) {
      const x0 = X(c.start), cw = Math.max(1, c.length * S.pxSec);
      if (x0 > w || x0 + cw < 0) continue;
      const sel = S.selClip?.clipId === c.id;
      drawRegion(g, x0, cw, h, t.color, sel, t.clips.length > 1 ? `${t.name} · ${t.clips.indexOf(c) + 1}` : t.name, true);
      if (c.prerollEnd > c.offset) drawHatch(g, x0, x0 + Math.min(c.length, c.prerollEnd - c.offset) * S.pxSec, h, '預備拍');
      const b = S.buffers.get(c.file);
      g.save(); roundRect(g, x0, 4, cw, h - 8, 7); g.clip();
      if (b?.peaks) drawWave(g, b.peaks.data, b.peaks.perSec, x0, cw, h, hexA(t.color, 0.78), c.offset, 9);
      else { g.fillStyle = cssVar('--muted'); g.font = '12px Inter, "Noto Sans TC", system-ui'; g.fillText('載入中…', x0 + 8, h / 2 + 6); }
      g.restore();
      drawFades(g, c, x0, cw, h, t.color);
      if (sel && cw > 28) {
        g.fillStyle = '#ffffff';
        g.fillRect(x0 + 2, h / 2 - 8, 3, 20);
        g.fillRect(x0 + cw - 5, h / 2 - 8, 3, 20);
      }
      if ((sel || S.selIds.has(t.id)) && cw > 50) drawClipHandles(g, c, x0, cw, t.color);
    }
  } else if (t.type === 'midi') {
    const ns = t.notes || [];
    if (ns.length) {
      let lo = 127, hi = 0, s0 = Infinity, s1 = -Infinity;
      for (const n of ns) { lo = Math.min(lo, n.pitch); hi = Math.max(hi, n.pitch); s0 = Math.min(s0, n.start); s1 = Math.max(s1, n.start + n.dur); }
      // 音符區塊：從第一個音所在的小節線開始，到最後一個音結束的地方（播完會剛好停在這裡）
      const rb0 = Math.min(Math.floor(s0 / bpb() + 1e-6) * bpb(), s0);
      const rx = X(beatToSec(rb0)), rw = Math.max(6, (beatToSec(s1) - beatToSec(rb0)) * S.pxSec);
      drawRegion(g, rx, rw, h, t.color, !!(S.selClip?.notes && S.selClip.trackId === t.id), regionLabel(t) + (t.arp?.on ? ' · 琶音' : ''), false);
      if (S.selIds.has(t.id) && rw > 40 && !S.autoView) drawRepeatHandle(g, rx + rw, t.color);
      lo -= 2; hi += 2;
      const top0 = 20, avail = h - top0 - 8;
      const rh = Math.max(2, Math.min(6, avail / (hi - lo + 1)));
      const top = top0 + (avail - rh * (hi - lo + 1)) / 2;
      g.fillStyle = t.color;
      for (const n of ns) {
        const x = X(beatToSec(n.start)), ww = Math.max(2, (beatToSec(n.start + n.dur) - beatToSec(n.start)) * S.pxSec - 1);
        roundRect(g, x, top + (hi - n.pitch) * rh, ww, Math.max(2, rh - 1), Math.min(2, rh / 2)); g.fill();
      }
    } else if (!rec) {
      g.fillStyle = cssVar('--muted'); g.font = '12px Inter, "Noto Sans TC", system-ui';
      g.fillText(t.source === 'usb' ? '點一下這一軌選取它，再按上方的錄音鍵，彈電鋼琴就會錄進來' : (IS_IOS ? '點兩下這裡（或左邊的 🎹）打開音符編輯器' : '點兩下這裡（或按 E、左邊的 🎹）打開音符編輯器'), X(0) + 12, h / 2 + 4);
    }
  }
  if (t.type === 'audio' && !t.clips?.length && !rec) {
    g.fillStyle = cssVar('--muted'); g.font = '12px Inter, "Noto Sans TC", system-ui';
    g.fillText('點一下這一軌選取它，再按上方的錄音鍵開始錄', X(0) + 12, h / 2 + 4);
  }
  g.globalAlpha = 1;
  // 往右拖曳「重複」時的預覽
  if (S.repeatGhost?.trackId === t.id) {
    const rg = S.repeatGhost;
    g.setLineDash([5, 4]); g.strokeStyle = t.color; g.fillStyle = hexA(t.color, 0.08);
    for (let k = 0; k < rg.n; k++) { roundRect(g, rg.x + k * rg.w + 1, 5, rg.w - 3, h - 10, 7); g.fill(); g.stroke(); }
    g.setLineDash([]);
    g.fillStyle = t.color; g.font = '600 11px Inter, "Noto Sans TC", system-ui';
    g.fillText(rg.n ? `重複 ${rg.n} 次` : '往右拖曳來重複', rg.x + 8, h - 10);
  }
  drawAuto(g, t, w, h);
  // 拖曳中顯示移動了多少
  if (S.dragInfo?.trackIds?.has(t.id)) {
    const sp = trackSpan(t);
    if (sp) {
      const d = S.dragInfo.d;
      g.fillStyle = cssVar('--accent-2'); g.font = 'bold 12px system-ui';
      g.fillText(`${d >= 0 ? '+' : ''}${d.toFixed(2)} 秒`, X(sp[0]) + 6, h - 8);
    }
  }
  // 錄音中：即時音波
  if (rec) {
    const x0 = X(rec.recStart), x1 = Math.max(x0, X(S.playhead));
    g.fillStyle = 'rgba(255,90,95,.14)'; g.fillRect(x0, 3, x1 - x0, h - 6);
    if (rec.countIn > 0) drawHatch(g, x0, Math.min(x1, X(rec.from)), h, '預備拍');
    if (rec.peaks?.length) drawWave(g, rec.peaks, rec.peaksPerSec, x0, x1 - x0, h, '#FF8A8F');
    if (rec.liveNotes) {
      g.fillStyle = '#ff9a9e';
      for (const n of rec.liveNotes) {
        const end = n.end ?? S.playhead;
        g.fillRect(X(n.start), h - 6 - ((n.pitch - 21) / 87) * (h - 12), Math.max(2, (end - n.start) * S.pxSec), 3);
      }
    }
  }
}
function positionPlayhead() {
  const ph = $('playhead');
  const n = S.proj?.tracks.length || 0;
  ph.hidden = n === 0;
  ph.style.height = (RULER_H + 2 * META_H + n * ROW_H) + 'px';
  ph.style.left = (parseFloat(cssVar('--hdr-w')) + X(S.playhead)) + 'px';
}
function setPlayhead(sec, { follow = true } = {}) {
  S.playhead = Math.max(-preSec(), sec);
  positionPlayhead();
  updateClock();
  if (S.editorId) roll.draw();
  if (follow) followPlayhead();
}
// 播放線跑出畫面時，畫面自動跟過去（往左往右都會），播放線停在左邊一點的位置
function followPlayhead() {
  const ar = $('arrange');
  if (!ar || !S.proj) return;
  const hw = parseFloat(cssVar('--hdr-w'));
  const x = X(S.playhead);
  const left = ar.scrollLeft, right = left + ar.clientWidth - hw;
  if (x < left + 4 || x > right - 30) ar.scrollLeft = Math.max(0, x - 80);
}
// 自己拖播放線時：拖到畫面邊緣才慢慢捲
function edgeScroll(clientX) {
  const ar = $('arrange'), r = ar.getBoundingClientRect();
  const hw = parseFloat(cssVar('--hdr-w'));
  if (clientX > r.right - 40) ar.scrollLeft += Math.min(30, (clientX - (r.right - 40)) / 2 + 4);
  else if (clientX < r.left + hw + 30 && ar.scrollLeft > 0) ar.scrollLeft -= Math.min(30, (r.left + hw + 30 - clientX) / 2 + 4);
}
function updateClock() {
  if (!S.proj) return;
  if (S.playhead < -0.001) { $('clock').textContent = '預備拍'; return; }
  const b = secToBeat(S.playhead);
  const bar = Math.floor(b / bpb()) + 1, beat = Math.floor(b % bpb()) + 1;
  $('clock').textContent = `${String(bar).padStart(3, '0')} · ${beat}`;
}
$('ruler').addEventListener('pointerdown', (e) => {
  if (S.recording) return;
  const c = $('ruler'), r = c.getBoundingClientRect();
  const seek = (ev) => { edgeScroll(ev.clientX); setPlayhead(SEC(ev.clientX - c.getBoundingClientRect().left), { follow: false }); };
  if (S.playing) stopTransport();
  seek(e);
  c.setPointerCapture(e.pointerId);
  c.onpointermove = seek;
  c.onpointerup = () => { c.onpointermove = null; };
});
// 點捲軸的空白處：直接跳到那個位置（不是一頁一頁移）
$('arrange').addEventListener('mousedown', (e) => {
  const ar = $('arrange');
  if (e.button !== 0 || e.target !== ar) return;
  const r = ar.getBoundingClientRect();
  if (e.clientY < r.top + ar.clientHeight) return;                 // 不是點在左右捲軸上
  const sw = ar.scrollWidth, cw = ar.clientWidth;
  if (sw <= cw) return;
  const px = e.clientX - r.left;
  const thumbLen = Math.max(60, cw * cw / sw), thumbX = ar.scrollLeft / (sw - cw) * (cw - thumbLen);
  if (px >= thumbX && px <= thumbX + thumbLen) return;              // 點在捲軸本體上：照常拖曳
  e.preventDefault();
  ar.scrollLeft = Math.max(0, Math.min(sw - cw, (px - thumbLen / 2) / (cw - thumbLen) * (sw - cw)));
});
$('zoom').addEventListener('input', (e) => { S.pxSec = +e.target.value; layout(); });

// ------------------------------------------------------------ 音檔、音色載入
async function loadBuffer(file) {
  if (S.buffers.has(file)) { const e = S.buffers.get(file); await e.ready; return e; }
  const entry = { buffer: null, peaks: null };
  S.buffers.set(file, entry);
  entry.ready = (async () => {
    const r = await fetch(`/api/projects/${S.pid}/audio/${file}`);
    const ab = await r.arrayBuffer();
    entry.buffer = await engine.ctx.decodeAudioData(ab);
    entry.peaks = computePeaks(entry.buffer);
  })().catch(() => { S.buffers.delete(file); toast('音檔讀取失敗：' + file, 'err'); });
  await entry.ready;
  return entry;
}
async function loadAllAudio() {
  const files = [...new Set(S.proj.tracks.flatMap(t => (t.clips || []).map(c => c.file)))];
  await Promise.all(files.map(loadBuffer));
  layout();
}
function preloadInstruments() {
  for (const t of S.proj.tracks) if (t.type === 'midi' && t.instrument) engine.sampler(t.instrument);
}

// ------------------------------------------------------------ 視覺節拍器
function renderBeatDots() {
  const el = $('beatDots');
  const n = S.proj ? bpb() : 4;
  if (el.children.length !== n) el.innerHTML = Array.from({ length: n }, (_, i) => `<span class="${i === 0 ? 'first' : ''}"></span>`).join('');
  el.classList.toggle('hidden-mode', !modeVisual());
}
function flashBeat(idx) {
  const dots = $('beatDots').children;
  for (let i = 0; i < dots.length; i++) dots[i].classList.toggle('on', i === idx);
  clearTimeout(flashBeat.t);
  flashBeat.t = setTimeout(() => { for (const d of dots) d.classList.remove('on'); }, 160);
}
function showCountdown(n) {
  const el = $('countdown');
  if (n == null) {
    // 預備拍數完、開始錄：閃一下「● 錄音中」
    if (!el.hidden && S.recording && !el.classList.contains('cd-go')) {
      el.className = 'cd-go'; el.textContent = '● 錄音中';
      window.studioNative?.haptic?.();
      clearTimeout(showCountdown.t); showCountdown.t = setTimeout(() => { el.hidden = true; el.className = ''; }, 900);
      return;
    }
    if (!el.classList.contains('cd-go')) el.hidden = true;
    return;
  }
  if (el.dataset.n !== String(n) || el.hidden) { window.studioNative?.haptic?.(); navigator.vibrate?.(8); }
  el.dataset.n = n;
  el.className = '';
  el.innerHTML = `${n}<small>預備拍</small>`;
  el.hidden = false;
}

// ------------------------------------------------------------ 播放
function audible(t) {
  if (S.playSoloId) return t.id === S.playSoloId;
  const anySolo = S.proj.tracks.some(x => x.solo);
  return !t.mute && (!anySolo || t.solo);
}
function applyMix() {
  if (S.sched) {
    const parts = S.sched.loop ? S.sched.loop.iters : [S.sched];
    for (const part of parts) for (const t of S.proj.tracks) {
      const g = part.gains.get(t.id);
      if (g) g.gain.setTargetAtTime(audible(t) ? t.volume : 0, engine.ctx.currentTime, 0.02);
      const ch = part.chains.get(t.id);
      if (ch) { ch.update({ ...FX_DEFAULT, ...(t.fx || {}) }, engine.ctx.currentTime); if (!t.auto?.pan?.length) ch.setPan(t.fx?.pan || 0, engine.ctx.currentTime); }
    }
  }
  layout();
}

async function startTransport(from, countIn = 0, { isRec = false, soloId = null, override = null, until = null, loop = null } = {}) {
  await engine.init();
  if (loop) { from = loop.a; countIn = 0; }
  roll.followHold = false;
  await wakeAudio();
  const ctx = engine.ctx;
  engine.metroGain.gain.value = S.settings.metro_volume ?? 0.6;
  S.playSoloId = soloId;
  // 等音色、音檔準備好
  const pending = [];
  for (const t of S.proj.tracks) {
    if (t.type === 'midi' && t.notes?.length) pending.push(engine.sampler(t.instrument).ready);
    for (const c of t.clips || []) pending.push(loadBuffer(c.file));
  }
  if (S.proj.chords?.length) pending.push(engine.sampler('acoustic_grand_piano').ready);
  if (pending.length) {
    const slow = setTimeout(() => busy('準備音色中…（第一次使用某個樂器需要下載）'), 400);
    // 最多等 35 秒（每個音色自己也有逾時），不會一直卡住
    await Promise.race([Promise.all(pending), new Promise(r => setTimeout(r, 35000))]);
    clearTimeout(slow); busy(null);
  }
  const t0 = ctx.currentTime + 0.12;
  const sched = { t0, tlStart: from - countIn, sources: [], gains: new Map(), chains: new Map(), nodes: [], metroTimer: 0, nextBeat: 0, visTimers: [] };
  S.sched = sched;
  const tlToCtx = (tl) => t0 + (tl - sched.tlStart);
  // 整首歌的出口：最後修飾 → 喇叭
  const master = buildMaster(ctx, S.proj.master || 'off', engine.master);
  sched.master = master; sched.nodes.push(...master.nodes);
  // 節拍器：錄音時一定打拍子；播放時看設定。預備拍一定會數。
  const metroOn = isRec || S.settings.metro_playback;
  // 把 [from, until) 這一段排進時間表（一般播放排一次；循環播放每一圈排一次）
  const slice = (part, sFrom, sUntil, at, startNow) => {
    scheduleSong(ctx, {
      tracks: S.proj.tracks, from: sFrom, at, startNow, out: master.input, sched: part, until: sUntil,
      vol: (t) => (audible(t) ? t.volume : 0), skipId: S.recording?.trackId, override,
    });
    // 和弦列（試聽用，產生伴奏後預設關掉）
    if (S.proj.chordAudible !== false && S.proj.chords?.length && !soloId) {
      const pg = ctx.createGain(); pg.gain.value = 0.55; pg.connect(master.input);
      part.gains.set('__chords', pg);
      const pn = engine.sampler('acoustic_grand_piano');
      for (const c of S.proj.chords) {
        const ch = parseChord(c.symbol); if (!ch) continue;
        const st = beatToSec(c.start); let du = beatToSec(c.start + c.dur) - st;
        if (st + du <= sFrom || st >= sUntil - 0.001) continue;
        du = Math.min(st + du, sUntil) - st;
        const when = st >= sFrom ? at(st) : startNow;
        const len = st >= sFrom ? du : st + du - sFrom;
        for (const p of voiceChord(ch, 48, 67, 4)) part.sources.push(pn.play(p, when, len * 0.95, 58, pg));
      }
    }
  };
  if (!loop) {
    scheduleSongFade(master.fade.gain, from, tlToCtx, t0 + countIn, songSeconds());
    slice(sched, from, Infinity, tlToCtx, t0 + countIn);
  } else {
    // 🔁 只播這段：每一圈各自排程，快播完一圈時先排好下一圈，接起來不會停頓
    master.fade.gain.setValueAtTime(1, t0);
    const L = loop.b - loop.a;
    sched.loop = { a: loop.a, b: loop.b, L, iters: [], next: 0 };
    sched.addIter = () => {
      const k = sched.loop.next++;
      const start = t0 + k * L;
      const part = { sources: [], gains: new Map(), chains: new Map(), nodes: [], end: start + L };
      const at = (tl) => start + (tl - loop.a);
      slice(part, loop.a, loop.b, at, start);
      if (metroOn) {
        for (let b = Math.ceil(secToBeat(loop.a) - 1e-6); beatToSec(b) < loop.b - 1e-6; b++) {
          const when = at(beatToSec(b)), idx = mod(b, bpb());
          if (modeSound()) part.sources.push(engine.click(when, idx === 0));
          sched.visTimers.push(setTimeout(() => { if (S.sched === sched && modeVisual()) flashBeat(idx); }, Math.max(0, (when - ctx.currentTime) * 1000)));
        }
      }
      sched.loop.iters.push(part);
      // 音量、靜音、獨奏的即時調整，作用在最新的一圈
      sched.gains = part.gains; sched.chains = part.chains;
      // 太舊的圈（殘響也響完了）就收掉
      const now = ctx.currentTime;
      while (sched.loop.iters.length > 3 && sched.loop.iters[0].end + 6 < now) {
        const old = sched.loop.iters.shift();
        old.gains.forEach(g => { try { g.disconnect(); } catch {} });
        old.chains.forEach(c => c.disconnect());
        for (const n of old.nodes) { try { n.disconnect(); } catch {} }
      }
    };
    sched.addIter();
  }
  sched.nextBeat = Math.ceil(secToBeat(sched.tlStart) - 1e-6);
  const tick = () => {
    const horizon = ctx.currentTime + 0.25;
    while (tlToCtx(beatToSec(sched.nextBeat)) < horizon) {
      const b = sched.nextBeat;
      const tl = beatToSec(b);
      const inCountIn = tl < from - 1e-6;
      const when = tlToCtx(tl);
      const idx = mod(b, bpb());
      if (when >= ctx.currentTime - 0.01 && (inCountIn || metroOn)) {
        if (modeSound()) sched.sources.push(engine.click(when, idx === 0));
        const remaining = Math.round(secToBeat(from) - b);
        const delay = Math.max(0, (when - ctx.currentTime) * 1000);
        sched.visTimers.push(setTimeout(() => {
          if (S.sched !== sched) return;
          if (modeVisual()) flashBeat(idx);
          showCountdown(inCountIn ? remaining : null);
        }, delay));
      } else if (!inCountIn && countIn) {
        const delay = Math.max(0, (when - ctx.currentTime) * 1000);
        sched.visTimers.push(setTimeout(() => { if (S.sched === sched) showCountdown(null); }, delay));
      }
      sched.nextBeat++;
    }
  };
  if (!loop) { tick(); sched.metroTimer = setInterval(tick, 25); }
  S.playing = true;
  updatePlayButtons();
  const songEnd = until ?? songSeconds(soloId);
  const frame = () => {
    if (!S.playing || S.sched !== sched) return;
    let tl = sched.tlStart + (ctx.currentTime - t0);
    if (sched.loop) {
      const lp = sched.loop, el = Math.max(0, ctx.currentTime - t0);
      tl = lp.a + (el % lp.L);
      if (ctx.currentTime > t0 + lp.next * lp.L - 0.6) sched.addIter();
    }
    S.playhead = tl;
    positionPlayhead(); updateClock();
    if (S.editorId) { roll.followPlay(); roll.draw(); }
    if (S.recording) {
      if (tl > songSeconds() - 5) layout();
      else drawLane(getTrack(S.recording.trackId), document.querySelector(`.track[data-id="${S.recording.trackId}"] .lane`));
    } else if (!sched.loop && tl >= songEnd) {
      // 播到最後 → 播放線剛好停在內容結束的位置（再按播放會自動從頭開始）
      S.playhead = songEnd;
      stopTransport({ fade: true }); return;
    }
    // 自動捲動：播放線跑出畫面就跟過去
    followPlayhead();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  return sched;
}
function stopTransport({ fade = false } = {}) {
  const sc = S.sched;
  if (sc) {
    clearInterval(sc.metroTimer);
    sc.visTimers.forEach(clearTimeout);
    const now = engine.ctx.currentTime;
    // 自然結束：尾巴（殘響、最後一個音）淡出；手動停止：很快地收掉，不會「啪」一聲
    const fl = fade ? 0.12 : 0.03;
    try { const g = sc.master.fade.gain; g.cancelScheduledValues(now); g.setValueAtTime(g.value, now); g.linearRampToValueAtTime(0, now + fl); } catch {}
    setTimeout(() => {
      for (const part of [sc, ...(sc.loop?.iters || [])]) {
        for (const s of part.sources) { try { s.stop(); } catch {} }
        part.gains.forEach(g => { try { g.disconnect(); } catch {} });
        part.chains.forEach(c => c.disconnect());
        for (const n of part.nodes) { try { n.disconnect(); } catch {} }
      }
    }, fl * 1000 + 40);
  }
  S.sched = null;
  S.playing = false;
  S.playSoloId = null;
  if (S.onPlayEnd) { const f = S.onPlayEnd; S.onPlayEnd = null; f(); }
  showCountdown(null);
  for (const d of $('beatDots').children) d.classList.remove('on');
  updatePlayButtons();
  positionPlayhead(); updateClock(); followPlayhead();
}
function updatePlayButtons() {
  $('btnPlay').innerHTML = S.playing ? ICON_STOP : ICON_PLAY;
  $('btnPlay').classList.toggle('on', S.playing);
  $('edPlay').textContent = S.playing && !S.playSoloId ? '⏹ 停止' : '▶ 播放';
  $('edSolo').textContent = S.playing && S.playSoloId ? '⏹ 停止' : '🎧 只播這軌';
  const looping = S.playing && !!S.sched?.loop;
  $('edLoop').textContent = looping ? '⏹ 停止循環' : '🔁 只播這段';
  $('edLoop').classList.toggle('on', looping);
}
async function togglePlay(soloId = null) {
  if (S.recording) return stopRecording();
  if (S.playing) { stopTransport(); return; }
  // 播放線已經在最後面 → 自動從頭開始
  if (S.playhead >= songSeconds(soloId) - 0.01) setPlayhead(contentStart(soloId));
  await startTransport(S.playhead, 0, { soloId });
}
function stopAll() {
  if (S.recording) return stopRecording();
  stopTransport();
}

// ------------------------------------------------------------ 戴耳機提醒
function remindHeadphones() {
  if (!S.settings.headphone_reminder || !modeSound() || S.hpShown) return Promise.resolve();
  S.hpShown = true;
  return new Promise((res) => {
    $('hpNoMore').checked = false;
    $('hpModal').hidden = false;
    const done = async (visual) => {
      $('hpModal').hidden = true;
      if ($('hpNoMore').checked) S.settings.headphone_reminder = false;
      if (visual) { S.settings.metro_mode = 'visual'; renderBeatDots(); toast('節拍器改成「只有畫面」', 'ok'); }
      await saveSettings();
      res();
    };
    $('hpOk').onclick = () => done(false);
    $('hpVisual').onclick = () => done(true);
  });
}

// ------------------------------------------------------------ 節拍器設定
$('btnMetro').onclick = async () => {
  const p = $('metroPanel');
  if (!p.hidden) { p.hidden = true; return; }
  await remindHeadphones();
  for (const r of document.querySelectorAll('input[name=metroMode]')) r.checked = r.value === (S.settings.metro_mode || 'both');
  $('metroPlayback').checked = !!S.settings.metro_playback;
  $('metroVol').value = S.settings.metro_volume ?? 0.6;
  p.hidden = false;
  const r = $('btnMetro').getBoundingClientRect();
  placePopup(p, r.left, r.bottom + 6);
};
document.querySelectorAll('input[name=metroMode]').forEach(r => r.onchange = () => {
  S.settings.metro_mode = r.value; renderBeatDots(); saveSettings();
});
$('metroPlayback').onchange = (e) => { S.settings.metro_playback = e.target.checked; saveSettings(); };
$('metroVol').oninput = (e) => { S.settings.metro_volume = +e.target.value; if (engine.metroGain) engine.metroGain.gain.value = S.settings.metro_volume; };
$('metroVol').onchange = () => saveSettings();

// ------------------------------------------------------------ 錄音
// 選這一軌當錄音目標（麥克風錄音軌會順便打開麥克風、顯示音量）
async function toggleArm(t) {
  if (S.recording) return;
  disarm();
  selectOnly(t.id, false);
  S.armedId = t.id;
  if (t.type === 'audio') {
    try {
      await engine.init();
      S.input = await engine.openInput(S.settings.audio_input_id);
      startMeter();
    } catch (e) {
      S.armedId = null;
      toast('無法開啟麥克風：' + e.message + '。請到 ⚙ 設定檢查錄音裝置。', 'err', 8000);
    }
  } else if (t.source === 'usb' && !midiState.current) {
    toast('還沒選 USB 鍵盤。請到 ⚙ 設定選擇你的電鋼琴，或用上方的「電腦鍵盤彈琴」。', 'err', 7000);
  }
  renderTracks(); layout();
}
function disarm() {
  S.armedId = null;
  cancelAnimationFrame(S.meterRaf);
  if (S.input) { S.input.close(); S.input = null; }
}
function startMeter() {
  const loop = () => {
    if (!S.input) return;
    const el = document.querySelector(`.track[data-id="${S.armedId}"] .meter > div`);
    if (el) {
      const lv = S.input.level();
      el.style.width = Math.min(100, Math.sqrt(lv) * 100) + '%';
      if (lv > 0.98) el.parentElement.style.outline = '1px solid var(--rec)';
    }
    S.meterRaf = requestAnimationFrame(loop);
  };
  loop();
}

async function startRecording() {
  if (S.recording) return stopRecording();
  if (S.playing) stopTransport();
  syncArm();
  let t = getTrack(S.armedId);
  if (!t && !S.proj.tracks.some(canRecInto)) {
    // 還沒有可以錄的音軌：自動新增一條「鍵盤彈奏」
    t = addTrack({ type: 'midi', source: 'typing', name: uniqueName('鍵盤彈奏'), instrument: 'acoustic_grand_piano', program: 0, notes: [] });
    selectOnly(t.id, false); commit(); renderAll(); syncArm();
    toast(`已新增「${t.name}」，開始錄音`, 'ok', 3000);
  }
  if (!t) {
    toast('有好幾條音軌，請先點一下要錄的那一軌，再按錄音鍵。', 'err', 6000);
    document.querySelectorAll('.track .hdr').forEach(h => { h.classList.remove('hint-flash'); void h.offsetWidth; h.classList.add('hint-flash'); });
    return;
  }
  if (t.type === 'audio') await remindHeadphones();
  await engine.init();
  const from = Math.max(0, S.playhead);
  const countIn = S.settings.count_in ? beatToSec(bpb()) : 0;
  const recStart = from - countIn;           // 錄音檔從預備拍開始
  try { S.wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
  $('btnRec').classList.add('on');

  if (t.type === 'audio') {
    if (!S.input) {
      try { S.input = await engine.openInput(S.settings.audio_input_id); startMeter(); }
      catch (e) { $('btnRec').classList.remove('on'); toast('無法開啟麥克風：' + e.message, 'err'); return; }
    }
    const sr = engine.ctx.sampleRate;
    const trim = (S.settings.latency_ms || 0) / 1000;
    const ws = new WebSocket(`ws://${location.host}/ws/record?pid=${S.pid}&track=${t.id}&sr=${sr}&start=${recStart}&trim=${trim}&preroll=${countIn}`);
    ws.binaryType = 'arraybuffer';
    try {
      await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('無法連到錄音服務')); });
    } catch (e) { $('btnRec').classList.remove('on'); toast(e.message, 'err'); return; }
    const perSec = 100, step = Math.round(sr / perSec);
    const rec = { trackId: t.id, kind: 'audio', from, countIn, recStart, trim, ws, lost: false, peaks: [], peaksPerSec: perSec, acc: 0, accN: 0 };
    S.recording = rec;
    ws.onclose = () => { if (S.recording === rec && !rec.stopping) { rec.lost = true; toast('錄音連線中斷！已錄的部分會在重新開啟這首歌時自動救回。', 'err', 9000); stopRecording(); } };
    const node = S.input.node;
    // 延遲補償：音波顯示也往前挪 trim 秒
    let skip = Math.round(trim * sr);
    rec.donePromise = new Promise((res) => {
      node.port.onmessage = (e) => {
        if (e.data.type === 'chunk') {
          const d = e.data.data;
          if (ws.readyState === 1) ws.send(d.buffer.slice(0));
          for (let i = 0; i < d.length; i++) {
            if (skip > 0) { skip--; continue; }
            const v = Math.abs(d[i]); if (v > rec.acc) rec.acc = v;
            if (++rec.accN >= step) { rec.peaks.push(rec.acc); rec.acc = 0; rec.accN = 0; }
          }
        } else if (e.data.type === 'done') res();
      };
    });
    const sc = await startTransport(from, countIn, { isRec: true });
    node.port.postMessage({ cmd: 'start', startFrame: Math.round(sc.t0 * sr) });
    rec.ctxStart = sc.t0 + countIn;
  } else {
    const rec = { trackId: t.id, kind: 'midi', from, countIn, recStart, active: new Map(), held: new Set(), pedal: false, liveNotes: [], notes: [] };
    S.recording = rec;
    const sc = await startTransport(from, countIn, { isRec: true });
    rec.ctxStart = sc.t0 + countIn;
  }
  renderTracks(); layout();
}

async function stopRecording() {
  const rec = S.recording;
  if (!rec || rec.stopping) return;
  rec.stopping = true;
  const t = getTrack(rec.trackId);
  const ctx = engine.ctx;
  if (rec.kind === 'audio') {
    if (!rec.lost) {
      busy('儲存錄音中…');
      S.input.node.port.postMessage({ cmd: 'stop', stopFrame: Math.round(ctx.currentTime * ctx.sampleRate) });
      await Promise.race([rec.donePromise, new Promise(r => setTimeout(r, 2000))]);
      try {
        const reply = await new Promise((res, rej) => {
          rec.ws.onmessage = (e) => res(JSON.parse(e.data));
          rec.ws.onclose = () => rej(new Error('closed'));
          rec.ws.send(JSON.stringify({ cmd: 'stop' }));
        });
        stopTransport();
        if (reply.duration > rec.trim + rec.countIn + 0.05) {
          S.buffers.delete(reply.file);
          const clip = { id: uid(), file: reply.file, start: rec.recStart, offset: rec.trim, length: reply.duration - rec.trim,
            fileDur: reply.duration, prerollEnd: rec.trim + rec.countIn };
          const others = t.clips || [];
          // 在已經有錄音的地方重錄（補錄）：預備拍那段先藏起來，不要蓋掉前面的錄音（拖曳左邊緣可以拉出來）
          if (rec.countIn > 0 && others.some(o => o.start < rec.from && o.start + o.length > rec.recStart)) {
            clip.start = rec.from; clip.offset += rec.countIn; clip.length -= rec.countIn;
          }
          if (clip.length > 0.05) {
            t.clips = carve(others, clip.start, clip.start + clip.length).concat([clip]).sort((a, b) => a.start - b.start);
            await loadBuffer(reply.file);
            commit();
          } else toast('錄音太短，沒有儲存', 'err');
        } else toast('錄音太短（還在預備拍就停了），沒有儲存', 'err');
      } catch {
        stopTransport();
        toast('儲存錄音時連線中斷，重新開啟這首歌時會自動救回。', 'err', 9000);
      }
      busy(null);
    } else stopTransport();
  } else {
    const end = rec.from + (ctx.currentTime - rec.ctxStart);
    for (const [p, a] of rec.active) rec.notes.push({ pitch: p, s: a.s, e: end, vel: a.vel });
    for (const h of rec.held) rec.notes.push({ pitch: h.pitch, s: h.s, e: end, vel: h.vel });
    stopTransport();
    if (rec.notes.length) {
      let fresh = rec.notes.filter(n => n.e > n.s).map(n => {
        const sb = Math.max(-bpb(), secToBeat(n.s));
        return { pitch: n.pitch, start: sb, dur: Math.max(0.03, secToBeat(n.e) - sb), vel: n.vel };
      });
      let qmsg = '';
      if (S.settings.auto_quant && fresh.length) {
        // 先把「沒對齊」的版本存進復原紀錄，按一次 Ctrl+Z 就能回到原本彈的樣子
        t.notes = (t.notes || []).concat(fresh).sort((a, b) => a.start - b.start);
        commit();
        const old = new Set(fresh);
        fresh = quantizeNotes(fresh, quantOpts()).notes;
        t.notes = t.notes.filter(n => !old.has(n));
        qmsg = '，已自動對齊拍子（按 Ctrl+Z 可以回到原本彈的樣子）';
      }
      t.notes = (t.notes || []).concat(fresh).sort((a, b) => a.start - b.start);
      let conv = '';
      if (t.source === 'ai' || t.source === 'drummer') {
        // 錄進伴奏軌／鼓手軌：變成一般音符軌，之後按 ✨ 或調整鼓手時才不會把你彈的蓋掉
        conv = t.source === 'ai' ? '。這一軌已變成一般音符軌，之後再按 ✨ 不會被換掉' : '。這一軌已變成一般音符軌（鼓手設定不再自動產生）';
        t.source = 'blank'; delete t.role;
      }
      commit();
      toast(`錄到 ${rec.notes.length} 個音${qmsg}${conv}`, 'ok', (qmsg || conv) ? 7000 : 4200);
    } else toast('沒有收到任何琴鍵訊號。請確認電鋼琴有接上，並在 ⚙ 設定選對裝置。', 'err', 7000);
  }
  S.recording = null;
  try { await S.wakeLock?.release(); } catch {}
  $('btnRec').classList.remove('on');
  setPlayhead(rec.from);
  renderTracks(); layout();
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden && S.recording) toast('錄音中請不要把視窗縮小，否則可能錄不完整。', 'err', 8000);
});

// ------------------------------------------------------------ 示範（自動測試截圖用）：一段「小星星」＋一鍵伴奏
async function runDemo() {
  const tw = [60, 60, 67, 67, 69, 69, 67, null, 65, 65, 64, 64, 62, 62, 60, null];
  const notes = [];
  tw.forEach((p, i) => { if (p) notes.push({ pitch: p, start: i, dur: (i % 8 === 6 || i % 8 === 14) ? 1.9 : 0.9, vel: 96 }); });
  const t = addTrack({ type: 'midi', source: 'blank', name: '小星星', instrument: 'acoustic_grand_piano', program: 0, notes });
  commit(); renderAll();
  openOneClick(t);
  await new Promise(r => setTimeout(r, 400));
  $('ocGo').click();
  await new Promise(r => setTimeout(r, 600));
  openEditor(t.id);
  if (location.hash === '#demo') { demoPointerLog(); selfCheck(t).catch(e => showSelfCheck('自我檢查失敗：' + e.message)); }
}
// 自動測試用：確認「真的有聲音」和「按錄音會開始跑」，結果顯示在畫面上方（雲端測試會讀這行字）
function demoPointerLog() {
  const log = [];
  let el = document.getElementById('lpLog');
  if (!el) { el = document.createElement('div'); el.id = 'lpLog'; document.body.appendChild(el); }
  for (const t of ['pointerdown', 'pointerup', 'pointercancel', 'contextmenu', 'touchcancel']) document.addEventListener(t, (e) => {
    log.push(t.replace('pointer', 'p') + (e.target.closest?.('.hdr') ? '@hdr' : ''));
    el.textContent = '指標紀錄：' + log.slice(-8).join(' ');
  }, true);
}
function showSelfCheck(msg) {
  let el = document.getElementById('selfCheck');
  if (!el) { el = document.createElement('div'); el.id = 'selfCheck'; document.body.appendChild(el); }
  el.textContent = msg;
  console.log(msg);
}
async function selfCheck(t) {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const res = [];
  const a = await engine.selfTest();
  res.push(a.level > 0.01 ? '聲音OK' : `聲音沒出來(${a.state},${a.level.toFixed(4)})`);
  // 錄音：按下錄音鍵後，播放線要開始跑
  selectOnly(t.id); renderTracks(); layout();
  const p0 = S.playhead;
  const tStart = performance.now();
  startRecording();
  // 第一次要下載音色，最多等 45 秒
  while (!S.playing && performance.now() - tStart < 45000) await sleep(200);
  const waited = Math.round(performance.now() - tStart);
  const p1 = S.playhead;
  // 預備拍時播放線先停在原地（畫面中間倒數），數完才開始走：最多等 8 秒看它有沒有走
  const t1 = performance.now();
  while (S.recording && S.playing && Math.abs(S.playhead - p1) <= 0.2 && performance.now() - t1 < 8000) await sleep(200);
  const ok = !!S.recording && S.playing && Math.abs(S.playhead - p1) > 0.2;
  const inst = [...engine.samplers.values()].filter(x => x.buffers).map(x => `${x.name}:${x.buffers.size}${x.fallback ? '合成' : ''}`).join(',');
  res.push(ok ? `錄音OK(等${waited}ms)` : `錄音沒開始(rec=${!!S.recording},play=${S.playing},等${waited}ms,${p0.toFixed(2)}→${S.playhead.toFixed(2)})`);
  res.push('音色[' + inst + ']');
  if (S.recording) await stopRecording(); else if (S.playing) stopTransport();
  renderTracks(); layout();
  showSelfCheck('自我檢查：' + res.join('／'));
}
// ------------------------------------------------------------ 觸控（iPad／iPhone）
function setupTouch() {
  enableLongPress();
  const zoomBy = (id, r) => { const z = $(id); z.value = Math.max(+z.min, Math.min(+z.max, Math.round(+z.value * r))); z.dispatchEvent(new Event('input')); };
  touchSurface($('arrange'), {
    zoom: (r) => zoomBy('zoom', r),
    // 第二根手指放下：結束第一根手指的拖曳（放回原來的位置）
    cancel: (p) => p.target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: p.id, pointerType: 'touch', clientX: p.sx, clientY: p.sy })),
  });
  touchSurface($('rollScroller'), { zoom: (r) => zoomBy('edZoom', r), cancel: () => roll.cancelDrag() });
  // 框選模式（觸控沒有 Shift 鍵）
  $('edBox').onclick = () => { roll.boxMode = !roll.boxMode; $('edBox').classList.toggle('on', roll.boxMode); };
  if (IS_IOS) {
    $('selBarHint').textContent = '在下方一起刪除、複製；長按任何一軌可以結束多選';
    $('edHint').textContent = '點空白處新增・拖曳移動・拖右邊緣改長度・長按音符有選單（刪除、複製、升降）・「⬚ 框選」選好幾個・在最上面的尺規左右拖曳可以選一段';
    iosFixDom(document.body);
    // 之後畫面上新出現的文字（選單、對話框、音軌）也換成觸控用語
    new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && !n.classList?.contains('toast')) iosFixDom(n); })
      .observe(document.body, { childList: true, subtree: true });
    // 分割畫面縮太窄：版面放不下，請使用者把畫面拉寬
    const narrow = () => document.body.classList.toggle('too-narrow', innerWidth < 760);
    window.addEventListener('resize', narrow); narrow();
    const sh = document.getElementById('scrollHint');
    if (sh) sh.textContent = '畫面左右移動：一根手指拖曳空白處；兩根手指捏合可以縮放；長按音符或片段可以叫出選單。播放時畫面會自動跟著播放線。';
    $('btnBt').onclick = () => window.studioNative.pairBluetooth();
    $('btnTypingLabel').textContent = '觸控鋼琴';
    $('typingTitle').textContent = '觸控鋼琴';
    // 觸控版說明（原本的電腦鍵盤說明藏起來，裡面的八度顯示要留著）
    const help = document.querySelector('.typing-help');
    help.style.display = 'none';
    const tip = document.createElement('div');
    tip.className = 'muted small typing-tip'; tip.id = 'typingTouchTip';
    tip.innerHTML = '用手指直接按琴鍵，可以多指按和弦；目前最低的 Do 是 <b id="typingOctTouch"></b>。按上方的錄音鍵就會錄到選的音符軌；接了 USB 或藍牙鋼琴的話，直接彈琴也會錄進去。';
    help.after(tip);
    new MutationObserver(() => { $('typingOctTouch').textContent = $('typingOct').textContent; }).observe($('typingOct'), { childList: true, characterData: true, subtree: true });
  }
}
// ------------------------------------------------------------ USB 鍵盤（由後端轉送）
const midiState = { current: '', ws: null };
function connectMidi() {
  const ws = new WebSocket(`ws://${location.host}/ws/midi`);
  midiState.ws = ws;
  ws.onmessage = (e) => onMidi(JSON.parse(e.data));
  ws.onclose = () => setTimeout(connectMidi, 3000);
}
let ledTimer = 0;
function onMidi(m) {
  const led = $('midiLed');
  led.classList.add('on'); clearTimeout(ledTimer); ledTimer = setTimeout(() => led.classList.remove('on'), 150);
  const rec = S.recording;
  if (rec?.kind === 'midi' && engine.ctx) {
    const now = Math.max(rec.recStart, rec.from + (engine.ctx.currentTime - rec.ctxStart));
    if (m.t === 'on') {
      if (rec.active.has(m.n)) { const a = rec.active.get(m.n); rec.notes.push({ pitch: m.n, s: a.s, e: now, vel: a.vel }); a.live.end = now; }
      const live = { pitch: m.n, start: now };
      rec.active.set(m.n, { s: now, vel: m.v, live });
      rec.liveNotes.push(live);
    } else if (m.t === 'off') {
      const a = rec.active.get(m.n);
      if (!a) return;
      rec.active.delete(m.n);
      if (rec.pedal) rec.held.add({ pitch: m.n, s: a.s, vel: a.vel, live: a.live });
      else { rec.notes.push({ pitch: m.n, s: a.s, e: now, vel: a.vel }); a.live.end = now; }
    } else if (m.t === 'pedal') {
      const down = m.v >= 64;
      if (rec.pedal && !down) {
        for (const h of rec.held) { rec.notes.push({ pitch: h.pitch, s: h.s, e: now, vel: h.vel }); h.live.end = now; }
        rec.held.clear();
      }
      rec.pedal = down;
    }
  } else if (m.t === 'on') {
    // 沒在錄音時：選取中的音符軌，用電腦音色試聽
    const t = getTrack(S.armedId) || getTrack(S.selectedId);
    if (t?.type === 'midi' && t.source !== 'usb' && engine.ctx) engine.preview(t.instrument, m.n, m.v);
  }
}

// ------------------------------------------------------------ 新增音軌
$('addMic').onclick = (e) => {
  const r = (e.currentTarget || e.target).getBoundingClientRect();
  showMenu(r.left, r.bottom + 4, Object.entries(KINDS).map(([k, v]) => ({
    label: v.label,
    action: async () => {
      let name = v.name;
      if (k === 'other') {
        const n = await dialog('這一軌要叫什麼名字？', { input: '錄音' });
        if (n == null) return;
        name = n.trim() || '錄音';
      }
      const t = addTrack({ type: 'audio', source: 'mic', kind: k, name: uniqueName(name) });
      toggleArm(t);
    },
  })));
};
$('addUsb').onclick = () => {
  const t = addTrack({ type: 'midi', source: 'usb', name: uniqueName('鋼琴'), instrument: 'acoustic_grand_piano', program: 0, notes: [] });
  engine.sampler(t.instrument);
  toggleArm(t);
};
$('addBlank').onclick = () => {
  const t = addTrack({ type: 'midi', source: 'blank', name: uniqueName('新音符軌'), instrument: 'string_ensemble_1', program: 48, notes: [] });
  engine.sampler(t.instrument);
  openEditor(t.id);
};
$('addImport').onclick = () => $('importFile').click();
$('importFile').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  busy('匯入音檔中…');
  try {
    const fd = new FormData(); fd.append('file', f);
    const r = await api(`/api/projects/${S.pid}/import`, { method: 'POST', body: fd });
    await engine.init();
    addTrack({ type: 'audio', source: 'import', kind: 'other', name: uniqueName(f.name.replace(/\.[^.]+$/, '').slice(0, 30)),
      clips: [{ id: uid(), file: r.file, start: 0, offset: 0, length: r.duration, fileDur: r.duration }] });
    await loadBuffer(r.file);
    layout();
  } catch (err) { toast(err.message, 'err', 7000); }
  busy(null);
};

// ------------------------------------------------------------ 轉成音符
let convertTrack = null;
const linkedTrack = (t) => S.proj.tracks.find(x => x.type === 'midi' && x.fromTrack === t.id);
function openConvert(t) {
  if (!t.clips?.length) return;
  convertTrack = t;
  const k = KINDS[t.kind] || (/哼|唱|人聲/.test(t.name) ? KINDS.voice : KINDS.violin);
  $('cvKind').value = t.kind === 'piano' ? 'poly' : k.conv;
  $('cvInst').innerHTML = instOptions(k.inst);
  const selC = S.selClip?.trackId === t.id;
  $('cvRangeSel').disabled = !selC;
  $('cvRangeSel').parentElement.style.opacity = selC ? 1 : 0.45;
  (selC ? $('cvRangeSel') : $('cvRangeAll')).checked = true;
  const lk = linkedTrack(t);
  $('cvUpdateRow').hidden = !lk;
  if (lk) { $('cvUpdateName').textContent = lk.name; $('cvUpdate').checked = true; }
  $('cvEngine').textContent = S.neural ? '✅ 使用精準模式（AI 辨識模型）' : '⚠️ 精準模式沒有裝好，目前用舊方法。請重新執行 install.bat。';
  $('convertModal').hidden = false;
}
$('cvKind').onchange = () => {
  const v = $('cvKind').value;
  $('cvInst').value = v === 'violin' ? 'violin' : v === 'poly' ? 'acoustic_grand_piano' : 'flute';
};
$('cvSens').oninput = (e) => { $('cvSensVal').textContent = e.target.value < 35 ? '乾淨' : e.target.value > 65 ? '細緻' : '平均'; };
$('cvCancel').onclick = () => { S.magicAfterConvert = false; $('convertModal').hidden = true; };
$('cvGo').onclick = async () => {
  const t = convertTrack;
  $('convertModal').hidden = true;
  const onlySel = $('cvRangeSel').checked && S.selClip?.trackId === t.id;
  const clips = onlySel ? t.clips.filter(c => c.id === S.selClip.clipId) : t.clips;
  const kind = $('cvKind').value;
  const sens = +$('cvSens').value / 100;
  const qv = $('cvQuant').value;
  busy('聲音轉音符中…（第一次會比較久）');
  try {
    const raw = [], curve = [];
    let engineUsed = 'neural', warning = '';
    for (const c of clips) {
      const r = await api(`/api/projects/${S.pid}/transcribe`, jsonOpts('POST',
        { file: c.file, kind, sensitivity: sens, start: c.offset, end: c.offset + c.length }));
      engineUsed = r.engine; if (r.warning) warning = r.warning;
      for (const n of r.notes) {
        const s0 = Math.max(c.start, c.start + (n.start - c.offset));
        const e0 = Math.min(c.start + c.length, c.start + (n.end - c.offset));
        if (e0 - s0 > 0.03) raw.push({ pitch: n.pitch, s: s0, e: e0, vel: n.vel });
      }
      if (r.curve?.length) curve.push({ start: c.start + (r.offset - c.offset), step: r.curve_step, data: r.curve });
    }
    const lo = lowestBeat();
    let notes = raw.map(n => {
      const sb = secToBeat(n.s), eb = secToBeat(n.e);
      return { pitch: n.pitch, start: sb, dur: eb - sb, vel: n.vel };
    });
    if (qv !== '0') notes = quantizeNotes(notes, { grid: qv, strength: 1, cleanup: true }).notes;
    notes = notes.map(n => { const sb = Math.max(lo, n.start); return { ...n, start: sb, dur: n.start + n.dur - sb }; }).filter(n => n.dur > 0.04);
    notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
    if (kind !== 'poly') {
      // 單音：同一時間只留一個，前一個音截到下一個音開始
      const clean = [];
      for (const n of notes) {
        const prev = clean[clean.length - 1];
        if (prev && Math.abs(prev.start - n.start) < 1e-6) { if (n.dur > prev.dur) clean[clean.length - 1] = n; continue; }
        if (prev && prev.start + prev.dur > n.start) prev.dur = n.start - prev.start;
        clean.push(n);
      }
      notes = clean.filter(n => n.dur > 0.04);
    } else {
      const seen = new Set();
      notes = notes.filter(n => { const k = n.pitch + ':' + n.start; if (seen.has(k)) return false; seen.add(k); return true; });
    }
    if (!notes.length) { toast('沒有抓到音符。錄音可能太小聲或太吵，可以把「靈敏度」往「細緻」調再試一次。', 'err', 7000); busy(null); return; }
    const inst = $('cvInst').value;
    const lk = linkedTrack(t);
    let target;
    if (lk && $('cvUpdate').checked) {
      // 只取代這次轉換的時間範圍
      const a = Math.min(...clips.map(c => secToBeat(c.start))), b = Math.max(...clips.map(c => secToBeat(c.start + c.length)));
      const as = beatToSec(a), bs = beatToSec(b);
      lk.notes = (lk.notes || []).filter(n => n.start + n.dur <= a + 1e-6 || n.start >= b - 1e-6).concat(notes).sort((x, y) => x.start - y.start);
      lk.curve = (lk.curve || []).filter(sg => sg.start + sg.data.length * sg.step <= as || sg.start >= bs).concat(curve);
      lk.instrument = inst; lk.program = INST_BY_NAME[inst].program;
      commit(); renderAll();
      target = lk;
    } else {
      target = addTrack({ type: 'midi', source: 'convert', fromTrack: t.id, name: uniqueName(`${t.name}（音符）`), instrument: inst,
        program: INST_BY_NAME[inst].program, notes, curve, color: t.color }, t.id);
    }
    engine.sampler(inst);
    toast(`轉出 ${notes.length} 個音符。按「🎧 只播這軌」試聽；想對照實際音高，可以打開「〰 音高曲線」。`, 'ok', 7000);
    if (engineUsed !== 'neural') toast(`AI 辨識模型這次無法使用，已自動改用舊方法轉換。原因：${warning || '未知'}（詳細記錄在 data\\error.log）`, 'err', 12000);
    openEditor(target.id);
    if (S.magicAfterConvert) { S.magicAfterConvert = false; openOneClick(target); }
  } catch (e) { S.magicAfterConvert = false; toast('轉換失敗：' + e.message, 'err', 8000); }
  busy(null);
};

// ------------------------------------------------------------ 匯出
async function renderOffline(tracks, { withMaster = true } = {}) {
  await engine.init();
  const from = contentStart(), end = songSeconds() + 2.5;
  const sr = 44100, len = Math.max(1, Math.ceil((end - from) * sr));
  const oc = new OfflineAudioContext(2, len, sr);
  for (const t of tracks) if (t.type === 'midi' && t.notes?.length) await engine.sampler(t.instrument).ready;
  for (const t of tracks) for (const c of t.clips || []) await loadBuffer(c.file);
  const mode = withMaster ? (S.proj.master || 'off') : 'off';
  const master = buildMaster(oc, mode, oc.destination);
  const at = (tl) => tl - from;
  if (withMaster) scheduleSongFade(master.fade.gain, from, at, 0, songSeconds());
  scheduleSong(oc, { tracks, from, at, startNow: 0, out: master.input, sched: { sources: [], gains: new Map(), chains: new Map(), nodes: [] }, vol: (t) => t.volume ?? 0.9 });
  const buf = await oc.startRendering();
  // 避免破音：太大聲就整體壓下來；有「最後修飾」時，也把太小聲的拉上來
  let peak = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) for (const v of buf.getChannelData(c)) { const a = Math.abs(v); if (a > peak) peak = a; }
  const target = mode !== 'off' ? 0.95 : 0.98;
  if (peak > 0 && (peak > 0.98 || mode !== 'off')) for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= target / peak; }
  return buf;
}
// 播放和匯出共用：把每一軌（錄音、音符、效果、淡入淡出、自動變化、琶音）排進時間表
function effectiveNotes(t, override = null) {
  const ns = override?.trackId === t.id ? override.notes : t.notes;
  return t.arp?.on ? arpeggiate(ns, t.arp) : ns;
}
function scheduleSong(ctx, { tracks, from, at, startNow, out, sched, vol, skipId = null, override = null, until = Infinity }) {
  const reverb = createReverb(ctx, out);
  sched.nodes.push(...reverb.nodes);
  const fromBeat = secToBeat(from);
  const beatToCtx = (b) => { const tl = beatToSec(b); return tl >= from ? at(tl) : startNow; };
  for (const t of tracks) {
    const ch = buildTrackChain(ctx, t.fx, out, reverb.input, spb());
    ch.volG.gain.value = vol(t);
    sched.chains.set(t.id, ch);
    sched.gains.set(t.id, ch.volG);
    scheduleAuto(ch.autoG.gain, t.auto?.vol, 1, fromBeat, beatToCtx, startNow);
    scheduleAuto(ch.pan.pan, t.auto?.pan, t.fx?.pan || 0, fromBeat, beatToCtx, startNow);
    if (skipId === t.id) continue; // 正在錄的那軌不播
    for (const c0 of t.clips || []) {
      const b = S.buffers.get(c0.file)?.buffer;
      if (!b) continue;
      if (c0.start >= until - 0.001) continue;
      // 循環播放：超過範圍的部分切掉，尾巴加一點點淡出，接回開頭時不會「啪」一聲
      const c = c0.start + c0.length > until ? { ...c0, length: until - c0.start, fadeOut: Math.max(Math.min(c0.fadeOut || 0, until - c0.start), 0.012) } : c0;
      const end = c.start + c.length;
      if (end <= from) continue;
      const src = ctx.createBufferSource();
      src.buffer = b;
      src.connect(clipFadeNode(ctx, c, ch.input, from, at, startNow));
      if (c.start >= from) src.start(at(c.start), c.offset, c.length);
      else src.start(startNow, c.offset + (from - c.start), end - from);
      sched.sources.push(src);
    }
    const notesOf = t.type === 'midi' ? effectiveNotes(t, override) : null;
    if (notesOf?.length) {
      const smp = engine.sampler(t.instrument);
      for (const n of notesOf) {
        const st = beatToSec(n.start);
        if (st >= until - 0.001) continue;
        const du = Math.min(beatToSec(n.start + n.dur), until) - st;
        if (st >= from - 0.001) sched.sources.push(smp.play(n.pitch, at(st), du, n.vel || 96, ch.input, ctx));
        else if (st + du > from + 0.05) sched.sources.push(smp.play(n.pitch, startNow, st + du - from, n.vel || 96, ch.input, ctx));
      }
    }
  }
}
// 歌曲結尾淡出（最後幾秒慢慢變小聲）
function scheduleSongFade(param, from, at, startNow, songEnd) {
  const f = +S.proj.fadeOut || 0;
  param.setValueAtTime(1, startNow);
  if (!f || songEnd <= 0) return;
  const fs = Math.max(contentStart(), songEnd - f);
  if (from >= songEnd) return;
  if (from > fs) { param.setValueAtTime(Math.max(0, (songEnd - from) / f), startNow); }
  else param.setValueAtTime(1, at(fs));
  param.linearRampToValueAtTime(0.0001, at(songEnd));
}
const hasContent = (t) => (t.clips?.length || t.notes?.length);
async function exportAudio(fmt, kind, hz = songHz()) {
  const tracks = S.proj.tracks.filter(t => hasContent(t) && (kind === 'stems' ? !t.mute : audible(t)));
  if (!tracks.length) { toast('沒有可以匯出的音軌（或都被靜音了）', 'err'); return; }
  if (S.playing) stopTransport();
  await saveNow();
  busy(kind === 'stems' ? '匯出分軌中…' : '混音匯出中…');
  const sfx = hz === 432 ? '_432Hz' : '';
  engine.tune = hz === 432 ? TUNE_432 : 1;   // 匯出時可以臨時用另一種，結束後還原
  try {
    const fd = new FormData();
    fd.append('fmt', fmt);
    if (kind === 'stems') {
      for (const t of tracks) fd.append('files', encodeWav(await renderOffline([t], { withMaster: false })), `${t.name}${sfx}.wav`);
    } else {
      fd.append('files', encodeWav(await renderOffline(tracks)), `${S.proj.name}${sfx}.wav`);
    }
    const r = await api(`/api/projects/${S.pid}/export_audio`, { method: 'POST', body: fd });
    toast(`已存到「匯出」資料夾：${r.files.join('、')}`, 'ok', 8000);
  } catch (e) { toast('匯出失敗：' + e.message, 'err', 8000); }
  applyTune();
  busy(null);
}
function arpOverrides() {
  const o = {};
  for (const t of S.proj.tracks) if (t.arp?.on && t.notes?.length) o[t.id] = effectiveNotes(t);
  return o;
}
async function exportMidi() {
  if (!S.proj.tracks.some(t => t.type === 'midi' && t.notes?.length)) { toast('還沒有任何音符可以匯出', 'err'); return; }
  await saveNow();
  try {
    const r = await api(`/api/projects/${S.pid}/export_midi`, jsonOpts('POST', { notes: arpOverrides() }));
    toast(`MIDI 已存到「匯出」資料夾：${r.files[0]}` + (r.shifted ? '。因為預備拍裡有音符，整首往後挪了一小節。' : ''), 'ok', 8000);
  } catch (e) { toast('匯出失敗：' + e.message, 'err'); }
}
async function exportXml() {
  if (!S.proj.tracks.some(t => t.type === 'midi' && t.notes?.length)) { toast('還沒有任何音符可以轉成樂譜。錄音軌要先「🎵 轉音符」。', 'err', 6000); return; }
  await saveNow();
  busy('產生樂譜中…');
  try {
    const r = await api(`/api/projects/${S.pid}/export_musicxml`, jsonOpts('POST', { notes: arpOverrides() }));
    toast(`樂譜已存到「匯出」資料夾：${r.files[0]}。用 MuseScore 打開就能排版、印出或存成 PDF。` + (r.shifted ? '（預備拍裡有音符，所以整首往後挪了一小節）' : ''), 'ok', 9000);
  } catch (e) { toast('匯出失敗：' + e.message, 'err'); }
  busy(null);
}
function tuneExportMenu(r, hz) {
  showMenu(r.left, r.bottom + 4, [
    { label: `${IS_IOS ? '🎧 M4A' : '🎧 MP3'}（${hz}Hz，整首混音）`, action: () => exportAudio('mp3', 'mix', hz) },
    { label: `🎵 WAV（${hz}Hz，整首混音）`, action: () => exportAudio('wav', 'mix', hz) },
    { label: `🎚 分軌 WAV（${hz}Hz）`, action: () => exportAudio('wav', 'stems', hz) },
  ]);
}
$('btnExport').onclick = (e) => {
  const r = (e.currentTarget || e.target).getBoundingClientRect();
  showMenu(r.left, r.bottom + 4, [
    { label: IS_IOS ? '🎧 M4A（整首混音，適合分享）' : '🎧 MP3（整首混音，適合分享）', action: () => exportAudio('mp3', 'mix') },
    { label: '🎵 WAV（整首混音，無損音質）', action: () => exportAudio('wav', 'mix') },
    { label: '🎚 分軌 WAV（每一軌各一個檔）', action: () => exportAudio('wav', 'stems') },
    { label: songHz() === 432 ? '🎵 改用 440Hz 匯出（一般音高）…' : '🎵 432Hz 版本…', action: () => tuneExportMenu(r, songHz() === 432 ? 440 : 432) },
    { label: '🎹 MIDI（音符，可以拉進 Reaper 換音色）', action: exportMidi },
    !IS_IOS && { label: '🎼 樂譜 MusicXML（用 MuseScore 打開）', action: exportXml },
  ]);
};

// ------------------------------------------------------------ 音符編輯器
const roll = new PianoRoll($('rollScroller'), {
  getTrack: () => getTrack(S.editorId),
  isLongPress: () => gesture.lpFired,
  penOnly: () => !!S.penSeen,
  beatsPerBar: () => S.proj ? bpb() : 4,
  preBeats: () => (S.proj && S.settings.count_in) ? bpb() : 0,
  getCurve: () => (S.settings.show_curve ? getTrack(S.editorId)?.curve : null),
  secToBeat: (s) => secToBeat(s),
  onChange: () => { commit(); const row = document.querySelector(`.track[data-id="${S.editorId}"] .lane`); drawLane(getTrack(S.editorId), row); },
  onPreview: (p) => { const t = getTrack(S.editorId); if (t && engine.ctx) engine.preview(t.instrument, p); },
  getPlayhead: () => S.proj ? secToBeat(S.playhead) : 0,
  isPlaying: () => S.playing,
  onRange: (r) => renderEdRange(r),
  onSeek: (b) => { if (S.recording) return; if (S.playing) stopTransport(); setPlayhead(beatToSec(b)); },
});
$('edInstrument').innerHTML = instOptions('');
function openEditor(id, scroll = true) {
  const t = getTrack(id);
  if (!t || t.type !== 'midi') return;
  const was = S.editorId;
  S.editorId = id;
  $('editor').hidden = false;
  $('edTitle').textContent = t.name;
  $('edInstrument').value = t.instrument;
  if (was !== id) { roll.sel.clear(); roll.range = null; renderEdRange(null); if (!$('quantPanel').hidden) closeQuantPanel(); }
  applyEditorHeight();
  updateCurveBtn();
  updateFollowBtn();
  syncOpenBtns();
  roll.resize();
  if (scroll && was !== id) roll.scrollToNotes();
}
function closeEditor() { closeQuantPanel(); if (S.sched?.loop) stopTransport(); roll.range = null; renderEdRange(null); S.editorId = null; $('editor').hidden = true; syncOpenBtns(); }
// 音軌名稱旁的 🎹：正在編輯的那一軌亮起來
function syncOpenBtns() { document.querySelectorAll('.track').forEach(r => r.querySelector('.t-open')?.classList.toggle('on', r.dataset.id === S.editorId)); }
function updateCurveBtn() {
  const t = getTrack(S.editorId);
  const has = !!t?.curve?.length;
  $('edCurve').disabled = !has;
  $('edCurve').classList.toggle('on', has && !!S.settings.show_curve);
  $('edCurve').title = has ? '顯示／隱藏你實際唱或拉的音高（藍色細線），用來對照有沒有轉錯' : '這一軌沒有音高曲線（只有從錄音轉出來的音符軌才有）';
}
$('edCurve').onclick = () => { S.settings.show_curve = !S.settings.show_curve; saveSettings(); updateCurveBtn(); roll.draw(); };
$('edClose').onclick = closeEditor;
// 拖曳音軌區和音符編輯器之間的分隔線，調整高度
function applyEditorHeight() {
  let h = null;
  try { h = parseInt(localStorage.getItem('editorHeight')); } catch {}
  $('editor').style.height = h ? clampEditorH(h) + 'px' : '';
}
function clampEditorH(h) {
  const total = $('main').clientHeight;
  return Math.max(160, Math.min(total - 120, h));
}
$('edResizer').addEventListener('pointerdown', (e) => {
  const el = $('edResizer');
  el.setPointerCapture(e.pointerId);
  const mainBottom = $('main').getBoundingClientRect().bottom;
  el.classList.add('dragging');
  el.onpointermove = (ev) => {
    $('editor').style.height = clampEditorH(mainBottom - ev.clientY) + 'px';
    roll.resize();
  };
  el.onpointerup = () => {
    el.onpointermove = el.onpointerup = null;
    el.classList.remove('dragging');
    try { localStorage.setItem('editorHeight', String(parseInt($('editor').style.height))); } catch {}
  };
});
$('edResizer').addEventListener('dblclick', () => {
  try { localStorage.removeItem('editorHeight'); } catch {}
  $('editor').style.height = '';
  roll.resize();
});
$('edPlay').onclick = () => togglePlay();
$('edSolo').onclick = () => togglePlay(S.editorId);
$('edSnap').onchange = (e) => { roll.setSnap(parseGrid(e.target.value)); };
// 📍 跟著播放線
function updateFollowBtn() {
  roll.followOn = S.settings.roll_follow !== false;
  $('edFollow').classList.toggle('on', roll.followOn);
}
$('edFollow').onclick = () => {
  S.settings.roll_follow = !(S.settings.roll_follow !== false);
  saveSettings(); updateFollowBtn();
  if (roll.followOn) { roll.followHold = false; if (S.playing) roll.followPlay(); }
};
$('edZoom').oninput = (e) => {
  const sc = $('rollScroller');
  const centerBeat = (sc.scrollLeft + sc.clientWidth / 2 - 56) / roll.pxBeat;
  roll.pxBeat = +e.target.value; roll.updateSize();
  sc.scrollLeft = centerBeat * roll.pxBeat + 56 - sc.clientWidth / 2;
};
$('edAll').onclick = () => roll.selectAll();
$('edDel').onclick = () => deleteNotes();
function deleteNotes() {
  if (roll.range) {
    const ripple = !!S.settings.ripple;
    const n = roll.deleteRange(ripple);
    toast(`已刪除這一段${n ? `（${n} 個音符）` : ''}${ripple ? '，後面的已往前接上' : ''}。Ctrl+Z 可以復原。`, 'ok', 3000);
    return true;
  }
  if (!roll.sel.size) return false;
  roll.deleteSelected(); return true;
}
// 尺規上選的一段：顯示範圍、只播這段
function renderEdRange(r) {
  $('edRangeBox').hidden = !r;
  $('edHint').hidden = !!r;
  if (!r) return;
  const pos = (b) => { if (b < -1e-6) return '預備拍'; const bar = Math.floor(b / bpb() + 1e-6); return `${bar + 1}-${+(b - bar * bpb() + 1).toFixed(2)}`; };
  $('edRangeInfo').textContent = `已選一段：小節-拍 ${pos(r.a)} → ${pos(r.b)}（${+(r.b - r.a).toFixed(2)} 拍）`;
  $('edRipple').checked = !!S.settings.ripple;
}
$('edRipple').onchange = (e) => { e.target.blur(); S.settings.ripple = e.target.checked; $('rippleChk').checked = e.target.checked; saveSettings(); };
$('edRangeClear').onclick = () => { roll.setRange(null); roll.sel.clear(); roll.draw(); };
// 🔁 只播這段：喇叭開著的軌都會播，靜音（打叉）的不播，跟一般播放一樣
async function toggleLoop() {
  if (S.recording) return;
  if (S.playing && S.sched?.loop) { stopTransport(); return; }
  const r = roll.range;
  if (!r) { toast('先在音符編輯器最上面的尺規（有小節數字那條）左右拖曳，選一段', 'err', 4000); return; }
  if (S.playing) stopTransport();
  const a = beatToSec(r.a), b = beatToSec(r.b);
  await startTransport(a, 0, { loop: { a, b } });
}
$('edLoop').onclick = toggleLoop;
$('edQuant').onclick = () => openQuantPanel();
// 🎯 對齊拍子面板：改設定時畫面立刻預覽，按「套用」才真的改
$('qpGrid').innerHTML = GRID_OPTIONS.map(o => `<option value="${o.v}">${o.label}</option>`).join('');
const quantOpts = () => ({ grid: S.settings.quant_grid || 'auto', strength: S.settings.quant_strength ?? 1, cleanup: S.settings.quant_cleanup !== false });
function openQuantPanel() {
  const t = getTrack(S.editorId);
  if (!t?.notes?.length) { toast('這一軌還沒有音符', 'err'); return; }
  const o = quantOpts();
  $('qpGrid').value = o.grid;
  (o.strength < 1 ? $('qpHalf') : $('qpFull')).checked = true;
  $('qpClean').checked = o.cleanup;
  $('qpAuto').checked = !!S.settings.auto_quant;
  $('qpScope').textContent = roll.sel.size ? `（選取的 ${roll.sel.size} 個音符）` : `（整軌 ${t.notes.length} 個音符）`;
  $('quantPanel').hidden = false;
  refreshQuantPreview();
}
function refreshQuantPreview() {
  const r = roll.previewQuantize(quantOpts());
  $('qpInfo').textContent = r ? `會調整 ${r.moved} 個音符的位置或長度${r.removed ? `，清掉 ${r.removed} 個碎音` : ''}。` : '';
}
function closeQuantPanel() { $('quantPanel').hidden = true; roll.cancelQuantize(); }
function readQuantPanel() {
  S.settings.quant_grid = $('qpGrid').value;
  S.settings.quant_strength = $('qpHalf').checked ? 0.5 : 1;
  S.settings.quant_cleanup = $('qpClean').checked;
  saveSettings(); refreshQuantPreview();
}
['qpGrid', 'qpFull', 'qpHalf', 'qpClean'].forEach(id => $(id).addEventListener('change', readQuantPanel));
$('qpAuto').onchange = (e) => { S.settings.auto_quant = e.target.checked; saveSettings(); };
$('qpCancel').onclick = closeQuantPanel;
$('qpApply').onclick = () => {
  const n = roll.applyQuantize();
  $('quantPanel').hidden = true;
  if (n) toast('已對齊拍子。不滿意可以按 Ctrl+Z 復原。', 'ok', 3500);
};
$('edUp').onclick = () => roll.transpose(1);
$('edDown').onclick = () => roll.transpose(-1);
// 音符編輯器裡長按（右鍵）音符：這個音符（或選取的音符）的選單
$('rollScroller').addEventListener('contextmenu', (e) => {
  const cv = e.target.closest('canvas');
  if (!cv || !roll.track) return;
  e.preventDefault();
  const [x, y] = roll.pos(e);
  const h = roll.hit(x, y);
  if (!h) return;
  if (!roll.sel.has(h.n)) { roll.sel.clear(); roll.sel.add(h.n); roll.draw(); }
  const n = roll.sel.size;
  const who = n > 1 ? `選取的 ${n} 個音` : '這個音';
  showMenu(e.clientX, e.clientY + 4, [
    { label: `❌ 刪除${who}`, danger: true, action: () => deleteNotes() },
    { label: '📋 複製', action: () => copyNotes() },
    { label: '⧉ 重複（接在後面）', action: () => dupNotes() },
    { label: '♯ 升半音', action: () => roll.transpose(1) },
    { label: '♭ 降半音', action: () => roll.transpose(-1) },
    { label: '⬆ 升八度', action: () => roll.transpose(12) },
    { label: '⬇ 降八度', action: () => roll.transpose(-12) },
    { label: '🎯 對齊拍子', action: () => openQuantPanel() },
  ]);
});
function copyNotes() {
  const n = roll.copy();
  const what = roll.range ? '這一段' : `${n} 個音符`;
  toast(n ? `已複製${what}。把播放線移到要貼的位置，再按「📌 貼上」。` : '請先選取要複製的音符（點一下、Shift + 拖曳框選，或在尺規上拖曳選一段）', n ? 'ok' : 'err');
}
function pasteNotes() {
  if (!PianoRoll.clipboard) { toast('還沒有複製任何音符', 'err'); return; }
  const q = roll.snap || 0.25;
  const b = Math.max(-bpb(), Math.round(secToBeat(S.playhead) / q) * q);
  roll.pasteAt(b);
}
function dupNotes() { if (!roll.duplicate()) toast('請先選取要重複的音符，或在尺規上拖曳選一段', 'err'); }
$('edCopy').onclick = copyNotes;
$('edPaste').onclick = pasteNotes;
$('edDup').onclick = dupNotes;
$('edInstrument').onchange = (e) => {
  const t = getTrack(S.editorId); if (!t) return;
  t.instrument = e.target.value; t.program = INST_BY_NAME[t.instrument].program;
  commit(); renderTracks(); layout(); engine.preview(t.instrument, 67);
};

// ------------------------------------------------------------ 上方列
$('btnPlay').onclick = () => togglePlay();
$('btnRec').onclick = startRecording;
$('btnHome').onclick = () => { if (S.recording) return; if (S.playing) stopTransport(); setPlayhead(0); $('arrange').scrollLeft = 0; };
$('bpm').onchange = async (e) => {
  let v = Math.round(+e.target.value);
  if (!(v >= 30 && v <= 260)) { e.target.value = S.proj.bpm; return; }
  if (S.proj.tracks.some(t => t.clips?.length) && v !== S.proj.bpm) {
    const ok = await dialog('已經有錄音了。改速度後，音符會跟著新速度移動，但錄音不會，兩者可能會對不齊。確定要改嗎？');
    if (!ok) { e.target.value = S.proj.bpm; return; }
  }
  S.proj.bpm = v; commit(); layout(); if (S.editorId) roll.updateSize();
};
$('timeSig').onchange = (e) => { S.proj.timeSig = e.target.value.split('/').map(Number); commit(); renderBeatDots(); layout(); if (S.editorId) roll.updateSize(); };
$('btnCountIn').onclick = () => {
  if (S.recording) return;
  S.settings.count_in = !S.settings.count_in;
  saveSettings();
  if (S.playhead < -preSec()) S.playhead = -preSec();
  renderAll();
  if (S.editorId) roll.updateSize();
  toast(S.settings.count_in ? '預備拍：開。錄音前會先數一小節，最左邊會出現預備拍區域。' : '預備拍：關。按下錄音就直接開始錄。', 'ok');
};
// ---------- 432Hz：每首歌各自記住（S.proj.tuning = 440 或 432）
const TUNE_432 = 432 / 440;
const songHz = () => (S.proj?.tuning === 432 ? 432 : 440);
function applyTune() {
  const hz = songHz();
  engine.tune = hz === 432 ? TUNE_432 : 1;
  const b = $('btnTune');
  b.textContent = `A=${hz}`;
  b.classList.toggle('on', hz === 432);
}
$('btnTune').onclick = () => {
  if (!S.proj) return;
  const was = S.playing ? S.playhead : null;
  if (was != null) stopTransport();
  S.proj.tuning = songHz() === 432 ? 440 : 432;
  commit();
  applyTune();
  if (was != null) startTransport(was);
  toast(songHz() === 432 ? 'A=432Hz：整首歌的音高調低一點點（速度不變）。這首歌會記住這個設定，匯出也會用 432Hz。' : 'A=440Hz：一般的標準音高。', 'ok', 6000);
};
$('btnSplit').onclick = splitAtPlayhead;
$('rippleChk').onchange = (e) => { S.settings.ripple = e.target.checked; $('edRipple').checked = e.target.checked; saveSettings(); };
$('btnUndo').onclick = undo;
$('btnRedo').onclick = redo;
$('projSelect').onchange = (e) => openProject(e.target.value);
$('btnNewProj').onclick = newProject;
$('btnProjMenu').onclick = (e) => {
  const r = (e.currentTarget || e.target).getBoundingClientRect();
  showMenu(r.left, r.bottom + 4, [
    { label: '✏️ 改歌名', action: async () => {
      const n = await dialog('歌名：', { input: S.proj.name });
      if (n?.trim()) { S.proj.name = n.trim(); commit(); await saveNow(); await refreshProjects(); }
    } },
    { label: '🎚 整首移調（升降 Key）', action: () => transposeMenu(r, null) },
    { label: `⏱ 在第 ${playheadBar() + 1} 小節換速度`, action: () => editTempoAt(playheadBar()) },
    { label: (S.proj.fadeOut ? '✔ ' : '') + '🌅 歌曲結尾淡出', action: toggleSongFade },
    { label: '❌ 刪除這首歌', danger: true, action: async () => {
      if (!await dialog(`確定要刪除「${S.proj.name}」嗎？\n（會移到 data/trash 資料夾，需要時可以手動找回）`)) return;
      await api(`/api/projects/${S.pid}`, { method: 'DELETE' });
      S.pid = null; S.dirty = false;
      await refreshProjects();
      if (!S.projects.length) { await api('/api/projects', jsonOpts('POST', { name: '我的第一首歌' })); await refreshProjects(); }
      await openProject(S.projects[0].id);
    } },
  ]);
};

// ------------------------------------------------------------ 移調、中途換速度
function transposeChord(sym, n) {
  const tr = (r) => { const i = NOTE_NAMES.indexOf(r.replace('Db', 'C#').replace('D#', 'Eb').replace('Gb', 'F#').replace('G#', 'Ab').replace('A#', 'Bb')); return i < 0 ? r : NOTE_NAMES[mod(i + n, 12)]; };
  return sym.replace(/^([A-G][#b]?)/, (m) => tr(m)).replace(/\/([A-G][#b]?)/, (m, r) => '/' + tr(r));
}
// 只動音符軌（錄音不會變），鼓不移調
function transposeTracks(list, n, withChords) {
  let count = 0;
  for (const t of list) {
    if (t.type !== 'midi' || isDrumKit(t.instrument) || !t.notes?.length) continue;
    for (const nt of t.notes) nt.pitch = Math.max(0, Math.min(127, nt.pitch + n));
    count++;
  }
  if (withChords) {
    for (const c of S.proj.chords || []) c.symbol = transposeChord(c.symbol, n);
    if (S.proj.key) S.proj.key = { ...S.proj.key, tonic: mod(S.proj.key.tonic + n, 12) };
  }
  return count;
}
function transposeMenu(anchor, track) {
  const opts = [];
  for (const n of [12, 5, 4, 3, 2, 1, -1, -2, -3, -4, -5, -12]) {
    const label = Math.abs(n) === 12 ? (n > 0 ? '升高一個八度' : '降低一個八度') : `${n > 0 ? '升' : '降'} ${Math.abs(n)} 個半音`;
    opts.push({ label, action: () => {
      const list = track ? [track] : S.proj.tracks;
      const c = transposeTracks(list, n, !track);
      if (!c) { toast('沒有可以移調的音符軌（錄音和鼓不會移調）', 'err'); return; }
      commit(); renderAll(); if (S.editorId) roll.draw();
      const hasAudio = !track && S.proj.tracks.some(t => t.clips?.length);
      toast(`已${n > 0 ? '升' : '降'} ${Math.abs(n)} 個半音` + (track ? '' : `（${c} 軌音符${S.proj.chords?.length ? '和和弦' : ''}）`) + (hasAudio ? '。注意：錄音本身不會跟著變調。' : ''), 'ok', 6000);
    } });
  }
  showMenu(anchor.left, anchor.bottom + 4, opts);
}
const playheadBar = () => Math.max(0, Math.floor(secToBeat(Math.max(0, S.playhead)) / bpb() + 1e-6));
async function editTempoAt(bar) {
  if (bar <= 0) {
    toast('第 1 小節的速度請直接改上方的「速度」。要中途換速度，先把播放線移到後面的小節。', '', 6000);
    $('bpm').focus(); return;
  }
  S.proj.tempos ||= [];
  const ex = S.proj.tempos.find(t => t.bar === bar);
  const cur = bpmAtBeat(bar * bpb());
  const v = await dialog(`從第 ${bar + 1} 小節開始的速度（BPM）：\n（清空就是取消這個換速度）`, { input: String(ex ? ex.bpm : Math.round(cur)) });
  if (v === null || v === false) return;
  const n = Math.round(+v);
  S.proj.tempos = S.proj.tempos.filter(t => t.bar !== bar);
  if (String(v).trim() && n >= 30 && n <= 260) S.proj.tempos.push({ bar, bpm: n });
  else if (String(v).trim()) { toast('速度要在 30～260 之間', 'err'); return; }
  S.proj.tempos.sort((a, b) => a.bar - b.bar);
  commit(); layout(); if (S.editorId) roll.updateSize();
  toast(String(v).trim() ? `第 ${bar + 1} 小節開始改成 ${n}。後面的音符和鼓會跟著新速度，錄音不會。` : '已取消這個換速度', 'ok', 6000);
}
$('ruler').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (S.recording) return;
  const r = $('ruler').getBoundingClientRect();
  const sec = SEC(e.clientX - r.left);
  const bar = Math.max(0, Math.round(secToBeat(Math.max(0, sec)) / bpb()));
  const ex = (S.proj.tempos || []).find(t => t.bar === bar);
  const items = [{ label: bar > 0 ? `⏱ 從第 ${bar + 1} 小節換速度…` : '⏱ 修改歌曲速度（第 1 小節）', action: () => editTempoAt(bar) }];
  if (ex) items.push({ label: `❌ 取消第 ${bar + 1} 小節的換速度`, danger: true, action: () => { S.proj.tempos = S.proj.tempos.filter(t => t !== ex); commit(); layout(); } });
  showMenu(e.clientX, e.clientY, items);
});
function toggleSongFade() {
  S.proj.fadeOut = S.proj.fadeOut ? 0 : 4;
  commit(); layout();
  toast(S.proj.fadeOut ? '歌曲結尾淡出：開（最後 4 秒慢慢變小聲，播放和匯出都會套用）' : '歌曲結尾淡出：關', 'ok', 5000);
}

// ------------------------------------------------------------ 設定
async function saveSettings() { S.settings = await api('/api/settings', jsonOpts('PUT', S.settings)); }
async function fillAudioDevices() {
  const sel = $('setAudioIn');
  let devs = [];
  try { devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput'); } catch {}
  const hasLabels = devs.some(d => d.label);
  $('setAudioPerm').hidden = hasLabels;
  sel.innerHTML = `<option value="">系統預設</option>` + devs.filter(d => d.deviceId && d.deviceId !== 'default')
    .map((d, i) => `<option value="${d.deviceId}">${esc(d.label || '輸入裝置 ' + (i + 1))}</option>`).join('');
  sel.value = S.settings.audio_input_id || '';
  if (sel.value !== (S.settings.audio_input_id || '')) sel.value = '';
}
async function fillMidiDevices() {
  const r = await api('/api/midi/inputs');
  const sel = $('setMidiIn');
  midiState.current = r.current;
  if (!r.ok) {
    sel.innerHTML = '<option>（USB 鍵盤功能沒有裝好）</option>'; sel.disabled = true;
    $('setMidiStatus').textContent = '請重新執行 install.bat。錯誤：' + r.error;
    return;
  }
  sel.disabled = false;
  sel.innerHTML = `<option value="">不使用</option>` + r.inputs.map(n => `<option>${esc(n)}</option>`).join('');
  sel.value = r.current || '';
  $('setMidiStatus').textContent = r.inputs.length ? (r.current ? `✅ 已連接：${r.current}（彈一下琴，上方的 🎹 會亮）` : '請選擇你的電鋼琴')
    : '沒有偵測到 USB 鍵盤。請確認電鋼琴已開機、USB 線已接好，再按「重新偵測」。';
  $('midiLed').classList.toggle('connected', !!r.current);
}
$('btnSettings').onclick = async () => {
  $('setLatency').value = S.settings.latency_ms || 0;
  $('setHpReminder').checked = !!S.settings.headphone_reminder;
  $('setAutoQuant').checked = !!S.settings.auto_quant;
  $('setApiKey').value = S.settings.gemini_api_key || '';
  $('setModel').value = S.settings.gemini_model || '';
  $('settingsModal').hidden = false;
  await fillAudioDevices().catch(() => {});
  await fillMidiDevices().catch(() => {});
};
$('setClose').onclick = () => { $('settingsModal').hidden = true; };
$('setAutoQuant').onchange = (e) => { S.settings.auto_quant = e.target.checked; saveSettings(); };
$('setHpReminder').onchange = (e) => { S.settings.headphone_reminder = e.target.checked; S.hpShown = false; saveSettings(); };
$('setAudioPerm').onclick = async () => {
  try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(t => t.stop()); } catch (e) { toast('沒有取得麥克風權限：' + e.message, 'err'); }
  fillAudioDevices();
};
$('setAudioIn').onchange = async (e) => {
  S.settings.audio_input_id = e.target.value; await saveSettings();
  const armed = getTrack(S.armedId);
  if (armed?.type === 'audio') { disarm(); await toggleArm(armed); }
};
$('setMidiRefresh').onclick = () => fillMidiDevices();
$('setMidiIn').onchange = async (e) => {
  try { const r = await api('/api/midi/open', jsonOpts('POST', { name: e.target.value })); midiState.current = r.current; }
  catch (err) { toast(err.message, 'err'); }
  S.settings = await api('/api/settings');
  fillMidiDevices();
};
$('setLatency').onchange = (e) => { S.settings.latency_ms = Math.max(0, Math.min(500, Math.round(+e.target.value || 0))); saveSettings(); };
$('setCalibrate').onclick = async () => {
  const armed = getTrack(S.armedId);
  if (S.input) { disarm(); renderTracks(); layout(); }
  busy('校正中，請保持安靜…');
  try {
    await engine.init();
    const ms = await engine.calibrate(S.settings.audio_input_id);
    S.settings.latency_ms = ms; await saveSettings();
    $('setLatency').value = ms;
    toast(`校正完成：延遲 ${ms} 毫秒`, 'ok');
  } catch (e) { toast('校正失敗：' + e.message + '。請拿掉耳機、把音量調大一點再試一次。', 'err', 8000); }
  busy(null);
  if (armed) toggleArm(armed);
};


// ================================================================= 段落、和弦列
const SEC_KINDS = { intro: ['前奏', '#8C96AA', 4], verse: ['主歌', '#5DD39E', 8], chorus: ['副歌', '#F2B35B', 8], bridge: ['間奏', '#A98BF5', 4], outro: ['尾奏', '#8C96AA', 4] };
function secLayout() {
  let bar = 0;
  return (S.proj?.sections || []).map(sc => {
    const o = { ...sc, bar, start: bar * bpb() };
    bar += sc.bars;
    return o;
  });
}
const secLabel = (sc) => sc.name || SEC_KINDS[sc.kind]?.[0] || '段落';
function drawSecLane() {
  const c = $('secLane'); if (!c || !S.proj) return;
  // v2.5.3：段落列平常隱藏，只有「✨ 完成整首歌」之後才顯示（只能看，不能手動改）
  const show = !!(S.proj.sectionsAuto && S.proj.sections?.length);
  if ($('secRow').hidden === show) { $('secRow').hidden = !show; requestAnimationFrame(() => layout()); }
  const g = c.getContext('2d'), dpr = window.devicePixelRatio || 1;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = c.width / dpr, h = 26;
  g.fillStyle = '#0D0E11'; g.fillRect(0, 0, w, h);
  const lay = secLayout();
  if (!lay.length) {
    g.fillStyle = cssVar('--muted'); g.font = '12px Inter, "Noto Sans TC", system-ui';
    g.fillText('按「＋ 段落」或「AI 作曲助手」安排前奏、主歌、副歌…', X(0) + 8, 17);
    return;
  }
  for (const sc of lay) {
    const x0 = X(beatToSec(sc.start)), x1 = X(beatToSec(sc.start + sc.bars * bpb()));
    const col = SEC_KINDS[sc.kind]?.[1] || '#8C96AA';
    roundRect(g, x0 + 1, 4, x1 - x0 - 4, h - 8, 5);
    g.fillStyle = hexA(col, 0.14); g.fill();
    g.strokeStyle = hexA(col, 0.4); g.lineWidth = 1; g.stroke();
    g.save(); g.clip();
    g.fillStyle = col; g.font = '600 11px Inter, "Noto Sans TC", system-ui';
    g.fillText(`${secLabel(sc)} · ${sc.bars} 小節`, x0 + 8, 17);
    g.restore();
  }
}
function drawChordLane() {
  const c = $('chordLane'); if (!c || !S.proj) return;
  const g = c.getContext('2d'), dpr = window.devicePixelRatio || 1;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = c.width / dpr, h = 26;
  g.fillStyle = '#0D0E11'; g.fillRect(0, 0, w, h);
  for (let b = 0; X(beatToSec(b * bpb())) < w; b++) { g.fillStyle = 'rgba(255,255,255,0.04)'; g.fillRect(Math.round(X(beatToSec(b * bpb()))), 0, 1, h); }
  const chords = S.proj.chords || [];
  if (!chords.length) {
    g.fillStyle = cssVar('--muted'); g.font = '12px Inter, "Noto Sans TC", system-ui';
    g.fillText('還沒有和弦。點這裡加一個，或按旋律那一軌的 ✨ 自動配（自動鼓手不需要和弦）', X(0) + 8, 17);
  }
  for (const ch of chords) {
    const x0 = X(beatToSec(ch.start)), x1 = X(beatToSec(ch.start + ch.dur));
    roundRect(g, x0 + 1, 4, x1 - x0 - 4, h - 8, 5);
    g.fillStyle = ch.warn ? 'rgba(242,150,60,0.16)' : '#171A21'; g.fill();
    g.strokeStyle = ch.warn ? 'rgba(242,150,60,0.85)' : 'rgba(255,255,255,0.07)'; g.lineWidth = 1; g.stroke();
    g.fillStyle = ch.warn ? '#F5B46B' : '#BFD3F5'; g.font = '600 11px "JetBrains Mono", ui-monospace, monospace';
    g.fillText(ch.symbol, x0 + 8, 17);
  }
  $('keyLabel').textContent = S.proj.key ? keySymbol(S.proj.key) : '';
  $('chordSound').textContent = S.proj.chordAudible === false ? '🔇' : '🔊';
}
function addSection(kind) {
  S.proj.sections = S.proj.sections || [];
  S.proj.sections.push({ id: uid(), kind, bars: SEC_KINDS[kind][2] });
  commit(); layout(); renderAiPane1();
}
$('secAdd').onclick = (e) => {
  const r = (e.currentTarget || e.target).getBoundingClientRect();
  showMenu(r.left, r.bottom + 4, Object.entries(SEC_KINDS).map(([k, v]) => ({ label: `＋ ${v[0]}`, action: () => addSection(k) })));
};
$('secLane').addEventListener('pointerdown', (e) => {
  if (S.proj?.sectionsAuto) return;
  const r = $('secLane').getBoundingClientRect();
  const beat = secToBeat(SEC(e.clientX - r.left));
  const sc = secLayout().find(x => beat >= x.start && beat < x.start + x.bars * bpb());
  if (!sc) { $('secAdd').click(); return; }
  const real = S.proj.sections.find(x => x.id === sc.id);
  showMenu(e.clientX, e.clientY + 6, [
    ...Object.entries(SEC_KINDS).filter(([k]) => k !== real.kind).map(([k, v]) => ({ label: `改成「${v[0]}」`, action: () => { real.kind = k; delete real.name; commit(); layout(); } })),
    { label: '📏 改小節數', action: async () => {
      const n = await dialog(`「${secLabel(real)}」要幾小節？`, { input: String(real.bars) });
      const v = parseInt(n); if (v >= 1 && v <= 64) { real.bars = v; commit(); layout(); }
    } },
    { label: '✨ AI 寫這段旋律', action: () => openAi(2, real.id) },
    { label: '✨ AI 配這段和弦', action: () => openAi(3, real.id) },
    { label: '❌ 刪除這個段落', danger: true, action: () => { S.proj.sections = S.proj.sections.filter(x => x !== real); commit(); layout(); } },
  ]);
});
$('chordSound').onclick = () => { S.proj.chordAudible = S.proj.chordAudible === false; commit(); layout(); };
$('chordLane').addEventListener('pointerdown', (e) => {
  const r = $('chordLane').getBoundingClientRect();
  const beat = secToBeat(SEC(e.clientX - r.left));
  if (beat < 0) return;
  S.proj.chords = S.proj.chords || [];
  const ch = S.proj.chords.find(c => beat >= c.start && beat < c.start + c.dur);
  const key = S.proj.key || { tonic: 0, mode: 'major' };
  const dia = diatonicChords(key);
  const setSym = (sym) => {
    if (!parseChord(sym)) { toast('看不懂這個和弦名稱', 'err'); return; }
    if (ch) { ch.symbol = sym; delete ch.warn; }
    else {
      const a = Math.floor(beat / bpb()) * bpb();
      S.proj.chords = S.proj.chords.filter(c => c.start + c.dur <= a || c.start >= a + bpb());
      S.proj.chords.push({ start: a, dur: bpb(), symbol: sym });
      S.proj.chords.sort((x, y) => x.start - y.start);
    }
    commit(); layout();
    const p = parseChord(sym);
    if (engine.ctx) for (const n of voiceChord(p, 52, 72)) engine.preview('acoustic_grand_piano', n, 70);
  };
  // 建議：這一格跟旋律最搭的 3 個和弦
  const ref = chordRefMelody();
  const a0 = ch ? ch.start : Math.floor(beat / bpb()) * bpb(), a1 = ch ? ch.start + ch.dur : a0 + bpb();
  const sug = ref.length ? suggestChords(ref, key, a0, a1, bpb(), ch?.symbol) : [];
  showMenu(e.clientX, e.clientY + 6, [
    ...(ch?.warn ? [{ label: '⚠ 這個和弦跟旋律不太搭，建議換成：', action: () => {} }] : []),
    ...sug.map(t => ({ label: `💡 ${t}（跟旋律比較搭）`, action: () => setSym(t) })),
    ...dia.triads.map(t => ({ label: `${t}`, action: () => setSym(t) })),
    ...dia.sevenths.slice(0, 6).map(t => ({ label: `${t}`, action: () => setSym(t) })),
    { label: '⌨ 自己輸入和弦…', action: async () => { const v = await dialog('和弦名稱（例如 Am7、F/A、Gsus4）：', { input: ch?.symbol || '' }); if (v?.trim()) setSym(v.trim()); } },
    ch && { label: '↔ 拆成兩半', action: () => { if (ch.dur < 1) return; const h = ch.dur / 2; S.proj.chords.push({ start: ch.start + h, dur: h, symbol: ch.symbol }); ch.dur = h; S.proj.chords.sort((x, y) => x.start - y.start); commit(); layout(); } },
    ch && { label: '❌ 刪除這個和弦', danger: true, action: () => { S.proj.chords = S.proj.chords.filter(c => c !== ch); commit(); layout(); } },
  ]);
});

// ================================================================= AI 作曲助手
const AI = { tab: 1, style: 'pop', parts: null, melResults: [], chResults: [] };
function melodyTrack() {
  return getTrack(S.proj.melodyTrackId) ||
    S.proj.tracks.find(t => t.type === 'midi' && t.source !== 'ai' && t.notes?.length && !isDrumKit(t.instrument));
}
function ensureKey() {
  if (!S.proj.key) {
    const m = melodyTrack();
    S.proj.key = m?.notes?.length ? detectKey(m.notes) : { tonic: 0, mode: 'major' };
  }
  return S.proj.key;
}
function aiTab(n) {
  AI.tab = n;
  document.querySelectorAll('.ai-tabs button').forEach(b => b.classList.toggle('on', +b.dataset.tab === n));
  document.querySelectorAll('.ai-pane').forEach(p => p.hidden = +p.dataset.pane !== n);
  if (n === 1) renderAiPane1();
  if (n === 2) renderAiPane2();
  if (n === 3) renderAiPane3();
  if (n === 4) renderAiPane4();
}
function openAi(tab = 1, secId = null) {
  if (S.playing) stopTransport();
  ensureKey();
  $('aiModal').hidden = false;
  aiTab(tab);
  if (secId) { if (tab === 2) $('aiMelSec').value = secId; if (tab === 3) $('aiChScope').value = secId; }
}
$('aiOpen').onclick = () => openAi(1);
$('aiOpen').hidden = true;   // v2.5.3：改用每一軌上的 ✨（程式碼保留，要恢復把這行拿掉）
$('aiClose').onclick = () => { if (S.playing) stopTransport(); $('aiModal').hidden = true; commit(false); renderAll(); };
document.querySelectorAll('.ai-tabs button').forEach(b => b.onclick = () => { if (S.playing) stopTransport(); aiTab(+b.dataset.tab); });

// ---- ① 段落與調性
$('aiKeyTonic').innerHTML = NOTE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join('');
function renderAiPane1() {
  if ($('aiModal').hidden) return;
  const mels = S.proj.tracks.filter(t => t.type === 'midi' && !isDrumKit(t.instrument) && t.source !== 'ai' && t.source !== 'drummer');
  $('aiMelTrack').innerHTML = mels.length ? mels.map(t => `<option value="${t.id}">${esc(t.name)}（${t.notes?.length || 0} 個音）</option>`).join('')
    : '<option value="">（還沒有音符軌：先把錄音「🎵 轉音符」，或用 USB 鍵盤錄）</option>';
  const mt = melodyTrack(); if (mt) $('aiMelTrack').value = mt.id;
  const k = ensureKey();
  $('aiKeyTonic').value = k.tonic; $('aiKeyMode').value = k.mode;
  const list = $('aiSecList');
  const lay = secLayout();
  list.innerHTML = lay.length ? '' : '<p class="muted small">還沒有段落。可以按下面的按鈕新增，或按「💡 依照我的旋律建議段落」。</p>';
  lay.forEach((sc, i) => {
    const row = document.createElement('div');
    row.className = 'sec-item';
    row.innerHTML = `<span class="sw" style="background:${SEC_KINDS[sc.kind]?.[1]}"></span>
      <select>${Object.entries(SEC_KINDS).map(([k, v]) => `<option value="${k}" ${k === sc.kind ? 'selected' : ''}>${v[0]}</option>`).join('')}</select>
      <input type="number" min="1" max="64" value="${sc.bars}"> 小節 <span class="muted small">（第 ${sc.bar + 1}～${sc.bar + sc.bars} 小節）</span>
      <button class="icon" title="上移">↑</button><button class="icon" title="刪除">✕</button>`;
    const real = S.proj.sections[i];
    const [sel, num] = row.querySelectorAll('select, input');
    sel.onchange = () => { real.kind = sel.value; delete real.name; commit(); layout(); renderAiPane1(); };
    num.onchange = () => { const v = parseInt(num.value); if (v >= 1 && v <= 64) { real.bars = v; commit(); layout(); renderAiPane1(); } };
    const [up, del] = row.querySelectorAll('button');
    up.onclick = () => { if (i > 0) { const a = S.proj.sections; [a[i - 1], a[i]] = [a[i], a[i - 1]]; commit(); layout(); renderAiPane1(); } };
    del.onclick = () => { S.proj.sections.splice(i, 1); commit(); layout(); renderAiPane1(); };
    list.appendChild(row);
  });
}
$('aiMelTrack').onchange = (e) => { S.proj.melodyTrackId = e.target.value; commit(); };
$('aiKeyTonic').onchange = $('aiKeyMode').onchange = () => { S.proj.key = { tonic: +$('aiKeyTonic').value, mode: $('aiKeyMode').value }; commit(); layout(); };
$('aiKeyDetect').onclick = () => {
  const m = melodyTrack();
  if (!m?.notes?.length) { toast('還沒有旋律可以偵測', 'err'); return; }
  S.proj.key = detectKey(m.notes); commit(); layout(); renderAiPane1();
  toast(`偵測結果：${keyName(S.proj.key)}`, 'ok');
};
document.querySelectorAll('#aiModal [data-add]').forEach(b => b.onclick = () => addSection(b.dataset.add));
$('aiSecSuggest').onclick = async () => {
  const m = melodyTrack();
  const notes = (m?.notes || []).filter(n => n.start >= 0);
  if (!notes.length) { toast('還沒有旋律。先把錄音轉成音符，或用 USB 鍵盤錄一段。', 'err'); return; }
  if (S.proj.sections?.length && !await dialog('要用建議的段落取代目前的段落嗎？')) return;
  const end = Math.max(...notes.map(n => n.start + n.dur));
  const first = Math.min(...notes.map(n => n.start));
  const melBars = Math.max(4, Math.ceil(end / bpb() / 4) * 4);
  const secs = [];
  const introBars = Math.floor(first / bpb());
  if (introBars >= 2) secs.push({ id: uid(), kind: 'intro', bars: introBars });
  secs.push({ id: uid(), kind: 'verse', bars: melBars - (introBars >= 2 ? introBars : 0) });
  secs.push({ id: uid(), kind: 'chorus', bars: 8 });
  secs.push({ id: uid(), kind: 'outro', bars: 4 });
  S.proj.sections = secs;
  commit(); layout(); renderAiPane1();
  toast(introBars >= 2 ? '已建議：前奏 → 主歌（你的旋律）→ 副歌 → 尾奏' : '已建議：主歌（你的旋律）→ 副歌 → 尾奏。想要前奏可以按「⏩ 前面空出 4 小節給前奏」', 'ok', 7000);
};
$('aiShiftIntro').onclick = async () => {
  if (!await dialog('所有錄音、音符、和弦都會往後挪 4 小節，前面空出來放前奏。要繼續嗎？（可以復原）')) return;
  const db = 4 * bpb(), ds = beatToSec(db);
  for (const t of S.proj.tracks) {
    for (const c of t.clips || []) c.start += ds;
    for (const n of t.notes || []) n.start += db;
    for (const seg of t.curve || []) seg.start += ds;
  }
  for (const c of S.proj.chords || []) c.start += db;
  S.proj.sections = S.proj.sections || [];
  if (S.proj.sections[0]?.kind !== 'intro') S.proj.sections.unshift({ id: uid(), kind: 'intro', bars: 4 });
  commit(); layout(); renderAiPane1();
  toast('已經往後挪 4 小節，前面是「前奏」段落。到「② 寫旋律」可以請 AI 寫前奏。', 'ok', 7000);
};

// ---- 共用：AI 呼叫、迷你預覽圖
function aiContext(style) {
  const m = melodyTrack();
  const inst = m?.instrument || 'violin';
  return {
    bpm: S.proj.bpm, beatsPerBar: bpb(), beatUnit: S.proj.timeSig[1], key: ensureKey(),
    sections: secLayout().map(x => ({ kind: x.kind, name: secLabel(x), bars: x.bars, bar: x.bar })),
    melody: (m?.notes || []).filter(n => n.start >= 0).map(n => ({ pitch: n.pitch, start: +n.start.toFixed(3), dur: +n.dur.toFixed(3) })),
    chords: (S.proj.chords || []).map(c => ({ start: c.start, dur: c.dur, symbol: c.symbol })),
    style: style || '',
    range: /violin|viola/.test(inst) ? 'violin' : /flute|pan_flute|shakuhachi/.test(inst) ? 'flute' : 'other',
  };
}
async function callAi(what, body) {
  if (!S.settings.gemini_api_key) {
    toast('還沒有設定 Gemini API key。請到 ⚙ 設定貼上。', 'err', 7000);
    $('btnSettings').click();
    throw new Error('no key');
  }
  return api(`/api/ai/${what}`, jsonOpts('POST', body));
}
function miniRoll(canvas, notes, lenBeats) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 600, h = 60;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#0D0E11'; g.fillRect(0, 0, w, h);
  for (let b = 0; b <= lenBeats; b += bpb()) { g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(Math.round(b / lenBeats * w), 0, 1, h); }
  if (!notes.length) return;
  let lo = Math.min(...notes.map(n => n.pitch)) - 1, hi = Math.max(...notes.map(n => n.pitch)) + 1;
  const rh = Math.min(6, (h - 6) / (hi - lo + 1));
  g.fillStyle = '#A98BF5';
  for (const n of notes) g.fillRect(n.start / lenBeats * w, 3 + (hi - n.pitch) * rh, Math.max(2, n.dur / lenBeats * w - 1), Math.max(2, rh - 1));
}
function stopPreviewIfAny() { if (S.playing) stopTransport(); document.querySelectorAll('.ai-card .pv').forEach(b => b.textContent = b.dataset.label); }

// ---- ② 寫旋律
function renderAiPane2() {
  const lay = secLayout();
  $('aiMelSec').innerHTML = lay.length ? lay.map(x => `<option value="${x.id}">${secLabel(x)}（第 ${x.bar + 1}～${x.bar + x.bars} 小節）</option>`).join('')
    : '<option value="">（請先到「① 段落與調性」安排段落）</option>';
  const m = melodyTrack();
  if (m && lay.length) {
    // 預設選第一個「還沒有旋律」的段落
    const empty = lay.find(x => !m.notes.some(n => n.start >= x.start && n.start < x.start + x.bars * bpb()));
    if (empty) $('aiMelSec').value = empty.id;
  }
}
$('aiMelGo').onclick = async () => {
  const sc = secLayout().find(x => x.id === $('aiMelSec').value);
  if (!sc) { toast('請先在「① 段落與調性」安排段落', 'err'); aiTab(1); return; }
  stopPreviewIfAny();
  busy('AI 正在寫旋律…（大約 10～30 秒）');
  try {
    const r = await callAi('melody', { ...aiContext($('aiMelStyle').value), target: { kind: sc.kind, bars: sc.bars, bar: sc.bar } });
    AI.melResults = r.variants.map(v => ({ ...v, sec: sc }));
    renderMelResults();
  } catch (e) { if (e.message !== 'no key') toast('AI 寫旋律失敗：' + e.message, 'err', 9000); }
  busy(null);
};
function renderMelResults() {
  const box = $('aiMelResults');
  box.innerHTML = '';
  AI.melResults.forEach((v, i) => {
    const len = v.sec.bars * bpb();
    const card = document.createElement('div');
    card.className = 'ai-card';
    card.innerHTML = `<div class="t">版本 ${i + 1}</div><div class="d">${esc(v.name || '')}</div><canvas></canvas>
      <div class="acts"><button class="pv" data-label="▶ 放進歌裡試聽">▶ 放進歌裡試聽</button><button class="primary use">✔ 使用這個版本</button></div>`;
    box.appendChild(card);
    requestAnimationFrame(() => miniRoll(card.querySelector('canvas'), v.notes, len));
    card.querySelector('.pv').onclick = async (e) => {
      if (S.playing) { stopPreviewIfAny(); return; }
      let m = melodyTrack();
      const base = (m?.notes || []).filter(n => n.start < v.sec.start || n.start >= v.sec.start + len);
      const notes = base.concat(v.notes.map(n => ({ ...n, start: n.start + v.sec.start }))).sort((a, b) => a.start - b.start);
      const from = Math.max(0, beatToSec(v.sec.start - (v.sec.bar > 0 ? bpb() : 0)));
      e.target.textContent = '⏹ 停止';
      if (!m) { toast('還沒有主旋律軌，按「使用」時會自動新增一軌', ''); }
      setPlayhead(from);
      S.onPlayEnd = () => { e.target.textContent = e.target.dataset.label; };
      await startTransport(from, 0, { override: m ? { trackId: m.id, notes } : null, until: beatToSec(v.sec.start + len) + 0.3 });
      if (!m) {
        const smp = engine.sampler('violin'); await smp.ready;
        const t0 = engine.ctx.currentTime + 0.1 - from + beatToSec(v.sec.start) - (S.playhead - from);
        for (const n of v.notes) S.sched?.sources.push(smp.play(n.pitch, t0 + beatToSec(n.start), beatToSec(n.dur), n.vel, engine.master));
      }
    };
    card.querySelector('.use').onclick = () => {
      stopPreviewIfAny();
      let m = melodyTrack();
      if (!m) {
        m = addTrack({ type: 'midi', source: 'blank', name: uniqueName('主旋律'), instrument: 'violin', program: 40, notes: [] });
        S.proj.melodyTrackId = m.id;
      }
      m.notes = (m.notes || []).filter(n => n.start < v.sec.start || n.start >= v.sec.start + len)
        .concat(v.notes.map(n => ({ ...n, start: n.start + v.sec.start }))).sort((a, b) => a.start - b.start);
      commit(); layout();
      toast(`已把版本 ${i + 1} 放進「${m.name}」的${secLabel(v.sec)}。可以在音符編輯器裡修改。`, 'ok', 7000);
    };
  });
}

// ---- ③ 配和弦
function renderAiPane3() {
  const lay = secLayout();
  const m = melodyTrack();
  const end = Math.max(songSeconds(), 0);
  const songBars = Math.max(lay.reduce((a, x) => a + x.bars, 0), Math.ceil(secToBeat(end) / bpb()));
  $('aiChScope').innerHTML = `<option value="__all">整首（第 1～${songBars} 小節）</option>` +
    lay.map(x => `<option value="${x.id}">${secLabel(x)}（第 ${x.bar + 1}～${x.bar + x.bars} 小節）</option>`).join('');
  $('aiChScope').dataset.allBars = songBars;
  if (!m) $('aiChResults').innerHTML = '<p class="muted small">提醒：還沒有主旋律，AI 會照調性和段落自由配和弦。</p>';
}
function chordScope() {
  const v = $('aiChScope').value;
  if (v === '__all') return { startBar: 0, bars: +$('aiChScope').dataset.allBars || 8, label: '整首' };
  const sc = secLayout().find(x => x.id === v);
  return { startBar: sc.bar, bars: sc.bars, label: secLabel(sc) };
}
function applyChords(scope, list) {
  const a = scope.startBar * bpb(), b = a + scope.bars * bpb();
  S.proj.chords = (S.proj.chords || []).filter(c => c.start + c.dur <= a + 1e-6 || c.start >= b - 1e-6)
    .concat(list.map(c => ({ start: c.start + a, dur: c.dur, symbol: c.symbol }))).sort((x, y) => x.start - y.start);
  if (S.proj.chordAudible === undefined) S.proj.chordAudible = true;
  commit(); layout();
}
$('aiChQuick').onclick = () => {
  const scope = chordScope();
  const m = melodyTrack();
  const list = quickHarmonize(m?.notes || [], ensureKey(), scope.bars, bpb(), scope.startBar * bpb()).map(c => ({ ...c, start: c.start - scope.startBar * bpb() }));
  applyChords(scope, list);
  toast(`已配好 ${list.length} 個和弦（${keyName(ensureKey())}）。上方「和弦」列可以點來修改。`, 'ok', 6000);
};
$('aiChGo').onclick = async () => {
  const scope = chordScope();
  stopPreviewIfAny();
  busy('AI 正在配和弦…（大約 10～30 秒）');
  try {
    const r = await callAi('chords', { ...aiContext($('aiChStyle').value), scope });
    AI.chResults = r.options.map(o => ({ ...o, scope }));
    renderChResults();
  } catch (e) { if (e.message !== 'no key') toast('AI 配和弦失敗：' + e.message, 'err', 9000); }
  busy(null);
};
function renderChResults() {
  const box = $('aiChResults');
  box.innerHTML = '';
  AI.chResults.forEach((o, i) => {
    const card = document.createElement('div');
    card.className = 'ai-card';
    const bars = [];
    for (let b = 0; b < o.scope.bars; b++) {
      const inBar = o.chords.filter(c => c.start < (b + 1) * bpb() && c.start + c.dur > b * bpb() && c.start >= b * bpb() - 1e-6);
      bars.push(inBar.length ? inBar.map(c => c.symbol).join(' ') : '%');
    }
    card.innerHTML = `<div class="t">第 ${i + 1} 套</div><div class="d">${esc(o.name || '')}</div>
      <div class="d" style="color:var(--text);font-family:monospace;font-size:13px">| ${bars.map(esc).join(' | ')} |</div>
      <div class="acts"><button class="pv" data-label="▶ 試聽">▶ 試聽</button><button class="primary use">✔ 使用這套</button></div>`;
    box.appendChild(card);
    card.querySelector('.pv').onclick = async (e) => {
      if (S.playing) { stopPreviewIfAny(); return; }
      const saved = S.proj.chords, savedA = S.proj.chordAudible;
      const a = o.scope.startBar * bpb();
      S.proj.chords = (saved || []).filter(c => c.start + c.dur <= a || c.start >= a + o.scope.bars * bpb()).concat(o.chords.map(c => ({ ...c, start: c.start + a }))).sort((x, y) => x.start - y.start);
      S.proj.chordAudible = true;
      e.target.textContent = '⏹ 停止';
      const from = beatToSec(a);
      setPlayhead(from);
      S.onPlayEnd = () => { e.target.textContent = e.target.dataset.label; };
      try { await startTransport(from, 0, { until: beatToSec(a + o.scope.bars * bpb()) + 0.3 }); }
      finally { S.proj.chords = saved; S.proj.chordAudible = savedA; }
    };
    card.querySelector('.use').onclick = () => {
      stopPreviewIfAny();
      applyChords(o.scope, o.chords);
      toast(`已使用第 ${i + 1} 套和弦。上方「和弦」列可以點來修改。`, 'ok', 6000);
    };
  });
}

// ---- ④ 編曲伴奏
function renderAiPane4() {
  const st = $('aiStyles');
  st.innerHTML = '';
  for (const [k, v] of Object.entries(STYLES)) {
    const b = document.createElement('button');
    b.textContent = v.label;
    b.classList.toggle('on', AI.style === k);
    b.onclick = () => { AI.style = k; AI.parts = { ...STYLES[k].defaults }; renderAiPane4(); };
    st.appendChild(b);
  }
  if (!AI.parts) AI.parts = { ...STYLES[AI.style].defaults };
  const pp = $('aiParts');
  pp.innerHTML = '<span class="muted small">要哪些樂器：</span>';
  for (const k of ['keys', 'bass', 'drums', 'pad']) {
    const lab = document.createElement('label');
    lab.className = 'check';
    const instName = k === 'drums' ? '鼓組' : (INST_BY_NAME[STYLES[AI.style].parts[k]]?.label || '');
    lab.innerHTML = `<input type="checkbox" ${AI.parts[k] ? 'checked' : ''}> ${PART_LABEL[k]} <span class="muted small">(${instName})</span>`;
    lab.querySelector('input').onchange = (e) => { AI.parts[k] = e.target.checked; };
    pp.appendChild(lab);
  }
  const hasChords = S.proj.chords?.length;
  $('aiArrNote').textContent = hasChords ? `會依照目前的 ${S.proj.chords.length} 個和弦產生伴奏。` : '⚠️ 還沒有和弦。請先到「③ 配和弦」配好和弦（可以用「⚡ 快速配」）。';
}
$('aiArrGo').onclick = () => {
  if (!S.proj.chords?.length) { toast('還沒有和弦，請先到「③ 配和弦」。', 'err'); aiTab(3); return; }
  stopPreviewIfAny();
  let lay = secLayout();
  if (!lay.length) {
    const end = Math.max(...S.proj.chords.map(c => c.start + c.dur));
    lay = [{ kind: 'verse', bars: Math.ceil(end / bpb()), start: 0, bar: 0 }];
  }
  const res = arrange({
    chords: S.proj.chords, sections: lay, beatsPerBar: bpb(), style: AI.style, parts: AI.parts,
    drumDensity: +$('aiDrum').value / 100, energy: +$('aiEnergy').value / 100, seed: Math.floor(Math.random() * 1e9),
  });
  const st = STYLES[AI.style];
  let made = 0;
  for (const k of ['keys', 'bass', 'drums', 'pad']) {
    const existing = S.proj.tracks.find(t => t.source === 'ai' && t.role === k);
    if (!AI.parts[k] || !res[k].length) { if (existing && !AI.parts[k]) existing.notes = []; continue; }
    const inst = k === 'drums' ? 'drums' : st.parts[k];
    const name = `AI ${PART_LABEL[k]}`;
    if (existing) {
      existing.notes = res[k]; existing.instrument = inst; existing.program = INST_BY_NAME[inst]?.program ?? 0;
    } else {
      S.proj.tracks.push({ id: uid(), type: 'midi', source: 'ai', role: k, name, instrument: inst, program: INST_BY_NAME[inst]?.program ?? 0,
        notes: res[k], volume: k === 'drums' ? 0.75 : k === 'pad' ? 0.6 : 0.8, mute: false, solo: false,
        color: { keys: '#F2B35B', bass: '#5DD39E', drums: '#FF7A90', pad: '#8FB3FF' }[k] });
    }
    engine.sampler(inst);
    made++;
  }
  S.proj.chordAudible = false;
  S.proj.arrange = { style: AI.style, parts: AI.parts };
  commit(); renderAll();
  toast(`已產生 ${made} 條伴奏音軌（${st.label}）。不滿意可以再按一次，每次都會不太一樣。`, 'ok', 7000);
};
$('aiArrPlay').onclick = async () => {
  if (S.playing) { stopTransport(); $('aiArrPlay').textContent = '▶ 從頭聽聽看'; return; }
  setPlayhead(contentStart());
  $('aiArrPlay').textContent = '⏹ 停止';
  S.onPlayEnd = () => { $('aiArrPlay').textContent = '▶ 從頭聽聽看'; };
  await startTransport(S.playhead);
};

// ------------------------------------------------------------ ✨ 一鍵伴奏／完成整首歌
// 每一軌上的 ✨：拿這一軌當主旋律。不需要 Gemini、不用設段落。
const LEAD_INST = { ballad: 'violin', pop: 'electric_guitar_clean', cinema: 'oboe', lofi: 'vibraphone', guofeng: 'pan_flute', jazz: 'clarinet' };
const DRUM_OF = { ballad: 'ballad', pop: 'pop', cinema: 'ballad', lofi: 'lofi', guofeng: 'ballad', jazz: 'jazz' };
const ACC_COLORS = { keys: '#F2B35B', bass: '#5DD39E', drums: '#FF7A90', pad: '#8FB3FF', lead: '#C3B0FF' };
const OC = { track: null, mode: 'acc', style: 'ballad', parts: null };
function canMagic(t) {
  if (t.source === 'ai' || t.source === 'drummer') return false;
  if (t.type === 'midi') return !isDrumKit(t.instrument);
  return t.source === 'mic' || !!t.clips?.length;
}
function openOneClick(t) {
  if (S.recording) return;
  if (S.playing) stopTransport();
  if (t.type !== 'midi') {
    if (!t.clips?.length) { toast('這一軌還沒有錄音，先錄一段再按 ✨', '', 3500); return; }
    S.magicAfterConvert = true;
    toast('先把錄音轉成音符，轉好會自動接著產生伴奏。', '', 4000);
    openConvert(t); return;
  }
  if (!t.notes?.filter(n => n.start >= lowestBeat()).length) { toast('這一軌還沒有音符，先彈或錄一段旋律再按 ✨', '', 3500); return; }
  OC.track = t;
  OC.keys = rankKeys(t.notes.filter(n => n.start >= lowestBeat()), bpb()).slice(0, 3);
  OC.key = OC.keys[0];
  OC.style = S.proj.arrange?.style || OC.style;
  OC.parts = { ...STYLES[OC.style].defaults, drums: true };
  $('ocMel').textContent = t.name;
  $('ocAiWrap').hidden = !S.settings.gemini_api_key;
  renderOneClick();
  $('ocModal').hidden = false;
}
function renderOneClick() {
  $('ocModeAcc').classList.toggle('on', OC.mode === 'acc');
  $('ocModeSong').classList.toggle('on', OC.mode === 'song');
  $('ocModeNote').textContent = OC.mode === 'acc'
    ? '照你的旋律自動判斷調性、配和弦，產生跟旋律一樣長的伴奏。'
    : '前奏 → 你的旋律 → 間奏 → 你的旋律（第二遍，伴奏更滿）→ 尾奏。前奏、間奏、尾奏是從你的旋律變化出來的，放在新的一軌。';
  $('ocAiWrap').style.display = OC.mode === 'song' && S.settings.gemini_api_key ? '' : 'none';
  // 猜到的調：前三名讓使用者選，可以試聽主和弦
  const kr = $('ocKeys'); kr.innerHTML = '';
  OC.keys.forEach((k, i) => {
    const b = document.createElement('button');
    b.className = OC.key === k ? 'on' : '';
    b.textContent = keyLabel(k) + (i === 0 ? '（最像）' : '');
    b.onclick = () => { OC.key = k; renderOneClick(); playKeyChord(k); };
    kr.appendChild(b);
  });
  const st = $('ocStyles'); st.innerHTML = '';
  for (const [k, v] of Object.entries(STYLES)) {
    const b = document.createElement('button');
    b.className = OC.style === k ? 'on' : '';
    b.textContent = v.label;
    b.onclick = () => { OC.style = k; OC.parts = { ...STYLES[k].defaults, drums: OC.parts?.drums ?? true }; renderOneClick(); };
    st.appendChild(b);
  }
  const pp = $('ocParts'); pp.innerHTML = '';
  for (const k of ['keys', 'bass', 'drums', 'pad']) {
    const inst = k === 'drums' ? '鼓組' : (INST_BY_NAME[STYLES[OC.style].parts[k]]?.label || '');
    const l = document.createElement('label');
    l.className = 'check';
    l.innerHTML = `<input type="checkbox" ${OC.parts[k] ? 'checked' : ''}> ${PART_LABEL[k]} <span class="muted small">${inst}</span>`;
    l.querySelector('input').onchange = (e) => { OC.parts[k] = e.target.checked; };
    pp.appendChild(l);
  }
}
$('ocModeAcc').onclick = () => { OC.mode = 'acc'; renderOneClick(); };
// 試聽：主和弦，接著彈旋律的前幾個音，聽聽看合不合
async function playKeyChord(k) {
  await engine.init();
  await wakeAudio();
  const sp = engine.sampler('acoustic_grand_piano');
  await sp.ready;
  const now = engine.ctx.currentTime + 0.05;
  const root = 48 + k.tonic;
  const tri = [root, root + (k.mode === 'minor' ? 3 : 4), root + 7, root + 12];
  for (const q of tri) sp.play(q, now, 2.2, 70, engine.master);
  sp.play(root - 12, now, 2.2, 70, engine.master);
}
$('ocKeyPlay').onclick = () => playKeyChord(OC.key);
$('ocModeSong').onclick = () => { OC.mode = 'song'; renderOneClick(); };
$('ocCancel').onclick = () => { $('ocModal').hidden = true; };
$('ocModal').addEventListener('pointerdown', (e) => { if (e.target.id === 'ocModal') $('ocModal').hidden = true; });
$('ocGo').onclick = async () => {
  const t = OC.track; if (!t) return;
  if (!Object.values(OC.parts).some(Boolean)) { toast('至少勾一種樂器', 'err'); return; }
  try {
    if (OC.mode === 'acc') makeAccompaniment(t);
    else await makeWholeSong(t);
    $('ocModal').hidden = true;
  } catch (e) { console.error(e); toast('產生失敗：' + e.message, 'err', 8000); busy(null); }
};

// 標出跟旋律不太搭的和弦（和弦列上用橘色）
function markChordFit(chords, ns) {
  for (const c of chords) {
    const has = ns.some(n => n.start < c.start + c.dur - 1e-6 && n.start + n.dur > c.start + 1e-6);
    c.warn = has && chordFit(c.symbol, ns, c.start, c.start + c.dur, bpb()) < 0.5;
    if (!c.warn) delete c.warn;
  }
}
// 和弦列要比對的旋律：主旋律＋前奏間奏尾奏那一軌
function chordRefMelody() {
  const m = melodyTrack();
  const lead = S.proj.tracks.find(x => x.source === 'ai' && x.role === 'lead');
  return [...(m?.notes || []), ...(lead?.notes || [])];
}
// 旋律的範圍（小節）
function melInfo(notes) {
  const ns = notes.filter(n => n.start >= lowestBeat() && n.dur > 0.01).sort((a, b) => a.start - b.start);
  const b = bpb();
  const first = ns[0].start, end = Math.max(...ns.map(n => n.start + n.dur));
  const startBar = Math.floor(first / b + 1e-6);
  const nBars = Math.max(1, Math.ceil(end / b - 1e-6) - startBar);
  return { ns, startBar, nBars, end };
}
// 把伴奏放進音軌（舊的 AI 伴奏軌換掉，不會越疊越多）
function placeAccompaniment(res, drums, followIds, style, lead = null) {
  const st = STYLES[style];
  const old = S.proj.tracks.filter(x => x.source === 'ai');
  const keep = new Set();
  // 自動混音：伴奏比旋律小聲，鋼琴／吉他稍微偏左、鋪底偏右、前奏旋律偏一點，主旋律站在中間最前面
  const PAN = { keys: -0.22, pad: 0.28, lead: 0.12, bass: 0, drums: 0 };
  const put = (role, notes, inst, name, vol, extra = {}) => {
    let tr = old.find(x => x.role === role);
    const fx = { ...(tr?.fx || {}), pan: PAN[role] ?? 0 };
    if (tr) Object.assign(tr, { notes, instrument: inst, program: INST_BY_NAME[inst]?.program ?? 0, name: tr.name || name, volume: vol, fx }, extra);
    else tr = addTrack({ type: 'midi', source: 'ai', role, name: uniqueName(name), instrument: inst, program: INST_BY_NAME[inst]?.program ?? 0, notes, volume: vol, color: ACC_COLORS[role], fx, ...extra });
    keep.add(tr.id);
    engine.sampler(inst);
    return tr;
  };
  if (lead) put('lead', lead.notes, lead.inst, '前奏・間奏・尾奏', 0.72);
  const VOL = { keys: 0.58, bass: 0.68, pad: 0.4 };
  for (const k of ['keys', 'bass', 'pad']) if (OC.parts[k] && res[k]?.length) put(k, res[k], st.parts[k], `伴奏 ${PART_LABEL[k]}`, VOL[k]);
  if (OC.parts.drums && drums?.notes?.length) {
    const kit = style === 'jazz' ? 'drums_brush' : 'drums';
    put('drums', drums.notes, kit, '伴奏 鼓', 0.66, { drummer: drums.settings });
  }
  // 這次沒有的部分：舊的軌刪掉
  S.proj.tracks = S.proj.tracks.filter(x => x.source !== 'ai' || keep.has(x.id));
  S.proj.chordAudible = false;
  S.proj.arrange = { style, parts: { ...OC.parts } };
}
function drumSettingsFor(style, followIds, seed) {
  return { style: DRUM_OF[style], complexity: 0.45, loudness: style === 'ballad' || style === 'guofeng' ? 0.45 : 0.6, fills: 0.4,
    swing: DRUM_STYLES[DRUM_OF[style]].swing, follow: true, followMel: true, followIds, seed, kit: style === 'jazz' ? 'drums_brush' : 'drums' };
}
function makeAccompaniment(t) {
  if (S.playing) stopTransport();
  const b = bpb();
  const { ns, startBar, nBars } = melInfo(t.notes);
  const k = OC.key || rankKeys(ns, b)[0];
  S.proj.key = k; S.proj.melodyTrackId = t.id;
  const chords = harmonize(ns, k, { startBeat: startBar * b, bars: nBars, bpb: b, style: OC.style });
  markChordFit(chords, ns);
  const secs = [{ kind: 'verse', bars: nBars, start: startBar * b, bar: startBar }];
  const seed = Math.floor(Math.random() * 1e9);
  const res = arrangeV2({ chords, melody: ns, sections: secs, bpb: b, style: OC.style, parts: OC.parts, energy: 0.6, seed });
  let drums = null;
  if (OC.parts.drums) {
    const set = drumSettingsFor(OC.style, [t.id], seed);
    drums = { notes: generateDrums({ ...set, sections: [], bpb: b, melody: ns }), settings: { ...set, sig: drumSig([t.id]) } };
  }
  S.proj.chords = chords;
  placeAccompaniment(res, drums, [t.id], OC.style);
  commit(); renderAll();
  const warn = chords.filter(c => c.warn).length;
  toast(`已配好伴奏：${keyName(k)}，${chords.length} 個和弦（${STYLES[OC.style].label}）。${warn ? `有 ${warn} 個和弦跟旋律不太搭，已在和弦列用橘色標出來，點一下可以換成建議的和弦。` : '和弦顯示在上方和弦列，點了可以改。'}不滿意再按一次 ✨ 換一個版本。`, 'ok', 9000);
}

// 從旋律裡取一段（拍，相對位置），簡化成比較疏的節奏，音域移到 lo～hi
function phraseFrom(ns, a, b, { thin = 0.5, lo = 60, hi = 84, vel = 72 } = {}) {
  let out = ns.filter(n => n.start >= a - 1e-6 && n.start < b - 1e-6).map(n => ({ pitch: n.pitch, start: n.start - a, dur: Math.min(n.dur, b - n.start), vel }));
  if (thin) {
    // 只留落在格子上的音（thin = 0.5 → 八分音符的位置），一格只留一個
    const seen = new Set();
    out = out.filter(n => { const q = Math.round(n.start / thin); if (Math.abs(n.start - q * thin) > 0.06 || seen.has(q)) return false; seen.add(q); n.start = q * thin; return true; });
  }
  out.sort((x, y) => x.start - y.start);
  for (let i = 0; i < out.length; i++) {
    const nx = out[i + 1]?.start ?? (b - a);
    out[i].dur = Math.max(0.25, Math.min(nx - out[i].start, 2));   // 連起來，比較像在唱
  }
  if (out.length) {
    const avg = out.reduce((s, n) => s + n.pitch, 0) / out.length;
    let sh = 0;
    while (avg + sh < lo + 4) sh += 12;
    while (avg + sh > hi - 4) sh -= 12;
    for (const n of out) n.pitch += sh;
  }
  return out;
}
function nearestPc(pc, near) { let best = near; let bd = 99; for (let p = near - 6; p <= near + 6; p++) if (((p % 12) + 12) % 12 === pc && Math.abs(p - near) < bd) { bd = Math.abs(p - near); best = p; } return best; }

async function makeWholeSong(t) {
  if (S.playing) stopTransport();
  // 已經做過整首歌：先回到原本只有旋律的樣子再重做
  if (S.proj.songBase?.melId === t.id) {
    if (!await dialog('會用原本的旋律重新做一次整首歌，做完之後改過的地方會不見。要繼續嗎？（可以用 ↶ 復原）', { okText: '重新產生' })) return;
    const base = JSON.parse(S.proj.songBase.data);
    S.proj.tracks = base.tracks; S.proj.chords = base.chords; S.proj.sections = base.sections; S.proj.key = base.key;
    t = getTrack(t.id) || t;
  }
  const baseData = JSON.stringify({ tracks: S.proj.tracks, chords: S.proj.chords || [], sections: S.proj.sections || [], key: S.proj.key || null });
  const b = bpb();
  const { ns: ns0, startBar, nBars: L } = melInfo(t.notes);
  const k = OC.key || rankKeys(ns0, b)[0];
  S.proj.key = k; S.proj.melodyTrackId = t.id;
  // 1) 往後挪，前面空出 4 小節前奏
  const introBar = Math.max(0, startBar - 4);
  const shiftBars = startBar < 4 ? 4 - startBar : 0;
  if (shiftBars) {
    const db = shiftBars * b, ds = beatToSec(db) - beatToSec(0);
    for (const tr of S.proj.tracks) {
      for (const c of tr.clips || []) c.start += ds;
      for (const n of tr.notes || []) n.start += db;
      for (const seg of tr.curve || []) seg.start += ds;
    }
  }
  const V1 = introBar + 4, I = V1 + L, V2 = I + 4, O = V2 + L, END = O + 4;
  // 2) 旋律第二遍
  const mel1 = t.notes.filter(n => n.start >= V1 * b - 1e-6 && n.start < I * b - 1e-6);
  const mel2 = mel1.map(n => ({ ...n, start: +(n.start + (L + 4) * b).toFixed(6) }));
  t.notes = t.notes.concat(mel2).sort((x, y) => x.start - y.start);
  // 3) 和弦：旋律那段照旋律配，其他段借用它的和弦進行
  const rel = mel1.map(n => ({ ...n, start: n.start - V1 * b }));
  const harm = harmonize(rel, k, { startBeat: 0, bars: L, bpb: b, style: OC.style });
  const tonic = diatonicChords(k).triads[0];
  const Lb = L * b, hs = b % 2 === 0 ? b / 2 : b;
  const symAt = (beat) => { const x = ((beat % Lb) + Lb) % Lb; return (harm.find(c => x >= c.start - 1e-6 && x < c.start + c.dur - 1e-6) || harm[harm.length - 1]).symbol; };
  const chords = [];
  // 把旋律那段的和弦進行（從 from 拍開始，循環）抄到 toBar 開始的 nBars 小節
  const copyCh = (fromBeat, toBar, nBars) => {
    for (let j = 0; j < nBars * b / hs; j++) {
      const at = toBar * b + j * hs, sy = symAt(fromBeat + j * hs);
      const prev = chords[chords.length - 1];
      if (prev && prev.symbol === sy && Math.floor((prev.start + 1e-6) / b) === Math.floor((at + 1e-6) / b)) prev.dur += hs;
      else chords.push({ start: at, dur: hs, symbol: sy });
    }
  };
  copyCh((L - 4) * b, introBar, 4);
  for (const c of harm) { chords.push({ ...c, start: c.start + V1 * b }); chords.push({ ...c, start: c.start + V2 * b }); }
  copyCh(0, I, 4);
  copyCh((L - 2) * b, O, 2);
  chords.push({ start: (O + 2) * b, dur: 2 * b, symbol: tonic });
  chords.sort((x, y) => x.start - y.start);
  S.proj.chords = chords;
  // 4) 段落
  const secs = [];
  if (introBar) secs.push({ id: uid(), kind: 'verse', name: '（開頭）', bars: introBar });
  secs.push({ id: uid(), kind: 'intro', bars: 4 }, { id: uid(), kind: 'verse', bars: L }, { id: uid(), kind: 'bridge', bars: 4 },
    { id: uid(), kind: 'chorus', name: '主歌・第二遍', bars: L }, { id: uid(), kind: 'outro', bars: 4 });
  S.proj.sections = secs;
  S.proj.sectionsAuto = true;
  // 5) 前奏、間奏、尾奏的旋律
  const leadInst = LEAD_INST[OC.style];
  const [lo, hi] = /violin|oboe|clarinet|pan_flute|electric_guitar/.test(leadInst) ? [58, 86] : [55, 84];
  let intro = phraseFrom(rel, Math.max(0, L - 4) * b, L * b, { thin: 0.5, lo, hi, vel: 66 });
  let inter = phraseFrom(rel, 0, Math.min(4, L) * b, { thin: 1, lo: lo + 5, hi: hi + 5, vel: 78 });
  let outro = phraseFrom(rel, Math.max(0, L - 2) * b, L * b, { thin: 0.5, lo, hi, vel: 64 });
  const lastP = outro.length ? outro[outro.length - 1].pitch : 64;
  outro.push({ pitch: nearestPc(k.tonic, lastP), start: 2 * b, dur: 2 * b - 0.25, vel: 60 });
  let aiUsed = false;
  if ($('ocAi').checked && S.settings.gemini_api_key) {
    busy('AI 正在寫前奏、間奏、尾奏…');
    try {
      const ctx = { ...aiContext(STYLES[OC.style].label), melody: t.notes.map(n => ({ pitch: n.pitch, start: +n.start.toFixed(3), dur: +n.dur.toFixed(3) })) };
      const one = async (kind, bar) => (await callAi('melody', { ...ctx, target: { kind, bars: 4, bar } })).variants?.[0]?.notes || null;
      const [a1, a2, a3] = await Promise.all([one('intro', introBar), one('bridge', I), one('outro', O)]);
      if (a1?.length) intro = a1; if (a2?.length) inter = a2; if (a3?.length) outro = a3;
      aiUsed = true;
    } catch (e) { toast('AI 這次沒寫成，改用從旋律變化的版本。（' + e.message + '）', 'err', 6000); }
    busy(null);
  }
  const leadNotes = [
    ...intro.map(n => ({ ...n, start: +(n.start + introBar * b).toFixed(4) })),
    ...inter.map(n => ({ ...n, start: +(n.start + I * b).toFixed(4) })),
    ...outro.map(n => ({ ...n, start: +(n.start + O * b).toFixed(4) })),
  ].filter(n => n.dur > 0.05);
  // 6) 伴奏和鼓
  const seed = Math.floor(Math.random() * 1e9);
  const lay = secLayout();
  const allMel = t.notes.concat(leadNotes);
  markChordFit(chords, allMel);
  const res = arrangeV2({ chords, melody: allMel, sections: lay, bpb: b, style: OC.style, parts: OC.parts, energy: 0.65, seed });
  let drums = null;
  if (OC.parts.drums) {
    const all = t.notes.concat(leadNotes);
    const set = drumSettingsFor(OC.style, [], seed);   // 整首歌的鼓：長度固定是整首，不跟著自動變
    drums = { notes: generateDrums({ ...set, sections: lay, bpb: b, melody: all }), settings: set };
  }
  placeAccompaniment(res, drums, [], OC.style, { notes: leadNotes, inst: leadInst });
  S.proj.songBase = { melId: t.id, data: baseData };
  commit(); renderAll();
  setPlayhead(introBar * b > 0 ? beatToSec(introBar * b) : 0);
  toast(`整首歌完成：前奏 4 小節 → 旋律 ${L} 小節 → 間奏 4 小節 → 旋律第二遍 → 尾奏 4 小節，共 ${END} 小節（${keyName(k)}）。${aiUsed ? '前奏、間奏、尾奏是 AI 寫的。' : ''}不滿意可以再按 ✨，或按 Ctrl+Z 回到原本。`, 'ok', 10000);
}

// 鼓軌跟著主旋律：旋律的長度改了，鼓自動跟著變長或變短（同一個 seed，前面的節奏不變）
function drumSig(ids) {
  const notes = ids.flatMap(id => getTrack(id)?.notes || []);
  const mb = notes.length ? melodyBars(notes, bpb()) : null;
  return mb ? `${mb.startBar}:${Math.round(mb.endBeat * 4)}:${bpb()}` : '';
}
function refitDrummers() {
  if (!S.proj) return;
  for (const t of S.proj.tracks) {
    const d = t.drummer;
    if (!d?.followIds?.length) continue;
    const ids = d.followIds.filter(id => getTrack(id));
    if (!ids.length) continue;
    const sig = drumSig(ids);
    if (!sig || sig === d.sig) continue;
    const mel = ids.flatMap(id => getTrack(id).notes || []).filter(n => n.start >= lowestBeat());
    t.notes = generateDrums({ ...d, sections: [], bpb: bpb(), melody: mel, followMel: d.followMel !== false });
    d.sig = sig;
  }
}

// ------------------------------------------------------------ 🥁 自動鼓手
const DRM = { style: 'pop', x: 0.45, y: 0.6, fills: 0.4, swing: null, follow: true, followMel: true, followId: null, kit: 'drums', editId: null, prev: null };
function drSettings() {
  return { style: DRM.style, complexity: DRM.x, loudness: DRM.y, fills: DRM.fills, swing: DRM.swing ?? DRUM_STYLES[DRM.style].swing, follow: DRM.follow,
    followMel: DRM.followMel, followIds: DRM.followId ? [DRM.followId] : [], kit: DRM.kit };
}
// 可以當主旋律的軌：音符最多的排前面
function melodyCandidates() {
  return S.proj.tracks.filter(t => t.type === 'midi' && t.source !== 'ai' && t.source !== 'drummer' && !isDrumKit(t.instrument) && t.notes?.length)
    .sort((a, b) => b.notes.length - a.notes.length);
}
function openDrummer(track = null) {
  if (S.recording) return;
  stopDrPreview();
  const src = track?.drummer || S.proj.drummerLast;
  if (src) Object.assign(DRM, { style: src.style, x: src.complexity, y: src.loudness, fills: src.fills, swing: src.swing, follow: src.follow, followMel: src.followMel !== false, kit: src.kit || track?.instrument || 'drums' });
  DRM.editId = track?.id || null;
  const cands = melodyCandidates();
  const want = track?.drummer?.followIds?.[0] ?? (track ? null : undefined);
  DRM.followId = want === undefined ? (cands[0]?.id || null) : (getTrack(want) ? want : null);
  $('drFollowTrack').innerHTML = cands.map(t => `<option value="${t.id}">${esc(t.name)}（${t.notes.length} 個音）</option>`).join('') + '<option value="">不跟旋律（照段落打）</option>';
  $('drFollowTrack').value = DRM.followId || '';
  $('drFollowMel').checked = DRM.followMel;
  $('drFollowMel').disabled = !DRM.followId;
  $('drKit').innerHTML = DRUM_KITS.map(([n, l]) => `<option value="${n}">${l}</option>`).join('');
  $('drKit').value = DRM.kit;
  $('drFills').value = Math.round(DRM.fills * 100);
  $('drSwing').value = Math.round((DRM.swing ?? DRUM_STYLES[DRM.style].swing) * 100);
  $('drFollow').checked = DRM.follow;
  $('drGo').textContent = track ? '更新鼓手軌' : '產生鼓手軌';
  const secs = S.proj.sections?.length;
  $('drNote').textContent = DRM.followId
    ? '從旋律開始的那一小節打到旋律結束，最後打一下收尾鈸。旋律長度改了，鼓會自動跟著變。'
    : (secs ? '副歌自動打得比主歌熱鬧，段落結尾加過門。' : '會每 4 小節加一次過門。');
  renderDrummer();
  $('drModal').hidden = false;
  engine.init().then(() => engine.sampler(DRM.kit));
}
function closeDrummer() { stopDrPreview(); $('drModal').hidden = true; }
function renderDrummer() {
  const st = $('drStyles');
  st.innerHTML = '';
  for (const [k, v] of Object.entries(DRUM_STYLES)) {
    const b = document.createElement('button');
    b.className = DRM.style === k ? 'on' : '';
    b.innerHTML = `<span class="dot"></span>${v.label}<span class="hint">${v.hint}</span>`;
    b.onclick = () => {
      DRM.style = k; DRM.swing = null;
      $('drSwing').value = Math.round(DRUM_STYLES[k].swing * 100);
      if (k === 'jazz' && DRM.kit === 'drums') { DRM.kit = 'drums_brush'; $('drKit').value = DRM.kit; }
      renderDrummer(); restartDrPreview();
    };
    st.appendChild(b);
  }
  $('drDot').style.left = (DRM.x * 100) + '%';
  $('drDot').style.top = ((1 - DRM.y) * 100) + '%';
  const lanes = previewLanes(DRM.style, bpb(), DRM.x, DRM.y);
  const n = lanes[0].steps.length;
  $('drLanes').innerHTML = lanes.map(l => `<div class="dr-lane"><span>${l.name}</span><div class="dr-steps" style="grid-template-columns:repeat(${n},minmax(0,1fr))">${
    l.steps.map((c, i) => `<i class="${c === '.' ? '' : (l.name === '大鼓' ? (c === 'g' ? 'kg' : 'k') : c)}${i % 4 === 0 ? ' beat' : ''}"></i>`).join('')}</div></div>`).join('');
}
(() => {
  const pad = $('drPad');
  const setFrom = (e) => {
    const r = pad.getBoundingClientRect();
    DRM.x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    DRM.y = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height));
    renderDrummer();
  };
  pad.addEventListener('pointerdown', (e) => {
    pad.setPointerCapture(e.pointerId); setFrom(e);
    pad.onpointermove = setFrom;
    pad.onpointerup = () => { pad.onpointermove = pad.onpointerup = null; restartDrPreview(); };
  });
})();
$('drKit').onchange = (e) => { DRM.kit = e.target.value; engine.init().then(() => engine.preview(DRM.kit, 38, 100)); restartDrPreview(); };
$('drFills').oninput = (e) => { DRM.fills = +e.target.value / 100; };
$('drFills').onchange = () => restartDrPreview();
$('drSwing').oninput = (e) => { DRM.swing = +e.target.value / 100; };
$('drSwing').onchange = () => restartDrPreview();
$('drFollow').onchange = (e) => { DRM.follow = e.target.checked; };
$('drFollowTrack').onchange = (e) => {
  DRM.followId = e.target.value || null;
  $('drFollowMel').disabled = !DRM.followId;
  $('drNote').textContent = DRM.followId ? '從旋律開始的那一小節打到旋律結束，最後打一下收尾鈸。旋律長度改了，鼓會自動跟著變。' : '照段落或固定長度打。';
};
$('drFollowMel').onchange = (e) => { DRM.followMel = e.target.checked; };
$('drClose').onclick = closeDrummer;
$('drModal').addEventListener('pointerdown', (e) => { if (e.target.id === 'drModal') closeDrummer(); });

// 試聽：主歌兩小節（第二小節有過門），一直循環到按停止
function stopDrPreview() {
  const p = DRM.prev;
  if (!p) return;
  clearTimeout(p.timer);
  for (const s of p.sources) { try { s.stop(); } catch {} }
  try { p.gain.disconnect(); } catch {}
  DRM.prev = null;
  $('drPreview').textContent = '▶ 試聽兩小節';
}
function restartDrPreview() { if (DRM.prev) { stopDrPreview(); playDrPreview(); } }
async function playDrPreview() {
  if (S.playing) stopAll();
  await engine.init();
  await wakeAudio();
  const ctx = engine.ctx, kit = engine.sampler(DRM.kit);
  const gain = ctx.createGain(); gain.gain.value = 0.85; gain.connect(engine.master);
  const prev = { sources: [], gain, timer: 0 };
  DRM.prev = prev;
  $('drPreview').textContent = '⏹ 停止試聽';
  const st = drSettings();
  const notes = generateDrums({ ...st, sections: [{ start: 0, bars: 2, kind: 'verse' }], bpb: bpb(), totalBars: 3, seed: 7 })
    .filter(n => n.start < 2 * bpb() - 1e-6);
  const loopSec = beatToSec(2 * bpb());
  let t0 = ctx.currentTime + 0.08;
  const sched = () => {
    if (DRM.prev !== prev) return;
    for (const n of notes) prev.sources.push(kit.play(n.pitch, t0 + beatToSec(n.start), beatToSec(n.dur), n.vel, gain));
    if (prev.sources.length > 600) prev.sources.splice(0, prev.sources.length - 300);
    t0 += loopSec;
    prev.timer = setTimeout(sched, Math.max(50, (t0 - ctx.currentTime - 0.25) * 1000));
  };
  sched();
}
$('drPreview').onclick = () => (DRM.prev ? stopDrPreview() : playDrPreview());

// 鼓要打幾小節：歌曲內容（不算鼓手軌本身）和段落取比較長的，至少 8 小節
function drummerBars() {
  let end = 0;
  for (const t of S.proj.tracks) {
    if (t.source === 'drummer') continue;
    const sp = trackSpan(t); if (sp) end = Math.max(end, sp[1]);
  }
  for (const c of S.proj.chords || []) end = Math.max(end, beatToSec(c.start + c.dur));
  const contentBars = Math.ceil(secToBeat(end) / bpb() - 1e-6);
  const secBars = (S.proj.sections || []).reduce((a, s) => a + s.bars, 0);
  return Math.max(8, contentBars, secBars) + (secBars ? 0 : 1);   // 多一小節收尾
}
$('drGo').onclick = () => {
  stopDrPreview();
  const st = drSettings();
  st.seed = Math.floor(Math.random() * 1e9);
  const mel = DRM.followId ? (getTrack(DRM.followId)?.notes || []).filter(n => n.start >= lowestBeat()) : null;
  const notes = generateDrums({ ...st, sections: secLayout(), bpb: bpb(), totalBars: drummerBars(), melody: mel?.length ? mel : null });
  if (mel?.length) st.sig = drumSig(st.followIds);
  const existing = getTrack(DRM.editId);
  S.proj.drummerLast = st;
  if (existing) {
    existing.notes = notes; existing.drummer = st; existing.instrument = DRM.kit; existing.program = 0;
    commit(); renderAll();
    toast(`已更新「${existing.name}」（${DRUM_STYLES[st.style].label}）。不滿意可以再按一次，每次都有一點不同。`, 'ok', 6000);
  } else {
    const t = addTrack({ type: 'midi', source: 'drummer', name: uniqueName('自動鼓手'), instrument: DRM.kit, program: 0, notes, drummer: st, volume: 0.8, color: '#FF7A90' });
    toast(`已加入自動鼓手（${DRUM_STYLES[st.style].label}${mel?.length ? '，跟著「' + getTrack(DRM.followId).name + '」' : ''}）。按「調整鼓手」可以隨時修改。`, 'ok', 6000);
    engine.sampler(t.instrument);
  }
  $('drModal').hidden = true;
};
$('addDrummer').onclick = () => {
  const ex = S.proj.tracks.find(t => t.source === 'drummer');
  openDrummer(null);
  if (ex) $('drNote').textContent += `（已經有「${ex.name}」了，這次會再新增一軌；要修改原本的，按那一軌的「調整鼓手」。）`;
};

// ------------------------------------------------------------ 🎛 每一軌的「聲音」
const fxActive = (t) => { const f = t.fx || {}; return !!(f.tone || f.smooth || f.space || f.echo || f.pan || t.arp?.on); };
const FX_SLIDERS = [
  { k: 'tone',   min: -1, max: 1, left: '低沉', right: '明亮',     hint: '聲音太悶往右，太刺耳往左' },
  { k: 'smooth', min: 0,  max: 1, left: '自然起伏', right: '平穩', hint: '有時太大聲、有時聽不清楚，往右讓音量更平均' },
  { k: 'space',  min: 0,  max: 1, left: '乾淨貼近', right: '大廳空間', hint: '往右像在音樂廳、大房間裡演奏' },
  { k: 'echo',   min: 0,  max: 1, left: '沒有回音', right: '回音多', hint: '跟著拍子的回音，適合人聲、慢歌，一點點就很明顯' },
  { k: 'pan',    min: -1, max: 1, left: '左邊', right: '右邊',     hint: '把樂器放到左邊或右邊，整首聽起來更開闊；中間是正中央' },
];
let fxTrackId = null;
function liveFx(t) {
  const ch = S.sched?.chains.get(t.id);
  if (!ch) return;
  const now = engine.ctx.currentTime;
  ch.update({ ...FX_DEFAULT, ...(t.fx || {}) }, now);
  if (!t.auto?.pan?.length) ch.setPan(t.fx?.pan || 0, now);
}
function openFx(t, e) {
  closeMasterPanel();
  if (fxTrackId === t.id && !$('fxPanel').hidden) { closeFx(); return; }
  fxTrackId = t.id;
  t.fx ||= { ...FX_DEFAULT };
  renderFx();
  const r = (e.currentTarget || e.target).getBoundingClientRect();
  placePopup($('fxPanel'), Math.max(r.right + 8, parseFloat(cssVar('--hdr-w')) + 8), 64);
}
function closeFx() {
  if ($('fxPanel').hidden) return;
  $('fxPanel').hidden = true;
  const t = getTrack(fxTrackId);
  fxTrackId = null;
  if (t) {
    commit();
    // 不重畫整個音軌列表（避免打斷正在進行的點擊、拖曳），只更新按鈕和音軌
    document.querySelector(`.track[data-id="${t.id}"] .btn-fx`)?.classList.toggle('on', fxActive(t));
    drawLane(t, document.querySelector(`.track[data-id="${t.id}"] .lane`));
  }
}
function renderFx() {
  const t = getTrack(fxTrackId); if (!t) return closeFx();
  const f = { ...FX_DEFAULT, ...(t.fx || {}) };
  const sug = suggestPreset(t);
  const groups = {};
  for (const [k, p] of Object.entries(TRACK_PRESETS)) (groups[p.group] ||= []).push([k, p]);
  const sugGroup = TRACK_PRESETS[sug]?.group;
  const order = Object.keys(groups).sort((a, b) => (b === sugGroup) - (a === sugGroup) || (b === '通用') - (a === '通用'));
  const showAll = S.fxShowAll || sug === 'none';
  const visible = showAll ? order : order.filter(g => g === sugGroup || g === '通用');
  const el = $('fxPanel');
  el.innerHTML = `
    <div class="fx-head"><span class="t-tag" style="--tc:${t.color}">${trackTag(t)}</span><strong>「${esc(t.name)}」的聲音</strong><span class="tb-flex"></span><button class="icon ghost" data-act="close" title="關閉">✕</button></div>
    <div class="fx-sec-title">1. 先選一個風格 <span class="muted small">（大部分時候選這個就夠了）</span></div>
    <div class="fx-presets">${visible.map(g => `<div class="fx-group"><span class="fx-group-name">${g}</span>${groups[g].map(([k, p]) =>
      `<button class="chip ${f.preset === k ? 'on' : ''}" data-preset="${k}">${p.label}${k === sug ? '<em>建議</em>' : ''}</button>`).join('')}</div>`).join('')}
      ${sug === 'none' ? '' : `<button class="link" data-act="all">${showAll ? '只看建議的' : '看全部風格…'}</button>`}</div>
    <div class="fx-sec-title">2. 想微調再拉這裡 ${f.preset === 'custom' ? '<span class="muted small">（自訂）</span>' : ''}</div>
    ${FX_SLIDERS.map(sl => `<div class="fx-row">
      <div class="fx-labels"><span>${sl.left}</span><span>${sl.right}</span></div>
      <input type="range" data-k="${sl.k}" min="${sl.min}" max="${sl.max}" step="0.01" value="${f[sl.k]}" class="${sl.min < 0 ? 'center' : ''}">
      <div class="fx-hint">${sl.hint}</div></div>`).join('')}
    ${t.type === 'midi' && !isDrumKit(t.instrument) ? renderArpHtml(t) : ''}
    <div class="fx-actions">
      <button data-act="compare" title="按住的時候聽原本的聲音，放開聽調整後的">按住比較原音</button>
      <button data-act="reset">全部歸零</button>
      <span class="tb-flex"></span>
      <button class="primary" data-act="close">完成</button>
    </div>`;
  el.hidden = false;
  el.querySelectorAll('[data-preset]').forEach(b => b.onclick = () => {
    const p = TRACK_PRESETS[b.dataset.preset];
    t.fx = { ...f, ...p.fx, preset: b.dataset.preset };
    liveFx(t); renderFx();
    if (!S.playing) toast('按播放就能聽到效果；播放中也可以直接換風格比較。', '', 3500);
  });
  el.querySelectorAll('input[data-k]').forEach(inp => {
    inp.oninput = () => { t.fx = { ...(t.fx || FX_DEFAULT), [inp.dataset.k]: +inp.value, preset: inp.dataset.k === 'pan' ? (t.fx?.preset || 'none') : 'custom' }; liveFx(t); };
    inp.ondblclick = () => { inp.value = 0; inp.oninput(); };
    inp.onchange = () => { if (inp.dataset.k !== 'pan') renderFx(); };
  });
  el.querySelector('[data-act="all"]')?.addEventListener('click', () => { S.fxShowAll = !S.fxShowAll; renderFx(); });
  el.querySelector('[data-act="reset"]').onclick = () => { t.fx = { ...FX_DEFAULT }; liveFx(t); renderFx(); };
  el.querySelectorAll('[data-act="close"]').forEach(b => b.onclick = closeFx);
  const cmp = el.querySelector('[data-act="compare"]');
  cmp.onpointerdown = async (ev) => {
    cmp.setPointerCapture(ev.pointerId);
    if (!S.playing) { await togglePlay(); }
    S.sched?.chains.get(t.id)?.compare(true, engine.ctx.currentTime);
    cmp.classList.add('on'); cmp.textContent = '正在聽：原本的聲音';
  };
  cmp.onpointerup = cmp.onpointercancel = () => {
    S.sched?.chains.get(t.id)?.compare(false, engine.ctx.currentTime);
    cmp.classList.remove('on'); cmp.textContent = '按住比較原音';
  };
  bindArp(t, el);
}
// 琶音（只有音符軌）
function renderArpHtml(t) {
  const a = { on: false, mode: 'up', rate: 0.25, octaves: 1, ...(t.arp || {}) };
  return `<div class="fx-sec-title">3. 琶音（分解和弦）</div>
    <label class="check fx-check"><input type="checkbox" data-arp="on" ${a.on ? 'checked' : ''}> 開啟：按著的和弦，會自動一個一個音輪流彈</label>
    <div class="fx-arp ${a.on ? '' : 'off'}">
      <label>順序<select data-arp="mode">${Object.entries(ARP_MODES).map(([k, v]) => `<option value="${k}" ${a.mode === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label>快慢<select data-arp="rate">${Object.entries(ARP_RATES).map(([k, v]) => `<option value="${k}" ${Math.abs(a.rate - k) < 0.001 ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label>範圍<select data-arp="octaves"><option value="1" ${a.octaves == 1 ? 'selected' : ''}>一個八度</option><option value="2" ${a.octaves == 2 ? 'selected' : ''}>兩個八度</option></select></label>
      <button data-arp="bake" title="把琶音變成真正的音符，之後可以一個一個修改">變成音符</button>
    </div>`;
}
function bindArp(t, el) {
  el.querySelectorAll('[data-arp]').forEach(c => {
    if (c.dataset.arp === 'bake') {
      c.onclick = () => {
        if (!t.arp?.on) return;
        t.notes = arpeggiate(t.notes, t.arp); t.arp = { ...t.arp, on: false };
        commit(); renderAll(); renderFx(); if (S.editorId === t.id) roll.draw();
        toast('已把琶音變成音符，可以在音符編輯器裡修改。', 'ok');
      };
      return;
    }
    c.onchange = () => {
      const a = { on: false, mode: 'up', rate: 0.25, octaves: 1, ...(t.arp || {}) };
      const k = c.dataset.arp;
      a[k] = k === 'on' ? c.checked : k === 'mode' ? c.value : +c.value;
      t.arp = a;
      commit(); layout(); renderFx();
      if (S.playing) toast('琶音的改變，停止後重新播放才聽得到。', '', 3000);
    };
  });
}

// ------------------------------------------------------------ ✨ 整首歌的最後修飾
function updateMasterLabel() {
  const m = S.proj?.master || 'off';
  $('masterLabel').textContent = m === 'off' ? '最後修飾' : MASTER_MODES[m].label;
  $('btnMaster').classList.toggle('on', m !== 'off');
}
function closeMasterPanel() { $('masterPanel').hidden = true; }
$('btnMaster').onclick = (e) => {
  if (!$('masterPanel').hidden) { closeMasterPanel(); return; }
  closeFx();
  const el = $('masterPanel');
  const cur = S.proj.master || 'off';
  el.innerHTML = `
    <div class="fx-head"><strong>整首歌的最後修飾</strong><span class="tb-flex"></span><button class="icon ghost" data-act="close">✕</button></div>
    <p class="muted small" style="margin:0 0 8px">套用在整首歌最後的出口，播放和匯出都會有效果。</p>
    ${Object.entries(MASTER_MODES).map(([k, m]) => `<button class="master-opt ${cur === k ? 'on' : ''}" data-m="${k}"><span class="radio-dot"></span><span><b>${m.label}</b><small>${m.desc}</small></span></button>`).join('')}
    <hr>
    <label class="check"><input type="checkbox" id="mFade" ${S.proj.fadeOut ? 'checked' : ''}> 歌曲結尾淡出 <span class="muted small">（最後 <input type="number" id="mFadeSec" min="1" max="20" value="${S.proj.fadeOut || 4}" style="width:52px;min-height:24px"> 秒慢慢變小聲）</span></label>`;
  el.hidden = false;
  const r = (e.currentTarget || e.target).getBoundingClientRect();
  placePopup(el, r.right - 340, r.bottom + 6);
  el.querySelectorAll('[data-m]').forEach(b => b.onclick = () => {
    S.proj.master = b.dataset.m; commit(); updateMasterLabel();
    el.querySelectorAll('[data-m]').forEach(x => x.classList.toggle('on', x === b));
    if (S.playing) { const ph = S.playhead; stopTransport(); setPlayhead(ph); togglePlay(); }
  });
  el.querySelector('[data-act="close"]').onclick = closeMasterPanel;
  $('mFade').onchange = () => { S.proj.fadeOut = $('mFade').checked ? (+$('mFadeSec').value || 4) : 0; commit(); };
  $('mFadeSec').onchange = () => { if ($('mFade').checked) { S.proj.fadeOut = Math.max(1, Math.min(20, +$('mFadeSec').value || 4)); commit(); } };
};
document.addEventListener('pointerdown', (e) => {
  if (!$('fxPanel').hidden && !e.target.closest('#fxPanel, .btn-fx, #topbar, #menu, #dialog')) closeFx();
  if (!$('masterPanel').hidden && !e.target.closest('#masterPanel, #btnMaster')) closeMasterPanel();
}, true);

// ------------------------------------------------------------ 📈 自動變化（音量、左右）
// S.autoView = { trackId, kind: 'vol' | 'pan' }
const AUTO = {
  vol: { label: '音量變化', def: 1, min: 0, max: 1.25, fmt: (v) => Math.round(v * 100) + '%' },
  pan: { label: '左右變化', def: 0, min: -1, max: 1, fmt: (v) => Math.abs(v) < 0.05 ? '中間' : (v < 0 ? '左 ' : '右 ') + Math.round(Math.abs(v) * 100) + '%' },
};
function startAuto(t, kind) {
  S.autoView = { trackId: t.id, kind };
  t.auto ||= {};
  $('autoTitle').innerHTML = `<b>正在畫「${esc(t.name)}」的${AUTO[kind].label}</b>`;
  $('autoBar').hidden = false;
  selectOnly(t.id);
  layout();
  if (!t.auto[kind]?.length) toast(kind === 'vol' ? '例如：副歌開頭點一個高的點，前面點一個低的點，音量就會慢慢變大。' : '例如：左邊點一個點、右邊點一個點，聲音就會從左邊移到右邊。', '', 7000);
}
function stopAuto() { S.autoView = null; $('autoBar').hidden = true; layout(); }
$('autoDone').onclick = () => { stopAuto(); commit(); };
$('autoClear').onclick = () => { const t = getTrack(S.autoView?.trackId); if (t?.auto) { t.auto[S.autoView.kind] = []; commit(); layout(); } };
const autoY = (kind, v, h) => { const a = AUTO[kind]; return 6 + (1 - (v - a.min) / (a.max - a.min)) * (h - 12); };
const autoV = (kind, y, h) => { const a = AUTO[kind]; return Math.max(a.min, Math.min(a.max, a.min + (1 - (y - 6) / (h - 12)) * (a.max - a.min))); };
function drawAuto(g, t, w, h) {
  const show = (kind) => (S.autoView?.trackId === t.id && S.autoView.kind === kind) || (t.auto?.[kind]?.length && !S.autoView);
  for (const kind of ['vol', 'pan']) {
    if (!show(kind)) continue;
    const editing = S.autoView?.trackId === t.id;
    const pts = t.auto?.[kind] || [];
    const col = kind === 'vol' ? '#F2B35B' : '#5CC8F0';
    if (editing) {
      g.fillStyle = 'rgba(11,12,15,0.55)'; g.fillRect(0, 0, w, h);
      g.fillStyle = 'rgba(255,255,255,0.18)'; g.font = '10px Inter, "Noto Sans TC", system-ui';
      if (kind === 'vol') { const y1 = autoY(kind, 1, h); g.fillRect(0, y1, w, 1); g.fillText('100%', 6, y1 - 3); }
      else { const y0 = autoY(kind, 0, h); g.fillRect(0, y0, w, 1); g.fillText('左', 6, 14); g.fillText('中間', 6, y0 - 3); g.fillText('右', 6, h - 6); }
    }
    g.strokeStyle = col; g.lineWidth = editing ? 2 : 1.2; g.globalAlpha = editing ? 1 : 0.55;
    g.beginPath();
    if (!pts.length) { const y = autoY(kind, AUTO[kind].def, h); g.moveTo(0, y); g.lineTo(w, y); }
    else {
      g.moveTo(0, autoY(kind, pts[0].v, h));
      for (const p of pts) g.lineTo(X(beatToSec(p.b)), autoY(kind, p.v, h));
      g.lineTo(w, autoY(kind, pts[pts.length - 1].v, h));
    }
    g.stroke();
    if (editing) for (const p of pts) {
      g.fillStyle = col; g.beginPath(); g.arc(X(beatToSec(p.b)), autoY(kind, p.v, h), 4.5, 0, Math.PI * 2); g.fill();
      g.strokeStyle = '#0B0C0F'; g.lineWidth = 1.5; g.stroke();
    }
    g.globalAlpha = 1;
  }
}
function autoPointer(lane, t, e, del = false) {
  const kind = S.autoView.kind;
  t.auto ||= {}; const pts = (t.auto[kind] ||= []);
  const r = lane.getBoundingClientRect(), h = r.height;
  const px = e.clientX - r.left, py = e.clientY - r.top;
  let hit = pts.findIndex(p => Math.hypot(X(beatToSec(p.b)) - px, autoY(kind, p.v, h) - py) < 8);
  if (del || e.button === 2) { if (hit < 0) hit = pts.findIndex(p => Math.hypot(X(beatToSec(p.b)) - px, autoY(kind, p.v, h) - py) < 22); if (hit >= 0) { pts.splice(hit, 1); commit(); drawLane(t, lane); } return; }
  const snap = (x) => Math.max(lowestBeat(), Math.round(secToBeat(SEC(x)) * 4) / 4);
  if (hit < 0) {
    pts.push({ b: snap(px), v: +autoV(kind, py, h).toFixed(3) });
    pts.sort((a, b) => a.b - b.b);
    hit = pts.findIndex(p => p.b === snap(px));
  }
  const p = pts[hit];
  drawLane(t, lane);
  lane.setPointerCapture(e.pointerId);
  lane.onpointermove = (ev) => {
    p.b = snap(ev.clientX - r.left); p.v = +autoV(kind, ev.clientY - r.top, h).toFixed(3);
    pts.sort((a, b) => a.b - b.b);
    drawLane(t, lane);
    lane.title = AUTO[kind].fmt(p.v);
  };
  lane.onpointerup = () => { lane.onpointermove = lane.onpointerup = null; commit(); };
}

// ------------------------------------------------------------ ⏱ 從錄音偵測速度
async function detectTempo(t) {
  const clips = t.clips || [];
  if (!clips.length) return;
  const c = clips.find(x => x.id === S.selClip?.clipId) || [...clips].sort((a, b) => b.length - a.length)[0];
  if (c.length < 3) { toast('這段錄音太短了，至少要 3 秒以上才偵測得出速度。', 'err'); return; }
  if (S.playing) stopTransport();
  busy('正在聽你的速度…');
  let r;
  try {
    const skip = Math.max(0, (c.prerollEnd || 0) - c.offset);   // 預備拍那段不算
    r = await api(`/api/projects/${S.pid}/detect_tempo`, jsonOpts('POST', { file: c.file, offset: c.offset + skip, length: c.length - skip, hint: S.proj.bpm }));
  } catch (e) { busy(null); toast('偵測失敗：' + e.message, 'err'); return; }
  busy(null);
  if (!r.ok) { toast('偵測不出速度：' + r.reason + '。拍子明顯一點的段落比較容易偵測。', 'err', 7000); return; }
  const bpm = Math.round(r.bpm);
  const conf = r.confidence >= 0.75 ? '很穩定' : r.confidence >= 0.5 ? '還算穩定' : '不太穩定（你拉的時候速度有變化，鼓可能會對不太齊）';
  const v = await dialog(`偵測到你的速度大約是 ${bpm}（${conf}）。\n要把歌曲速度改成這個嗎？鼓、節拍器、音符都會跟著這個速度。\n（覺得不對可以直接改數字；有時候會偵測成一半或兩倍）`, { input: String(bpm), okText: '改成這個速度' });
  if (v === null || v === false) return;
  const nb = Math.round(+v);
  if (!(nb >= 30 && nb <= 260)) { toast('速度要在 30～260 之間', 'err'); return; }
  S.proj.bpm = nb;
  commit(); renderAll(); if (S.editorId) roll.updateSize();
  // 對齊：把錄音前後微調一點，讓偵測到的拍子剛好落在拍子線上
  const first = r.beats.find(b => b >= c.offset + Math.max(0, (c.prerollEnd || 0) - c.offset));
  if (first != null) {
    const tl = c.start + (first - c.offset);
    const beatLen = 60 / nb;
    const delta = Math.round(tl / beatLen) * beatLen - tl;
    if (Math.abs(delta) > 0.01 && await dialog(`要把「${t.name}」的錄音${delta > 0 ? '往後' : '往前'}挪 ${Math.abs(delta).toFixed(2)} 秒，讓你的拍子剛好對上拍子線嗎？\n（只會移動位置，不會改變錄音本身）`, { okText: '對齊' })) {
      for (const x of clips) x.start = +(x.start + delta).toFixed(4);
      commit(); layout();
    }
  }
  toast(`歌曲速度已改成 ${nb}。要加鼓的話，按「自動鼓手」；已經有鼓手軌的話，按「調整鼓手」→「更新鼓手軌」讓長度重新配合。`, 'ok', 9000);
}

// ------------------------------------------------------------ ⌨ 電腦鍵盤彈琴
// 兩排配置（跟一般電腦作曲軟體一樣）：下排 Z 列是低音、上排 Q 列高一個八度，總共約兩個半八度
const TYPE_MAP = {
  KeyZ: 0, KeyS: 1, KeyX: 2, KeyD: 3, KeyC: 4, KeyV: 5, KeyG: 6, KeyB: 7, KeyH: 8, KeyN: 9, KeyJ: 10, KeyM: 11,
  Comma: 12, KeyL: 13, Period: 14, Semicolon: 15, Slash: 16,
  KeyQ: 12, Digit2: 13, KeyW: 14, Digit3: 15, KeyE: 16, KeyR: 17, Digit5: 18, KeyT: 19, Digit6: 20, KeyY: 21, Digit7: 22, KeyU: 23,
  KeyI: 24, Digit9: 25, KeyO: 26, Digit0: 27, KeyP: 28, BracketLeft: 29, Equal: 30, BracketRight: 31,
};
const CODE_LABEL = { Comma: ',', Period: '.', Slash: '/', Semicolon: ';', BracketLeft: '[', BracketRight: ']', Equal: '=' };
const codeLabel = (c) => CODE_LABEL[c] || c.replace(/^Key|^Digit/, '');
const TYPING = { on: false, oct: 3, vel: 96, held: new Map(), trackId: null };
function typingTrack() {
  const t = getTrack(TYPING.trackId);
  return t?.type === 'midi' ? t : null;
}
// 打開電腦鍵盤彈琴時，自動準備好一條音符軌（選取中的、或新增一條），並按好紅點
function ensureTypingTrack() {
  // 錄到選取的那一軌；沒有選（或選的是錄音軌）就沿用上次、或新增一條
  let t = recTarget();
  if (t?.type !== 'midi') t = typingTrack();
  if (!t) {
    t = addTrack({ type: 'midi', source: 'typing', name: uniqueName('鍵盤彈奏'), instrument: 'acoustic_grand_piano', program: 0, notes: [] });
    toast('已新增一條「鍵盤彈奏」音符軌，' + (IS_IOS ? '按上方紅色的錄音鍵就能開始錄。' : '按錄音鍵（或 Enter）就能開始錄。'), 'ok', 5000);
  }
  TYPING.trackId = t.id;
  armTyping(t);
}
function armTyping(t) {
  if (S.recording) return;
  if (S.armedId !== t.id) { selectOnly(t.id); }
}
function renderTyping() {
  // 會錄到哪一軌
  const sel = $('typingTrackSel');
  const midis = S.proj.tracks.filter(x => x.type === 'midi' && x.source !== 'drummer');
  sel.innerHTML = midis.map(x => `<option value="${x.id}" ${x.id === TYPING.trackId ? 'selected' : ''}>${esc(x.name)}（${INST_BY_NAME[x.instrument]?.label || x.instrument}）</option>`).join('') + '<option value="__new">＋ 新增一條音符軌</option>';
  $('typingOct').textContent = 'C' + TYPING.oct;
  const long = S.settings.typing_long === true;
  $('typingShort').classList.toggle('on', !long);
  $('typingLong').classList.toggle('on', long);
  $('typingPanel').classList.toggle('long', long);
  // 短鋼琴：電腦鍵盤彈得到的兩個半八度；長鋼琴：C2～C7（61 鍵），彈得到的那一段用亮底色標出來
  const base = (TYPING.oct + 1) * 12;
  const lo = long ? 36 : base, hi = long ? 96 : base + 31;
  const byOff = {};
  for (const [code, off] of Object.entries(TYPE_MAP)) (byOff[off] ||= []).push(code);
  const isBlack = (p) => [1, 3, 6, 8, 10].includes(p % 12);
  const names = ['Do', '', 'Re', '', 'Mi', 'Fa', '', 'Sol', '', 'La', '', 'Si'];
  // iPad／iPhone：鋼琴固定在畫面最下面、左右貼齊，琴鍵平均撐滿整個寬度；不顯示電腦鍵盤的字母
  const dock = IS_IOS;
  let W = long ? 24 : 40, BW = long ? 15 : 26;
  if (dock) {
    let whites = 0; for (let p = lo; p <= hi; p++) if (!isBlack(p)) whites++;
    const cs = getComputedStyle($('typingPanel'));
    const avail = $('typingPanel').clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    W = Math.max(8, Math.min(96, avail / whites));
    BW = W * 0.62;
  }
  let wi = 0, html = '';
  for (let p = lo; p <= hi; p++) {
    const off = p - base, zone = off >= 0 && off <= 31;
    const label = (zone && !dock) ? (byOff[off] || []).map(codeLabel).join('<br>') : '';
    const cls = dock ? '' : `${zone ? 'zone' : 'out'} ${label ? '' : 'nokey'}`;
    if (!isBlack(p)) {
      const sub = p % 12 === 0 ? ((dock && W < 20) ? '' : 'Do' + (p / 12 - 1)) : ((long || (dock && W < 30)) ? '' : names[p % 12]);
      html += `<div class="tk2 ${p % 12 === 0 ? 'c' : ''} ${cls}" data-p="${p}" style="left:${(wi * W).toFixed(1)}px;width:${(W - 2).toFixed(1)}px"><b>${label || ((long || dock) ? '' : '·')}</b><span>${sub}</span></div>`;
      wi++;
    } else {
      html += `<div class="tk2 blk ${cls}" data-p="${p}" style="left:${(wi * W - BW / 2 - 1).toFixed(1)}px;width:${BW.toFixed(1)}px"><b>${label}</b></div>`;
    }
  }
  $('typingKeys').innerHTML = html;
  $('typingKeys').style.width = dock ? '100%' : (wi * W) + 'px';
  for (const [code, h] of TYPING.held) document.querySelector(`#typingKeys [data-p="${h.pitch}"]`)?.classList.add('down');
}
// 🎹 短鋼琴／長鋼琴
$('typingShort').onclick = () => { S.settings.typing_long = false; saveSettings(); renderTyping(); };
$('typingLong').onclick = () => { S.settings.typing_long = true; saveSettings(); renderTyping(); };
$('typingTrackSel').onchange = (e) => {
  if (e.target.value === '__new') {
    const t = addTrack({ type: 'midi', source: 'typing', name: uniqueName('鍵盤彈奏'), instrument: 'acoustic_grand_piano', program: 0, notes: [] });
    TYPING.trackId = t.id;
  } else TYPING.trackId = e.target.value;
  const t = typingTrack();
  if (t) { armTyping(t); selectOnly(t.id); engine.init().then(() => engine.sampler(t.instrument)); }
  renderTyping();
};
// 滑鼠點琴鍵
$('typingKeys').addEventListener('pointerdown', (e) => {
  const k = e.target.closest('.tk2'); if (!k) return;
  e.preventDefault();
  const code = 'mouse' + k.dataset.p;
  typingDown(code, +k.dataset.p);
  // 每根手指各自放開（可以多指按和弦）
  const up = (ev) => { if (ev.pointerId !== e.pointerId) return; typingUp(code); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
});
// 拖曳面板
$('typingHead').addEventListener('pointerdown', (e) => {
  if (IS_IOS || e.target.closest('button, select')) return;   // iPad／iPhone 固定在底部，不拖曳
  const p = $('typingPanel'), r = p.getBoundingClientRect();
  const dx = e.clientX - r.left, dy = e.clientY - r.top;
  $('typingHead').setPointerCapture(e.pointerId);
  $('typingHead').onpointermove = (ev) => {
    p.style.left = Math.max(0, Math.min(innerWidth - r.width, ev.clientX - dx)) + 'px';
    p.style.top = Math.max(0, Math.min(innerHeight - 60, ev.clientY - dy)) + 'px';
    p.style.bottom = 'auto';
  };
  $('typingHead').onpointerup = () => { $('typingHead').onpointermove = $('typingHead').onpointerup = null; };
});
function setTyping(on) {
  TYPING.on = on;
  $('typingPanel').hidden = !on;
  $('btnTyping').classList.toggle('on', on);
  if (IS_IOS) {
    // 說明只在第一次打開時出現
    const tip = $('typingTouchTip');
    if (tip && on) { let seen = false; try { seen = localStorage.getItem('typingTipSeen') === '1'; localStorage.setItem('typingTipSeen', '1'); } catch {} tip.hidden = seen; }
    updateDock();
  }
  if (on) {
    ensureTypingTrack();
    renderTyping();
    engine.init().then(() => { const t = typingTrack(); engine.sampler(t?.instrument || 'acoustic_grand_piano'); });
  } else { for (const k of [...TYPING.held.keys()]) typingUp(k); }
}
// iPad／iPhone：鋼琴佔掉畫面最下面一塊，上面的音軌區、音符編輯器自動讓出這塊空間
function updateDock() {
  const h = TYPING.on ? Math.ceil($('typingPanel').getBoundingClientRect().height) : 0;
  const v = h + 'px';
  if (document.documentElement.style.getPropertyValue('--dock-h') === v) return;
  document.documentElement.style.setProperty('--dock-h', v);
  document.body.classList.toggle('docked', h > 0);
  if (S.editorId) roll.resize();
  if (S.proj) layout();
}
if (IS_IOS) {
  new ResizeObserver(() => updateDock()).observe($('typingPanel'));
  let rz = 0;
  window.addEventListener('resize', () => { cancelAnimationFrame(rz); rz = requestAnimationFrame(() => { if (TYPING.on) renderTyping(); updateDock(); }); });
}
$('btnTyping').onclick = () => setTyping(!TYPING.on);
$('typingClose').onclick = () => setTyping(false);
async function typingDown(code, absPitch = null) {
  if (TYPING.held.has(code)) return;
  const pitch = absPitch ?? (TYPING.oct + 1) * 12 + TYPE_MAP[code];
  if (pitch > 127 || pitch < 0) return;
  // 先記下來（放開得很快時，才不會漏掉）
  const h = { pitch, g: null, src: null, released: false };
  TYPING.held.set(code, h);
  document.querySelector(`#typingKeys [data-p="${pitch}"]`)?.classList.add('down');
  onMidiData({ t: 'on', n: pitch, v: TYPING.vel });
  await engine.init();
  await wakeAudio();
  const t = typingTrack();
  const smp = engine.sampler(t?.instrument || 'acoustic_grand_piano');
  h.g = engine.ctx.createGain(); h.g.connect(engine.master);
  h.src = smp.play(pitch, engine.ctx.currentTime + 0.005, h.released ? 0.25 : 6, TYPING.vel, h.g);
}
function typingUp(code) {
  const h = TYPING.held.get(code); if (!h) return;
  TYPING.held.delete(code);
  h.released = true;
  if (![...TYPING.held.values()].some(x => x.pitch === h.pitch)) document.querySelector(`#typingKeys [data-p="${h.pitch}"]`)?.classList.remove('down');
  onMidiData({ t: 'off', n: h.pitch, v: 0 });
  if (!h.g) return;
  const now = engine.ctx.currentTime;
  h.g.gain.setValueAtTime(1, now); h.g.gain.linearRampToValueAtTime(0, now + 0.18);
  setTimeout(() => { try { h.src.stop(); } catch {} h.g.disconnect(); }, 260);
}
// 只把音符送進錄音（聲音由上面自己播）
function onMidiData(m) {
  if (S.recording?.kind === 'midi') onMidi(m);
}
document.addEventListener('keydown', (e) => {
  if (!TYPING.on || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest?.('input, select, textarea') && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
  if (!$('dialog').hidden || !$('aiModal').hidden || !$('drModal').hidden) return;
  if (e.code === 'Escape') { setTyping(false); e.stopImmediatePropagation(); return; }
  if (e.code === 'Enter' || e.code === 'NumpadEnter') { e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) startRecording(); return; }
  if (e.code in TYPE_MAP) { e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) typingDown(e.code); return; }
  if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') { e.preventDefault(); e.stopImmediatePropagation(); TYPING.oct = Math.max(0, Math.min(6, TYPING.oct + (e.code === 'ArrowRight' ? 1 : -1))); renderTyping(); toast(`最低的 Do 是 C${TYPING.oct}`, '', 1200); return; }
  if (e.code === 'ArrowUp' || e.code === 'ArrowDown') { e.preventDefault(); e.stopImmediatePropagation(); TYPING.vel = Math.max(30, Math.min(127, TYPING.vel + (e.code === 'ArrowUp' ? 15 : -15))); toast(`力度：${TYPING.vel}（${TYPING.vel >= 110 ? '大聲' : TYPING.vel <= 60 ? '小聲' : '中等'}）`, '', 1200); return; }
}, true);
document.addEventListener('keyup', (e) => { if (TYPING.held.has(e.code)) typingUp(e.code); }, true);
window.addEventListener('blur', () => { for (const k of [...TYPING.held.keys()]) typingUp(k); });

// ---- 設定：API key
$('setApiKey').onchange = (e) => { S.settings.gemini_api_key = e.target.value.trim(); saveSettings(); };
$('setModel').onchange = (e) => { S.settings.gemini_model = e.target.value.trim(); saveSettings(); };
$('setApiTest').onclick = async () => {
  S.settings.gemini_api_key = $('setApiKey').value.trim();
  S.settings.gemini_model = $('setModel').value.trim();
  await saveSettings();
  busy('測試中…');
  try { const r = await api('/api/ai/test', { method: 'POST' }); toast(`✅ 可以使用（模型：${r.model}）`, 'ok'); $('setModel').value = r.model; S.settings.gemini_model = r.model; }
  catch (e) { toast('❌ ' + e.message, 'err', 9000); }
  busy(null);
};

// ------------------------------------------------------------ 鍵盤快捷鍵
document.addEventListener('keydown', (e) => {
  const tag = e.target.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  if (!$('drModal').hidden) { if (e.key === 'Escape') closeDrummer(); return; }
  if (!$('dialog').hidden || !$('startOverlay').hidden || !$('hpModal').hidden || !$('aiModal').hidden) return;
  const k = e.key.toLowerCase();
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (ctrl && k === 'y') { e.preventDefault(); redo(); return; }
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); return; }
  if (k === 'r' && !ctrl) { e.preventDefault(); startRecording(); return; }
  if (e.key === 'Home') { $('btnHome').click(); return; }
  if (S.editorId) {
    if (ctrl && k === 'a') { e.preventDefault(); roll.selectAll(); return; }
    if (ctrl && k === 'c') { e.preventDefault(); copyNotes(); return; }
    if (ctrl && k === 'v') { e.preventDefault(); pasteNotes(); return; }
    if (ctrl && k === 'd') { e.preventDefault(); dupNotes(); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && (roll.sel.size || roll.range)) { e.preventDefault(); deleteNotes(); return; }
    if (e.key === 'ArrowUp' && roll.sel.size) { e.preventDefault(); roll.transpose(e.shiftKey ? 12 : 1); return; }
    if (e.key === 'ArrowDown' && roll.sel.size) { e.preventDefault(); roll.transpose(e.shiftKey ? -12 : -1); return; }
    if (e.key === 'Escape' && (roll.sel.size || roll.range)) { roll.sel.clear(); roll.setRange(null); return; }
  }
  if (ctrl && k === 'a') { e.preventDefault(); selectAllTracks(); return; }
  if (ctrl && k === 'd' && S.selIds.size) { e.preventDefault(); duplicateTracks(selTracks()); return; }
  if (ctrl && k === 'c' && S.selIds.size) { e.preventDefault(); S.trackClipboard = JSON.parse(JSON.stringify(selTracks())); toast(`已複製 ${S.trackClipboard.length} 軌，按 Ctrl+V 貼上`, 'ok', 2500); return; }
  if (ctrl && k === 'v' && S.trackClipboard?.length) { e.preventDefault(); pasteTracks(); return; }
  if (e.key === 'Escape' && S.autoView) { stopAuto(); commit(); return; }
  if (e.key === 'Escape' && !$('fxPanel').hidden) { closeFx(); return; }
  if (k === 's' && !ctrl) { e.preventDefault(); splitAtPlayhead(); return; }
  if (k === 'e' && !ctrl && !e.altKey) {
    // E：打開／關閉選取那一軌的音符編輯器
    e.preventDefault();
    const t = getTrack(S.selectedId) || selTracks()[0] || getTrack(S.editorId);
    if (!t) { toast('先點一下要編輯的音軌，再按 E', '', 2500); return; }
    openTrackEditor(t, true); return;
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && S.selClip) { e.preventDefault(); deleteSelectedClip(); return; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && S.selIds.size) { e.preventDefault(); deleteTracksAsk(selTracks()); return; }
  if (e.key === 'Escape') { S.selClip = null; selectOnly(null); layout(); }
});
window.addEventListener('resize', () => { if (S.editorId) roll.resize(); });

// ------------------------------------------------------------ 啟動
// 「開始」按鈕一開始就能按：還在準備（第一次開啟要建立歌曲）的話，等準備好再進去
let bootReady; const bootDone = new Promise(r => { bootReady = r; });
$('btnStart').onclick = async () => {
  $('btnStart').disabled = true;
  try { await engine.init(); } catch (e) { toast('音訊初始化失敗：' + e.message, 'err', 10000); }
  const pid = await bootDone;
  $('startOverlay').hidden = true;
  await openProject(pid);
  if (location.hash === '#demo') runDemo().catch(e => showSelfCheck('自我檢查失敗：' + e.message));
};
async function boot() {
  S.settings = await api('/api/settings');
  await refreshProjects();
  if (!S.projects.length) {
    await api('/api/projects', jsonOpts('POST', { name: '我的第一首歌' }));
    await refreshProjects();
  }
  let last = null;
  try { last = localStorage.getItem('lastProject'); } catch {}
  const pid = S.projects.find(p => p.id === last) ? last : S.projects[0].id;
  connectMidi();
  fillMidiDevices().catch(() => {});
  api('/api/engine').then(r => { S.neural = r.neural; }).catch(() => {});
  setupTouch();
  bootReady(pid);
}
boot().catch(e => toast('啟動失敗：' + e.message + '（請確認後端有在執行）', 'err', 15000));
