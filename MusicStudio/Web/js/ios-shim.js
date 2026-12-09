// iPad／iPhone 版的轉接層：電腦版靠 Python 後台做的事，在 App 裡改由 iOS 原生程式處理。
// 在電腦版（瀏覽器）裡這個檔案什麼都不做。
(function () {
  const bridge = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.api;
  if (!bridge) return;
  window.STUDIO_IOS = true;
  document.documentElement.classList.add('ios');
  document.addEventListener('DOMContentLoaded', () => document.body.classList.add('ios'));
  // 讓 App 的聲音不受「靜音開關」影響（像一般音樂 App 一樣）
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}

  const b64ToBytes = (b64) => { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
  const bytesToB64 = (u8) => { let s = ''; const CH = 0x8000; for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH)); return btoa(s); };
  const native = (cmd, data = {}) => window.webkit.messageHandlers.native.postMessage({ cmd, ...data });
  window.studioNative = {
    pairBluetooth: () => native('bt'),
    share: (files) => native('share', { files }),
    haptic: () => native('haptic'),
  };

  // ---------------------------------------------------------------- 匯出 MIDI（在 App 裡直接產生檔案）
  function vlq(n) { const out = [n & 0x7f]; n >>= 7; while (n > 0) { out.unshift((n & 0x7f) | 0x80); n >>= 7; } return out; }
  const str = (s) => Array.from(new TextEncoder().encode(s));
  const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  function buildMidi(proj, over) {
    const tpb = 480;
    const [num, den] = proj.timeSig || [4, 4];
    const tracksIn = (proj.tracks || []).map(t => (over && over[t.id] ? { ...t, notes: over[t.id] } : t));
    let minStart = 0;
    for (const t of tracksIn) if (t.type === 'midi') for (const n of t.notes || []) minStart = Math.min(minStart, n.start);
    const shift = minStart < 0 ? num : 0;
    const chunks = [];
    // 速度軌
    const meta = [];
    const tempos = [[0, proj.bpm || 90]];
    for (const tc of (proj.tempos || []).slice().sort((a, b) => (a.bar || 0) - (b.bar || 0))) if ((tc.bar || 0) > 0) tempos.push([Math.round((tc.bar * num + shift) * tpb), tc.bpm]);
    let last = 0;
    tempos.forEach(([tick, bpm], i) => {
      const us = Math.round(60000000 / bpm);
      meta.push(...vlq(tick - last), 0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255);
      last = tick;
      if (i === 0) meta.push(0, 0xff, 0x58, 4, num, Math.round(Math.log2(den)), 24, 8);
    });
    meta.push(0, 0xff, 0x2f, 0);
    chunks.push(meta);
    let ch = 0;
    for (const t of tracksIn) {
      if (t.type !== 'midi' || !t.notes?.length) continue;
      const tr = [];
      const name = str(t.name || 'track');
      tr.push(0, 0xff, 0x03, ...vlq(name.length), ...name);
      const drums = String(t.instrument || '').startsWith('drums');
      const channel = drums ? 9 : (ch < 9 ? ch : ch + 1);
      if (!drums) tr.push(0, 0xc0 | channel, Math.max(0, Math.min(127, t.program | 0)));
      const ev = [];
      for (const n of t.notes) {
        const s = Math.max(0, Math.round((n.start + shift) * tpb));
        const e = Math.round((n.start + shift + n.dur) * tpb);
        ev.push([s, 1, n.pitch, Math.max(1, Math.min(127, n.vel | 0 || 90))]);
        ev.push([Math.max(e, s + 1), 0, n.pitch, 0]);
      }
      ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      let lt = 0;
      for (const [tick, on, p, v] of ev) { tr.push(...vlq(tick - lt), (on ? 0x90 : 0x80) | channel, p, v); lt = tick; }
      tr.push(0, 0xff, 0x2f, 0);
      chunks.push(tr);
      ch = (ch + 1) % 15;
    }
    const out = [...str('MThd'), ...u32(6), 0, 1, (chunks.length >> 8) & 255, chunks.length & 255, (tpb >> 8) & 255, tpb & 255];
    for (const c of chunks) out.push(...str('MTrk'), ...u32(c.length), ...c);
    return { bytes: new Uint8Array(out), shifted: !!shift };
  }

  // ---------------------------------------------------------------- 把 fetch('/api/...') 轉給 App
  const realFetch = window.fetch.bind(window);
  async function toNative(method, url, body, headers) {
    const req = { method, path: url.pathname, query: Object.fromEntries(url.searchParams) };
    if (body instanceof FormData) {
      req.fields = {}; req.files = [];
      for (const [k, v] of body.entries()) {
        if (v instanceof Blob) req.files.push({ field: k, filename: v.name || 'file', b64: bytesToB64(new Uint8Array(await v.arrayBuffer())) });
        else req.fields[k] = String(v);
      }
    } else if (typeof body === 'string') req.body = body;
    else if (body instanceof Blob) req.b64 = bytesToB64(new Uint8Array(await body.arrayBuffer()));
    const r = await bridge.postMessage(req);
    const data = r.b64 ? b64ToBytes(r.body || '') : (r.body || '');
    return new Response(data, { status: r.status || 200, headers: { 'Content-Type': r.type || 'application/json' } });
  }
  const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async function (input, init = {}) {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (!url.pathname.startsWith('/api/')) return realFetch(input, init);
    const method = (init.method || 'GET').toUpperCase();
    // 匯出 MIDI：App 裡直接產生，再交給 iOS 分享／存檔
    const m = url.pathname.match(/^\/api\/projects\/([^/]+)\/export_midi$/);
    if (m) {
      const proj = await (await toNative('GET', new URL(`/api/projects/${m[1]}`, location.href))).json();
      const over = init.body ? (JSON.parse(init.body).notes || {}) : {};
      const { bytes, shifted } = buildMidi(proj, over);
      const name = (proj.name || '歌曲').replace(/[\\/:*?"<>|]/g, '_') + '.mid';
      const r = await (await toNative('POST', new URL(`/api/projects/${m[1]}/save_export`, location.href), JSON.stringify({ files: [{ name, b64: bytesToB64(bytes) }] }))).json();
      return jsonRes({ ...r, shifted });
    }
    return toNative(method, url, init.body, init.headers);
  };

  // ---------------------------------------------------------------- MIDI 鍵盤：App 收到後直接丟進來（取代電腦版的 WebSocket）
  const midiSockets = new Set();
  window.__studioMidi = (msg) => { const data = JSON.stringify(msg); for (const s of midiSockets) s.onmessage && s.onmessage({ data }); };
  const RealWS = window.WebSocket;
  window.WebSocket = function (url, proto) {
    if (String(url).includes('/ws/midi')) {
      const s = { readyState: 1, send() {}, close() { midiSockets.delete(s); }, onmessage: null, onclose: null, onopen: null, onerror: null };
      midiSockets.add(s);
      setTimeout(() => s.onopen && s.onopen(), 0);
      return s;
    }
    if (String(url).includes('/ws/record')) {
      const s = { readyState: 3, send() {}, close() {}, binaryType: 'arraybuffer' };
      setTimeout(() => s.onerror && s.onerror(new Error('iPad／iPhone 版的錄音功能下一版加入')), 0);
      return s;
    }
    return new RealWS(url, proto);
  };
})();
