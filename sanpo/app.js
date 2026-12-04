'use strict';
/* 散歩マップ — 経路: Valhalla(FOSSGIS) / 予備: OSRM、地名検索: Nominatim + 国土地理院 */
const VALHALLA = 'https://valhalla1.openstreetmap.de';
const OSRM = 'https://routing.openstreetmap.de/routed-foot';
const COLORS = ['#2f7d5b', '#1e88e5', '#f57c00', '#8e24aa', '#c2185b', '#00897b'];
const TILE_SAVED = 'sanpo-tiles-saved';

const APP_VERSION = '12/04-11';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- 設定 ---------- */
const settings = Object.assign({ bigmap: '1', speed: '4.2', span: '10', rate: '1', periodic: '5', reroute: '1', lead: '20', early: '0', layer: 0 },
  JSON.parse(localStorage.getItem('sanpo.settings') || '{}'));
const saveSettings = () => localStorage.setItem('sanpo.settings', JSON.stringify(settings));

/* ---------- 状態 ---------- */
const state = { from: null, to: null, routes: [], sel: 0, pick: null, me: null, nav: null, drawn: null };

/* ---------- 地図 ---------- */
const view = JSON.parse(localStorage.getItem('sanpo.view') || 'null');
const map = L.map('map', { zoomControl: false, attributionControl: true }).setView(view ? view.c : [35.6812, 139.7671], view ? view.z : 15);
const gsiAttr = '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">地理院タイル</a> | 経路 © <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>';
const HAS_GL = (() => { try { const c = document.createElement('canvas'); return !!(window.maplibregl && (c.getContext('webgl2') || c.getContext('webgl'))); } catch { return false; } })();
const OFM_ATTR = '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>';
const LAYERS = [
  { name: '見やすい地図', vector: true, style: 'https://tiles.openfreemap.org/styles/liberty', ja: true, attr: OFM_ATTR },
  { name: '見やすい地図（シンプル）', vector: true, style: 'https://tiles.openfreemap.org/styles/positron', ja: true, attr: OFM_ATTR },
  { name: '地理院 標準', url: 'https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png', native: 18, attr: gsiAttr },
  { name: '地理院 淡色', url: 'https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', native: 18, attr: gsiAttr },
  { name: 'OpenStreetMap', url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', native: 19, attr: '© <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors' },
];
let tileLayer;
// ベクトル地図の地名を日本語表記に統一（英語併記をやめて読みやすく）
function jaLabels(gl) {
  for (const ly of gl.getStyle().layers || []) {
    if (ly.type !== 'symbol') continue;
    const tf = gl.getLayoutProperty(ly.id, 'text-field');
    if (tf && JSON.stringify(tf).includes('name')) gl.setLayoutProperty(ly.id, 'text-field', ['coalesce', ['get', 'name:ja'], ['get', 'name']]);
  }
}
function setLayer(i) {
  settings.layer = ((i % LAYERS.length) + LAYERS.length) % LAYERS.length;
  if (LAYERS[settings.layer].vector && !HAS_GL) settings.layer = LAYERS.findIndex(l => !l.vector);
  saveSettings();
  if (tileLayer) map.removeLayer(tileLayer);
  const l = LAYERS[settings.layer];
  if (l.vector) {
    tileLayer = L.maplibreGL({ style: l.style, attribution: l.attr, localIdeographFontFamily: '"Hiragino Sans","Hiragino Kaku Gothic ProN","Noto Sans JP","Yu Gothic",sans-serif' }).addTo(map);
    const gl = tileLayer.getMaplibreMap();
    if (l.ja) gl.on('style.load', () => { try { jaLabels(gl); } catch (e) { console.warn('jaLabels', e); } });
    gl.on('error', e => console.warn('maplibre', e && e.error));
    return;
  }
  const big = settings.bigmap !== '0';
  tileLayer = L.tileLayer(l.url, big
    ? { maxZoom: 19, minZoom: 6, tileSize: 512, zoomOffset: -1, maxNativeZoom: l.native + 1, crossOrigin: true, attribution: l.attr, className: 'tiles-big' }
    : { maxZoom: 19, maxNativeZoom: l.native, crossOrigin: true, attribution: l.attr }).addTo(map);
}
setLayer(settings.layer);
map.on('moveend', () => localStorage.setItem('sanpo.view', JSON.stringify({ c: [map.getCenter().lat, map.getCenter().lng], z: map.getZoom() })));

const pinIcon = color => L.divIcon({ className: '', html: `<div class="pin" style="background:${color}"></div>`, iconSize: [22, 22], iconAnchor: [11, 26] });
const markers = { from: null, to: null };
let meMarker = null, accCircle = null;
const routeLayer = L.layerGroup().addTo(map);

/* ---------- 共通UI ---------- */
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
function busy(on, text = '検索中…') { $('#busy').hidden = !on; $('#busyText').textContent = text; }
const fmtDist = m => m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 1) + 'km' : Math.round(m / 10) * 10 + 'm';
const fmtMin = s => { const m = Math.max(1, Math.round(s / 60)); return m >= 60 ? `${Math.floor(m / 60)}時間${m % 60}分` : `${m}分`; };
const walkSec = m => m / (+settings.speed / 3.6);
const clock = sec => { const d = new Date(Date.now() + sec * 1000); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
const voiceDist = m => m >= 1000 ? `${(m / 1000).toFixed(1).replace('.0', '')}キロ` : `${m < 100 ? Math.max(10, Math.round(m / 10) * 10) : Math.round(m / 50) * 50}メートル`;

/* ---------- 幾何 ---------- */
function hav(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b[0] - a[0]) * r, dLng = (b[1] - a[1]) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
function cumDist(coords) { const c = [0]; for (let i = 1; i < coords.length; i++) c.push(c[i - 1] + hav(coords[i - 1], coords[i])); return c; }
// 点pから線分ABへの最短距離と比率t
function segProj(p, a, b) {
  const k = Math.cos(p[0] * Math.PI / 180) * 111320, ky = 110540;
  const ax = (a[1] - p[1]) * k, ay = (a[0] - p[0]) * ky, bx = (b[1] - p[1]) * k, by = (b[0] - p[0]) * ky;
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
  let t = L2 ? -(ax * dx + ay * dy) / L2 : 0; t = Math.max(0, Math.min(1, t));
  const x = ax + t * dx, y = ay + t * dy;
  return { d: Math.hypot(x, y), t };
}
function bearing(a, b) {
  const r = Math.PI / 180, y = Math.sin((b[1] - a[1]) * r) * Math.cos(b[0] * r);
  const x = Math.cos(a[0] * r) * Math.sin(b[0] * r) - Math.sin(a[0] * r) * Math.cos(b[0] * r) * Math.cos((b[1] - a[1]) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}
const compass = deg => ['北', '北東', '東', '南東', '南', '南西', '西', '北西'][Math.round(deg / 45) % 8];
function decodePolyline(str, precision = 6) {
  let i = 0, lat = 0, lng = 0; const out = [], f = 10 ** precision;
  while (i < str.length) {
    for (const k of [0, 1]) {
      let b, shift = 0, res = 0;
      do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const v = (res & 1) ? ~(res >> 1) : (res >> 1);
      if (k === 0) lat += v; else lng += v;
    }
    out.push([lat / f, lng / f]);
  }
  return out;
}
function encodePolyline(coords, precision = 6) {
  const f = 10 ** precision; let out = '', pa = 0, pb = 0;
  const enc = v => { v = v < 0 ? ~(v << 1) : (v << 1); let s = ''; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
  for (const [la, ln] of coords) { const a = Math.round(la * f), b = Math.round(ln * f); out += enc(a - pa) + enc(b - pb); pa = a; pb = b; }
  return out;
}
function resample(coords, step) {
  const out = [coords[0]]; let acc = 0;
  for (let i = 1; i < coords.length; i++) { acc += hav(coords[i - 1], coords[i]); if (acc >= step) { out.push(coords[i]); acc = 0; } }
  if (out[out.length - 1] !== coords[coords.length - 1]) out.push(coords[coords.length - 1]);
  return out;
}
function distToLine(p, coords) { let m = Infinity; for (let i = 1; i < coords.length; i++) m = Math.min(m, segProj(p, coords[i - 1], coords[i]).d); return m; }
function overlap(a, b) { const s = resample(a, 40); return s.filter(p => distToLine(p, b) < 25).length / s.length; }

/* ---------- 位置情報 ---------- */
let geoWatch = null;
function startGeo() {
  if (geoWatch !== null || !navigator.geolocation) return;
  geoWatch = navigator.geolocation.watchPosition(onPos, err => {
    if (err.code === 1) toast('位置情報の利用が許可されていません');
  }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
}
function onPos(p) {
  const ll = [p.coords.latitude, p.coords.longitude];
  const first = !state.me;
  state.me = { ll, acc: p.coords.accuracy, t: Date.now() };
  if (!meMarker) {
    meMarker = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), zIndexOffset: 1000, interactive: false }).addTo(map);
    accCircle = L.circle(ll, { radius: p.coords.accuracy, weight: 0, fillColor: '#1e88e5', fillOpacity: .12, interactive: false }).addTo(map);
  } else { meMarker.setLatLng(ll); accCircle.setLatLng(ll).setRadius(p.coords.accuracy); }
  if (first && !view && !state.routes.length) map.setView(ll, 16);
  if (state.rec) recPoint(ll, p.coords.accuracy);
  if (state.nav) navUpdate(ll, p.coords.accuracy);
  if (locateWaiters.length) { locateWaiters.splice(0).forEach(f => f(state.me)); }
}
const locateWaiters = [];
function getMe(timeout = 12000) {
  startGeo();
  if (state.me && Date.now() - state.me.t < 30000) return Promise.resolve(state.me);
  return new Promise((res, rej) => { locateWaiters.push(res); setTimeout(() => rej(new Error('現在地を取得できませんでした')), timeout); });
}
startGeo();

/* ---------- 地点の設定 ---------- */
function setPoint(which, pt) {
  state[which] = pt;
  $('#' + which).value = pt ? pt.name : '';
  if (markers[which]) { map.removeLayer(markers[which]); markers[which] = null; }
  if (pt && !pt.current) markers[which] = L.marker(pt.ll, { icon: pinIcon(which === 'from' ? '#1e88e5' : '#e53935'), zIndexOffset: 500 }).addTo(map);
}
$$('[data-cur]').forEach(b => b.onclick = () => setPoint(b.dataset.cur, { name: '現在地', current: true, ll: state.me?.ll }));
$$('[data-pick]').forEach(b => b.onclick = () => {
  state.pick = b.dataset.pick; toast((state.pick === 'from' ? '出発地' : '目的地') + 'を地図でタップしてください', 4000);
});
map.on('click', e => {
  if (!state.pick) return;
  const w = state.pick; state.pick = null;
  setPoint(w, { name: `地図で指定 (${e.latlng.lat.toFixed(4)}, ${e.latlng.lng.toFixed(4)})`, ll: [e.latlng.lat, e.latlng.lng] });
  if (state.from && state.to) search();
});
map.on('contextmenu', e => {
  if (state.nav) return;
  const ll = [e.latlng.lat, e.latlng.lng];
  const div = document.createElement('div'); div.style.cssText = 'display:flex;gap:6px';
  div.style.cssText = 'display:flex;flex-direction:column;gap:6px';
  let info = '';
  if (state.me) { const d = hav(state.me.ll, ll); info = `<div style="font-size:13px">現在地から直線 <b>${fmtDist(d)}</b><br>歩いて約${fmtMin(walkSec(d * 1.25))}（目安）</div>`; }
  div.innerHTML = info + '<div style="display:flex;gap:6px"><button data-w="from">ここから</button><button data-w="to">ここまで</button></div>';
  const pop = L.popup().setLatLng(e.latlng).setContent(div).openOn(map);
  div.querySelectorAll('button').forEach(b => b.onclick = () => {
    map.closePopup(pop);
    setPoint(b.dataset.w, { name: `地図で指定 (${ll[0].toFixed(4)}, ${ll[1].toFixed(4)})`, ll });
    if (b.dataset.w === 'from' && !state.to) $('#to').focus();
    if (state.from && state.to) search();
  });
});
['from', 'to'].forEach(id => $('#' + id).addEventListener('input', () => { state[id] = null; }));
$('#from').addEventListener('keydown', e => { if (e.key === 'Enter') { if (/から|→/.test($('#from').value) || $('#to').value) search(); else $('#to').focus(); } });
$('#to').addEventListener('keydown', e => { if (e.key === 'Enter') { $('#to').blur(); search(); } });
$('#swap').onclick = () => {
  const f = state.from, t = state.to, fv = $('#from').value, tv = $('#to').value;
  setPoint('from', t); setPoint('to', f);
  if (!t) $('#from').value = tv; if (!f) $('#to').value = fv;
};

/* 「AからBまで」を分解 */
function splitFromTo(text) {
  const m = text.replace(/\s+/g, ' ').trim().match(/^(.+?)\s*(?:から|→|->|～|〜)\s*(.+?)\s*(?:まで(?:の(?:道|ルート|経路))?(?:を.*)?|へ(?:.*)?)?$/);
  return m ? [m[1], m[2]] : null;
}
const isHere = s => /^(現在地|現在位置|ここ|いまここ|今ここ|今いる場所|いま)$/.test(s.trim());

/* ---------- 地名検索 ---------- */
async function fetchJSON(url, opt, ms = 15000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { ...opt, signal: ctl.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
  finally { clearTimeout(t); }
}
async function geocode(q) {
  q = q.trim();
  if (isHere(q)) { const me = await getMe(); return { name: '現在地', current: true, ll: me.ll }; }
  const m = q.match(/^(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (m) return { name: q, ll: [+m[1], +m[2]] };
  if (!navigator.onLine) throw new Error('オフラインのため地名検索ができません。地図で指定するか保存ルートを使ってください');
  const bias = state.me?.ll || [map.getCenter().lat, map.getCenter().lng];
  const vb = [bias[1] - .25, bias[0] + .2, bias[1] + .25, bias[0] - .2].join(',');
  const cands = [];
  const [nom, gsi] = await Promise.allSettled([
    fetchJSON(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=ja&countrycodes=jp&viewbox=${vb}&q=${encodeURIComponent(q)}`),
    fetchJSON(`https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent(q)}`),
  ]);
  if (nom.status === 'fulfilled') for (const r of nom.value) {
    const parts = r.display_name.split(',').map(s => s.trim());
    cands.push({ name: r.name || parts[0], sub: parts.slice(1, 4).reverse().join(' '), ll: [+r.lat, +r.lon] });
  }
  if (gsi.status === 'fulfilled') for (const r of gsi.value.slice(0, 6)) {
    const [lon, lat] = r.geometry.coordinates; cands.push({ name: r.properties.title, sub: '住所・地名（国土地理院）', ll: [lat, lon] });
  }
  if (!cands.length) throw new Error(`「${q}」が見つかりませんでした`);
  // 重複除去・近い順
  const uniq = [];
  for (const c of cands) { c.d = hav(bias, c.ll); if (!uniq.some(u => hav(u.ll, c.ll) < 60)) uniq.push(c); }
  uniq.sort((a, b) => a.d - b.d);
  const near = uniq.filter(c => c.d < 30000);
  const list = (near.length ? near : uniq).slice(0, 8);
  if (list.length === 1 || (list[0].name === q && (list.length < 2 || list[1].name !== q))) return list[0];
  return choose(q, list);
}
function choose(q, list) {
  return new Promise((res, rej) => {
    const dlg = $('#chooser'); $('#chooserTitle').textContent = `「${q}」の候補`;
    const box = $('#chooserList'); box.innerHTML = '';
    list.forEach(c => {
      const b = document.createElement('button'); b.className = 'cand';
      b.innerHTML = `${esc(c.name)}<small>${esc(c.sub || '')}　${fmtDist(c.d)}</small>`;
      b.onclick = () => { dlg.close(); res(c); }; box.appendChild(b);
    });
    $('#chooserClose').onclick = () => { dlg.close(); rej(new Error('キャンセルしました')); };
    dlg.showModal();
  });
}

/* ---------- 経路検索 ---------- */
let lastCall = 0;
async function valhalla(endpoint, body) {
  const wait = lastCall + 400 - Date.now(); if (wait > 0) await sleep(wait); lastCall = Date.now();
  return fetchJSON(`${VALHALLA}/${endpoint}`, { method: 'POST', body: JSON.stringify(body) }, 20000);
}
const baseOpts = () => ({ walking_speed: +settings.speed });
const VARIANTS = [
  { key: 'std', opts: {}, alternates: 2 },
  { key: 'easy', opts: { walkway_factor: .5, sidewalk_factor: .6, use_living_streets: .9, step_penalty: 90, use_hills: 0, use_lit: .6, alley_factor: 1.5 } },
  { key: 'main', opts: { walkway_factor: 2.5, sidewalk_factor: 1, use_living_streets: 0, alley_factor: 5, driveway_factor: 10, service_penalty: 60, use_tracks: 0, use_lit: 1 } },
  { key: 'flat', opts: { use_hills: 0, step_penalty: 150 } },
];
const dirOpts = { units: 'kilometers', language: 'ja-JP' };

const TURN = { 2: '右', 3: '左', 9: 'やや右', 10: '右', 11: '大きく右', 12: 'Uターン', 13: 'Uターン', 14: '大きく左', 15: '左', 16: 'やや左', 18: '右', 19: '左', 20: '右', 21: '左', 23: '右寄り', 24: '左寄り', 37: '右', 38: '左' };
function makeStep(m, idx) {
  const name = (m.street_names || [])[0] || '';
  const t = m.type; let kind = 'straight', dir = '', text;
  if (t === 1 || t === 2 || t === 3) { kind = 'start'; text = `出発。${name ? name + 'を' : ''}進みます`; }
  else if (t >= 4 && t <= 6) { kind = 'arrive'; text = '目的地に到着'; dir = t === 5 ? '右' : t === 6 ? '左' : ''; }
  else if (t === 26) { kind = 'turn'; dir = 'ロータリー'; text = 'ロータリーに入ります'; }
  else if (t === 27) { kind = 'turn'; dir = 'ロータリー出口'; text = 'ロータリーを出ます'; }
  else if (t === 39 || t === 40 || t === 41) { kind = 'special'; text = { 39: 'エレベーターを使います', 40: '階段があります', 41: 'エスカレーターを使います' }[t]; }
  else if (t === 42 || t === 43) { kind = 'special'; text = t === 42 ? '建物に入ります' : '建物を出ます'; }
  else if (t === 28) { kind = 'special'; text = 'フェリーに乗ります'; }
  else if (TURN[t]) { kind = 'turn'; dir = TURN[t]; text = dir === 'Uターン' ? 'Uターンします' : /寄り/.test(dir) ? `${dir}に進みます` : `${dir}${/やや|大きく/.test(dir) ? '方向へ' : 'に曲がります'}`; }
  else text = name ? `${name}を直進` : '直進';
  if (kind === 'turn' && name && !/ロータリー|Uターン/.test(dir)) text += `（${name}）`;
  return { idx, kind, dir, name, text, len: (m.length || 0) * 1000, raw: m.instruction || '' };
}
function tripToRoute(trip, variant) {
  const coords = [], steps = [];
  trip.legs.forEach((leg, li) => {
    const shape = decodePolyline(leg.shape);
    const off = coords.length ? coords.length - 1 : 0;
    coords.push(...(coords.length ? shape.slice(1) : shape));
    leg.maneuvers.forEach(m => {
      if (li > 0 && m.type >= 1 && m.type <= 3) return;
      if (li < trip.legs.length - 1 && m.type >= 4 && m.type <= 6) return;
      steps.push(makeStep(m, m.begin_shape_index + off));
    });
  });
  return { coords, steps, distance: trip.summary.length * 1000, time: trip.summary.time, variant, attrs: null, climb: null };
}
async function routeValhalla(from, to) {
  const out = [];
  for (const v of VARIANTS) {
    try {
      const body = {
        locations: [{ lat: from[0], lon: from[1] }, { lat: to[0], lon: to[1] }], costing: 'pedestrian',
        costing_options: { pedestrian: { ...baseOpts(), ...v.opts } }, directions_options: dirOpts,
      };
      if (v.alternates) body.alternates = v.alternates;
      const r = await valhalla('route', body);
      out.push(tripToRoute(r.trip, v.key));
      (r.alternates || []).forEach(a => out.push(tripToRoute(a.trip, v.key)));
    } catch (e) { console.warn('valhalla', v.key, e); if (!out.length && v.key === 'std') throw e; }
  }
  return out;
}
/* 予備: OSRM */
const OSRM_MOD = { left: '左', right: '右', 'slight left': 'やや左', 'slight right': 'やや右', 'sharp left': '大きく左', 'sharp right': '大きく右', uturn: 'Uターン' };
async function routeOSRM(from, to) {
  const r = await fetchJSON(`${OSRM}/route/v1/foot/${from[1]},${from[0]};${to[1]},${to[0]}?alternatives=3&steps=true&geometries=polyline6&overview=full`);
  const speed = +settings.speed / 3.6;
  return r.routes.map(rt => {
    const coords = decodePolyline(rt.geometry); const steps = [];
    let ci = 0;
    rt.legs[0].steps.forEach(s => {
      const loc = [s.maneuver.location[1], s.maneuver.location[0]];
      let best = ci, bd = Infinity; for (let i = ci; i < coords.length; i++) { const d = hav(loc, coords[i]); if (d < bd) { bd = d; best = i; } if (d > bd + 300) break; }
      ci = best;
      const t = s.maneuver.type, mod = s.maneuver.modifier, name = s.name || '';
      let kind = 'straight', dir = '', text;
      if (t === 'depart') { kind = 'start'; text = '出発します'; }
      else if (t === 'arrive') { kind = 'arrive'; text = '目的地に到着'; }
      else if (OSRM_MOD[mod] && t !== 'continue' || (t === 'continue' && OSRM_MOD[mod] && !/slight/.test(mod))) { kind = 'turn'; dir = OSRM_MOD[mod]; text = dir === 'Uターン' ? 'Uターンします' : `${dir}${/やや|大きく/.test(dir) ? '方向へ' : 'に曲がります'}` + (name ? `（${name}）` : ''); }
      else text = name ? `${name}を直進` : '直進';
      steps.push({ idx: best, kind, dir, name, text, len: s.distance });
    });
    return { coords, steps, distance: rt.distance, time: rt.distance / speed, variant: 'osrm', attrs: null, climb: null };
  });
}

/* 道の種類・坂の分析 */
const PED_USE = ['footway', 'path', 'pedestrian', 'steps', 'pedestrian_crossing', 'elevator', 'escalator', 'bridleway', 'mountain_bike', 'cycleway', 'track'];
const MAIN_RC = ['motorway', 'trunk', 'primary', 'secondary'];
function analyzeEdges(edges) {
  const a = { tot: 0, main: 0, ped: 0, res: 0, mid: 0, lit: 0, steps: 0, cross: 0, unpaved: 0 };
  for (const e of edges) {
    const L = (e.length || 0) * 1000; a.tot += L;
    const use = e.use || '', rc = e.road_class || '';
    if (use === 'sidewalk' || MAIN_RC.includes(rc) && !PED_USE.includes(use)) a.main += L;
    else if (PED_USE.includes(use)) a.ped += L;
    else if (['residential', 'service_other', 'unclassified', 'service'].includes(rc) || ['living_street', 'alley', 'driveway', 'service_road', 'parking_aisle'].includes(use)) a.res += L;
    else a.mid += L;
    if (use === 'steps') a.steps++;
    if (use === 'pedestrian_crossing' || use === 'crossing') a.cross++;
    if (e.lit) a.lit += L;
    if (/gravel|dirt|compacted|path|impassable/.test(e.surface || '')) a.unpaved += L;
  }
  if (a.tot) for (const k of ['main', 'ped', 'res', 'mid', 'lit', 'unpaved']) a[k] /= a.tot;
  return a;
}
/* 歩行者向けの注意点（階段・横断歩道・大通りに出る など） */
const CAUTION = { steps: '階段があります。足元に注意してください', pedestrian_crossing: '横断歩道を渡ります。車に注意してください', crossing: '横断歩道を渡ります。車に注意してください', elevator: 'エレベーターがあります', escalator: 'エスカレーターがあります' };
function findCautions(edges, n) {
  const out = []; let prev = null;
  edges.forEach(e => {
    const idx = e.begin_shape_index; if (idx == null || idx >= n) { prev = e; return; }
    let text = CAUTION[e.use];
    const isMain = MAIN_RC.includes(e.road_class) && !PED_USE.includes(e.use);
    const wasMain = prev && MAIN_RC.includes(prev.road_class) && !PED_USE.includes(prev.use);
    if (!text && isMain && prev && !wasMain) text = '交通量の多い大通りに出ます。車に注意してください';
    if (text && !(prev && prev.use === e.use && CAUTION[e.use])) out.push({ idx, text });
    prev = e;
  });
  return out;
}
async function enrich(route) {
  const enc = encodePolyline(route.coords);
  try {
    const r = await valhalla('trace_attributes', {
      encoded_polyline: enc, shape_format: 'polyline6', costing: 'pedestrian', shape_match: 'map_snap',
      filters: { attributes: ['edge.road_class', 'edge.use', 'edge.length', 'edge.lit', 'edge.surface', 'edge.begin_shape_index'], action: 'include' },
    });
    if (r.edges?.length) { route.attrs = analyzeEdges(r.edges); route.cautions = findCautions(r.edges, route.coords.length); }
  } catch (e) { console.warn('attrs', e); }
  try {
    const h = await valhalla('height', { encoded_polyline: enc, shape_format: 'polyline6', range: true, resample_distance: 30 });
    const hs = (h.range_height || []).map(x => x[1]).filter(v => v != null && v > -500);
    if (hs.length > 1) {
      let up = 0, down = 0, pivot = hs[0];
      for (const v of hs) { if (v - pivot > 2) { up += v - pivot; pivot = v; } else if (pivot - v > 2) { down += pivot - v; pivot = v; } }
      route.climb = Math.round(up); route.descent = Math.round(down);
    }
  } catch (e) { console.warn('height', e); }
}

/* ラベルと説明 */
function label(routes) {
  const fastest = Math.min(...routes.map(r => r.time));
  const used = new Set();
  const pick = (tag, fn, cond) => {
    const c = routes.filter(r => !r.tag && cond(r)); if (!c.length) return;
    c.sort(fn); c[0].tag = tag; used.add(tag);
  };
  routes.forEach(r => { if (r.drawn) r.tag = '手書きルート'; });
  pick('最短', (a, b) => a.time - b.time, () => true);
  const hasA = routes.some(r => r.attrs);
  if (hasA) {
    pick('歩きやすい', (a, b) => b.attrs.ped + b.attrs.res * .4 - a.attrs.ped - a.attrs.res * .4, r => r.attrs && (r.attrs.ped > .12 || r.attrs.main < .2));
    pick('大通り沿い', (a, b) => b.attrs.main - a.attrs.main, r => r.attrs && r.attrs.main > .25);
    pick('静かな住宅街', (a, b) => b.attrs.res - a.attrs.res, r => r.attrs && r.attrs.res > .4);
  }
  if (routes.some(r => r.climb != null)) pick('坂が少ない', (a, b) => a.climb - b.climb, r => r.climb != null && routes.every(o => o === r || o.climb == null || r.climb <= o.climb));
  let n = 1; routes.forEach(r => { if (!r.tag) r.tag = `別ルート${n++}`; });
  // おすすめ：散歩向きスコア
  let best = null, bs = -Infinity;
  routes.forEach(r => {
    const a = r.attrs || { ped: 0, res: 0, main: .3 };
    const s = a.ped * 1.2 + a.res * .5 - a.main * .6 - (r.climb || 0) / 80 - (r.time - fastest) / 900 - (a.steps || 0) * .03;
    if (s > bs) { bs = s; best = r; }
  });
  if (best && routes.length > 1) best.recommend = true;
  routes.forEach(r => r.desc = describe(r, fastest));
}
function describe(r, fastest) {
  const p = [], a = r.attrs, pc = v => Math.round(v * 100) + '%';
  const diff = Math.round((r.time - fastest) / 60);
  if (r.drawn) p.push('指でなぞった道に沿ったルートです。');
  if (a) {
    if (a.ped >= .3) p.push(`遊歩道・歩行者専用道が${pc(a.ped)}で、車を気にせず歩けます。`);
    else if (a.ped >= .12) p.push(`遊歩道・歩行者道を${pc(a.ped)}通ります。`);
    if (a.main >= .45) p.push(`幹線道路沿いが${pc(a.main)}。車通りは多めですが、道が広く明るくて迷いにくいです。`);
    else if (a.main >= .2) p.push(`幹線道路沿いを一部（${pc(a.main)}）歩きます。`);
    else if (a.main < .08) p.push('大通りはほとんど通りません。');
    if (a.res >= .5) p.push(`住宅街の生活道路が中心（${pc(a.res)}）で静かです。`);
    if (a.steps) p.push(`階段が${a.steps}か所あります。`);
    if (a.unpaved >= .1) p.push('未舗装の区間があります。');
    if (a.lit >= .6) p.push('街灯のある道が多めです。');
  } else if (r.variant === 'osrm') p.push('予備サーバーの結果のため道の種類の情報はありません。');
  if (r.climb != null) p.push(r.climb < 6 ? 'ほぼ平坦です。' : `上り合計 約${r.climb}m${r.climb >= 25 ? '（坂あり）' : ''}。`);
  const turns = r.steps.filter(s => s.kind === 'turn').length;
  p.push(`曲がる回数 ${turns}回${turns <= 3 ? '（シンプル）' : ''}。`);
  if (diff > 0 && !r.drawn) p.push(`最短より${diff}分長い。`);
  return p.join('');
}

async function search() {
  if (state.nav) return;
  let fv = $('#from').value.trim(), tv = $('#to').value.trim();
  const sp = splitFromTo(fv) || (!fv ? splitFromTo(tv) : null);
  if (sp) { fv = sp[0]; tv = sp[1]; state.from = state.to = null; $('#from').value = fv; $('#to').value = tv; }
  if (!fv && !state.from) { fv = '現在地'; $('#from').value = fv; }
  if (!tv && !state.to) { toast('目的地を入力してください'); $('#to').focus(); return; }
  document.activeElement?.blur();
  try {
    busy(true, '場所を調べています…');
    if (!state.from || state.from.current) setPoint('from', await geocode(fv || '現在地'));
    if (!state.to || state.to.current) setPoint('to', await geocode(tv));
    await findRoutes();
  } catch (e) { busy(false); toast(e.message || String(e), 4000); }
}

async function findRoutes(drawnRoute) {
  const from = state.from.ll, to = state.to.ll;
  if (!navigator.onLine) { busy(false); toast('オフラインのため新しいルートを検索できません。保存ルートをお使いください', 4000); return; }
  busy(true, 'ルートを検索中…');
  let routes = [];
  try { routes = await routeValhalla(from, to); }
  catch (e) {
    console.warn(e);
    try { busy(true, '予備サーバーで検索中…'); routes = await routeOSRM(from, to); }
    catch (e2) { busy(false); toast('ルートを取得できませんでした。通信状況を確認してください', 4000); return; }
  }
  // 重複除去
  const uniq = [];
  routes.sort((a, b) => a.time - b.time);
  for (const r of routes) if (!uniq.some(u => Math.abs(u.distance - r.distance) < 80 && overlap(r.coords, u.coords) > .85 && overlap(u.coords, r.coords) > .85)) uniq.push(r);
  const fastest = uniq.length ? uniq[0].time : 0;
  let list = uniq.filter(r => r.time <= fastest + settings.span * 60).slice(0, 5);
  if (drawnRoute) list = [drawnRoute, ...list.filter(r => overlap(r.coords, drawnRoute.coords) < .9)].slice(0, 6);
  if (!list.length) { busy(false); toast('ルートが見つかりませんでした'); return; }
  busy(true, '道の種類と坂を調べています…');
  for (const r of list) if (r.variant !== 'osrm') await enrich(r);
  busy(false);
  label(list);
  list.sort((a, b) => (b.drawn - a.drawn) || a.time - b.time);
  state.routes = list;
  state.sel = Math.max(0, list.findIndex(r => r.drawn || r.recommend));
  showRoutes();
}

/* ---------- 表示 ---------- */
function drawRoutes() {
  routeLayer.clearLayers();
  state.routes.forEach((r, i) => {
    if (i === state.sel) return;
    L.polyline(r.coords, { color: '#fff', weight: 8, opacity: .8 }).addTo(routeLayer);
    L.polyline(r.coords, { color: r.color, weight: 5, opacity: .55 }).addTo(routeLayer).on('click', () => selectRoute(i));
  });
  const r = state.routes[state.sel]; if (!r) return;
  L.polyline(r.coords, { color: '#fff', weight: 10, opacity: .95 }).addTo(routeLayer);
  L.polyline(r.coords, { color: r.color, weight: 7 }).addTo(routeLayer).on('click', e => pointInfo(r, [e.latlng.lat, e.latlng.lng], e.latlng));
}
/* ルート上をタップ → 出発からそこまで / そこから到着までの距離と時間 */
function pointInfo(r, ll, latlng) {
  const cum = cumDist(r.coords); let best = { d: Infinity };
  for (let i = 1; i < r.coords.length; i++) { const p = segProj(ll, r.coords[i - 1], r.coords[i]); if (p.d < best.d) best = { d: p.d, along: cum[i - 1] + p.t * (cum[i] - cum[i - 1]) }; }
  const k = r.time / (cum[cum.length - 1] || 1), a = best.along, rest = cum[cum.length - 1] - a;
  L.popup().setLatLng(latlng).setContent(`<div style="font-size:14px;line-height:1.6">出発から <b>${fmtDist(a)}</b>・約${fmtMin(a * k)}<br>ここから到着まで <b>${fmtDist(rest)}</b>・約${fmtMin(rest * k)}</div>`).openOn(map);
}
/* 道順（区間ごとの距離・時間） */
function showSteps(r) {
  const cum = cumDist(r.coords), total = cum[cum.length - 1] || 1, k = r.time / total;
  const pts = buildNavSteps(r, cum).filter(x => x.kind !== 'straight' || x.kind === 'start').map(x => ({ ...x, text: x.kind === 'caution' ? '⚠️ ' + x.text : x.text + (x.notes?.length ? '（⚠️ ' + x.notes.join('・') + '）' : '') }));
  if (pts[pts.length - 1]?.kind !== 'arrive') pts.push({ kind: 'arrive', text: '目的地に到着', along: total });
  let html = `<p style="margin:0 0 8px"><b>${fmtDist(r.distance)}・徒歩${fmtMin(r.time)}</b>（今出ると${clock(r.time)}着）</p><table style="width:100%;border-collapse:collapse;font-size:14px">`;
  pts.forEach((x, i) => {
    const seg = i < pts.length - 1 ? pts[i + 1].along - x.along : 0;
    html += `<tr style="border-top:1px solid #dfe5e2"><td style="padding:6px 4px;color:#5c6b64;white-space:nowrap;vertical-align:top">${fmtDist(x.along)}<br><small>${x.along ? fmtMin(x.along * k) : '0分'}</small></td>
      <td style="padding:6px 4px">${esc(x.text)}${seg > 0 ? `<br><small style="color:#5c6b64">↓ ${fmtDist(seg)}・約${fmtMin(seg * k)}</small>` : ''}</td></tr>`;
  });
  $('#chooserTitle').textContent = `道順（${r.tag || 'ルート'}）`;
  $('#chooserList').innerHTML = html + '</table><p class="muted">左の数字は出発からの距離と時間です。ルートの線をタップすると、その地点までの距離・時間も見られます。</p>';
  $('#chooserClose').onclick = () => $('#chooser').close();
  $('#chooser').showModal();
}
function barHTML(a) {
  if (!a) return '';
  const seg = [['#43a047', a.ped], ['#90a4ae', a.res], ['#ffb300', a.mid], ['#e53935', a.main]];
  return `<div class="bars">${seg.map(([c, v]) => `<i style="background:${c};width:${v * 100}%"></i>`).join('')}</div>`;
}
function showRoutes(fit = true) {
  state.routes.forEach((r, i) => r.color = r.color || COLORS[i % COLORS.length]);
  const box = $('#routeList'); box.innerHTML = '';
  const fastest = Math.min(...state.routes.map(r => r.time));
  state.routes.forEach((r, i) => {
    const d = document.createElement('div'); d.className = 'card' + (i === state.sel ? ' sel' : ''); d.style.setProperty('--c', r.color);
    const diff = Math.round((r.time - fastest) / 60);
    d.innerHTML = `<div class="top"><span class="sw"></span><span class="tag">${esc(r.tag)}</span>${r.recommend ? '<span class="badge">散歩におすすめ</span>' : ''}<span class="time">${fmtMin(r.time)}</span></div>
      <div class="meta"><b class="km">${fmtDist(r.distance)}</b>　徒歩${fmtMin(r.time)}　今出ると${clock(r.time)}着${diff > 0 ? `　（最短＋${diff}分）` : ''}${r.climb != null ? `　上り${r.climb}m` : ''}</div>
      <div class="desc">${esc(r.desc || '')}</div>${barHTML(r.attrs)}`;
    d.onclick = () => selectRoute(i);
    box.appendChild(d);
  });
  if (state.routes.some(r => r.attrs)) box.insertAdjacentHTML('beforeend', '<div class="legend"><span><b style="background:#43a047"></b>遊歩道・歩行者道</span><span><b style="background:#90a4ae"></b>生活道路</span><span><b style="background:#ffb300"></b>やや広い道</span><span><b style="background:#e53935"></b>幹線道路</span></div>');
  $('#sheetTitle').textContent = `${state.from?.name || ''} → ${state.to?.name || ''}`;
  $('#sheet').hidden = false;
  compactSearch(true);
  drawRoutes();
  if (fit) {
    const b = L.latLngBounds(state.routes.flatMap(r => r.coords));
    map.fitBounds(b, { paddingTopLeft: [20, 90], paddingBottomRight: [60, Math.min(innerHeight * .5, 380)] });
  }
}
function selectRoute(i) {
  state.sel = i;
  $$('#routeList .card').forEach((c, j) => c.classList.toggle('sel', j === i));
  $$('#routeList .card')[i]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  drawRoutes();
}
function compactSearch(on) {
  $('#search').classList.toggle('compact', on);
  $('#expand').hidden = !on;
  $('#summary').textContent = on ? `${$('#from').value} → ${$('#to').value}` : '';
  $('#fab').style.top = on ? `calc(80px + var(--st))` : '';
}
$('#expand').onclick = () => compactSearch(false);
$('#summary').onclick = () => compactSearch(false);
$('#sheetClose').onclick = () => { drawRef.clearLayers(); $('#sheet').hidden = true; routeLayer.clearLayers(); state.routes = []; compactSearch(false); };
$('#go').onclick = search;
$('#locate').onclick = async () => { try { const me = await getMe(); map.setView(me.ll, Math.max(map.getZoom(), 16)); } catch (e) { toast(e.message); } };
$('#layerBtn').onclick = () => { setLayer(settings.layer + 1); toast('地図: ' + LAYERS[settings.layer].name); };
$('#zoomIn').onclick = () => map.zoomIn();
$('#zoomOut').onclick = () => map.zoomOut();
/* Googleマップで歩く：記録はこのアプリで続け、Googleマップから戻ったときに離れていた間の道を推定でつなぐ */
function openGoogleMaps({ route = null, to = null } = {}) {
  const p = ll => `${ll[0].toFixed(6)},${ll[1].toFixed(6)}`;
  let url;
  if (route) {
    // iPhoneのGoogleマップに渡せる経由地は3か所まで
    const mids = resample(route.coords, Math.max(100, route.distance / 4)).slice(1, -1).slice(0, 3).map(p).join('|');
    url = `https://www.google.com/maps/dir/?api=1&origin=${p(route.coords[0])}&destination=${p(route.coords[route.coords.length - 1])}&travelmode=walking${mids ? '&waypoints=' + encodeURIComponent(mids) : ''}&dir_action=navigate`;
  } else if (to) url = `https://www.google.com/maps/dir/?api=1&destination=${p(to)}&travelmode=walking&dir_action=navigate`;
  else url = 'https://www.google.com/maps/@?api=1&map_action=map';
  window.open(url, '_blank');
}
$('#gmaps').onclick = () => {
  const r = state.routes[state.sel]; if (!r) return;
  if (!state.rec && confirm('Googleマップで歩きます。\n歩いた記録もこのアプリで残しますか？\n（Googleマップを見ている間の道は、戻ってきた時に推定でつなぎます）')) {
    startRec({ byGoogle: true, fromName: state.from?.name, toName: state.to?.name, toLL: r.coords[r.coords.length - 1] });
    toast('記録を開始しました。着いたらこのアプリに戻って「記録を終了して保存」', 5000);
  }
  openGoogleMaps({ route: r });
};

/* ---------- 指で書く ----------
   指を置いた所がスタート。指を離しても検索せず、地図を動かして続きをなぞれる。
   「このルートで検索」を押したときに初めてルートを作る。 */
let strokes = [], drawLine = null, drawStart = null, drawing = false, drawMode = 'draw';
const drawFlat = () => strokes.flat();
function drawRefresh() {
  const pts = drawFlat();
  if (!drawLine) drawLine = L.polyline([], { color: '#6a1b9a', weight: 6, opacity: .85, dashArray: '8 8' }).addTo(map);
  drawLine.setLatLngs(pts);
  if (pts.length && !drawStart) drawStart = L.circleMarker(pts[0], { radius: 9, color: '#fff', weight: 3, fillColor: '#1e88e5', fillOpacity: 1 }).addTo(map).bindTooltip('スタート', { permanent: true, direction: 'top', offset: [0, -8] });
  if (!pts.length && drawStart) { map.removeLayer(drawStart); drawStart = null; }
  const len = pts.length > 1 ? cumDist(pts).pop() : 0;
  $('#drawInfo').textContent = pts.length ? `なぞった長さ ${fmtDist(len)}・歩いて約${fmtMin(walkSec(len))}` : '指を置いた所がスタートです。歩きたい道をなぞってください';
  $('#drawTip').textContent = pts.length ? '指を端に寄せると地図が動きます。2本指でも地図を動かせます' : '';
  $('#drawUndo').disabled = !strokes.length; $('#drawClear').disabled = !strokes.length; $('#drawGo').disabled = len < 60;
}
function setDrawMode(m) {
  drawMode = m;
  $('#drawOverlay').hidden = m !== 'draw';
  m === 'draw' ? map.dragging.disable() : map.dragging.enable();
  $('#drawModeDraw').classList.toggle('on', m === 'draw'); $('#drawModeMove').classList.toggle('on', m === 'move');
}
$('#drawBtn').onclick = () => {
  if (state.nav) return;
  closeLog && closeLog();
  $('#sheet').hidden = true; $('#drawHint').hidden = false; strokes = []; drawRef.clearLayers(); drawRefresh(); setDrawMode('draw');
};
function endDrawMode() {
  $('#drawOverlay').hidden = true; $('#drawHint').hidden = true; map.dragging.enable(); drawing = false;
  if (drawLine) { map.removeLayer(drawLine); drawLine = null; }
  if (drawStart) { map.removeLayer(drawStart); drawStart = null; }
  if (state.routes.length) $('#sheet').hidden = false;
}
$('#drawCancel').onclick = () => { strokes = []; endDrawMode(); };
$('#drawModeDraw').onclick = () => setDrawMode('draw');
$('#drawModeMove').onclick = () => setDrawMode('move');
$('#drawUndo').onclick = () => { strokes.pop(); drawRefresh(); };
$('#drawClear').onclick = () => { strokes = []; drawRefresh(); };
const drawRef = L.layerGroup().addTo(map);
$('#drawGo').onclick = async () => {
  const pts = resample(drawFlat(), 15);
  drawRef.clearLayers();
  L.polyline(pts, { color: '#6a1b9a', weight: 3, opacity: .7, dashArray: '4 8', interactive: false }).addTo(drawRef);
  if (pts.length < 2 || cumDist(pts).pop() < 60) { toast('もう少し長くなぞってください'); return; }
  strokes = []; endDrawMode();
  await routeFromDrawing(pts);
};
const ov = $('#drawOverlay');
const evLL = e => { const r = map.getContainer().getBoundingClientRect(); const ll = map.containerPointToLatLng([e.clientX - r.left, e.clientY - r.top]); return [ll.lat, ll.lng]; };
// なぞり開始・継続・終了（タッチとマウスで共通）
function strokeStart(xy) { drawing = true; lastXY = xy; strokes.push([evLL(xy)]); drawRefresh(); }
function strokeMove(xy) {
  if (!drawing) return; lastXY = xy;
  strokes[strokes.length - 1].push(evLL(xy)); drawRefresh();
  if (!panRAF) panRAF = requestAnimationFrame(edgePan);
}
function strokeEnd() {
  if (!drawing) return; drawing = false; lastXY = null;
  const last = strokes[strokes.length - 1];
  if (last && last.length < 2) strokes.pop(); // タップだけの点は捨てる
  drawRefresh();
}
let lastXY = null, panRAF = null;
/* iPhone対策：Pointer Events は指を止めると（長押し扱いで）キャンセルされ、その先がなぞれなくなるため、
   タッチは Touch Events で扱う。2本指は地図の移動。 */
let touchId = null, twoFinger = null;
const tXY = t => ({ clientX: t.clientX, clientY: t.clientY });
ov.addEventListener('touchstart', e => {
  e.preventDefault();
  if (e.touches.length >= 2) { // 2本指：なぞりを区切って地図を動かす
    strokeEnd(); touchId = null;
    const [p, q] = e.touches; twoFinger = { x: (p.clientX + q.clientX) / 2, y: (p.clientY + q.clientY) / 2 };
    return;
  }
  if (touchId === null && !twoFinger) { const t = e.changedTouches[0]; touchId = t.identifier; strokeStart(tXY(t)); }
}, { passive: false });
ov.addEventListener('touchmove', e => {
  e.preventDefault();
  if (twoFinger && e.touches.length >= 2) {
    const [p, q] = e.touches, x = (p.clientX + q.clientX) / 2, y = (p.clientY + q.clientY) / 2;
    map.panBy([twoFinger.x - x, twoFinger.y - y], { animate: false }); twoFinger = { x, y }; return;
  }
  for (const t of e.changedTouches) if (t.identifier === touchId) strokeMove(tXY(t));
}, { passive: false });
const touchEnd = e => {
  e.preventDefault();
  for (const t of e.changedTouches) if (t.identifier === touchId) { touchId = null; strokeEnd(); }
  if (e.touches.length === 0) twoFinger = null;
};
ov.addEventListener('touchend', touchEnd, { passive: false });
ov.addEventListener('touchcancel', touchEnd, { passive: false });
ov.addEventListener('contextmenu', e => e.preventDefault());
// マウス・ペン（パソコン等）
ov.addEventListener('pointerdown', e => {
  if (e.pointerType === 'touch' || !e.isPrimary) return;
  try { ov.setPointerCapture(e.pointerId); } catch { }
  strokeStart(e);
});
ov.addEventListener('pointermove', e => { if (e.pointerType !== 'touch' && e.isPrimary) strokeMove(e); });
ov.addEventListener('pointerup', e => { if (e.pointerType !== 'touch') strokeEnd(); });
ov.addEventListener('pointercancel', e => { if (e.pointerType !== 'touch') strokeEnd(); });
// 指が画面の端に近づいたら地図を自動でずらし、そのままなぞり続けられるようにする
function edgePan() {
  panRAF = null;
  if (!drawing || !lastXY) return;
  const W = innerWidth, top = 70, bottom = $('#drawHint').getBoundingClientRect().top, m = 55, sp = 9;
  const x = lastXY.clientX, y = lastXY.clientY;
  const dx = x < m ? -sp * (1 - x / m) : x > W - m ? sp * (1 - (W - x) / m) : 0;
  const dy = y < top + m ? -sp * (1 - (y - top) / m) : y > bottom - m ? sp * (1 - (bottom - y) / m) : 0;
  if (dx || dy) {
    map.panBy([Math.max(-sp, Math.min(sp, dx)), Math.max(-sp, Math.min(sp, dy))], { animate: false });
    const st = strokes[strokes.length - 1], p = evLL(lastXY);
    if (hav(st[st.length - 1], p) > 3) { st.push(p); drawRefresh(); }
    panRAF = requestAnimationFrame(edgePan);
  }
}
// なぞった線を最後までカバーしているか（途中で切れていないか）
function coversDrawing(route, pts) {
  const c = route.coords, end = pts[pts.length - 1];
  if (hav(c[0], pts[0]) > 80 || hav(c[c.length - 1], end) > 80) return false;
  const smp = resample(pts, 40);
  return smp.filter(p => distToLine(p, c) < 60).length / smp.length >= .8;
}
async function routeFromDrawing(pts) {
  if (!navigator.onLine) { toast('オフラインでは手書きルートを作れません'); return; }
  busy(true, 'なぞった道に合わせています…');
  const len = cumDist(pts).pop();
  const shape = resample(pts, Math.max(25, len / 400));
  let route = null;
  // 1) なぞった線を道に合わせる（マップマッチング）
  try {
    const r = await valhalla('trace_route', {
      shape: shape.map(p => ({ lat: p[0], lon: p[1] })), costing: 'pedestrian', shape_match: 'map_snap',
      costing_options: { pedestrian: baseOpts() }, directions_options: dirOpts,
      trace_options: { search_radius: 40, breakage_distance: 3000 },
    });
    route = tripToRoute(r.trip, 'drawn');
    if (!coversDrawing(route, pts)) { console.warn('trace_route: 途中までしか合わない'); route = null; }
  } catch (e) { console.warn('trace_route', e); }
  // 2) 合わなければ、なぞった線に沿って経由地を細かく置いてルートを作る
  if (!route) {
    try {
      const via = resample(pts, Math.max(70, len / 38));
      const r = await valhalla('route', {
        locations: via.map((p, i) => ({ lat: p[0], lon: p[1], type: i === 0 || i === via.length - 1 ? 'break' : 'through' })),
        costing: 'pedestrian', costing_options: { pedestrian: baseOpts() }, directions_options: dirOpts,
      });
      route = tripToRoute(r.trip, 'drawn');
    } catch (e2) { console.warn('via route', e2); busy(false); toast('なぞった道からルートを作れませんでした。道の上をなぞってみてください', 4000); return; }
  }
  route.drawn = true;
  if (!coversDrawing(route, pts)) toast(`なぞった線の最後までルートが届いていない可能性があります（なぞった長さ ${fmtDist(len)}／ルート ${fmtDist(route.distance)}）`, 5000);
  setPoint('from', { name: '手書きの始点', ll: route.coords[0] });
  setPoint('to', { name: '手書きの終点', ll: route.coords[route.coords.length - 1] });
  await enrich(route);
  await findRoutes(route);
}

/* ---------- 音声 ---------- */
let jaVoice = null, muted = false;
function pickVoice() {
  const vs = speechSynthesis.getVoices().filter(v => /^ja/i.test(v.lang));
  jaVoice = vs.find(v => v.localService && /Kyoko|O-ren|Otoya|Google/.test(v.name)) || vs.find(v => v.localService) || vs[0] || null;
}
if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
let lastSpoken = '';
function speak(text, { save = true } = {}) {
  if (save) lastSpoken = text;
  if (muted || !('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'ja-JP'; u.rate = +settings.rate; u.volume = 1; if (jaVoice) u.voice = jaVoice;
  setTimeout(() => speechSynthesis.speak(u), 60);
}
const vibrate = p => { try { navigator.vibrate && navigator.vibrate(p); } catch { } };
function phrase(st) { return phraseBase(st) + (st.notes?.length ? '。' + st.notes.join('。') : ''); }
function phraseBase(st) {
  if (st.kind === 'arrive') return `目的地に到着します${st.dir ? `。目的地は${st.dir}側です` : ''}`;
  if (st.kind === 'special' || st.kind === 'caution') return st.text;
  if (st.kind === 'turn') {
    const d = st.dir;
    const base = d === 'Uターン' ? 'Uターンです' : d.startsWith('ロータリー') ? st.text : /寄り/.test(d) ? `${d}に進みます` : /やや|大きく/.test(d) ? `${d}方向です` : `${d}に曲がります`;
    return base + (st.name && !d.startsWith('ロータリー') ? `。${st.name}に入ります` : '');
  }
  return st.text;
}

/* ---------- ナビ ---------- */
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator) { wakeLock = await navigator.wakeLock.request('screen'); }
    else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (e) { console.warn('wakeLock', e); }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.nav) keepAwake(true); });

function buildNavSteps(route, cum) {
  const at = i => cum[Math.min(i, cum.length - 1)];
  const steps = route.steps.map(s => ({ ...s, along: at(s.idx) }));
  for (const c of route.cautions || []) {
    const along = at(c.idx);
    const near = steps.find(s => (s.kind === 'turn' || s.kind === 'special' || s.kind === 'arrive') && Math.abs(s.along - along) < 15);
    if (near) { if (!(near.notes || []).includes(c.text)) (near.notes = near.notes || []).push(c.text); continue; }
    if (steps.some(s => s.kind === 'caution' && s.text === c.text && Math.abs(s.along - along) < 25)) continue;
    steps.push({ kind: 'caution', text: c.text, along, idx: c.idx });
  }
  return steps.sort((a, b) => a.along - b.along);
}
function prepareNav(route) {
  const cum = cumDist(route.coords);
  const steps = buildNavSteps(route, cum);
  return { route, cum, steps, total: cum[cum.length - 1], idx: 0, ann: {}, off: false, offCount: 0, offSpoke: 0, lastPeriodic: Date.now(), lastReroute: 0, follow: true, arrived: false, along: 0 };
}
async function startNav(route) {
  if (!state.rec) startRec({ byNav: true, fromName: state.from?.name, toName: state.to?.name });
  else if (!state.rec.toName) state.rec.toName = usefulName(state.to?.name);
  closeLog();
  state.nav = prepareNav(route);
  $('#sheet').hidden = true; $('#search').hidden = true; $('#fab').hidden = true;
  $('#navTop').hidden = false; $('#navBottom').hidden = false;
  routeLayer.clearLayers();
  L.polyline(route.coords, { color: '#fff', weight: 11, opacity: .95 }).addTo(routeLayer);
  L.polyline(route.coords, { color: route.color || COLORS[0], weight: 8 }).addTo(routeLayer);
  keepAwake(true);
  const first = state.nav.steps.find(s => s.kind !== 'start' && s.kind !== 'straight');
  speak(`音声案内を開始します。目的地まで${voiceDist(route.distance)}、約${Math.round(route.time / 60)}分です。` + (first ? (first.along <= +settings.lead + 5 ? `${voiceDist(first.along)}先、${phrase(first)}` : `しばらく道なりです。曲がり角や注意点の手前でお知らせします`) : ''));
  updateNavUI(null, route.distance);
  try { const me = await getMe(); map.setView(me.ll, 17); navUpdate(me.ll, me.acc); }
  catch { map.fitBounds(L.latLngBounds(route.coords)); toast('現在地を取得中です…'); }
  // オフライン用に周辺地図を保存（静かに）
  prefetchTiles(route.coords, { quiet: true });
}
function stopNav(msg) {
  state.nav = null; keepAwake(!!state.rec);
  updateRecUI();
  $('#navTop').hidden = true; $('#navBottom').hidden = true; $('#search').hidden = false; $('#fab').hidden = false;
  if (msg) toast(msg);
  if (state.routes.length) showRoutes(false); else routeLayer.clearLayers();
}
function project(nav, ll) {
  const c = nav.route.coords; let best = { d: Infinity, i: 0, t: 0 };
  const lo = nav.off ? 1 : Math.max(1, nav.idx - 40), hi = nav.off ? c.length : Math.min(c.length, nav.idx + 300);
  for (let i = lo; i < hi; i++) { const p = segProj(ll, c[i - 1], c[i]); if (p.d < best.d) best = { d: p.d, i: i - 1, t: p.t }; }
  if (best.d > 60 && !nav.off) for (let i = 1; i < c.length; i++) { const p = segProj(ll, c[i - 1], c[i]); if (p.d < best.d) best = { d: p.d, i: i - 1, t: p.t }; }
  best.along = nav.cum[best.i] + best.t * (nav.cum[best.i + 1] - nav.cum[best.i]);
  return best;
}
function navUpdate(ll, acc) {
  const nav = state.nav; if (!nav || nav.arrived) return;
  if (nav.follow && !pocket.on) map.setView(ll, Math.max(map.getZoom(), 17), { animate: true });
  if (acc > 80) { $('#navThen').textContent = `GPSの精度が低いです（±${Math.round(acc)}m）`; return; }
  const pr = project(nav, ll);
  const offTh = Math.max(35, Math.min(acc, 60) * 1.2);
  if (pr.d > offTh) nav.offCount++; else {
    nav.offCount = 0;
    if (nav.off) { nav.off = false; speak('ルートに戻りました'); $('#navTop').classList.remove('off'); }
  }
  if (!nav.off && nav.offCount >= 3) {
    nav.off = true; nav.offSpoke = Date.now(); vibrate([300, 150, 300]);
    $('#navTop').classList.add('off');
    if (settings.reroute === '1' && navigator.onLine && Date.now() - nav.lastReroute > 30000) { speak('ルートから外れました。新しいルートを探します'); reroute(ll); }
    else speak(offHint(ll, pr));
  }
  if (nav.off) {
    $('#navDist').textContent = 'ルート外'; $('#navIns').textContent = offHint(ll, pr, true);
    if (Date.now() - nav.offSpoke > 45000) { nav.offSpoke = Date.now(); speak(offHint(ll, pr)); }
    return;
  }
  nav.idx = pr.i; nav.along = Math.max(nav.along - 30, pr.along); // 逆走以外は単調に
  const s = pr.along, remain = nav.total - s;
  if (remain < 18) { arrive(); return; }
  // GPSの間隔が粗く曲がり角を通り過ぎた場合も、直後なら案内する
  nav.steps.forEach((x, j) => {
    if ((x.kind === 'turn' || x.kind === 'caution' || x.kind === 'special') && x.along <= s + 3 && x.along > s - 30 && !(nav.ann[j] || {}).near) {
      (nav.ann[j] = nav.ann[j] || {}).near = true; vibrate([200, 100, 200]); speak(phrase(x));
    }
  });
  const k = nav.steps.findIndex(st => st.along > s + 3 && st.kind !== 'start' && st.kind !== 'straight');
  const st = nav.steps[k];
  if (st) {
    const d = st.along - s, a = nav.ann[k] || (nav.ann[k] = {});
    const prevAlong = k > 0 ? nav.steps[k - 1].along : 0;
    const lead = +settings.lead;
    // 予告（設定でオンのときだけ・約50m手前）
    if (settings.early === '1' && !a.far && d <= 55 && d > lead + 15 && st.along - prevAlong > 80 && st.kind === 'turn') {
      a.far = true; speak(`${voiceDist(d)}先、${phrase(st)}`);
    }
    // 本案内：10〜20m手前
    if (!a.near && d <= lead) {
      a.near = true; vibrate([200, 100, 200]);
      const nx = nav.steps.slice(k + 1).find(x => x.kind !== 'straight');
      const dd = Math.max(5, Math.round(d / 5) * 5);
      let t = st.kind === 'arrive' ? phrase(st) : d < 7 ? `まもなく、${phrase(st)}` : `${dd}メートル先、${phrase(st)}`;
      if (nx && nx.along - st.along > 200 && st.kind !== 'arrive') t += `。その先、${voiceDist(nx.along - st.along)}道なりです`;
      else if (nx && nx.along - st.along <= 40 && nx.kind !== 'arrive') { t += `。続いて${voiceDist(nx.along - st.along)}先、${phraseBase(nx)}`; }
      speak(t);
    }
  }
  const per = +settings.periodic;
  if (per && Date.now() - nav.lastPeriodic > per * 60000) {
    nav.lastPeriodic = Date.now();
    speak(`目的地まで残り${voiceDist(remain)}、約${Math.max(1, Math.round(remain / (+settings.speed / 3.6) / 60))}分です`);
  }
  updateNavUI(st ? { st, d: st.along - s, next: nav.steps.slice(k + 1).find(x => x.kind !== 'straight') } : null, remain);
}
function offHint(ll, pr, short) {
  const c = state.nav.route.coords, tgt = c[Math.min(pr.i + 1, c.length - 1)];
  const dir = compass(bearing(ll, tgt));
  return short ? `${dir}へ約${fmtDist(pr.d)}でルートに戻れます` : `ルートから外れています。${dir}の方向、約${voiceDist(pr.d)}でルートに戻れます`;
}
function updateNavUI(info, remain) {
  const sec = remain / (+settings.speed / 3.6);
  $('#navRemain').textContent = fmtDist(remain);
  $('#navTime').textContent = fmtMin(sec);
  const eta = new Date(Date.now() + sec * 1000); $('#navEta').textContent = `${eta.getHours()}:${String(eta.getMinutes()).padStart(2, '0')}`;
  if (info) {
    $('#navDist').textContent = `${fmtDist(info.d)}　約${fmtMin(walkSec(info.d))}`;
    $('#navIns').textContent = info.st.text;
    $('#navThen').textContent = info.next ? `その後: ${info.next.text}` : '';
  }
}
function arrive() {
  const nav = state.nav; nav.arrived = true; vibrate([400, 200, 400]);
  speak('目的地に到着しました。おつかれさまでした。案内を終了します');
  if (state.rec?.byNav) finishRec();
  $('#navDist').textContent = '到着'; $('#navIns').textContent = '目的地に到着しました';
  setTimeout(() => stopNav(), 5000);
}
async function reroute(ll) {
  const nav = state.nav; nav.lastReroute = Date.now();
  const to = nav.route.coords[nav.route.coords.length - 1];
  try {
    const v = VARIANTS.find(x => x.key === nav.route.variant) || VARIANTS[0];
    const r = await valhalla('route', {
      locations: [{ lat: ll[0], lon: ll[1] }, { lat: to[0], lon: to[1] }], costing: 'pedestrian',
      costing_options: { pedestrian: { ...baseOpts(), ...v.opts } }, directions_options: dirOpts,
    });
    if (!state.nav) return;
    const nr = tripToRoute(r.trip, v.key); nr.color = nav.route.color; nr.tag = nav.route.tag;
    const follow = nav.follow;
    state.nav = prepareNav(nr); state.nav.follow = follow;
    routeLayer.clearLayers();
    L.polyline(nr.coords, { color: '#fff', weight: 11, opacity: .95 }).addTo(routeLayer);
    L.polyline(nr.coords, { color: nr.color || COLORS[0], weight: 8 }).addTo(routeLayer);
    $('#navTop').classList.remove('off');
    const first = state.nav.steps.find(s => s.kind !== 'start' && s.kind !== 'straight');
    speak(`新しいルートです。残り${voiceDist(nr.distance)}。` + (first && first.along <= +settings.lead + 5 ? `${voiceDist(first.along)}先、${phrase(first)}` : 'しばらく道なりです'));
    prefetchTiles(nr.coords, { quiet: true });
    enrich(nr).then(() => { if (state.nav && state.nav.route === nr) { state.nav.steps = buildNavSteps(nr, state.nav.cum); state.nav.ann = {}; } });
  } catch (e) { console.warn('reroute', e); speak('新しいルートを取得できませんでした。地図で確認してください'); }
}
$('#stepsBtn').onclick = () => { const r = state.routes[state.sel]; if (r) showSteps(r); };
$('#navStart').onclick = () => { const r = state.routes[state.sel]; if (r) startNav(r); };
$('#navStop').onclick = () => { speechSynthesis?.cancel(); if (state.rec?.byNav) finishRec(); stopNav(state.rec ? '案内を終了しました（記録は継続中）' : '案内を終了しました'); };
$('#navRepeat').onclick = () => {
  const nav = state.nav; if (!nav) return;
  const remain = nav.total - nav.along;
  speak((lastSpoken ? lastSpoken + '。' : '') + `目的地まで残り${voiceDist(remain)}、約${Math.max(1, Math.round(walkSec(remain) / 60))}分です`, { save: false });
};
$('#navMute').onclick = () => { muted = !muted; $('#navMute').classList.toggle('on', muted); $('#navMute').textContent = muted ? '消音中' : '消音'; if (muted) speechSynthesis?.cancel(); };
$('#navFollow').onclick = () => { if (!state.nav) return; state.nav.follow = !state.nav.follow; $('#navFollow').classList.toggle('on', state.nav.follow); if (state.nav.follow && state.me) map.setView(state.me.ll, 17); };
map.on('dragstart', () => { if (state.nav && state.nav.follow) { state.nav.follow = false; $('#navFollow').classList.remove('on'); } });

/* ---------- オフライン地図 ---------- */
function tileXY(lat, lng, z) {
  const n = 2 ** z, x = Math.floor((lng + 180) / 360 * n);
  const r = lat * Math.PI / 180, y = Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n);
  return [x, y];
}
async function vectorTemplate() {
  const gl = tileLayer?.getMaplibreMap?.(); const src = gl?.getStyle?.()?.sources || {};
  for (const k in src) {
    const sv = src[k]; if (sv.type !== 'vector') continue;
    if (sv.tiles) return { url: sv.tiles[0], native: sv.maxzoom || 14 };
    if (sv.url) { const tj = await fetchJSON(sv.url); return { url: tj.tiles[0], native: tj.maxzoom || 14 }; }
  }
  return null;
}
function tileURLs(coords, l = LAYERS[settings.layer]) {
  const set = new Set();
  const zs = l.vector ? [10, 11, 12, 13, 14] : [13, 14, 15, 16, 17, 18];
  for (const z of zs) {
    if (z > l.native) continue;
    const buf = z >= 17 ? 1 : z >= 15 ? 1 : 0;
    const step = 40075000 * Math.cos(coords[0][0] * Math.PI / 180) / 2 ** z / 2;
    for (const p of resample(coords, step)) {
      const [x, y] = tileXY(p[0], p[1], z);
      for (let dx = -buf; dx <= buf; dx++) for (let dy = -buf; dy <= buf; dy++) set.add(l.url.replace('{z}', z).replace('{x}', x + dx).replace('{y}', y + dy));
    }
  }
  return [...set].slice(0, 2500);
}
async function prefetchTiles(coords, { quiet = false } = {}) {
  if (!('caches' in window) || !navigator.onLine) return 0;
  let layer = LAYERS[settings.layer];
  if (layer.vector) { try { layer = { ...(await vectorTemplate()), vector: true }; } catch { layer = null; } if (!layer || !layer.url) return 0; }
  const urls = tileURLs(coords, layer), cache = await caches.open(TILE_SAVED);
  let done = 0, got = 0;
  for (let i = 0; i < urls.length; i += 6) {
    await Promise.all(urls.slice(i, i + 6).map(async u => {
      try {
        if (await cache.match(u)) { got++; return; }
        const r = await fetch(u, { mode: 'cors' }); if (r.ok) { await cache.put(u, r); got++; }
      } catch { }
    }));
    done = Math.min(urls.length, i + 6);
    if (!quiet) busy(true, `地図を保存中… ${Math.round(done / urls.length * 100)}%`);
  }
  if (!quiet) busy(false);
  return got;
}

/* ---------- 保存ルート ---------- */
const loadSaved = () => JSON.parse(localStorage.getItem('sanpo.saved') || '[]');
const storeSaved = a => localStorage.setItem('sanpo.saved', JSON.stringify(a));
$('#saveRoute').onclick = async () => {
  const r = state.routes[state.sel]; if (!r) return;
  const def = `${state.from?.name || '出発'} → ${state.to?.name || '到着'}（${r.tag}）`;
  const name = prompt('ルートの名前', def); if (name === null) return;
  const a = loadSaved();
  a.unshift({ id: Date.now(), name: name || def, date: new Date().toISOString(), from: state.from, to: state.to,
    route: { coords: r.coords.map(p => [+p[0].toFixed(6), +p[1].toFixed(6)]), steps: r.steps, cautions: r.cautions, distance: r.distance, time: r.time, tag: r.tag, desc: r.desc, attrs: r.attrs, climb: r.climb, variant: r.variant, color: r.color } });
  try { storeSaved(a); } catch { toast('保存容量がいっぱいです。古いルートを削除してください'); return; }
  const n = await prefetchTiles(r.coords);
  toast(`保存しました（地図 ${n}枚をオフライン用に保存）`, 3500);
};
function renderSaved() {
  const a = loadSaved(), box = $('#savedList');
  if (!a.length) { box.innerHTML = '<p class="muted">保存したルートはまだありません。ルート検索後に「保存」を押すと、地図ごと端末に保存されオフラインでも使えます。</p>'; return; }
  box.innerHTML = '';
  a.forEach(s => {
    const d = document.createElement('div'); d.className = 'saved';
    d.innerHTML = `<div class="t">${esc(s.name)}</div><div class="m">${fmtDist(s.route.distance)}・${fmtMin(s.route.time)}・${new Date(s.date).toLocaleDateString('ja-JP')}</div>
      <div class="b"><button data-a="show">地図で見る</button><button data-a="nav" class="primary">ナビ開始</button><button data-a="rev">逆向き</button><button data-a="del" class="danger">削除</button></div>`;
    d.querySelector('[data-a=show]').onclick = () => { $('#menu').close(); openSaved(s); };
    d.querySelector('[data-a=nav]').onclick = () => { $('#menu').close(); openSaved(s); startNav(state.routes[0]); };
    d.querySelector('[data-a=rev]').onclick = () => { $('#menu').close(); openSaved(s, true); };
    d.querySelector('[data-a=del]').onclick = () => { if (confirm(`「${s.name}」を削除しますか？`)) { storeSaved(loadSaved().filter(x => x.id !== s.id)); renderSaved(); } };
    box.appendChild(d);
  });
}
function openSaved(s, reverse) {
  let r = { ...s.route, saved: true };
  setPoint('from', reverse ? s.to : s.from); setPoint('to', reverse ? s.from : s.to);
  if (reverse) {
    if (navigator.onLine) { findRoutes(); return; }
    toast('オフラインのため、同じ道を逆向きにたどる案内です（曲がる方向の案内はありません）', 4500);
    r = { ...r, coords: [...r.coords].reverse(), steps: [{ idx: 0, kind: 'start', text: '出発' }, { idx: r.coords.length - 1, kind: 'arrive', dir: '', text: '目的地に到着' }] };
  }
  state.routes = [r]; state.sel = 0; showRoutes();
}

/* ---------- メニュー・設定 ---------- */
$('#menuBtn').onclick = () => { renderLogs(); renderSaved(); cacheInfo(); $('#menu').showModal(); };
$('#menuClose').onclick = () => $('#menu').close();
$$('[data-tab]').forEach(b => b.onclick = () => {
  $$('[data-tab]').forEach(x => x.classList.toggle('on', x === b));
  $$('[data-pane]').forEach(p => p.hidden = p.dataset.pane !== b.dataset.tab);
});
$('#setBigmap').value = settings.bigmap; $('#setBigmap').onchange = () => { settings.bigmap = $('#setBigmap').value; saveSettings(); setLayer(settings.layer); };
[['setLead', 'lead'], ['setEarly', 'early'], ['setSpeed', 'speed'], ['setSpan', 'span'], ['setRate', 'rate'], ['setPeriodic', 'periodic'], ['setReroute', 'reroute']].forEach(([id, k]) => {
  const el = $('#' + id); el.value = settings[k]; el.onchange = () => { settings[k] = el.value; saveSettings(); };
});
$$('.appVersion').forEach(el => el.textContent = APP_VERSION);
$('#testVoice').onclick = () => speak(`${settings.lead}メートル先、右に曲がります。横断歩道を渡ります。車に注意してください`, { save: false });
async function cacheInfo() {
  const el = $('#cacheInfo');
  try {
    const n = (await (await caches.open(TILE_SAVED)).keys()).length;
    const est = navigator.storage?.estimate ? await navigator.storage.estimate() : null;
    el.textContent = `保存済みの地図: ${n}枚` + (est ? `（使用量 約${Math.round(est.usage / 1048576)}MB）` : '');
  } catch { el.textContent = 'この環境ではオフライン保存を利用できません'; }
}
$('#clearTiles').onclick = async () => { if (confirm('保存した地図をすべて削除しますか？（ルート自体は残ります）')) { await caches.delete(TILE_SAVED); await caches.delete('sanpo-tiles-auto'); cacheInfo(); } };

/* ---------- 音声入力 ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
if (!SR) $('#mic').hidden = true;
$('#mic').onclick = () => {
  const rec = new SR(); rec.lang = 'ja-JP'; rec.interimResults = false; rec.maxAlternatives = 1;
  toast('どこからどこまで行きたいか話してください（例: 駅から公園まで）', 5000);
  rec.onresult = e => {
    const t = e.results[0][0].transcript.trim();
    const sp = splitFromTo(t);
    state.from = state.to = null;
    if (sp) { $('#from').value = isHere(sp[0]) ? '現在地' : sp[0]; $('#to').value = sp[1]; }
    else { $('#from').value = '現在地'; $('#to').value = t.replace(/(まで|へ)(行きたい|行く)?$/, ''); }
    compactSearch(false); search();
  };
  rec.onerror = e => toast('音声入力エラー: ' + e.error);
  rec.start();
};

/* ---------- オンライン状態・SW ---------- */
addEventListener('offline', () => toast('オフラインになりました。保存済みの地図とルートは使えます', 3500));
addEventListener('online', () => toast('オンラインに戻りました'));
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(e => console.warn('sw', e));
if (navigator.storage?.persist) navigator.storage.persist().catch(() => { });

// テスト用に公開
window.__sanpo = { state, splitFromTo, decodePolyline, encodePolyline, label, analyzeEdges, prepareNav, navUpdate, onPos };
