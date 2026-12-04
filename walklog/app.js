'use strict';
/* さんぽログ — Googleマップで歩き、このアプリに戻るたびに位置を記録して散歩のログを残す */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const VALHALLA = 'https://valhalla1.openstreetmap.de';

/* ---------- 設定・保存 ---------- */
const settings = Object.assign({ key: '', weight: '60', height: '165' }, JSON.parse(localStorage.getItem('wl.settings') || '{}'));
const mapKey = () => settings.key || window.WL_MAP_KEY || '';
const saveSettings = () => localStorage.setItem('wl.settings', JSON.stringify(settings));
const loadLogs = () => JSON.parse(localStorage.getItem('wl.logs') || '[]');
const storeLogs = a => localStorage.setItem('wl.logs', JSON.stringify(a));

/* ---------- 表示用 ---------- */
let toastT;
function toast(m, ms = 3000) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms); }
const fmtDist = m => m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 1) + 'km' : Math.round(m / 10) * 10 + 'm';
const dur = ms => { const m = Math.max(0, Math.round(ms / 60000)); return m >= 60 ? `${Math.floor(m / 60)}時間${m % 60}分` : `${m}分`; };
const hm = t => { const d = new Date(t); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const dateJa = t => { const d = new Date(t); return `${d.getMonth() + 1}月${d.getDate()}日(${WD[d.getDay()]})`; };

/* ---------- 計算 ---------- */
function hav(a, b) {
  const R = 6371000, r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLng = (b[1] - a[1]) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
const pathLen = c => { let s = 0; for (let i = 1; i < c.length; i++) s += hav(c[i - 1], c[i]); return s; };
function decodePolyline(str, precision) {
  let i = 0, lat = 0, lng = 0; const out = [], f = 10 ** precision;
  while (i < str.length) {
    for (const k of [0, 1]) {
      let b, shift = 0, res = 0;
      do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const v = (res & 1) ? ~(res >> 1) : (res >> 1); if (k === 0) lat += v; else lng += v;
    }
    out.push([lat / f, lng / f]);
  }
  return out;
}
function encodePolyline(coords, precision) {
  const f = 10 ** precision; let out = '', pa = 0, pb = 0;
  const enc = v => { v = v < 0 ? ~(v << 1) : (v << 1); let s = ''; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
  for (const [la, ln] of coords) { const a = Math.round(la * f), b = Math.round(ln * f); out += enc(a - pa) + enc(b - pb); pa = a; pb = b; }
  return out;
}
// 消費カロリー（METs法：1.05 × METs × 時間 × 体重）。休憩時間で増えすぎないよう、歩いた時間は距離から上限を決める
function kcalFor(dist, ms) {
  if (dist < 10) return 0;
  const hours = Math.min(ms / 3600000, dist / 1000 / 3.0) || dist / 1000 / 4;
  const v = dist / 1000 / hours;
  const mets = v < 3.2 ? 2.8 : v < 4 ? 3 : v < 4.8 ? 3.5 : v < 5.6 ? 4.3 : v < 6.4 ? 5 : 7;
  return Math.round(1.05 * mets * (+settings.weight || 60) * hours);
}
const stepsFor = dist => Math.round(dist / ((+settings.height || 165) * .45 / 100));

async function fetchJSON(url, opt = {}, ms = 12000) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try { const r = await fetch(url, { ...opt, signal: c.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
  finally { clearTimeout(t); }
}
// 離れていた間の道を推定（徒歩ルート）。失敗したら直線
async function walkRoute(a, b) {
  if (navigator.onLine) {
    try {
      const r = await fetchJSON(`${VALHALLA}/route`, { method: 'POST', body: JSON.stringify({ locations: [{ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] }], costing: 'pedestrian' }) });
      const c = decodePolyline(r.trip.legs[0].shape, 6);
      if (c.length > 1) return { coords: c, routed: true };
    } catch (e) { console.warn('route', e); }
  }
  return { coords: [[a[0], a[1]], [b[0], b[1]]], routed: false };
}
async function placeName(ll) {
  try {
    const r = await fetchJSON(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&accept-language=ja&lat=${ll[0]}&lon=${ll[1]}`, {}, 8000);
    const a = r.address || {};
    const area = [a.city || a.town || a.village || a.city_district, a.suburb || a.quarter || a.neighbourhood].filter(Boolean).join(' ');
    return r.name ? `${r.name}${area ? `（${area}）` : ''}` : area || null;
  } catch { return null; }
}

/* ---------- Googleマップ ---------- */
let gmap = null, gLoad = null, overlays = [], meMarker = null;
/* Googleマップの読み込みエラーを、原因と直し方つきで画面に出す（iPhoneではコンソールが見られないため） */
const GM_ERRORS = {
  RefererNotAllowedMapError: ['このページのURLが、APIキーの「ウェブサイト」の制限に入っていません。', 'Google Cloud →「キーと認証情報」→ キーを開き、ウェブサイトに https://7zv755p5kp-byte.github.io/salon-karte/* を追加して保存。反映まで最大5分かかります。'],
  ApiNotActivatedMapError: ['Maps JavaScript API が有効になっていません。', 'Google Cloud →「APIとサービス」→「ライブラリ」で Maps JavaScript API を検索して「有効にする」。'],
  BillingNotEnabledMapError: ['お支払い（請求先アカウント）がこのプロジェクトに登録されていません。', 'Google Cloud →「お支払い」で請求先アカウントをプロジェクトにリンクしてください。'],
  InvalidKeyMapError: ['APIキーが正しくありません。', 'キーをコピーし直して、⚙️設定に貼り付けてください（前後に空白が入らないように）。'],
  ApiTargetBlockedMapError: ['APIキーの「APIの制限」で Maps JavaScript API が許可されていません。', 'Google Cloud →「キーと認証情報」→ キーを開き、APIの制限で Maps JavaScript API にチェックを入れて保存。'],
  ExpiredKeyMapError: ['APIキーの期限が切れているか、削除されています。', '新しいキーを作って貼り付けてください。'],
  DeletedApiProjectMapError: ['APIキーのプロジェクトが削除されています。', '新しいキーを作って貼り付けてください。'],
};
let gmErrShown = false;
function showGmError(code) {
  if (gmErrShown) return; gmErrShown = true;
  const [why, fix] = GM_ERRORS[code] || ['Googleマップを読み込めませんでした。', '少し待ってから開き直すか、⚙️設定のAPIキーを確認してください。'];
  const el = $('#mapErr'); el.hidden = false;
  el.innerHTML = `<h2>⚠️ 地図を表示できません</h2><div>${esc(why)}</div><div class="muted" style="margin-top:6px">直し方：${esc(fix)}</div><div class="muted" style="margin-top:6px">エラーコード: ${esc(code || '不明')}</div>`;
}
['error', 'warn'].forEach(k => {
  const orig = console[k].bind(console);
  console[k] = (...args) => {
    const m = String(args[0] ?? '').match(/Google Maps JavaScript API (?:error|warning): (\w+)/);
    if (m && GM_ERRORS[m[1]]) showGmError(m[1]);
    orig(...args);
  };
});
function loadGoogle() {
  if (gLoad) return gLoad;
  if (!mapKey()) return Promise.reject(new Error('nokey'));
  gLoad = new Promise((res, rej) => {
    window.__gmInit = res;
    window.gm_authFailure = () => setTimeout(() => showGmError(null), 300);
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(mapKey())}&v=weekly&language=ja&region=JP&loading=async&callback=__gmInit`;
    s.async = true; s.onerror = () => { gLoad = null; rej(new Error('load')); };
    document.head.appendChild(s);
  });
  return gLoad;
}
function showNoKey(on) { $('#nokey').hidden = !on; }
async function getMap() {
  try { await loadGoogle(); } catch { showNoKey(true); return null; }
  if (!gmap) {
    const { Map } = await google.maps.importLibrary('maps');
    const v = JSON.parse(localStorage.getItem('wl.view') || 'null');
    gmap = new Map($('#map'), {
      center: v ? v.c : { lat: 35.681, lng: 139.767 }, zoom: v ? v.z : 15, gestureHandling: 'greedy',
      mapTypeControl: false, streetViewControl: false, fullscreenControl: false, clickableIcons: false,
    });
    gmap.addListener('idle', () => { const c = gmap.getCenter(); localStorage.setItem('wl.view', JSON.stringify({ c: { lat: c.lat(), lng: c.lng() }, z: gmap.getZoom() })); });
  }
  showNoKey(false);
  return gmap;
}
const LL = p => ({ lat: p[0], lng: p[1] });
function clearOverlays() { overlays.forEach(o => o.setMap(null)); overlays = []; }
function dot(m, p, color, title) {
  overlays.push(new google.maps.Marker({
    map: m, position: LL(p), title, zIndex: 10,
    icon: { path: google.maps.SymbolPath.CIRCLE, scale: 9, fillColor: color, fillOpacity: 1, strokeColor: '#fff', strokeWeight: 3 },
    label: title ? { text: title, color: '#fff', fontSize: '10px', fontWeight: '700' } : undefined,
  }));
}
// ルートを描く：GPSで取れた道＝実線、アプリを離れていた間の推定＝点線
async function drawTrack(pts, est = [], { fit = true } = {}) {
  const m = await getMap(); if (!m) return;
  clearOverlays();
  if (!pts.length) return;
  const path = pts.map(LL);
  overlays.push(new google.maps.Polyline({ map: m, path, strokeColor: '#ffffff', strokeOpacity: .9, strokeWeight: 9 }));
  overlays.push(new google.maps.Polyline({ map: m, path, strokeColor: '#7b1fa2', strokeOpacity: 1, strokeWeight: 6 }));
  for (const [i0, i1] of est) {
    overlays.push(new google.maps.Polyline({
      map: m, path: path.slice(i0, i1 + 1), strokeOpacity: 0, strokeWeight: 6, zIndex: 5,
      icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, strokeColor: '#ffffff', scale: 2.5 }, offset: '0', repeat: '12px' }],
    }));
  }
  dot(m, pts[0], '#1a73e8', 'S');
  if (pts.length > 1) dot(m, pts[pts.length - 1], '#d93025', 'G');
  if (fit) {
    const b = new google.maps.LatLngBounds(); path.forEach(p => b.extend(p));
    if (pts.length > 1) m.fitBounds(b, 40); else { m.setCenter(path[0]); m.setZoom(16); }
  }
}
function showMe(ll) {
  if (!gmap || !window.google) return;
  if (!meMarker) meMarker = new google.maps.Marker({ map: gmap, zIndex: 20, icon: { path: google.maps.SymbolPath.CIRCLE, scale: 7, fillColor: '#4285f4', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 3 } });
  meMarker.setPosition(LL(ll));
}
// Googleマップアプリで開く（iPhoneでは経由地は3か所まで）
function openInGoogleMaps({ from, to, via = [], dest = '', navigate = false }) {
  const p = ll => `${ll[0].toFixed(6)},${ll[1].toFixed(6)}`;
  const q = new URLSearchParams({ api: '1', travelmode: 'walking' });
  if (from) q.set('origin', p(from));
  q.set('destination', to ? p(to) : dest);
  if (via.length) q.set('waypoints', via.map(p).join('|'));
  if (navigate) q.set('dir_action', 'navigate');
  window.open(`https://www.google.com/maps/dir/?${q}`, '_blank');
}

/* ---------- 位置情報 ---------- */
let me = null, watchId = null;
const posWaiters = [];
function startGeo() {
  if (watchId !== null || !navigator.geolocation) return;
  watchId = navigator.geolocation.watchPosition(p => {
    me = { ll: [p.coords.latitude, p.coords.longitude], acc: p.coords.accuracy, t: Date.now() };
    showMe(me.ll);
    posWaiters.splice(0).forEach(f => f(me));
    onFix(me);
  }, e => { if (e.code === 1) toast('位置情報の利用を許可してください（設定 → Safari → 位置情報）', 5000); },
  { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}
function freshPos(maxAge = 15000, timeout = 15000) {
  startGeo();
  if (me && Date.now() - me.t < maxAge) return Promise.resolve(me);
  return new Promise((res, rej) => { posWaiters.push(res); setTimeout(() => rej(new Error('現在地を取得できませんでした')), timeout); });
}

/* ---------- 記録 ----------
   rec = { start, dest, pts:[[lat,lng,t]], est:[[i0,i1]], dist, estDist, checks:[{t,dist,add,routed}], hiddenAt } */
let rec = JSON.parse(localStorage.getItem('wl.rec') || 'null');
const persist = () => rec ? localStorage.setItem('wl.rec', JSON.stringify(rec)) : localStorage.removeItem('wl.rec');
let busyGap = false, needCheck = false;

function addGps(ll) {
  const now = Date.now(), last = rec.pts[rec.pts.length - 1];
  if (!last) { rec.pts.push([ll[0], ll[1], now]); persist(); return; }
  const d = hav(last, ll), dt = (now - last[2]) / 1000;
  if (d < 6 || d / Math.max(dt, 1) > 4) return; // 静止中のブレ・GPSの飛び
  rec.pts.push([ll[0], ll[1], now]); rec.dist += d;
  if (now - (rec.savedAt || 0) > 10000) { rec.savedAt = now; persist(); }
}
function onFix(p) {
  if (!rec || busyGap || p.acc > 50) return;
  const last = rec.pts[rec.pts.length - 1];
  // アプリに戻った直後、または長く位置が取れていなかった後は「記録」として前回位置との間を推定でつなぐ
  if (needCheck || (last && Date.now() - last[2] > 60000 && hav(last, p.ll) > 40)) { needCheck = false; checkpoint(p); return; }
  if (!document.hidden && p.acc <= 35) { addGps(p.ll); renderActive(); }
}
// アプリに戻ったとき（または「今ここを記録」）：現在地を記録し、前回の位置との間を道に沿ってつなぐ
async function checkpoint(p) {
  if (!rec || busyGap) return;
  busyGap = true;
  try {
    const now = Date.now(), last = rec.pts[rec.pts.length - 1];
    let add = 0, routed = false;
    if (!last) rec.pts.push([p.ll[0], p.ll[1], now]);
    else if (hav(last, p.ll) > 40) {
      const r = await walkRoute(last, p.ll); routed = r.routed;
      const c = r.coords; add = pathLen(c);
      const t0 = last[2], i0 = rec.pts.length - 1; let acc = 0;
      for (let i = 1; i < c.length; i++) { acc += hav(c[i - 1], c[i]); rec.pts.push([c[i][0], c[i][1], Math.round(t0 + (now - t0) * acc / (add || 1))]); }
      rec.pts[rec.pts.length - 1] = [p.ll[0], p.ll[1], now];
      rec.est.push([i0, rec.pts.length - 1]); rec.dist += add; rec.estDist += add;
    }
    rec.checks.push({ t: now, dist: Math.round(rec.dist), add: Math.round(add), routed });
    persist();
    toast(add ? `記録しました：＋${fmtDist(add)}（${routed ? '道に沿って推定' : '直線で推定'}）` : '現在地を記録しました', 3500);
    renderActive(); drawTrack(rec.pts, rec.est, { fit: true });
  } finally { busyGap = false; }
}
async function startWalk() {
  const dest = $('#dest').value.trim();
  rec = { start: Date.now(), dest, pts: [], est: [], dist: 0, estDist: 0, checks: [] };
  persist(); show('active'); renderActive();
  if (dest) openInGoogleMaps({ dest, navigate: true });
  try { const p = await freshPos(10000); addGps(p.ll); persist(); drawTrack(rec.pts, rec.est); }
  catch (e) { toast(e.message + '。このアプリに戻った時に記録します', 4000); needCheck = true; }
  placeName(rec.pts[0] || [0, 0]).then(n => { if (rec && n && rec.pts.length) { rec.fromName = n; persist(); renderActive(); } });
}
async function stopWalk() {
  if (!rec) return;
  if (!confirm('散歩を終了してログを保存しますか？')) return;
  try { const p = await freshPos(10000, 10000); await checkpoint(p); } catch { }
  const r = rec;
  if (r.pts.length < 2 || r.dist < 20) {
    if (!confirm('歩いた距離がほとんどありません。保存せずに終了しますか？')) return;
    rec = null; persist(); show('idle'); renderLogs(); clearOverlays(); return;
  }
  const end = Date.now(), first = r.pts[0], last = r.pts[r.pts.length - 1];
  const log = {
    id: r.start, start: r.start, end, dest: r.dest, fromName: r.fromName || null, toName: null,
    fromLL: [first[0], first[1]], toLL: [last[0], last[1]],
    track: encodePolyline(r.pts.map(p => [p[0], p[1]]), 5), est: r.est, dist: Math.round(r.dist), estDist: Math.round(r.estDist),
    kcal: kcalFor(r.dist, end - r.start), steps: stepsFor(r.dist), checks: r.checks.length,
  };
  const a = loadLogs(); a.unshift(log); storeLogs(a);
  rec = null; persist();
  toast(`保存しました：${fmtDist(log.dist)}・${dur(end - log.start)}・${log.kcal}kcal`, 4000);
  show('idle'); renderLogs(); openLog(log.id);
  fillNames(log.id);
}
async function fillNames(id) {
  const l = loadLogs().find(x => x.id === id); if (!l || !navigator.onLine) return;
  const from = l.fromName || await placeName(l.fromLL); await sleep(1100);
  const to = l.toName || await placeName(l.toLL);
  const a = loadLogs(), i = a.findIndex(x => x.id === id); if (i < 0) return;
  if (from) a[i].fromName = from; if (to) a[i].toName = to; storeLogs(a);
  renderLogs(); if (openId === id) openLog(id, false);
}

/* アプリに戻ってきたら都度記録 */
document.addEventListener('visibilitychange', () => {
  if (!rec) return;
  if (document.hidden) { rec.hiddenAt = Date.now(); persist(); return; }
  if (rec.hiddenAt && Date.now() - rec.hiddenAt > 10000) {
    rec.hiddenAt = null; persist();
    needCheck = true; // 次に取れた現在地で記録する
    setTimeout(() => { if (needCheck) toast('現在地を取得中…取れ次第記録します'); }, 6000);
  }
});
addEventListener('pagehide', () => { if (rec) { rec.hiddenAt = rec.hiddenAt || Date.now(); persist(); } });

/* ---------- 画面 ---------- */
let openId = null, tick = null;
function show(which) {
  ['idle', 'active', 'detail'].forEach(id => $('#' + id).hidden = id !== which);
  clearInterval(tick); if (which === 'active') tick = setInterval(renderActive, 1000);
}
function renderActive() {
  if (!rec) return;
  const ms = Date.now() - rec.start;
  $('#sTime').textContent = dur(ms); $('#sDist').textContent = fmtDist(rec.dist);
  $('#sKcal').textContent = kcalFor(rec.dist, ms); $('#sSteps').textContent = stepsFor(rec.dist).toLocaleString();
  $('#recSince').textContent = `${hm(rec.start)}〜${rec.dest ? `　目的地: ${rec.dest}` : ''}`;
  $('#checks').innerHTML = rec.checks.slice(-6).map(c => `<li>${hm(c.t)} 記録　累計 ${fmtDist(c.dist)}${c.add ? `（＋${fmtDist(c.add)} 推定）` : ''}</li>`).join('');
}
function renderLogs() {
  const a = loadLogs(), box = $('#logList');
  const ymOf = t => { const d = new Date(t); return d.getFullYear() * 12 + d.getMonth(); };
  const month = a.filter(l => ymOf(l.start) === ymOf(Date.now()));
  $('#monthSum').textContent = month.length ? `今月 ${month.length}回・${fmtDist(month.reduce((s, l) => s + l.dist, 0))}・${month.reduce((s, l) => s + l.kcal, 0)}kcal` : '';
  if (!a.length) { box.innerHTML = '<p class="muted">まだログはありません。「散歩をはじめる」から記録できます。</p>'; return; }
  box.innerHTML = '';
  a.forEach(l => {
    const b = document.createElement('button'); b.className = 'log';
    b.innerHTML = `<div class="d">${dateJa(l.start)}　${hm(l.start)}〜${hm(l.end)}</div>
      <div class="p">${esc(l.fromName || '出発地')} → ${esc(l.toName || l.dest || '到着地')}</div>
      <div class="m">${fmtDist(l.dist)}・${dur(l.end - l.start)}・${l.kcal}kcal・${l.steps.toLocaleString()}歩</div>`;
    b.onclick = () => openLog(l.id);
    box.appendChild(b);
  });
  a.filter(l => !l.fromName || !l.toName).slice(0, 2).reduce((p, l) => p.then(() => fillNames(l.id)), Promise.resolve());
}
function openLog(id, fit = true) {
  const l = loadLogs().find(x => x.id === id); if (!l) return;
  openId = id;
  const track = decodePolyline(l.track, 5);
  $('#dTitle').textContent = `${dateJa(l.start)}の散歩`;
  $('#dTable').innerHTML = `
    <tr><th>出発</th><td>${hm(l.start)}　${esc(l.fromName || '取得中…')}</td></tr>
    <tr><th>到着</th><td>${hm(l.end)}　${esc(l.toName || '取得中…')}</td></tr>
    <tr><th>時間</th><td>${dur(l.end - l.start)}</td></tr>
    <tr><th>距離</th><td>${fmtDist(l.dist)}${l.estDist ? `<br><span class="muted">うち${fmtDist(l.estDist)}はアプリを離れていた間の推定（地図の点線）</span>` : ''}</td></tr>
    <tr><th>カロリー</th><td>約${l.kcal}kcal<span class="muted">（体重${settings.weight}kgで計算）</span></td></tr>
    <tr><th>歩数</th><td>約${l.steps.toLocaleString()}歩<span class="muted">（推定）</span></td></tr>`;
  show('detail');
  $('#dOpen').onclick = () => {
    const n = track.length, via = [1, 2, 3].map(k => track[Math.floor(n * k / 4)]).filter(Boolean);
    openInGoogleMaps({ from: track[0], to: track[n - 1], via: n > 8 ? via : [] });
  };
  drawTrack(track, l.est || [], { fit });
  document.querySelector('main').scrollTop = 0;
}
$('#dBack').onclick = () => { openId = null; show('idle'); clearOverlays(); };
$('#dDelete').onclick = () => {
  if (!confirm('このログを削除しますか？')) return;
  storeLogs(loadLogs().filter(x => x.id !== openId)); openId = null; show('idle'); renderLogs(); clearOverlays(); toast('削除しました');
};
$('#startBtn').onclick = startWalk;
$('#dest').addEventListener('keydown', e => { if (e.key === 'Enter') startWalk(); });
$('#stopBtn').onclick = stopWalk;
$('#checkBtn').onclick = () => freshPos(3000).then(checkpoint).catch(e => toast(e.message));
$('#gmapsBtn').onclick = () => {
  if (rec?.dest) openInGoogleMaps({ dest: rec.dest, navigate: true });
  else window.open('https://www.google.com/maps/@?api=1&map_action=map', '_blank');
};

/* 設定 */
function openSettings() {
  $('#apiKey').value = settings.key; $('#weight').value = settings.weight; $('#height').value = settings.height;
  $('#siteUrl').textContent = location.origin + '/*';
  $('#settings').showModal();
}
$('#settingsBtn').onclick = openSettings;
$('#nokeyBtn').onclick = openSettings;
$('#settingsClose').onclick = () => $('#settings').close();
$('#saveSettings').onclick = () => {
  const keyChanged = settings.key !== $('#apiKey').value.trim();
  settings.key = $('#apiKey').value.trim(); settings.weight = $('#weight').value || '60'; settings.height = $('#height').value || '165';
  saveSettings(); $('#settings').close();
  if (keyChanged) location.reload(); else { renderLogs(); toast('保存しました'); }
};

/* ---------- 起動 ---------- */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
renderLogs();
startGeo();
if (rec) {
  show('active'); renderActive(); drawTrack(rec.pts, rec.est);
  if (rec.pts.length) { needCheck = true; toast('記録を再開しました。現在地を記録します'); }
} else {
  show('idle');
  getMap().then(m => { if (m && me) m.setCenter(LL(me.ll)); });
}
window.__wl = { get rec() { return rec; }, checkpoint, kcalFor, loadLogs };
