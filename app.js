/* Field Notebook — 地質調査記録 PWA
 * データはすべて端末内(IndexedDB)に保存。外部送信なし。
 */
'use strict';

const $ = (id) => document.getElementById(id);
const pad = (n, w = 2) => String(n).padStart(w, '0');

/* ---------- IndexedDB ---------- */
const DB_NAME = 'fieldnb';
let db;
function openDB() {
  return new Promise((res, rej) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore('records', { keyPath: 'id' });
      const ps = d.createObjectStore('photos', { keyPath: 'name' });
      ps.createIndex('recId', 'recId');
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}
function tx(store, mode, fn) {
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const out = fn(t.objectStore(store));
    t.oncomplete = () => res(out && out.result !== undefined ? out.result : out);
    t.onerror = () => rej(t.error);
  });
}
const getAll = (s) => tx(s, 'readonly', (o) => o.getAll());
const put = (s, v) => tx(s, 'readwrite', (o) => o.put(v));
const del = (s, k) => tx(s, 'readwrite', (o) => o.delete(k));
const photosOf = (recId) => tx('photos', 'readonly', (o) => o.index('recId').getAll(recId));

/* ---------- GPS ---------- */
let fix = null; // {lat, lon, acc, alt, t}
const targetAcc = () => Number($('target-acc').value);

function startGPS() {
  if (!('geolocation' in navigator)) {
    $('gps-status').textContent = 'この端末は位置情報に対応していません';
    return;
  }
  navigator.geolocation.watchPosition(
    (p) => {
      fix = {
        lat: +p.coords.latitude.toFixed(6),
        lon: +p.coords.longitude.toFixed(6),
        acc: Math.round(p.coords.accuracy * 10) / 10,
        alt: p.coords.altitude != null ? Math.round(p.coords.altitude * 10) / 10 : null,
        t: p.timestamp,
      };
      renderGPS();
    },
    (e) => {
      $('gps-status').textContent = e.code === 1 ? '位置情報が許可されていません（設定で許可してください）' : `測位エラー: ${e.message}`;
      $('gps-ring').className = 'gps-ring bad';
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 }
  );
  setInterval(renderGPS, 1000); // 経過秒の更新
}

function gpsQuality() {
  if (!fix) return 'bad';
  const age = (Date.now() - fix.t) / 1000;
  if (age > 30) return 'bad';
  return fix.acc <= targetAcc() ? 'good' : fix.acc <= targetAcc() * 3 ? 'fair' : 'bad';
}

function renderGPS() {
  if (!fix) return;
  const q = gpsQuality();
  const age = Math.round((Date.now() - fix.t) / 1000);
  $('gps-acc').textContent = fix.acc < 100 ? Math.round(fix.acc) : '99+';
  $('gps-ring').className = `gps-ring ${q}`;
  $('gps-coord').textContent = `${fix.lat.toFixed(6)}, ${fix.lon.toFixed(6)}` + (fix.alt != null ? `  ${Math.round(fix.alt)}m` : '');
  $('gps-status').textContent =
    q === 'good' ? `✅ 精度OK（${age}秒前に測位）`
    : age > 30 ? `⚠ ${age}秒間測位が更新されていません`
    : `⏳ 精度が上がるのを待っています（目標 ${targetAcc()}m）`;
  $('save-btn').classList.toggle('fair', q !== 'good');
}

/* ---------- 記録の種類 ---------- */
function recType(r) {
  if (r.boundary) return 'boundary';
  if (r.strike && r.dip) return 'attitude';
  return 'litho';
}
const TYPE_LABEL = { boundary: '層境界', attitude: '走向傾斜あり', litho: '岩相の記録' };

/* ---------- フォーム ---------- */
let records = [];
let editingId = null;
let pending = []; // 新規写真 {blob, url, fix}
let existingPhotos = []; // 編集中の既存写真

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
const outcropId = () => `${$('f-route').value}-${pad(Number($('f-num').value) || 0)}`;

function nextNum() {
  const route = $('f-route').value;
  const nums = records.filter((r) => r.route === route).map((r) => r.num);
  return nums.length ? Math.max(...nums) + 1 : 1;
}

function formData() {
  return {
    date: $('f-date').value,
    route: $('f-route').value,
    num: Number($('f-num').value),
    strike: $('f-strike').value.trim().toUpperCase(),
    dip: $('f-dip').value.trim().toUpperCase(),
    boundary: $('f-boundary').checked,
    tuff: $('f-tuff').checked,
    fossil: $('f-fossil').checked,
    lithology: $('f-litho').value.trim(),
    formation: $('f-formation').value,
    memo: $('f-memo').value.trim(),
  };
}

function updatePreview() {
  $('outcrop-preview').textContent = outcropId();
  const t = recType(formData());
  const s = $('f-strike').value.trim(), d = $('f-dip').value.trim();
  let msg = `この記録は <b style="color:var(--${t})">${TYPE_LABEL[t]}</b> として保存されます`;
  if ((s && !d) || (!s && d)) msg = '⚠ 走向と傾斜は両方入力してください';
  $('type-preview').innerHTML = msg;
}

function resetForm() {
  editingId = null;
  pending.forEach((p) => URL.revokeObjectURL(p.url));
  pending = [];
  existingPhotos = [];
  ['f-strike', 'f-dip', 'f-litho', 'f-memo'].forEach((id) => ($(id).value = ''));
  ['f-boundary', 'f-tuff', 'f-fossil'].forEach((id) => ($(id).checked = false));
  $('f-num').value = nextNum();
  $('save-btn').textContent = '記録する';
  $('del-rec')?.remove();
  renderThumbs();
  updatePreview();
}

function renderThumbs() {
  const box = $('thumbs');
  box.innerHTML = '';
  const add = (url, label, onDel) => {
    const f = document.createElement('figure');
    f.innerHTML = `<img src="${url}" alt="${label}"><figcaption>${label}</figcaption><button type="button" aria-label="削除">×</button>`;
    f.querySelector('button').onclick = onDel;
    box.appendChild(f);
  };
  existingPhotos.forEach((p) => add(p.url, `±${Math.round(p.acc ?? 0)}m`, async () => {
    if (!confirm(`${p.name} を削除しますか？`)) return;
    await del('photos', p.name);
    existingPhotos = existingPhotos.filter((x) => x !== p);
    renderThumbs();
  }));
  pending.forEach((p, i) => add(p.url, p.fix ? `±${Math.round(p.fix.acc)}m` : 'GPSなし', () => {
    URL.revokeObjectURL(p.url);
    pending.splice(i, 1);
    renderThumbs();
  }));
}

$('f-photo').addEventListener('change', (e) => {
  const snap = fix ? { ...fix, q: gpsQuality() } : null; // 撮影から戻った時点の位置
  for (const file of e.target.files) {
    pending.push({ blob: file, url: URL.createObjectURL(file), fix: snap, takenAt: Date.now() });
  }
  if (snap && snap.q !== 'good') toast(`⚠ 写真の位置精度が低めです（±${Math.round(snap.acc)}m）`);
  e.target.value = '';
  renderThumbs();
});

$('rec-form').addEventListener('input', updatePreview);
$('f-route').addEventListener('change', () => { if (!editingId) $('f-num').value = nextNum(); updatePreview(); });

$('rec-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = formData();
  if ((f.strike && !f.dip) || (!f.strike && f.dip)) return toast('走向と傾斜は両方入力してください');
  const oid = `${f.route}-${pad(f.num)}`;
  const dup = records.find((r) => r.route === f.route && r.num === f.num && r.id !== editingId);
  if (dup && !confirm(`${oid} は既にあります。同じ番号で保存しますか？`)) return;

  const old = editingId ? records.find((r) => r.id === editingId) : null;
  let loc = old ? old.loc : null;
  if (!old) {
    if (!fix) { if (!confirm('位置情報がありません。座標なしで保存しますか？')) return; }
    else if (gpsQuality() !== 'good' && !confirm(`精度が目標に届いていません（±${Math.round(fix.acc)}m）。このまま保存しますか？`)) return;
    loc = fix ? { ...fix } : null;
  }
  const rec = { ...(old || {}), ...f, id: editingId || crypto.randomUUID(), outcrop: oid, loc, savedAt: old?.savedAt || Date.now() };
  await put('records', rec);

  // 写真に名前をつけて保存: 日付_露頭番号_枝番.jpg
  const ymd = f.date.replaceAll('-', '');
  const used = new Set((await photosOf(rec.id)).map((p) => p.name));
  let sub = 1;
  for (const p of pending) {
    let name;
    do { name = `${ymd}_${oid}_${sub++}.jpg`; } while (used.has(name));
    used.add(name);
    const pf = p.fix || loc;
    await put('photos', { name, recId: rec.id, blob: p.blob, lat: pf?.lat ?? null, lon: pf?.lon ?? null, acc: pf?.acc ?? null, alt: pf?.alt ?? null, t: p.takenAt });
  }
  toast(`${oid} を保存しました（${TYPE_LABEL[recType(rec)]}・写真${pending.length}枚）`);
  await refresh();
  resetForm();
});

/* ---------- 一覧 ---------- */
async function refresh() {
  records = (await getAll('records')).sort((a, b) => a.savedAt - b.savedAt);
  const photos = await getAll('photos');
  const count = {};
  photos.forEach((p) => (count[p.recId] = (count[p.recId] || 0) + 1));
  $('count').textContent = `${records.length}件・写真${photos.length}枚`;
  const ul = $('rec-list');
  ul.innerHTML = '';
  [...records].reverse().forEach((r) => {
    const t = recType(r);
    const li = document.createElement('li');
    const acc = r.loc ? `±${Math.round(r.loc.acc)}m` : '<span class="warn">座標なし</span>';
    const att = r.strike ? `${r.strike} / ${r.dip}` : '走向傾斜なし';
    li.innerHTML = `<div class="bar ${t}"></div>
      <div><div class="title">${r.outcrop} <span class="sub">${r.date}</span></div>
      <div class="sub">${TYPE_LABEL[t]}・${att}・${r.lithology || '岩相未記入'}${r.formation ? '・' + r.formation : ''}</div>
      <div class="sub">📷${count[r.id] || 0}　${acc}${r.tuff ? '　凝灰岩' : ''}${r.fossil ? '　化石' : ''}</div></div>
      <button type="button">編集</button>`;
    li.querySelector('button').onclick = () => edit(r);
    ul.appendChild(li);
  });
  drawMap();
}

async function edit(r) {
  resetForm();
  editingId = r.id;
  $('f-date').value = r.date; $('f-route').value = r.route; $('f-num').value = r.num;
  $('f-strike').value = r.strike; $('f-dip').value = r.dip;
  $('f-boundary').checked = r.boundary; $('f-tuff').checked = r.tuff; $('f-fossil').checked = r.fossil;
  $('f-litho').value = r.lithology; $('f-formation').value = r.formation; $('f-memo').value = r.memo;
  existingPhotos = (await photosOf(r.id)).map((p) => ({ ...p, url: URL.createObjectURL(p.blob) }));
  $('save-btn').textContent = `${r.outcrop} を更新`;
  renderThumbs(); updatePreview();
  $('rec-form').scrollIntoView({ behavior: 'smooth' });
  addDeleteButton(r);
}

function addDeleteButton(r) {
  let b = $('del-rec');
  if (!b) {
    b = document.createElement('button');
    b.type = 'button'; b.id = 'del-rec'; b.className = 'btn danger';
    $('rec-form').appendChild(b);
  }
  b.textContent = `${r.outcrop} を削除`;
  b.onclick = async () => {
    if (!confirm(`${r.outcrop} と写真をすべて削除しますか？`)) return;
    for (const p of await photosOf(r.id)) await del('photos', p.name);
    await del('records', r.id);
    b.remove(); await refresh(); resetForm(); toast('削除しました');
  };
}

/* ---------- 地図 ---------- */
let map, layer;
function drawMap() {
  if (!window.L || !navigator.onLine) return;
  if (!map) {
    $('map').innerHTML = '';
    map = L.map('map', { zoomControl: true }).setView([36.56, 136.68], 12);
    L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png', {
      attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html">国土地理院</a>', maxZoom: 18,
    }).addTo(map);
    layer = L.layerGroup().addTo(map);
  }
  layer.clearLayers();
  const color = { boundary: '#ef5a4f', attitude: '#4fb0f0', litho: '#f5c044' };
  const pts = [];
  records.filter((r) => r.loc).forEach((r) => {
    const ll = [r.loc.lat, r.loc.lon];
    pts.push(ll);
    L.circle(ll, { radius: r.loc.acc, color: color[recType(r)], weight: 1, fillOpacity: .08 }).addTo(layer);
    L.circleMarker(ll, { radius: 7, color: '#000', weight: 1, fillColor: color[recType(r)], fillOpacity: 1 })
      .bindPopup(`<b>${r.outcrop}</b><br>${r.strike ? r.strike + ' / ' + r.dip + '<br>' : ''}${r.lithology || ''}`).addTo(layer);
  });
  if (pts.length) map.fitBounds(pts, { maxZoom: 16, padding: [20, 20] });
}

/* ---------- 書き出し ---------- */
const COLS = ['photo', 'date', 'outcrop', 'sub', 'datetime', 'lat', 'lon', 'alt_m', 'gps_lag_min', 'warning',
  'strike', 'dip', 'lithology', 'formation', 'memo', 'accuracy_m', 'type', 'boundary', 'tuff', 'fossil'];

function fmtDT(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}:${pad(d.getMonth() + 1)}:${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
const csvCell = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };

async function buildCSV() {
  const photos = await getAll('photos');
  const rows = [];
  for (const r of records) {
    const ps = photos.filter((p) => p.recId === r.id).sort((a, b) => a.name.localeCompare(b.name));
    const base = {
      date: r.date.replaceAll('-', ''), outcrop: r.outcrop, strike: r.strike, dip: r.dip, lithology: r.lithology,
      formation: r.formation, memo: r.memo, type: TYPE_LABEL[recType(r)], boundary: r.boundary ? 1 : 0, tuff: r.tuff ? 1 : 0, fossil: r.fossil ? 1 : 0,
    };
    const one = (p, loc, sub) => {
      const w = [];
      if (!loc) w.push('座標なし'); else if (loc.acc > targetAcc()) w.push(`精度低(±${Math.round(loc.acc)}m)`);
      rows.push({ ...base, photo: p?.name || '', sub, datetime: fmtDT(p?.t || r.savedAt),
        lat: loc?.lat, lon: loc?.lon, alt_m: loc?.alt, accuracy_m: loc?.acc, gps_lag_min: 0, warning: w.join('; ') });
    };
    if (!ps.length) one(null, r.loc, '');
    ps.forEach((p, i) => one(p, p.lat != null ? p : r.loc, i + 1));
  }
  return '\uFEFF' + [COLS.join(','), ...rows.map((r) => COLS.map((c) => csvCell(r[c])).join(','))].join('\r\n');
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const stamp = () => { const d = new Date(); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`; };

$('export-csv').onclick = async () => download(new Blob([await buildCSV()], { type: 'text/csv' }), `field_${stamp()}.csv`);
$('export-zip').onclick = async () => {
  toast('ZIPを作成中…');
  const files = [{ name: 'photo_locations.csv', data: new TextEncoder().encode(await buildCSV()) }];
  for (const p of await getAll('photos')) files.push({ name: `photos/${p.name}`, data: new Uint8Array(await p.blob.arrayBuffer()) });
  download(makeZip(files), `field_${stamp()}.zip`);
  toast(`書き出しました（写真${files.length - 1}枚）`);
};
$('clear-all').onclick = async () => {
  if (!confirm('すべての記録と写真を削除します。書き出し済みですか？')) return;
  if (prompt('確認のため「削除」と入力してください') !== '削除') return;
  await tx('records', 'readwrite', (o) => o.clear());
  await tx('photos', 'readwrite', (o) => o.clear());
  await refresh(); resetForm(); toast('全データを削除しました');
};

/* 無圧縮ZIP（写真はJPEGで既に圧縮済みのため） */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = ~0; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return ~c >>> 0; }
function makeZip(files) {
  const enc = new TextEncoder(), parts = [], central = [];
  let off = 0;
  const d = new Date();
  const dt = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) | ((((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) << 16);
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint32(10, dt, true); h.setUint32(14, crc, true); h.setUint32(18, size, true); h.setUint32(22, size, true);
    h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    parts.push(h, name, f.data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true); c.setUint32(12, dt, true); c.setUint32(16, crc, true); c.setUint32(20, size, true); c.setUint32(24, size, true);
    c.setUint16(28, name.length, true); c.setUint32(42, off, true);
    central.push(c, name);
    off += 30 + name.length + size;
  }
  const csize = central.reduce((s, x) => s + x.byteLength, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, csize, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, e], { type: 'application/zip' });
}

/* ---------- その他 ---------- */
let toastTimer;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3000);
}
function onlineBadge() {
  const b = $('online-badge');
  b.textContent = navigator.onLine ? 'オンライン' : 'オフライン';
  b.classList.toggle('off', !navigator.onLine);
  if (navigator.onLine) drawMap();
}
addEventListener('online', onlineBadge);
addEventListener('offline', onlineBadge);
$('target-acc').addEventListener('change', () => { localStorage.targetAcc = $('target-acc').value; renderGPS(); });

(async function init() {
  if (localStorage.targetAcc) $('target-acc').value = localStorage.targetAcc;
  $('f-date').value = todayStr();
  db = await openDB();
  if (navigator.storage?.persist) navigator.storage.persist(); // 端末の自動削除を防ぐ
  await refresh();
  resetForm();
  onlineBadge();
  startGPS();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
})();
