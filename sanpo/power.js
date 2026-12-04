'use strict';
/* 散歩マップ — 省電力画面（ポケットモード）
   ブラウザの仕様で画面ロック中は位置情報が止まるため、画面は点けたまま真っ黒にして電池消費を抑える。
   有機EL画面では黒い部分はほぼ電力を使わず、地図の描画も止めるのでCPU・通信も減る。 */
const pocket = { on: false, lastTouch: Date.now(), lastTap: 0 };
if (settings.pocket == null) settings.pocket = '30';
const pk = document.createElement('div');
pk.id = 'pocket'; pk.hidden = true;
pk.innerHTML = '<div class="pk-main"><div id="pkDist"></div><div id="pkIns"></div></div><div id="pkSub"></div><div class="pk-hint">省電力画面　ダブルタップで戻る</div>';
document.body.appendChild(pk);

function enterPocket() {
  if (pocket.on || !(state.nav || state.rec)) return;
  pocket.on = true; pk.hidden = false;
  $('#map').style.visibility = 'hidden'; // 地図の描画・タイル読み込みを止める
  updatePocket();
}
function exitPocket() {
  if (!pocket.on) return;
  pocket.on = false; pk.hidden = true; pocket.lastTouch = Date.now();
  $('#map').style.visibility = '';
  map.invalidateSize();
  if (state.nav?.follow && state.me) map.setView(state.me.ll, Math.max(map.getZoom(), 17), { animate: false });
}
let pkLast = '';
function updatePocket() {
  if (!pocket.on) return;
  let a = '', b = '', c = '';
  if (state.nav) {
    a = $('#navDist').textContent; b = $('#navIns').textContent;
    c = `残り ${$('#navRemain').textContent}・${$('#navTime').textContent}`;
    if (state.rec) c += `　記録中 ${$('#recSteps').textContent}歩`;
  } else if (state.rec) {
    a = $('#recDist').textContent; b = '歩いた道を記録中';
    c = `${$('#recTime').textContent}・${$('#recSteps').textContent}歩・${$('#recKcal').textContent}kcal`;
  }
  const key = a + b + c; if (key === pkLast) return; pkLast = key; // 変化した時だけ書き換え
  $('#pkDist').textContent = a; $('#pkIns').textContent = b; $('#pkSub').textContent = c;
}
// ダブルタップで戻る（ポケットの中での誤タッチを防ぐ）
pk.addEventListener('pointerdown', e => {
  e.preventDefault();
  const now = Date.now();
  if (now - pocket.lastTap < 450) exitPocket();
  pocket.lastTap = now;
});
// 操作がない時間が続いたら自動で省電力画面へ
['pointerdown', 'keydown', 'wheel'].forEach(ev => addEventListener(ev, () => { if (!pocket.on) pocket.lastTouch = Date.now(); }, { passive: true, capture: true }));
setInterval(() => {
  if (!state.nav && !state.rec) { if (pocket.on) exitPocket(); return; }
  if (pocket.on) { updatePocket(); return; }
  const n = +settings.pocket;
  if (n && Date.now() - pocket.lastTouch > n * 1000 && !document.querySelector('dialog[open]')) enterPocket();
}, 1000);

$$('.pocketBtn').forEach(b => b.onclick = e => { e.stopPropagation(); enterPocket(); });
(() => { const el = $('#setPocket'); el.value = settings.pocket; el.onchange = () => { settings.pocket = el.value; saveSettings(); }; })();
