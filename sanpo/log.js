'use strict';
/* 散歩マップ — 歩いた記録（ログ）: 実際に通った経路・時刻・歩数・消費カロリー・天気 */
const LOG_KEY = 'sanpo.logs';
const loadLogs = () => JSON.parse(localStorage.getItem(LOG_KEY) || '[]');
const storeLogs = a => localStorage.setItem(LOG_KEY, JSON.stringify(a));
if (!settings.height) settings.height = '165';
if (!settings.weight) settings.weight = '60';

const WD = ['日', '月', '火', '水', '木', '金', '土'];
const hm = t => { const d = new Date(t); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
const ymd = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dateJa = t => { const d = new Date(t); return `${d.getMonth() + 1}月${d.getDate()}日(${WD[d.getDay()]})`; };
const dur = ms => { const m = Math.max(1, Math.round(ms / 60000)); return m >= 60 ? `${Math.floor(m / 60)}時間${m % 60}分` : `${m}分`; };

/* ---------- 天気（Open-Meteo・無料） ---------- */
function wmo(c) {
  if (c == null) return null;
  return c === 0 ? ['快晴', '☀️'] : c <= 1 ? ['晴れ', '🌤️'] : c <= 2 ? ['晴れ時々くもり', '⛅'] : c <= 3 ? ['くもり', '☁️'] : c <= 48 ? ['霧', '🌫️']
    : c <= 57 ? ['霧雨', '🌦️'] : c <= 67 ? ['雨', '🌧️'] : c <= 77 ? ['雪', '🌨️'] : c <= 82 ? ['にわか雨', '🌦️'] : c <= 86 ? ['にわか雪', '🌨️'] : ['雷雨', '⛈️'];
}
const weatherText = w => { if (!w) return '不明'; const x = wmo(w.code); return `${x ? x[1] + ' ' + x[0] : ''}${w.temp != null ? ` ${Math.round(w.temp)}℃` : ''}`.trim() || '不明'; };
async function weatherAt(ll, time) {
  const base = `https://api.open-meteo.com/v1/forecast?latitude=${ll[0].toFixed(3)}&longitude=${ll[1].toFixed(3)}&timezone=auto`;
  if (Date.now() - time < 40 * 60000) {
    const r = await fetchJSON(`${base}&current=temperature_2m,weather_code`, {}, 8000);
    return { code: r.current.weather_code, temp: r.current.temperature_2m };
  }
  const d = ymd(time), r = await fetchJSON(`${base}&hourly=temperature_2m,weather_code&start_date=${d}&end_date=${d}`, {}, 8000);
  const h = new Date(time).getHours(), i = r.hourly.time.findIndex(t => +t.slice(11, 13) === h);
  return i < 0 ? null : { code: r.hourly.weather_code[i], temp: r.hourly.temperature_2m[i] };
}

/* ---------- 地点名（逆ジオコーディング） ---------- */
async function placeName(ll) {
  try {
    const r = await fetchJSON(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&accept-language=ja&lat=${ll[0]}&lon=${ll[1]}`, {}, 8000);
    const a = r.address || {};
    const area = [a.city || a.town || a.village || a.city_district, a.suburb || a.quarter || a.neighbourhood].filter(Boolean).join(' ');
    return r.name ? `${r.name}${area ? `（${area}）` : ''}` : area || (r.display_name || '').split(',')[0] || null;
  } catch { return null; }
}
const usefulName = n => n && !/^(現在地|地図で指定|手書きの)/.test(n) ? n : null;

/* ---------- 歩数（加速度センサー・使えない端末は距離から推定） ---------- */
const pedo = { count: 0, last: 0, lp: 9.8, above: false, on: false };
function onMotion(e) {
  const a = e.accelerationIncludingGravity; if (!a || a.x == null) return;
  const m = Math.hypot(a.x, a.y, a.z); pedo.lp = pedo.lp * .75 + m * .25;
  if (!pedo.above && pedo.lp > 11 && e.timeStamp - pedo.last > 280) { pedo.above = true; pedo.count++; pedo.last = e.timeStamp; }
  else if (pedo.above && pedo.lp < 9.9) pedo.above = false;
}
function startPedometer() { // ユーザー操作の中で呼ぶ（iPhoneの許可ダイアログのため）
  pedo.count = 0;
  const go = () => { if (!pedo.on) { addEventListener('devicemotion', onMotion); pedo.on = true; } };
  try {
    if (typeof DeviceMotionEvent !== 'undefined' && DeviceMotionEvent.requestPermission) DeviceMotionEvent.requestPermission().then(r => r === 'granted' && go()).catch(() => { });
    else if (typeof DeviceMotionEvent !== 'undefined') go();
  } catch { }
}
function stopPedometer() { removeEventListener('devicemotion', onMotion); pedo.on = false; }
const stride = () => (+settings.height || 165) * .45 / 100;
function stepsFor(dist) {
  const est = Math.round(dist / stride());
  if (pedo.count > 30 && pedo.count / Math.max(est, 1) > .6 && pedo.count / Math.max(est, 1) < 1.6) return { n: pedo.count, measured: true };
  return { n: est, measured: false };
}
function kcalFor(dist, ms) {
  const h = ms / 3600000; if (h <= 0) return 0;
  const v = dist / 1000 / h;
  const mets = v < 3.2 ? 2.8 : v < 4 ? 3 : v < 4.8 ? 3.5 : v < 5.6 ? 4.3 : v < 6.4 ? 5 : 7;
  return Math.round(1.05 * mets * (+settings.weight || 60) * h);
}

/* ---------- 記録 ---------- */
function startRec({ byNav = false, fromName = null, toName = null } = {}) {
  if (state.rec) return;
  state.rec = { start: Date.now(), pts: [], dist: 0, byNav, fromName: usefulName(fromName), toName: usefulName(toName), weather: null };
  startPedometer(); keepAwake(true);
  recLine = L.polyline([], { color: '#6a1b9a', weight: 4, opacity: .7, dashArray: '2 8' }).addTo(map);
  if (state.me && Date.now() - state.me.t < 30000) recPoint(state.me.ll, state.me.acc);
  updateRecUI(); recTimer = setInterval(updateRecUI, 1000);
  // 出発時の天気
  getMe().then(me => weatherAt(me.ll, Date.now())).then(w => { if (state.rec) state.rec.weather = w; }).catch(() => { });
}
let recLine = null, recTimer = null;
function recPoint(ll, acc) {
  const r = state.rec; if (!r || acc > 35) return;
  const now = Date.now(), last = r.pts[r.pts.length - 1];
  if (!last) { r.pts.push([ll[0], ll[1], now]); return; }
  const d = hav(last, ll), dt = (now - last[2]) / 1000;
  if (d < 6 || d / Math.max(dt, 1) > 4) return; // 静止中のブレ・GPSの飛びは除外
  r.pts.push([ll[0], ll[1], now]); r.dist += d;
  recLine && recLine.addLatLng(ll);
}
function updateRecUI() {
  const r = state.rec; $('#recPanel').hidden = !r || !!state.nav;
  $('#recBtn').classList.toggle('on', !!r); $('#recBtn').textContent = r ? '⏹' : '⏺';
  if (!r) return;
  const ms = Date.now() - r.start;
  $('#recTime').textContent = dur(ms); $('#recDist').textContent = fmtDist(r.dist);
  $('#recSteps').textContent = stepsFor(r.dist).n.toLocaleString(); $('#recKcal').textContent = kcalFor(r.dist, ms);
}
async function finishRec() {
  const r = state.rec; if (!r) return;
  state.rec = null; clearInterval(recTimer); stopPedometer();
  if (recLine) { map.removeLayer(recLine); recLine = null; }
  if (!state.nav) keepAwake(false);
  updateRecUI();
  if (r.pts.length < 2 || r.dist < 30) { toast('歩いた距離が短いため記録しませんでした'); return; }
  const end = Date.now(), first = r.pts[0], last = r.pts[r.pts.length - 1];
  const st = stepsFor(r.dist);
  const log = {
    id: r.start, start: r.start, end, fromName: r.fromName, toName: r.toName,
    fromLL: [first[0], first[1]], toLL: [last[0], last[1]],
    track: encodePolyline(r.pts.map(p => [p[0], p[1]]), 5), dist: Math.round(r.dist),
    steps: st.n, stepsMeasured: st.measured, kcal: kcalFor(r.dist, end - r.start), weather: r.weather,
  };
  const a = loadLogs(); a.unshift(log);
  try { storeLogs(a); } catch { toast('保存容量がいっぱいです。古い記録を削除してください'); return; }
  toast(`歩いた記録を保存しました（${fmtDist(log.dist)}・${log.steps.toLocaleString()}歩）`, 3500);
  fillLog(log.id);
}
/* 地点名・天気があとから分かるものは補完（オフラインで歩いた場合など） */
async function fillLog(id) {
  if (!navigator.onLine) return;
  const get = () => loadLogs().find(x => x.id === id); let l = get(); if (!l) return;
  const patch = {};
  if (!l.fromName) patch.fromName = await placeName(l.fromLL);
  if (!l.toName) { await sleep(1100); patch.toName = await placeName(l.toLL); }
  if (!l.weather) try { patch.weather = await weatherAt(l.fromLL, l.start); } catch { }
  const a = loadLogs(), i = a.findIndex(x => x.id === id); if (i < 0) return;
  for (const k in patch) if (patch[k]) a[i][k] = patch[k];
  storeLogs(a);
  if (!$('#menu').hidden && $('#menu').open) renderLogs();
  if (shownLog === id) showLog(a[i], false);
}

/* ---------- 一覧・地図表示 ---------- */
function renderLogs() {
  const a = loadLogs(), box = $('#logList');
  if (!a.length) { box.innerHTML = '<p class="muted">まだ記録はありません。音声ナビで歩くと自動で記録されます。ナビなしで歩くときは右側の ⏺ ボタンで記録を開始してください。</p>'; return; }
  const ym = ymd(Date.now()).slice(0, 7), month = a.filter(l => ymd(l.start).slice(0, 7) === ym);
  const sum = (arr, k) => arr.reduce((s, l) => s + (l[k] || 0), 0);
  box.innerHTML = `<div class="saved" style="background:#f3f8f5"><div class="t">今月の合計</div><div class="m" style="font-size:13px">${month.length}回・${fmtDist(sum(month, 'dist'))}・${sum(month, 'steps').toLocaleString()}歩・${sum(month, 'kcal').toLocaleString()}kcal</div></div>`;
  a.forEach(l => {
    const d = document.createElement('div'); d.className = 'saved log';
    d.innerHTML = `<div class="t">${dateJa(l.start)}　${hm(l.start)}〜${hm(l.end)}</div>
      <div style="font-size:13px">${esc(l.fromName || '（地点名を取得中）')} → ${esc(l.toName || '（地点名を取得中）')}</div>
      <div class="m">${fmtDist(l.dist)}・${dur(l.end - l.start)}・${l.steps.toLocaleString()}歩${l.stepsMeasured ? '' : '(推定)'}・${l.kcal}kcal・${esc(weatherText(l.weather))}</div>`;
    d.onclick = () => { $('#menu').close(); showLog(l); };
    box.appendChild(d);
  });
  // 欠けている情報を補完（最大3件ずつ）
  a.filter(l => !l.fromName || !l.toName || !l.weather).slice(0, 3).reduce((p, l) => p.then(() => fillLog(l.id)), Promise.resolve());
}
let shownLog = null;
const logLayer = L.layerGroup().addTo(map);
function showLog(l, fit = true) {
  shownLog = l.id;
  const track = decodePolyline(l.track, 5);
  logLayer.clearLayers(); routeLayer.clearLayers(); state.routes = []; compactSearch(false);
  L.polyline(track, { color: '#fff', weight: 9, opacity: .9 }).addTo(logLayer);
  L.polyline(track, { color: '#6a1b9a', weight: 6 }).addTo(logLayer);
  L.marker(track[0], { icon: pinIcon('#1e88e5') }).addTo(logLayer).bindTooltip(`出発 ${hm(l.start)}`, { permanent: true, direction: 'top', offset: [0, -24] });
  L.marker(track[track.length - 1], { icon: pinIcon('#e53935') }).addTo(logLayer).bindTooltip(`到着 ${hm(l.end)}`, { permanent: true, direction: 'top', offset: [0, -24] });
  $('#sheet').hidden = true;
  $('#logInfo').innerHTML = `<div class="t" style="font-weight:700;font-size:16px">${dateJa(l.start)}の散歩</div>
    <table class="logt">
      <tr><th>出発</th><td>${hm(l.start)}　${esc(l.fromName || '取得中…')}</td></tr>
      <tr><th>到着</th><td>${hm(l.end)}　${esc(l.toName || '取得中…')}</td></tr>
      <tr><th>距離・時間</th><td>${fmtDist(l.dist)}・${dur(l.end - l.start)}</td></tr>
      <tr><th>歩数</th><td>${l.steps.toLocaleString()}歩${l.stepsMeasured ? '' : '（距離からの推定）'}</td></tr>
      <tr><th>消費カロリー</th><td>約${l.kcal}kcal</td></tr>
      <tr><th>天気</th><td>${esc(weatherText(l.weather))}</td></tr>
    </table>`;
  $('#logPanel').hidden = false;
  if (fit) map.fitBounds(L.latLngBounds(track), { paddingTopLeft: [20, 90], paddingBottomRight: [60, 300] });
}
function closeLog() { shownLog = null; logLayer.clearLayers(); $('#logPanel').hidden = true; }
$('#logClose').onclick = closeLog;
$('#logDelete').onclick = () => {
  if (!shownLog || !confirm('この記録を削除しますか？')) return;
  storeLogs(loadLogs().filter(x => x.id !== shownLog)); closeLog(); toast('削除しました');
};
$('#logAgain').onclick = async () => {
  const l = loadLogs().find(x => x.id === shownLog); if (!l) return;
  const track = decodePolyline(l.track, 5);
  let route = null;
  if (navigator.onLine) {
    busy(true, '同じ道のルートを作成中…');
    try {
      const len = cumDist(track).pop();
      const r = await valhalla('trace_route', { shape: resample(track, Math.max(20, len / 190)).map(p => ({ lat: p[0], lon: p[1] })), costing: 'pedestrian', shape_match: 'map_snap', costing_options: { pedestrian: baseOpts() }, directions_options: dirOpts });
      route = tripToRoute(r.trip, 'drawn'); await enrich(route);
    } catch (e) { console.warn(e); }
    busy(false);
  }
  if (!route) { // オフライン：通った線をそのままたどる（曲がる方向の案内なし）
    const dist = cumDist(track).pop();
    route = { coords: track, steps: [{ idx: 0, kind: 'start', text: '出発' }, { idx: track.length - 1, kind: 'arrive', dir: '', text: '目的地に到着' }], distance: dist, time: walkSec(dist) };
    toast('オフラインのため、前回の線をたどる案内です（曲がる方向の案内はありません）', 4000);
  }
  route.tag = '前回の道'; route.color = '#6a1b9a';
  setPoint('from', { name: l.fromName || '前回の出発地', ll: track[0] });
  setPoint('to', { name: l.toName || '前回の到着地', ll: track[track.length - 1] });
  closeLog(); state.routes = [route]; state.sel = 0; startNav(route);
};
$('#recBtn').onclick = () => {
  if (state.rec) { if (confirm('記録を終了して保存しますか？')) finishRec(); return; }
  startRec({ fromName: null }); toast('歩いた道の記録を開始しました');
};
$('#recStop').onclick = () => finishRec();
[['setHeight', 'height'], ['setWeight', 'weight']].forEach(([id, k]) => { const el = $('#' + id); el.value = settings[k]; el.onchange = () => { settings[k] = el.value; saveSettings(); }; });
