'use strict';
/* =========================================================
   Hunt Map v2: map, wind, pins, property lines, trail cameras,
   activity charts, game plan, offline.
   ========================================================= */

/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const rad = Math.PI / 180;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ls = {
  get(k, d) { try { const v = localStorage.getItem('hm.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('hm.' + k, JSON.stringify(v)); } catch (e) {} }
};
const fmtT = d => d ? new Date(d).toLocaleTimeString([], {hour:'numeric', minute:'2-digit'}) : '—';
const fmtH = d => new Date(d).toLocaleTimeString([], {hour:'numeric'}).replace(/\s/g,'').replace(':00','').toLowerCase();
const fmtHr = h => (h % 12 || 12) + (h < 12 ? 'a' : 'p');
const fmtDate = d => new Date(d).toLocaleDateString([], {weekday:'short', month:'short', day:'numeric'});
const fmtDur = ms => { const m = Math.round(Math.abs(ms) / 60000); return m >= 60 ? `${Math.floor(m/60)}h ${m%60}m` : `${m}m`; };
const DIRS = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
const DIR8 = ['N','NE','E','SE','S','SW','W','NW'];
const card = deg => DIRS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
const sector8 = deg => Math.round((((deg % 360) + 360) % 360) / 45) % 8;
const angDiff = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
let toastT;
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => t.style.display = 'none', ms); }
function dest(lat, lon, brg, meters) {
  const R = 6371000, d = meters / R, b = brg * rad, p1 = lat * rad, l1 = lon * rad;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [p2 / rad, l2 / rad];
}
function distBrg(a, b) {
  const p1 = a[0]*rad, p2 = b[0]*rad, dp = p2 - p1, dl = (b[1]-a[1])*rad;
  const h = Math.sin(dp/2)**2 + Math.cos(p1)*Math.cos(p2)*Math.sin(dl/2)**2;
  const m = 2 * 6371000 * Math.asin(Math.sqrt(h));
  const y = Math.sin(dl)*Math.cos(p2), x = Math.cos(p1)*Math.sin(p2) - Math.sin(p1)*Math.cos(p2)*Math.cos(dl);
  return {m, brg: (Math.atan2(y, x) / rad + 360) % 360};
}
const distTxt = m => m < 1609 ? `${Math.round(m * 1.09361)} yd` : `${(m / 1609.34).toFixed(2)} mi`;
function arrowG(toDeg, color = '#f26b1d') {
  return `<g transform="rotate(${toDeg} 50 50)"><path d="M50 8 L72 52 L56 46 L56 92 L44 92 L44 46 L28 52 Z" fill="${color}" stroke="#000" stroke-opacity=".35" stroke-width="2"/></g>`;
}
const arrowSVG = (toDeg, color) => `<svg viewBox="0 0 100 100">${arrowG(toDeg, color)}</svg>`;
const PHASES = ['New moon','Waxing crescent','First quarter','Waxing gibbous','Full moon','Waning gibbous','Last quarter','Waning crescent'];
const PHASE_SHORT = ['New','Wax cres','1st qtr','Wax gib','Full','Wan gib','Last qtr','Wan cres'];
const phaseIdx = f => Math.round(f * 8) % 8;
const hereLatLon = () => S.me || [map.getCenter().lat, map.getCenter().lng];

/* ---------- IndexedDB (parcels, photos) ---------- */
let _db;
function db() {
  return _db ||= new Promise((res, rej) => {
    const r = indexedDB.open('huntmap', 2);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
      if (!d.objectStoreNames.contains('photos')) d.createObjectStore('photos', {keyPath: 'id'});
      if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs');
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
function idbReq(store, mode, fn) {
  return db().then(d => new Promise((res, rej) => {
    const t = d.transaction(store, mode); let out;
    const r = fn(t); if (r && 'onsuccess' in r) r.onsuccess = () => out = r.result;
    t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  }));
}
const kvGet = k => idbReq('kv', 'readonly', t => t.objectStore('kv').get(k));
const kvSet = (k, v) => idbReq('kv', 'readwrite', t => { t.objectStore('kv').put(v, k); });
const photosAll = () => idbReq('photos', 'readonly', t => t.objectStore('photos').getAll());
const photoPutMeta = p => idbReq('photos', 'readwrite', t => { t.objectStore('photos').put(p); });
const blobGet = id => idbReq('blobs', 'readonly', t => t.objectStore('blobs').get(id));
function photoAdd(meta, blobs) {
  return idbReq(['photos', 'blobs'], 'readwrite', t => { t.objectStore('photos').put(meta); t.objectStore('blobs').put(blobs, meta.id); });
}
function photoDel(ids) {
  return idbReq(['photos', 'blobs'], 'readwrite', t => { ids.forEach(id => { t.objectStore('photos').delete(id); t.objectStore('blobs').delete(id); }); });
}

/* ---------- state ---------- */
const PIN_TYPES_KEYS = ['stand','blind','box','feeder','camera','plot','bed','scrape','rub','trail','water','crossing','gate','truck','sighting','blood','harvest','mineral','hazard','note'];
const S = {
  me: null, acc: null, follow: false,
  wx: ls.get('wx', null), selIdx: null, pinnedHour: false,
  pins: ls.get('pins', []),
  coneFrom: ls.get('coneFrom', 'me'), coneLen: ls.get('coneLen', 200),
  base: ls.get('base2', 'hd'),
  showParcels: ls.get('showParcels', true), showCone: ls.get('showCone', true), showLabels: ls.get('showLabels', true), ownerLabels: ls.get('ownerLabels', true), labelMinAc: ls.get('labelMinAc', 40),
  parcelSets: [], photos: [],
};
// v1 pins used a few type names that no longer exist
S.pins.forEach(p => { if (!PIN_TYPES_KEYS.includes(p.type)) p.type = p.type === 'truck' ? 'truck' : 'note'; });

/* ---------- pin icon set ---------- */
const PIN_TYPES = {
  stand:   {n:'Stand',     c:'#f26b1d', g:'M8 3v18M16 3v18M8 7h8M8 11h8M8 15h8'},
  blind:   {n:'Blind',     c:'#a1773f', g:'M3 20L12 4l9 16zM10 20v-5h4v5'},
  box:     {n:'Box blind', c:'#a1773f', g:'M4 6h16v10H4zM7 9h10M6 16v5M18 16v5'},
  feeder:  {n:'Feeder',    c:'#d6a524', g:'M7 3h10v9H7zM9 12l-3 9M15 12l3 9M12 12v6'},
  camera:  {n:'Camera',    c:'#3b9cf5', g:'M4 7h16v12H4zM9 7l1.5-3h3L15 7M15.5 13a3.5 3.5 0 1 1-7 0a3.5 3.5 0 1 1 7 0'},
  plot:    {n:'Food plot', c:'#43a047', g:'M12 21V10M12 14c-4 0-6-3-6-6c4 0 6 3 6 6M12 12c0-4 2-7 6-7c0 4-2 7-6 7'},
  bed:     {n:'Bedding',   c:'#8e63c9', g:'M3 18c0-5 4-8 9-8s9 3 9 8zM8 10L6 5M16 10l2-5'},
  scrape:  {n:'Scrape',    c:'#b5651d', g:'M8 4c-2.5 3-2.5 9 1 13c1.5-4.5 1-10-1-13zM16 4c2.5 3 2.5 9-1 13c-1.5-4.5-1-10 1-13z'},
  rub:     {n:'Rub',       c:'#8d4a26', g:'M12 22V3M12 3c-3 3-5 6-5 9h10c0-3-2-6-5-9M10 14h4v4h-4z'},
  trail:   {n:'Trail',     c:'#c0a57a', g:'M6 21c0-5 12-5 12-10S10 7 10 3'},
  water:   {n:'Water',     c:'#2aa3c9', g:'M12 3c4 6 6 9 6 12a6 6 0 0 1-12 0c0-3 2-6 6-12z'},
  crossing:{n:'Crossing',  c:'#d9b929', g:'M5 5l14 14M19 5L5 19'},
  gate:    {n:'Gate',      c:'#8f9a94', g:'M3 5v15M21 5v15M3 9h18M3 15h18M3 15L21 9'},
  truck:   {n:'Parking',   c:'#5f7d8c', g:'M2 15V8h11v7M13 11h5l3 3v1h-8M5 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0M15 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0'},
  sighting:{n:'Sighting',  c:'#26a69a', g:'M2 12s4-7 10-7s10 7 10 7s-4 7-10 7S2 12 2 12zM15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0'},
  blood:   {n:'Blood',     c:'#d32f2f', g:'M12 3c4 6 6 9 6 12a6 6 0 0 1-12 0c0-3 2-6 6-12zM12 12v4'},
  harvest: {n:'Harvest',   c:'#e53935', g:'M12 2v6M12 16v6M2 12h6M16 12h6M17 12a5 5 0 1 1-10 0a5 5 0 1 1 10 0'},
  mineral: {n:'Mineral',   c:'#90a4ae', g:'M12 3l8 4v10l-8 4l-8-4V7zM4 7l8 4l8-4M12 11v10'},
  hazard:  {n:'Hazard',    c:'#f2b01e', g:'M12 3L2 21h20zM12 9v6M12 18v.5'},
  note:    {n:'Note',      c:'#6f8796', g:'M5 4h14v16H5zM8 9h8M8 13h8M8 17h5'},
};
const SWATCHES = ['#f26b1d','#e53935','#d6a524','#43a047','#26a69a','#3b9cf5','#8e63c9','#a1773f','#8f9a94','#ffffff'];
function pinSVG(type, color, size = 1) {
  const t = PIN_TYPES[type] || PIN_TYPES.note, c = color || t.c;
  const glyphColor = c.toLowerCase() === '#ffffff' ? '#222' : '#fff';
  return `<svg viewBox="0 0 34 44" style="width:${34*size}px;height:${44*size}px"><path d="M17 43C17 43 3 27.5 3 17a14 14 0 0 1 28 0C31 27.5 17 43 17 43z" fill="${c}" stroke="#fff" stroke-width="2"/>
    <g transform="translate(7 7) scale(.83)" fill="none" stroke="${glyphColor}" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="${t.g}"/></g></svg>`;
}

/* ---------- map + imagery ---------- */
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
const USGS = 'https://basemap.nationalmap.gov/arcgis/rest/services/';
const TILE = {
  esri:  ESRI + 'World_Imagery/MapServer/tile/{z}/{y}/{x}',
  roads: ESRI + 'Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',
  labels:ESRI + 'Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
  usgsImg: USGS + 'USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
  usgsTopo: USGS + 'USGSTopo/MapServer/tile/{z}/{y}/{x}',
};
const BASES = {
  hd:      {name:'Satellite HD', layers:[['esri', 19]], note:'Sharpest. Detail keeps sharpening as you zoom, down to individual trees.'},
  hdroads: {name:'Sat + Roads',  layers:[['esri', 19], ['roads', 19], ['labels', 19]], note:'HD satellite with roads and place names.'},
  topo:    {name:'Topo',         layers:[['usgsTopo', 16]], note:'Contour lines for ridges, saddles, and draws. Saved offline.'},
  usgs:    {name:'USGS Aerial',  layers:[['usgsImg', 16]], note:'Lower detail, but this is the map that is saved for offline use.'},
};
const view = ls.get('view', {c: [32.606, -83.245], z: 15});
/* The map sits in a square as wide as the screen's diagonal, centered on the screen, so it can be
   turned to any angle without bare corners. #map is the visible window; #mapInner is what turns. */
const mapOuter = $('#map'), mapEl = document.createElement('div');
mapEl.id = 'mapInner'; mapOuter.appendChild(mapEl);
function sizeMapInner() {
  const d = Math.ceil(Math.hypot(mapOuter.clientWidth, mapOuter.clientHeight)) + 2;
  Object.assign(mapEl.style, {width: d + 'px', height: d + 'px', marginLeft: -d / 2 + 'px', marginTop: -d / 2 + 'px'});
}
sizeMapInner();
const map = L.map(mapEl, {zoomControl: false, preferCanvas: true, renderer: L.canvas({padding: 0}), maxZoom: 21, zoomSnap: 0.5, wheelPxPerZoomLevel: 90,
  dragging: false, touchZoom: false}).setView(view.c, view.z); // finger pan/pinch/twist are handled below
// The attribution has to stay readable on the visible screen, not in a corner of the bigger turning square.
mapOuter.appendChild(map.attributionControl.getContainer()); map.attributionControl.getContainer().classList.add('attr-fixed');

/* ---------- turning the map: one finger pans, two fingers pinch-zoom and twist ---------- */
let mapRot = 0; // degrees clockwise from north-up
const D2R = Math.PI / 180;
// How much bigger the turning square is than the screen, per side; used so fitting and popups aim at the visible part.
const extraPad = () => { const s = map.getSize(); return L.point(Math.max(0, (s.x - mapOuter.clientWidth) / 2), Math.max(0, (s.y - mapOuter.clientHeight) / 2)); };
function setRot(deg) {
  mapRot = ((deg % 360) + 540) % 360 - 180;
  mapEl.style.setProperty('--rot', mapRot + 'deg');
  const ta = $('#topArrow'); if (ta) ta.style.transform = mapRot ? `rotate(${mapRot}deg)` : '';
  const bn = $('#bNorth'); if (bn) { bn.style.display = Math.abs(mapRot) > 0.5 ? '' : 'none'; bn.querySelector('svg').style.transform = `rotate(${mapRot}deg)`; }
}
// A finger on the screen -> a point on the (possibly turned) map.
function screenToCont(cx, cy) {
  const r = mapOuter.getBoundingClientRect(), s = map.getSize(), a = mapRot * D2R, vx = cx - r.left - r.width / 2, vy = cy - r.top - r.height / 2;
  return L.point(s.x / 2 + vx * Math.cos(a) + vy * Math.sin(a), s.y / 2 - vx * Math.sin(a) + vy * Math.cos(a));
}
map.mouseEventToContainerPoint = e => { const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]) || e; return screenToCont(t.clientX, t.clientY); };
// Markers (pins, names) and popups stay upright: each turns back around its own anchor point.
const _initIcon = L.Marker.prototype._initIcon;
L.Marker.prototype._initIcon = function () { _initIcon.call(this); const el = this._icon;
  if (el) { el.style.setProperty('--ox', -(parseFloat(el.style.marginLeft) || 0) + 'px'); el.style.setProperty('--oy', -(parseFloat(el.style.marginTop) || 0) + 'px'); } };
const _popLayout = L.Popup.prototype._initLayout;
L.Popup.prototype._initLayout = function () { _popLayout.call(this); const c = this._container, w = document.createElement('div');
  w.className = 'popup-rot'; while (c.firstChild) w.appendChild(c.firstChild); c.appendChild(w); };
const _fitBounds = map.fitBounds.bind(map);
map.fitBounds = (b, o = {}) => { const ex = extraPad(), pad = L.point(o.padding || [0, 0]);
  return _fitBounds(b, Object.assign({}, o, {padding: null, paddingTopLeft: L.point(o.paddingTopLeft || pad).add(ex), paddingBottomRight: L.point(o.paddingBottomRight || pad).add(ex)})); };
const _adjustPan = L.Popup.prototype._adjustPan;
L.Popup.prototype._adjustPan = function () {
  if (mapRot) return; // turned map: fitPopupOnScreen below does this in screen terms
  const o = this.options, tl = o.autoPanPaddingTopLeft, br = o.autoPanPaddingBottomRight, ex = extraPad(), base = L.point(o.autoPanPadding || [5, 5]);
  o.autoPanPaddingTopLeft = L.point(tl || base).add(ex); o.autoPanPaddingBottomRight = L.point(br || base).add(ex);
  try { return _adjustPan.apply(this, arguments); } finally { o.autoPanPaddingTopLeft = tl; o.autoPanPaddingBottomRight = br; }
};

// Slide the map so an open popup is fully on screen, measured where it really appears (works at any angle).
function fitPopupOnScreen(popup) {
  const el = popup && popup._container && popup._container.querySelector('.popup-rot'); if (!el || !mapRot) return;
  const r = el.getBoundingClientRect(), v = mapOuter.getBoundingClientRect(), top = ($('#searchWrap')?.getBoundingClientRect().bottom || v.top) + 8;
  const box = {l: v.left + 8, r: v.right - 70, t: top, b: v.bottom - 8};
  let dx = 0, dy = 0;
  if (r.left < box.l) dx = box.l - r.left; else if (r.right > box.r) dx = Math.max(box.r - r.right, box.l - r.left);
  if (r.top < box.t) dy = box.t - r.top; else if (r.bottom > box.b) dy = Math.max(box.b - r.bottom, box.t - r.top);
  if (!dx && !dy) return;
  const a = mapRot * D2R, u = L.point(dx * Math.cos(a) + dy * Math.sin(a), -dx * Math.sin(a) + dy * Math.cos(a));
  map.panBy(u.multiplyBy(-1), {animate: true, duration: 0.25});
}
map.on('popupopen', e => setTimeout(() => fitPopupOnScreen(e.popup), 60));
const ptrs = new Map(); let gest = null, inertia = null;
/* Shapes drawn on the map canvas mid-drag land where the map was when the drag began (they snap back on release),
   so GPS-driven redraws like the wind cone wait until the fingers are done. */
const afterGestureQ = new Set();
const gesturing = () => !!((gest && gest.moved) || inertia);
function afterGesture(fn) { if (gesturing()) afterGestureQ.add(fn); else fn(); }
function flushAfterGesture() { const fs = [...afterGestureQ]; afterGestureQ.clear(); fs.forEach(f => { try { f(); } catch (e) {} }); }
const ptsMid = ps => ({x: ps.reduce((a, p) => a + p.x, 0) / ps.length, y: ps.reduce((a, p) => a + p.y, 0) / ps.length});
const ptsDist = ps => Math.hypot(ps[1].x - ps[0].x, ps[1].y - ps[0].y);
const ptsAng = ps => Math.atan2(ps[1].y - ps[0].y, ps[1].x - ps[0].x) / D2R;
const twistDiff = (a, b) => ((a - b) % 360 + 540) % 360 - 180;
// (Re)anchor the gesture: the map spot under the fingers' midpoint stays under it from here on.
function anchorGesture() {
  const ps = [...ptrs.values()], m = ptsMid(ps), prev = gest;
  gest = {ll: map.containerPointToLatLng(screenToCont(m.x, m.y)), z: map.getZoom(), rot: mapRot, n: ps.length,
    d: ps.length > 1 ? ptsDist(ps) : 0, a: ps.length > 1 ? ptsAng(ps) : 0, twisting: false,
    moved: prev ? prev.moved : false, zoomed: prev ? prev.zoomed : false, hist: [], cur: prev ? prev.cur : null};
}
function placeAt(m, z) {
  const r = mapOuter.getBoundingClientRect(), a = mapRot * D2R, vx = m.x - r.left - r.width / 2, vy = m.y - r.top - r.height / 2;
  const u = L.point(vx * Math.cos(a) + vy * Math.sin(a), -vx * Math.sin(a) + vy * Math.cos(a));
  const c = map.unproject(map.project(gest.ll, z).subtract(u), z);
  map._move(c, z, {pinch: true, round: false});
  gest.cur = {c, z};
  // A long pinch otherwise shows the starting pictures and property lines blown up 16-30x, which costs iPhone
  // a lot of graphics memory. Every 2 zoom levels, redraw everything at the current zoom and carry on.
  // Zooming out only shrinks things, so no settle is needed (it just did heavy redraws mid-gesture).
  if (settleZ == null || z < settleZ) settleZ = z;
  else if (z - settleZ >= 2 && now0() - lastSettle > 500) { settleZ = z; lastSettle = now0(); map._moveEnd(true); map._moveStart(true, false); }
  // Re-pick and re-fit the property names while the fingers are still moving, not only after they lift.
  // Skipped while zooming fast (names would be gone a moment later anyway); slow pinches, pans and twists still update.
  const now = performance.now(), dz = Math.abs(z - (gest.lastZ ?? z)); gest.lastZ = z;
  if (now - lastLiveLabels > 300 && dz < 0.04) { lastLiveLabels = now; try { renderOwnerLabels(); } catch (e) {} }
}
let lastLiveLabels = 0, pendingPlace = null, placeRaf = 0, settleZ = null, lastSettle = 0; const now0 = () => performance.now();
function endGesture() {
  const g = gest; gest = null; settleZ = null;
  if (!g || !g.moved || !g.cur) { flushAfterGesture(); return; }
  map.once('moveend', () => setTimeout(flushAfterGesture, 0));
  if (Math.abs(mapRot) < 4) setRot(0); // close to north: snap to it
  const z = map._limitZoom(g.cur.z);
  if (g.zoomed && Math.abs(z - map.getZoom()) > 1e-6 && map._zoomAnimated) map._animateZoom(g.cur.c, z, true, map.options.zoomSnap);
  else map._moveEnd(true);
  map.fire('dragend');
}
function stopInertia() { if (inertia) { cancelAnimationFrame(inertia.raf); inertia = null; endGesture(); } }
mapOuter.addEventListener('pointerdown', e => {
  if (e.target.closest('.leaflet-popup, .leaflet-control, .attr-fixed') || (e.pointerType === 'mouse' && e.button !== 0)) return;
  stopInertia();
  if (!ptrs.size) map._stop();
  ptrs.set(e.pointerId, {x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY});
  anchorGesture();
});
window.addEventListener('pointermove', e => {
  const p = ptrs.get(e.pointerId); if (!p || !gest) return;
  p.x = e.clientX; p.y = e.clientY;
  const ps = [...ptrs.values()], m = ptsMid(ps);
  if (!gest.moved) { // small wiggles stay taps
    if (!ps.some(q => Math.hypot(q.x - q.x0, q.y - q.y0) > 5)) return;
    gest.moved = true; map._moveStart(true, false); map.fire('dragstart');
    anchorGesture(); // start from where the fingers are now, so the map doesn't jump by the 5px
    return;
  }
  let z = gest.z;
  if (gest.n > 1 && ps.length > 1) {
    const d = ptsDist(ps), a = ptsAng(ps);
    if (gest.d > 0) { z = gest.z + Math.log2(d / gest.d); if (Math.abs(z - gest.z) > 0.01) gest.zoomed = true; }
    // Turning only starts after a deliberate twist, so an ordinary pinch never tilts the map.
    if (!gest.twisting && Math.abs(twistDiff(a, gest.a)) > 10) { gest.twisting = true; gest.a = a; gest.rot = mapRot; }
    if (gest.twisting) setRot(gest.rot + twistDiff(a, gest.a));
  }
  z = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), z));
  pendingPlace = {m, z};
  if (!placeRaf) placeRaf = requestAnimationFrame(() => { placeRaf = 0; if (pendingPlace && gest) placeAt(pendingPlace.m, pendingPlace.z); pendingPlace = null; });
  const t = performance.now(); gest.hist.push({t, x: m.x, y: m.y}); while (gest.hist.length > 2 && t - gest.hist[0].t > 100) gest.hist.shift();
  e.preventDefault();
}, {passive: false});
function pointerEnd(e) {
  if (!ptrs.has(e.pointerId)) return;
  if (placeRaf) { cancelAnimationFrame(placeRaf); placeRaf = 0; if (pendingPlace && gest) placeAt(pendingPlace.m, pendingPlace.z); pendingPlace = null; }
  ptrs.delete(e.pointerId);
  if (!gest) return;
  if (ptrs.size) { anchorGesture(); return; }
  const h = gest.hist, a = h[0], b = h[h.length - 1];
  // A one-finger flick keeps gliding and slows down, like any map app.
  if (gest.moved && gest.n === 1 && h.length > 1 && b.t - a.t > 0 && performance.now() - b.t < 60) {
    let vx = (b.x - a.x) / (b.t - a.t), vy = (b.y - a.y) / (b.t - a.t);
    if (Math.hypot(vx, vy) > 0.25) {
      let m = {x: b.x, y: b.y}, last = performance.now();
      const step = now => { const dt = Math.min(40, now - last); last = now; const k = Math.pow(0.94, dt / 16);
        vx *= k; vy *= k; m = {x: m.x + vx * dt, y: m.y + vy * dt}; placeAt(m, gest.cur ? gest.cur.z : map.getZoom());
        if (Math.hypot(vx, vy) < 0.03) { inertia = null; endGesture(); } else inertia.raf = requestAnimationFrame(step); };
      inertia = {raf: requestAnimationFrame(step)}; return;
    }
  }
  endGesture();
}
window.addEventListener('pointerup', pointerEnd);
window.addEventListener('pointercancel', pointerEnd);
setRot(view.r || 0);
let baseGroup = L.layerGroup().addTo(map), offlineUnder = null;
function tl(key, nz, extra = {}) {
  return L.tileLayer(TILE[key], Object.assign({
    maxNativeZoom: nz, maxZoom: 21, keepBuffer: 2, updateWhenZooming: true, updateWhenIdle: false, updateInterval: 100,
    attribution: key.startsWith('usgs') ? 'USGS' : 'Esri, Maxar, Earthstar Geographics',
  }, extra));
}
function setBase(k) {
  if (!BASES[k]) k = 'hd';
  S.base = k; ls.set('base2', k);
  baseGroup.clearLayers();
  BASES[k].layers.forEach(([key, nz], i) => { const L1 = tl(key, nz, {zIndex: i + 1}).addTo(baseGroup); if (i === 0 && key === 'esri') watchEsri(L1); });
  esriTrouble = false;
  /* Past a map's real detail, each picture is stretched; at 32x one tile is ~8,000 px wide and iPhone can run out
     of graphics memory and close the app. Allow 4x stretch (2 zoom levels) at most. */
  const cap = Math.min(21, Math.max(...BASES[k].layers.map(l => l[1])) + 2);
  map.setMaxZoom(cap); if (map.getZoom() > cap) map.setZoom(cap);
  $$('#baseSeg button').forEach(b => b.classList.toggle('on', b.dataset.base === k));
  $('#baseNote').textContent = BASES[k].note;
  syncOfflineUnderlay(); updateDlEstimate(); zoomHint();
}
// With no signal, slip the saved USGS aerial underneath so the map never goes blank.
/* The phone often still says "online" with one bar, or right after coming back from the background, so also
   watch the Satellite HD pictures themselves: if they fail, or sit unloaded for 6 seconds, show the saved free
   USGS aerial underneath until Satellite HD loads again. */
let esriTrouble = false, esriWait = null;
function watchEsri(layer) {
  let ok = 0; // pictures that actually arrived since the trouble began
  const trouble = () => { ok = 0; if (!esriTrouble) { esriTrouble = true; syncOfflineUnderlay(); } };
  const recovered = () => { clearTimeout(esriWait); if (esriTrouble) { esriTrouble = false; syncOfflineUnderlay(); } };
  layer.on('tileerror', trouble);
  layer.on('loading', () => { clearTimeout(esriWait); esriWait = setTimeout(trouble, 6000); });
  // "load" also fires when every picture failed, so only real arrivals end the fallback.
  layer.on('tileload', () => { ok++; if (esriTrouble && ok >= 4) recovered(); }); // a few quick pictures don't prove the rest aren't stuck
  layer.on('load', () => { if (!esriTrouble) clearTimeout(esriWait); else if (ok > 0) recovered(); });
}
function syncOfflineUnderlay() {
  const need = (!navigator.onLine || esriTrouble) && (S.base === 'hd' || S.base === 'hdroads');
  if (need && !offlineUnder) { offlineUnder = tl('usgsImg', 16, {zIndex: 0}); offlineUnder.addTo(map); offlineUnder.bringToBack(); }
  if (!need && offlineUnder) { map.removeLayer(offlineUnder); offlineUnder = null; }
}
function zoomHint() { try { zoomHint_(); } catch (e) {} }
function zoomHint_() {
  const z = map.getZoom(), el = $('#zoomHint');
  const nz = Math.max(...BASES[S.base].layers.map(l => l[1]));
  const b = map.getBounds(), needZoom = S.showParcels && PARCEL_SOURCES.find(src => !LIVE[src.id]?.done && bboxHits(b, src.bbox) && z < src.minZoom);
  if (z > nz + 0.5) { el.textContent = `Max detail for ${BASES[S.base].name}. Try Satellite HD.`; el.style.display = 'block'; }
  else if (needZoom) {
    // Some of the county may already be on the phone from earlier browsing; say why the rest is missing.
    el.textContent = LIVE[needZoom.id]?.feat.size
      ? `Showing parts of ${needZoom.name} you've viewed. Zoom in for more, or save the whole county in More.`
      : `Zoom in to load ${needZoom.name} property lines`;
    el.style.display = 'block';
  }
  else if (S.showParcels && z >= 12 && (() => { const c = countyOf(map.getCenter().lat, map.getCenter().lng); const ctr = map.getCenter(), mine = PARCEL_SOURCES.filter(s => s.custom && inGeorgia(s.bbox) && s.bbox && ctr.lng > s.bbox[0] && ctr.lng < s.bbox[2] && ctr.lat > s.bbox[1] && ctr.lat < s.bbox[3]);
    if (!c || srcForCounty(c)) return false;
    if (mine.length) { const bad = mine.find(s => LIVE[s.id]?.err); return bad ? (el.textContent = `Your added ${bad.name} layer isn't loading. See More.`) : (z < Math.min(...mine.map(s => s.minZoom)) && (el.textContent = 'Zoom in to load your added property lines')); }
    return el.textContent = `No free property lines for ${c.n} County yet`; })()) el.style.display = 'block';
  else el.style.display = 'none';
}
map.on('moveend', () => zoomHint());
// Thousands of parcel outlines are unreadable and heavy when zoomed far out, so hide them below zoom 11.
const PARCEL_MIN_Z = 12; // farther out, lines are too dense to read and costly to draw
function syncParcelVisibility() { try { syncParcelVisibility_(); } catch (e) {} }
function syncParcelVisibility_() {
  const want = S.showParcels && map.getZoom() >= PARCEL_MIN_Z;
  if (want && !map.hasLayer(parcelLayer)) { parcelLayer.addTo(map); cullSoon(); }
  if (!want && map.hasLayer(parcelLayer)) map.removeLayer(parcelLayer);
}
map.on('zoomend', () => syncParcelVisibility());
map.on('zoomend', () => { zoomHint(); $('#map').classList.toggle('nolabels', !S.showLabels || map.getZoom() < 15); });
map.on('moveend', () => { const c = map.getCenter(); ls.set('view', {c: [c.lat, c.lng], z: map.getZoom(), r: mapRot}); updateDlEstimate(); });
function resetNorth() {
  const from = mapRot, t0 = performance.now();
  const step = now => { const k = Math.min(1, (now - t0) / 300), e = 1 - Math.pow(1 - k, 3); setRot(from * (1 - e)); if (k < 1) requestAnimationFrame(step); else { setRot(0); map.fire('moveend'); } };
  requestAnimationFrame(step);
}
$('#bNorth').onclick = resetNorth;
$('#topArrow').addEventListener('click', () => { if (mapRot) resetNorth(); });
map.on('dragstart', () => { if (S.follow) { S.follow = false; $('#bLocate').classList.remove('on'); } });
map.on('click', () => { $('#layerMenu').style.display = 'none'; });

const coneLayer = L.layerGroup().addTo(map);
const pinLayer = L.layerGroup().addTo(map);
const parcelLayer = L.layerGroup();
let meMarker = null, accCircle = null;

/* ---------- GPS ---------- */
function startGPS() {
  if (!('geolocation' in navigator)) return;
  navigator.geolocation.watchPosition(pos => {
    const first = !S.me;
    S.me = [pos.coords.latitude, pos.coords.longitude]; S.acc = pos.coords.accuracy;
    if (!meMarker) {
      meMarker = L.marker(S.me, {icon: L.divIcon({className: '', html: '<div class="me"></div>', iconSize: [20, 20]}), interactive: false, zIndexOffset: 2000}).addTo(map);
      accCircle = L.circle(S.me, {radius: S.acc, color: '#3b9cf5', weight: 1, fillOpacity: .08, interactive: false}).addTo(map);
    } else { meMarker.setLatLng(S.me); const me = S.me, acc = S.acc; afterGesture(() => accCircle.setLatLng(me).setRadius(acc)); }
    if (S.follow && !gesturing()) map.panTo(S.me);
    if (first && (!S.wx || distBrg(S.me, [S.wx.lat, S.wx.lon]).m > 8000)) refreshWx(false);
    afterGesture(drawCone); updateParcelHere();
  }, err => { if (err.code === 1) toast('Location is off. The map still works without your GPS dot.'); },
  {enableHighAccuracy: true, maximumAge: 5000, timeout: 30000});
}
$('#bLocate').onclick = () => {
  if (!S.me) { toast('Waiting for GPS…'); S.follow = true; $('#bLocate').classList.add('on'); return; }
  S.follow = !S.follow; $('#bLocate').classList.toggle('on', S.follow);
  if (S.follow) map.setView(S.me, Math.max(map.getZoom(), 17));
};

/* ---------- weather (Open-Meteo) ---------- */
function parseLocal(t, off) { const [d, h] = t.split('T'); const [Y, M, D] = d.split('-').map(Number); const [hh, mm] = h.split(':').map(Number); return Date.UTC(Y, M-1, D, hh, mm) - off * 1000; }
async function refreshWx(manual) {
  const at = hereLatLon();
  if (!navigator.onLine) { if (manual) toast('No signal: showing the saved forecast'); renderWx(); return; }
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${at[0].toFixed(4)}&longitude=${at[1].toFixed(4)}` +
    `&hourly=temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,precipitation_probability,pressure_msl,cloud_cover` +
    `&wind_speed_unit=mph&temperature_unit=fahrenheit&timezone=auto&past_days=1&forecast_days=5`;
  try {
    const r = await fetch(u); if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json(), h = j.hourly, off = j.utc_offset_seconds || 0;
    S.wx = {lat: at[0], lon: at[1], fetchedAt: Date.now(), hours: h.time.map((t, i) => ({
      t: parseLocal(t, off), temp: h.temperature_2m[i], ws: h.wind_speed_10m[i], wd: h.wind_direction_10m[i], wg: h.wind_gusts_10m[i],
      pop: h.precipitation_probability[i], p: h.pressure_msl[i], cc: h.cloud_cover[i]}))};
    ls.set('wx', S.wx);
    if (manual) toast('Forecast updated');
  } catch (e) { if (manual) toast('Could not reach the weather service'); }
  renderWx();
}
function nowIdx() { if (!S.wx) return -1; const n = Date.now(); let k = -1; S.wx.hours.forEach((h, i) => { if (h.t <= n) k = i; }); return k; }
function selIdx() { return (S.pinnedHour && S.selIdx != null) ? S.selIdx : nowIdx(); }
function curHour() { const i = selIdx(); return S.wx && i >= 0 ? S.wx.hours[i] : null; }
function legalWindow(day, lat, lon) { const d = new Date(day); d.setHours(12, 0, 0, 0); const t = SunCalc.getTimes(d, lat, lon); return {start: +t.sunrise - 30*60000, end: +t.sunset + 30*60000, sunrise: +t.sunrise, sunset: +t.sunset}; }
function isLegal(ms, lat, lon) { const w = legalWindow(ms, lat, lon); return ms >= w.start && ms <= w.end; }
function vecMean(dirs) { let x = 0, y = 0; dirs.forEach(d => { x += Math.cos(d*rad); y += Math.sin(d*rad); }); return (Math.atan2(y, x) / rad + 360) % 360; }

function renderWx() {
  renderTop(); afterGesture(drawCone);
  const body = $('#wxBody'); if (!body) return;
  if (!S.wx) { body.innerHTML = `<div class="card muted">${navigator.onLine ? 'Loading forecast…' : 'No signal and no saved forecast yet. Open the app once with signal.'}</div>` + sunMoonHTML(); return; }
  const ni = nowIdx(), si = selIdx(), h = S.wx.hours[si] || S.wx.hours[0];
  const age = Date.now() - S.wx.fetchedAt, last = S.wx.hours[S.wx.hours.length - 1].t;
  // compass
  let html = `<div class="card"><div class="compass"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="46" fill="#0b0f0d" stroke="#2f3934" stroke-width="2"/>
    ${['N','E','S','W'].map((d, i) => `<text x="${50 + 38*Math.sin(i*90*rad)}" y="${50 - 38*Math.cos(i*90*rad) + 4}" text-anchor="middle" fill="#9aa69f" font-size="11" font-weight="700">${d}</text>`).join('')}
    <g transform="translate(20 20) scale(.6)">${arrowG((h.wd + 180) % 360)}</g></svg>
    <div><div class="small muted">${S.pinnedHour ? fmtDate(h.t) + ' ' + fmtH(h.t) : 'Right now'}</div>
    <div class="big">${card(h.wd)} ${Math.round(h.ws)} <span style="font-size:15px">mph</span></div>
    <div class="muted">Gusts ${Math.round(h.wg)} · ${Math.round(h.temp)}°F</div>
    <div class="small">Scent drifts <b>${card((h.wd + 180) % 360)}</b></div></div></div></div>`;
  // detail
  const nxt = S.wx.hours.slice(si, si + 5); let worst = null;
  nxt.forEach(x => { const df = angDiff(x.wd, h.wd); if (!worst || df > worst.df) worst = {df, x}; });
  const p3 = S.wx.hours[si - 3]; let pt = '—';
  if (p3) { const dp = h.p - p3.p; pt = `${(h.p / 33.8639).toFixed(2)} inHg, ${Math.abs(dp) < 0.7 ? 'steady' : dp > 0 ? 'rising ▲' : 'falling ▼'}`; }
  html += `<div class="card"><div class="kv"><div>Pressure</div><div>${pt}</div><div>Clouds / rain</div><div>${h.cc}% · ${h.pop ?? 0}% chance</div></div>
    <div style="margin-top:6px">${worst && worst.df >= 45 ? `<span class="warn">⚠ Wind swings ${card(h.wd)} → ${card(worst.x.wd)} by ${fmtH(worst.x.t)}</span>` : '<span class="good">Direction holds steady for the next 4 hours</span>'}</div>
    ${h.ws < 4 ? '<div class="warn small">Under 4 mph, wind swirls. The cone is drawn wider.</div>' : ''}</div>`;
  // hourly strip
  html += `<div class="row" style="justify-content:space-between;margin-bottom:6px"><b>Hourly</b><span class="small muted">Updated ${fmtDur(age)} ago${navigator.onLine ? '' : '<span class="badge">OFFLINE</span>'} · saved through ${fmtDate(last)}</span></div><div id="hourly">`;
  const start = Math.max(0, ni), end = Math.min(S.wx.hours.length, start + 60);
  for (let i = start; i < end; i++) {
    const x = S.wx.hours[i], dark = !isLegal(x.t, S.wx.lat, S.wx.lon);
    const day = (i === start || new Date(x.t).getHours() === 0) ? new Date(x.t).toLocaleDateString([], {weekday: 'short'}) : '&nbsp;';
    html += `<div class="hr${dark ? ' dark' : ''}${i === si ? ' sel' : ''}" data-i="${i}"><div class="small muted">${day}</div><div class="t">${i === ni ? 'Now' : fmtH(x.t)}</div>
      ${arrowSVG((x.wd + 180) % 360)}<div><b>${card(x.wd)}</b> ${Math.round(x.ws)}</div><div class="muted">g${Math.round(x.wg)}</div><div>${Math.round(x.temp)}°</div><div class="muted">${x.pop ? x.pop + '%' : '&nbsp;'}</div></div>`;
  }
  html += `</div><div class="small muted" style="margin:0 0 12px">Dark hours are outside legal light. Tap an hour to show its scent cone on the map.</div>`;
  // daily
  const days = {}; S.wx.hours.filter(x => x.t >= Date.now() - 3600000).forEach(x => { const k = new Date(x.t).toDateString(); (days[k] ||= []).push(x); });
  html += '<div class="days">' + Object.values(days).slice(0, 4).map(arr => {
    const am = arr.filter(x => { const hh = new Date(x.t).getHours(); return hh >= 6 && hh <= 9; });
    const pm = arr.filter(x => { const hh = new Date(x.t).getHours(); return hh >= 15 && hh <= 18; });
    return `<div><b>${new Date(arr[0].t).toLocaleDateString([], {weekday: 'short'})}</b><div>${Math.round(Math.max(...arr.map(x => x.temp)))}° / ${Math.round(Math.min(...arr.map(x => x.temp)))}°</div>
      <div class="muted">AM ${am.length ? card(vecMean(am.map(x => x.wd))) : '—'}</div><div class="muted">PM ${pm.length ? card(vecMean(pm.map(x => x.wd))) : '—'}</div><div class="muted">${Math.max(...arr.map(x => x.pop || 0))}% rain</div></div>`;
  }).join('') + '</div>';
  html += `<div class="card small muted" style="margin-top:12px">Thermals: early and late in the day, scent tends to sink downhill. Once the sun warms the slopes it tends to lift uphill.</div>`;
  html += sunMoonHTML();
  body.innerHTML = html;
  const box = $('#hourly');
  box.querySelectorAll('.hr').forEach(el => el.onclick = () => { S.selIdx = +el.dataset.i; S.pinnedHour = S.selIdx !== nowIdx(); renderWx(); });
  const selEl = box.querySelector('.sel'); if (selEl) box.scrollLeft = selEl.offsetLeft - box.offsetLeft - 70;
}
$('#bWxRefresh').onclick = () => refreshWx(true);

function moonDay(day, lat, lon) {
  const d0 = new Date(day); d0.setHours(0, 0, 0, 0);
  const mt = SunCalc.getMoonTimes(d0, lat, lon);
  let hi = null, lo = null;
  for (let m = 0; m <= 1440; m += 5) { const t = new Date(+d0 + m*60000); const a = SunCalc.getMoonPosition(t, lat, lon).altitude; if (!hi || a > hi.a) hi = {a, t}; if (!lo || a < lo.a) lo = {a, t}; }
  return {rise: mt.rise, set: mt.set, over: hi.t, under: lo.t, ill: SunCalc.getMoonIllumination(new Date(+d0 + 12*3600000))};
}
/* ---------- small animated icons for the sun & moon rows ---------- */
// Moon drawn in the real phase for that day: lit side right while waxing, left while waning (northern sky).
function moonPhaseSVG(phase, frac) {
  const c = 12, r = 8, k = Math.min(1, Math.max(0, frac)), waxing = phase < 0.5;
  const rx = (r * Math.abs(2 * k - 1)).toFixed(2), sLit = waxing ? 1 : 0, sTerm = k > 0.5 ? sLit : 1 - sLit;
  const lit = k < 0.02 ? '' : k > 0.98 ? `<circle cx="${c}" cy="${c}" r="${r}" class="mn-lit"/>`
    : `<path class="mn-lit" d="M${c} ${c - r}A${r} ${r} 0 0 ${sLit} ${c} ${c + r}A${rx} ${r} 0 0 ${sTerm} ${c} ${c - r}Z"/>`;
  return `<svg viewBox="0 0 24 24" class="wi wi-moon"><circle cx="${c}" cy="${c}" r="${r + 2.5}" class="mn-glow"/><circle cx="${c}" cy="${c}" r="${r}" class="mn-dark"/>${lit}</svg>`;
}
const hoof = cls => `<svg viewBox="0 0 24 24" class="wi ${cls}"><g class="hf"><path d="M11.1 2.2C7.9 5.6 6.2 10.4 6.9 14.9c.4 2.7 2.1 4.5 4.2 3.9z"/><path d="M12.9 2.2c3.2 3.4 4.9 8.2 4.2 12.7-.4 2.7-2.1 4.5-4.2 3.9z"/><circle cx="8.2" cy="21.4" r="1.3"/><circle cx="15.8" cy="21.4" r="1.3"/></g></svg>`;
const WICON = {
  legal: `<svg viewBox="0 0 24 24" class="wi wi-legal"><circle cx="12" cy="12" r="9" class="rt-pulse"/><circle cx="12" cy="12" r="7"/><path d="M12 2.5v6M12 15.5v6M2.5 12h6M15.5 12h6"/><circle cx="12" cy="12" r="1.1" class="rt-dot"/></svg>`,
  sun: `<svg viewBox="0 0 24 24" class="wi wi-sun"><defs><clipPath id="wiSky"><rect x="0" y="0" width="24" height="17"/></clipPath></defs><g clip-path="url(#wiSky)"><g class="sn-body"><g class="sn-rays"><path d="M12 3.5v2M5.6 8.2l1.4 1.4M18.4 8.2 17 9.6M3.5 14h2M20.5 14h-2"/></g><circle cx="12" cy="15" r="4.6" class="sn-disc"/></g></g><path d="M2 17.5h20" class="hz"/><path d="M6 20.5h12" class="hz hz2"/></svg>`,
  arc: `<svg viewBox="0 0 24 24" class="wi wi-arc"><path d="M3.5 16a8.5 8.5 0 0 1 17 0" class="arc-path"/><path d="M1.5 16.5h21" class="hz"/><defs><clipPath id="wiArcSky"><rect x="0" y="0" width="24" height="16.5"/></clipPath></defs><g clip-path="url(#wiArcSky)"><g class="arc-arm"><circle cx="12" cy="7.5" r="2.4" class="arc-moon"/></g></g></svg>`,
  major: hoof('wi-major'),
  minor: hoof('wi-minor'),
};
const wl = (icon, label) => `<div class="wl">${icon}<span>${label}</span></div>`;
function sunMoonHTML() {
  const at = hereLatLon(); let html = '';
  [0, 1].forEach(k => {
    const d = new Date(); d.setDate(d.getDate() + k); d.setHours(12, 0, 0, 0);
    const w = legalWindow(d, at[0], at[1]), m = moonDay(d, at[0], at[1]);
    const span = (t, mins) => t ? `${fmtT(+t - mins*60000)}–${fmtT(+t + mins*60000)}` : null;
    html += `<div class="card" style="margin-top:12px"><h3>${k === 0 ? 'Today' : 'Tomorrow'} · ${fmtDate(d)}</h3><div class="kv">
      ${wl(WICON.legal, 'Legal light')}<div><b>${fmtT(w.start)} – ${fmtT(w.end)}</b></div>
      ${wl(WICON.sun, 'Sunrise / set')}<div>${fmtT(w.sunrise)} / ${fmtT(w.sunset)}</div>
      ${wl(moonPhaseSVG(m.ill.phase, m.ill.fraction), 'Moon')}<div>${PHASES[phaseIdx(m.ill.phase)]}, ${Math.round(m.ill.fraction * 100)}% lit</div>
      ${wl(WICON.arc, 'Moon over / under')}<div>${fmtT(m.over)} / ${fmtT(m.under)}</div>
      ${wl(WICON.major, 'Solunar majors')}<div>${[span(m.over, 60), span(m.under, 60)].filter(Boolean).join(', ') || '—'}</div>
      ${wl(WICON.minor, 'Solunar minors')}<div>${[span(m.rise, 30), span(m.set, 30)].filter(Boolean).join(', ') || '—'}</div></div></div>`;
  });
  return html + `<div class="small muted">Legal light uses Georgia's deer rule: 30 minutes before sunrise to 30 minutes after sunset. Turkey and migratory birds end at sunset. Solunar evidence is mixed, so use it as a tiebreaker.</div>`;
}

/* ---------- scent cone + top card ---------- */
function coneOrigin() {
  if (S.coneFrom !== 'me') { const p = S.pins.find(p => p.id === S.coneFrom); if (p) return [p.lat, p.lon]; }
  return S.me;
}
function drawCone() {
  coneLayer.clearLayers();
  const h = curHour(), o = coneOrigin();
  if (!S.showCone || !h || !o) return;
  const to = (h.wd + 180) % 360, spread = h.ws < 4 ? 40 : h.ws < 10 ? 22 : 14, len = S.coneLen * 0.9144;
  const pts = [o]; for (let a = -spread; a <= spread; a += 4) pts.push(dest(o[0], o[1], to + a, len)); pts.push(dest(o[0], o[1], to + spread, len));
  L.polygon(pts, {color: '#f26b1d', weight: 1.5, fillColor: '#f26b1d', fillOpacity: .22, interactive: false}).addTo(coneLayer);
  L.polyline([o, dest(o[0], o[1], to, len)], {color: '#f26b1d', weight: 2, dashArray: '6 6', interactive: false}).addTo(coneLayer);
}
function renderTop() {
  const h = curHour();
  if (h) {
    $('#topArrow').innerHTML = `<circle cx="50" cy="50" r="47" fill="#0008" stroke="#2f3934"/><text x="50" y="17" text-anchor="middle" fill="#9aa69f" font-size="13" font-weight="700">N</text>` + arrowG((h.wd + 180) % 360);
    const stale = Date.now() - S.wx.fetchedAt > 3 * 3600000;
    $('#topWind').innerHTML = `${S.pinnedHour ? fmtH(h.t) + ': ' : ''}${card(h.wd)} ${Math.round(h.ws)} mph <span class="muted" style="font-weight:400">g${Math.round(h.wg)} · ${Math.round(h.temp)}°</span>${!navigator.onLine ? '<span class="badge">OFFLINE</span>' : stale ? '<span class="badge">OLD</span>' : ''}`;
  } else { $('#topArrow').innerHTML = ''; $('#topWind').textContent = navigator.onLine ? 'Wind: loading…' : 'Wind: no saved forecast'; }
  const at = hereLatLon(), now = Date.now(), w = legalWindow(now, at[0], at[1]);
  let txt;
  if (now < w.start) txt = `Legal light in ${fmtDur(w.start - now)} (${fmtT(w.start)})`;
  else if (now <= w.end) txt = `Legal light ends ${fmtT(w.end)} (${fmtDur(w.end - now)} left)`;
  else txt = `Tomorrow's legal light ${fmtT(legalWindow(now + 86400000, at[0], at[1]).start)}`;
  $('#topLegal').textContent = '⏱ ' + txt;
}
$('#top').onclick = () => showPage('weather');

/* ---------- pins ---------- */
function savePins() { ls.set('pins', S.pins); }
function pinIcon(p) {
  return L.divIcon({className: '', html: `<div class="mk${S.coneFrom === p.id ? ' sel' : ''}">${pinSVG(p.type, p.color)}${p.name ? `<div class="mk-label">${esc(p.name)}</div>` : ''}</div>`,
    iconSize: [34, 44], iconAnchor: [17, 43], popupAnchor: [0, -38]});
}
const pinMarkers = {};
function renderPins() {
  pinLayer.clearLayers();
  S.pins.forEach(p => {
    const m = L.marker([p.lat, p.lon], {icon: pinIcon(p), draggable: false}).addTo(pinLayer);
    m.bindPopup(() => pinPopup(p), {autoPanPaddingTopLeft: [10, 100]});
    pinMarkers[p.id] = m;
  });
  renderPinList();
}
function pinPopup(p) {
  const el = document.createElement('div'); el.className = 'pop';
  const db_ = S.me ? distBrg(S.me, [p.lat, p.lon]) : null;
  const camPhotos = p.type === 'camera' ? S.photos.filter(x => x.cam === p.id).length : 0;
  el.innerHTML = `<div class="row" style="gap:10px">${pinSVG(p.type, p.color, .8)}<div style="flex:1"><select class="ptype" style="width:100%">${Object.entries(PIN_TYPES).map(([k, t]) => `<option value="${k}"${k === p.type ? ' selected' : ''}>${t.n}</option>`).join('')}</select></div></div>
    <label>Name</label><input class="pname" value="${esc(p.name)}" placeholder="e.g. Creek bottom ladder">
    <label>Color</label><div class="swatches">${SWATCHES.map(c => `<div class="sw${(p.color || PIN_TYPES[p.type].c) === c ? ' on' : ''}" data-c="${c}" style="background:${c}"></div>`).join('')}</div>
    <label>Notes</label><textarea class="pnotes" rows="2" placeholder="Best wind, sign, dates…">${esc(p.notes)}</textarea>
    <div class="small muted" style="margin:6px 0">${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}${db_ ? ` · ${distTxt(db_.m)} ${card(db_.brg)} of you` : ''}</div>
    ${p.type === 'camera' ? `<button class="btn primary pcam" style="width:100%;margin-bottom:6px">📷 Photos (${camPhotos})</button>` : ''}
    <div class="row"><button class="btn pcone">${S.coneFrom === p.id ? 'Cone: me' : 'Cone here'}</button><button class="btn pmove">Move</button><button class="btn pdel">Delete</button></div>`;
  const redraw = () => { pinMarkers[p.id]?.setIcon(pinIcon(p)); renderPinList(); };
  el.querySelector('.ptype').onchange = e => { p.type = e.target.value; p.color = null; savePins(); redraw(); map.closePopup(); setTimeout(() => pinMarkers[p.id].openPopup(), 50); };
  el.querySelector('.pname').oninput = e => { p.name = e.target.value; savePins(); redraw(); };
  el.querySelector('.pnotes').oninput = e => { p.notes = e.target.value; savePins(); };
  el.querySelectorAll('.sw').forEach(s => s.onclick = () => { p.color = s.dataset.c; savePins(); redraw(); el.querySelectorAll('.sw').forEach(x => x.classList.toggle('on', x === s)); el.querySelector('svg').outerHTML = pinSVG(p.type, p.color, .8); });
  el.querySelector('.pcam')?.addEventListener('click', () => { map.closePopup(); openCamera(p.id); });
  el.querySelector('.pcone').onclick = () => { S.coneFrom = S.coneFrom === p.id ? 'me' : p.id; ls.set('coneFrom', S.coneFrom); renderPins(); drawCone(); map.closePopup(); if (!curHour()) toast('No forecast saved yet'); };
  el.querySelector('.pmove').onclick = () => { map.closePopup(); map.setView([p.lat, p.lon]); startDrop(p.type, p); };
  let armed = false;
  el.querySelector('.pdel').onclick = e => {
    if (!armed) { armed = true; e.target.textContent = camPhotos ? `Delete + ${camPhotos} photos?` : 'Tap again'; e.target.style.background = '#5a1d18'; return; }
    deletePin(p.id);
  };
  return el;
}
async function deletePin(id) {
  const ids = S.photos.filter(x => x.cam === id).map(x => x.id);
  if (ids.length) { await photoDel(ids); S.photos = S.photos.filter(x => x.cam !== id); }
  S.pins = S.pins.filter(x => x.id !== id);
  if (S.coneFrom === id) { S.coneFrom = 'me'; ls.set('coneFrom', 'me'); }
  savePins(); map.closePopup(); renderPins(); drawCone();
}
function renderPinList() {
  const box = $('#pinList'); if (!box) return;
  if (!S.pins.length) { box.innerHTML = '<div class="small muted">No pins yet. Tap ＋ on the map.</div>'; return; }
  const list = S.pins.map(p => ({p, d: S.me ? distBrg(S.me, [p.lat, p.lon]) : null})).sort((a, b) => a.d && b.d ? a.d.m - b.d.m : b.p.created - a.p.created);
  box.innerHTML = list.map(({p, d}) => `<div class="camrow" data-id="${p.id}" style="padding:8px 10px">${pinSVG(p.type, p.color, .7)}
    <div class="grow"><div class="nm">${esc(p.name || PIN_TYPES[p.type]?.n)}</div><div class="small muted">${esc(p.notes || PIN_TYPES[p.type]?.n || '')}</div></div>
    <div class="small muted" style="text-align:right">${d ? distTxt(d.m) + '<br>' + card(d.brg) : ''}</div></div>`).join('');
  box.querySelectorAll('.camrow').forEach(el => el.onclick = () => { const p = S.pins.find(x => x.id === el.dataset.id); showPage('map'); map.setView([p.lat, p.lon], Math.max(map.getZoom(), 17)); setTimeout(() => pinMarkers[p.id]?.openPopup(), 300); });
}

/* pin drop */
let dropType = 'stand', moving = null, afterDrop = null;
function startDrop(type = 'stand', movePin = null, cb = null) {
  showPage('map'); dropType = type; moving = movePin; afterDrop = cb;
  $('#layerMenu').style.display = 'none';
  $('#typeGrid').innerHTML = Object.entries(PIN_TYPES).map(([k, t]) => `<div class="tcell${k === dropType ? ' on' : ''}" data-t="${k}">${pinSVG(k)}<span>${t.n}</span></div>`).join('');
  $('#typeGrid').style.display = movePin ? 'none' : 'grid';
  $('#dropPanel .pop-title').textContent = movePin ? 'Drag the map to put the crosshair on the new spot' : 'Pick a type, then put the crosshair on the spot';
  $$('#typeGrid .tcell').forEach(c => c.onclick = () => { dropType = c.dataset.t; $$('#typeGrid .tcell').forEach(x => x.classList.toggle('on', x === c)); });
  $('#cross').style.display = 'block'; $('#dropPanel').style.display = 'block';
}
function endDrop() { $('#cross').style.display = 'none'; $('#dropPanel').style.display = 'none'; moving = null; }
$('#bAddPin').onclick = () => startDrop();
$('#bDropCancel').onclick = endDrop;
$('#bDropHere').onclick = () => {
  const c = map.getCenter();
  if (moving) { moving.lat = c.lat; moving.lon = c.lng; savePins(); const id = moving.id; endDrop(); renderPins(); drawCone(); toast('Pin moved'); pinMarkers[id]?.openPopup(); return; }
  const p = {id: uid(), lat: c.lat, lon: c.lng, type: dropType, color: null, name: '', notes: '', created: Date.now()};
  S.pins.push(p); savePins(); endDrop(); renderPins();
  const cb = afterDrop; afterDrop = null;
  if (cb) cb(p); else setTimeout(() => pinMarkers[p.id].openPopup(), 100);
};

/* ---------- live county parcel sources (free public ArcGIS layers) ---------- */
const clean = v => v == null ? null : String(v).replace(/\s+/g, ' ').trim() || null;
function landCover(js) {
  try { const o = JSON.parse(js); return Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} ${v} ac`).join(', '); } catch (e) { return null; }
}
/* Statewide catalog (counties.js): the best free public parcel layer found for each Georgia county. */
const GA = (window.GA_COUNTIES || []);
const PARCEL_SOURCES = [];
const LEGACY = {twiggs: '13289', wilkinson: '13319', cobb: '13067'}; // ids used before the catalog existed
/* counties added from the in-app finder */
const FRX = {owner: /owner|ownnam|own_name|lastname|taxpayer|grantee|^name1$/i, acres: /acre|acrg|^ac$|calc_?ac|gisac|deedac/i,
  id: /^(pin|apn|parcel|parcelid|parcel_id|parcelno|parcel_no|parcelnum|parcel_num|realkey|pid|parno|map_?parcel)$/i, addr: /situs|^address$|prop_?addr|propertyaddress|location|site_?addr|parceladdr/i};
const FSKIP = {owner: /occ|type|class|code|addr|mail|city|state|zip|count|num|date|_id$|flag|pct/i, acres: /cover|crop|adjacent|contig/i};
const FEXACT = {owner: ['OWNER', 'OWNERNAME', 'OWNER_NAME', 'OWNERNME1', 'OWNER1', 'OWNER_1', 'OWN_NAME', 'OWNNAME', 'OWNNAM', 'LASTNAME', 'TAXPAYER', 'NAME1', 'GRANTEE', 'OWNERS']};
function makeCustom(c) {
  return Object.assign({}, c, {map: p => {
    const o = {Owner: c.f.owner ? clean(p[c.f.owner]) : null, 'Parcel ID': c.f.id ? clean(p[c.f.id]) : null, Acres: c.f.acres ? p[c.f.acres] : null, Address: c.f.addr ? clean(p[c.f.addr]) : null};
    const used = Object.values(c.f);
    for (const [k, v] of Object.entries(p)) if (!/^(shape|objectid|fid$|globalid|landcoveracres|cropcoveracres)/i.test(k) && v != null && v !== '' && !used.includes(k)) o[k] = v;
    if (p.LandCoverAcres) o['Land cover'] = landCover(p.LandCoverAcres);
    return o;
  }});
}
// Catalog counties become live sources; a county's density decides how far you must zoom in.
const byUrl = new Map();
GA.forEach(c => {
  if (!c.s) return;
  const s = c.s;
  if (byUrl.has(s.u)) { byUrl.get(s.u).counties.push(c.n); return; } // one regional layer can cover several counties
  const lb = s.b || c.b, area = Math.max((lb[2] - lb[0]) * (lb[3] - lb[1]), 0.01), dense = s.c / area > 300000;
  const src = makeCustom({id: 'ga' + c.fips, fips: c.fips, counties: [c.n], name: c.n + ' County', by: s.p, url: s.u, kind: s.gj ? 'geojson' : 'json', oid: s.o,
    fields: '*', bbox: lb, f: s.f, count: s.c, edited: s.e, minZoom: dense ? 15 : 13, cell: dense ? 0.008 : 0.03, download: s.c <= 30000, catalog: true});
  byUrl.set(s.u, src); PARCEL_SOURCES.push(src);
});
byUrl.forEach(src => { if (src.counties.length > 1) src.name = src.counties.map(n => n).join(' / ') + ' Counties'; });
const LEGACY_URL = {twiggs: 'Twiggs_County_Parcels/FeatureServer/0', wilkinson: 'Wilkinson_GA_gdb/FeatureServer/0', cobb: 'CobbParcels/FeatureServer/0'};
{ // layers added with the finder that the catalog now covers would load twice, so drop them
  const cs = ls.get('customSrc', []), keep = cs.filter(c => !byUrl.has(c.url));
  if (keep.length !== cs.length) ls.set('customSrc', keep);
  keep.forEach(c => PARCEL_SOURCES.push(makeCustom(c)));
}
const countyOf = (lat, lon) => {
  const pt = [lon, lat];
  return GA.find(c => c.g && lon >= c.b[0] && lon <= c.b[2] && lat >= c.b[1] && lat <= c.b[3] && c.g.some(poly => inRing(pt, poly))) || null;
};
const LIVE = {}; // id -> {feat: Map, cells: Set, done, layer}
const liveIndex = [];
function initLive(src) {
  LIVE[src.id] = {feat: new Map(), cells: new Set(), done: false, layer: L.geoJSON(null, {
    style: {color: '#ffd400', weight: 2, opacity: .95, fillColor: '#ffd400', fillOpacity: .03},
    onEachFeature: (f, l) => { l.bindPopup(() => parcelPopup(f)); l._cullGroup = LIVE[src.id].layer; liveIndex.push({f, l, src: src.id}); }
  })};
  LIVE[src.id].layer.addTo(parcelLayer);
}
PARCEL_SOURCES.forEach(initLive);
const allParcels = () => liveIndex.concat(fileIndex);
function toFeat(src, f, cached) {
  if (!f.geometry || !/Polygon/.test(f.geometry.type)) return null;
  const id = f.id ?? (src.oid && f.properties?.[src.oid]) ?? f.properties?.OBJECTID ?? f.properties?.FID;
  if (id == null) return null;
  return {type: 'Feature', id, geometry: f.geometry, properties: cached ? f.properties : Object.assign(src.map(f.properties || {}), {Source: `${src.name} · ${src.by}`})};
}
function addLive(src, feats, cached) {
  const st = LIVE[src.id], fresh = [];
  for (const f of feats || []) {
    const nf = toFeat(src, f, cached);
    if (!nf || st.feat.has(nf.id)) continue;
    st.feat.set(nf.id, nf); fresh.push(nf);
  }
  if (fresh.length) afterGesture(() => { st.layer.addData(fresh); cullSoon(); updateParcelHere(); scheduleOwnerLabels(); });
  return fresh.length;
}
const saveLiveT = {};
function saveLive(src) {
  clearTimeout(saveLiveT[src.id]);
  saveLiveT[src.id] = setTimeout(() => { const st = LIVE[src.id]; kvSet('live:' + src.id, {features: [...st.feat.values()], cells: [...st.cells], done: st.done, ver: st.ver || null, url: st.url || src.url, savedAt: st.savedAt || Date.now()}).catch(() => {}); }, 1500);
}
const qGeo = (src, extra) => `${src.url}/query?outFields=${src.fields}&outSR=4326&f=${src.kind === 'json' ? 'json' : 'geojson'}&geometryPrecision=6&maxAllowableOffset=0.000004${src.noPage ? '' : '&resultRecordCount=2000'}${extra}`;
// Older map services only speak Esri JSON. Esri marks outer rings clockwise and holes counter-clockwise.
function esriToGeo(j, oid) {
  const signed = r => { let a = 0; for (let i = 0, k = r.length - 1; i < r.length; k = i++) a += (r[i][0] - r[k][0]) * (r[i][1] + r[k][1]); return a; };
  return (j.features || []).map(ft => {
    const rings = ft.geometry && ft.geometry.rings; if (!rings || !rings.length) return null;
    const polys = [];
    for (const r of rings) { if (signed(r) > 0 || !polys.length) polys.push([r]); else polys[polys.length - 1].push(r); }
    const a = ft.attributes || {};
    return {type: 'Feature', id: a[oid] ?? a.OBJECTID ?? a.FID, properties: a, geometry: polys.length === 1 ? {type: 'Polygon', coordinates: polys[0]} : {type: 'MultiPolygon', coordinates: polys}};
  }).filter(Boolean);
}
// Remember what a layer's server can do, so an added layer keeps working after a restart.
function persistCustom(src, patch) {
  Object.assign(src, patch);
  if (src.custom) ls.set('customSrc', ls.get('customSrc', []).map(c => c.id === src.id ? Object.assign(c, patch) : c));
}
async function fetchAll(src, extra, onPage, sink) {
  sink = sink || (fs => addLive(src, fs));
  try { await fetchAll_(src, extra, onPage, sink); if (LIVE[src.id]) LIVE[src.id].err = null; }
  catch (e) {
    const msg = String(e.message || e);
    // Many county servers are older: no GeoJSON answers and no paging. Step down and try again once each.
    if (src.kind !== 'json') { persistCustom(src, {kind: 'json'}); return fetchAll(src, extra, onPage, sink); }
    if (!src.noPage && /pagina|offset|resultRecordCount|400/i.test(msg)) { persistCustom(src, {noPage: true}); return fetchAll(src, extra, onPage, sink); }
    if (LIVE[src.id]) { LIVE[src.id].err = msg.slice(0, 120); renderSourcesSoon(); }
    throw e;
  }
}
async function getJ(u) { const r = await fetch(u); if (!r.ok) throw new Error('HTTP ' + r.status); const j = await r.json(); if (j.error) throw new Error(j.error.message || 'service error'); return j; }
async function fetchAll_(src, extra, onPage, sink) {
  const take = j => { if (src.kind === 'json' && !src.oid && j.objectIdFieldName) persistCustom(src, {oid: j.objectIdFieldName});
    return src.kind === 'json' ? esriToGeo(j, src.oid) : (j.features || []); };
  if (src.noPage) {
    // No paging: ask for the matching record numbers, then fetch them 200 at a time.
    const ids = (await getJ(`${src.url}/query?returnIdsOnly=true&f=json${extra}`)).objectIds || [];
    let done = 0;
    for (let i = 0; i < ids.length; i += 200) {
      const j = await getJ(qGeo(src, `&objectIds=${ids.slice(i, i + 200).join(',')}`));
      const fs = take(j); sink(fs); done += fs.length; onPage && onPage(done);
    }
    return;
  }
  let off = 0;
  for (let guard = 0; guard < 300; guard++) {
    const j = await getJ(qGeo(src, extra + `&resultOffset=${off}`));
    const fs = take(j); sink(fs); off += fs.length; onPage && onPage(off);
    if (!fs.length || !(j.exceededTransferLimit || j.properties?.exceededTransferLimit)) break;
  }
}
let renderSrcT = null; function renderSourcesSoon() { clearTimeout(renderSrcT); renderSrcT = setTimeout(() => { try { renderSources(); zoomHint(); } catch (e) {} }, 300); }
let liveBusy = 0;
function bboxHits(b, bb) { return !(b.getEast() < bb[0] || b.getWest() > bb[2] || b.getNorth() < bb[1] || b.getSouth() > bb[3]); }
async function loadLiveParcels() {
  if (!S.showParcels || !navigator.onLine) return;
  const b = map.getBounds().pad(0.1), z = map.getZoom();
  for (const src of PARCEL_SOURCES) {
    const st = LIVE[src.id];
    if (st.done || st.refreshing || z < src.minZoom || !bboxHits(b, src.bbox)) continue;
    const c = src.cell, cells = [];
    for (let x = Math.floor(b.getWest() / c); x <= Math.floor(b.getEast() / c); x++)
      for (let y = Math.floor(b.getSouth() / c); y <= Math.floor(b.getNorth() / c); y++) {
        const k = x + ',' + y; if (st.cells.has(k)) continue;
        const e = [x*c, y*c, (x+1)*c, (y+1)*c]; if (!bboxHits(L.latLngBounds([e[1], e[0]], [e[3], e[2]]), src.bbox)) continue;
        cells.push([k, e]);
      }
    for (const [k, e] of cells.slice(0, 12)) {
      st.cells.add(k); liveBusy++;
      fetchAll(src, `&geometry=${e.join(',')}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects`)
        .then(() => saveLive(src)).catch(() => st.cells.delete(k)).finally(() => { liveBusy--; });
    }
  }
}
/* ---------- automatic updates of saved property data ----------
   When a county posts newer parcel data (the map service's last-edit date moves forward, or the catalog
   points the county at a new layer), download it in the background and swap it in. The old copy stays
   on the phone until the new one has fully arrived, so a dropped signal never leaves you with nothing. */
const UPD_EVERY = 12 * 3600e3, UPD_RETRY = 3600e3, UPD_NO_DATE = 90 * 86400e3;
async function remoteVersion(src) {
  const r = await fetch(src.url + '?f=json'); if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json(); if (j.error) throw new Error(j.error.message || 'service error');
  const ei = j.editingInfo || {};
  return ei.dataLastEditDate || ei.lastEditDate || null;
}
async function refreshSource(src, ver) {
  const st = LIVE[src.id], fresh = new Map(), sink = fs => fs.forEach(f => { const nf = toFeat(src, f); if (nf) fresh.set(nf.id, nf); });
  st.refreshing = true; renderSources();
  try {
    if (st.done) await fetchAll(src, '&where=1%3D1', null, sink);
    else {
      const keys = [...st.cells], c = src.cell; let i = 0;
      const worker = async () => { while (i < keys.length) { const [x, y] = keys[i++].split(',').map(Number);
        await fetchAll(src, `&geometry=${[x*c, y*c, (x+1)*c, (y+1)*c].join(',')}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects`, null, sink); } };
      await Promise.all([worker(), worker(), worker()]);
    }
    if (!fresh.size) throw new Error('no parcels came back');
    st.layer.clearLayers();
    for (let k = liveIndex.length - 1; k >= 0; k--) if (liveIndex[k].src === src.id) liveIndex.splice(k, 1);
    st.feat = fresh; st.layer.addData([...fresh.values()]); cullSoon();
    Object.assign(st, {ver, url: src.url, savedAt: Date.now()}); saveLive(src);
    updateParcelHere(); scheduleOwnerLabels();
    toast(`${src.name}: newer property data saved`, 3500);
    return true;
  } catch (e) { return false; }
  finally { st.refreshing = false; renderSources(); }
}
let updRunning = false;
async function checkParcelUpdates() {
  if (updRunning || !navigator.onLine) return; updRunning = true;
  try {
    const chk = ls.get('updChk', {}), now = Date.now();
    for (const src of PARCEL_SOURCES) {
      const st = LIVE[src.id];
      if (!st || !st.feat.size || st.refreshing || now - (chk[src.id] || 0) < UPD_EVERY) continue;
      let ver = null; try { ver = await remoteVersion(src); } catch (e) { chk[src.id] = now - UPD_EVERY + UPD_RETRY; continue; }
      const known = st.ver || (st.url ? null : src.edited) || null; // saves from before this feature: compare with the catalog's date
      const stale = (st.url && st.url !== src.url) || (ver && known && ver > known) || (!ver && st.savedAt && now - st.savedAt > UPD_NO_DATE);
      if (stale) { if (!(await refreshSource(src, ver))) { chk[src.id] = now - UPD_EVERY + UPD_RETRY; continue; } }
      else if (ver && st.ver !== ver) { Object.assign(st, {ver, url: src.url, savedAt: st.savedAt || now}); saveLive(src); }
      chk[src.id] = now; ls.set('updChk', chk);
    }
    ls.set('updChk', chk);
  } finally { updRunning = false; }
}
async function saveCounty(src, btn) {
  if (!navigator.onLine) return toast('Needs signal');
  btn.disabled = true;
  try {
    const ver = await remoteVersion(src).catch(() => null);
    await fetchAll(src, '&where=1%3D1', n => btn.textContent = `Saving… ${n.toLocaleString()}`);
    Object.assign(LIVE[src.id], {done: true, ver, url: src.url, savedAt: Date.now()}); saveLive(src); toast(`${src.name} lines saved. You can save its aerial map too, right on the county.`, 4500);
  } catch (e) { toast('Download stopped: ' + e.message); }
  btn.disabled = false; renderSources();
}
// Counting a county's tiles walks every parcel, so remember the answer until the parcels change.
const ctMemo = {};
function countyTileCount(src, z) { const k = `${src.id}:${LIVE[src.id].feat.size}:${LIVE[src.id].savedAt}:${z}`; return ctMemo[k] ??= countyTileKeys(src, z).size; }
const MAP_LEVELS = {14: 'Basic', 15: 'Good', 16: 'Sharp'};
function countyMapLine(src) {
  const cm = ls.get('countyMap', {})[src.id];
  if (countyMapBusy[src.id]) return '<div class="small warn">Saving aerial map…</div>';
  const have = cm ? `<span class="good">aerial saved ✔</span> <span class="muted">${MAP_LEVELS[cm.z] || ''}</span>` : '<span class="muted">Aerial for no signal:</span>';
  if (cm && cm.z >= 16) return `<div class="small">${have}</div>`;
  const opts = [14, 15, 16].filter(z => !cm || z > cm.z).map(z => `<option value="${z}"${z === 15 ? ' selected' : ''}>${MAP_LEVELS[z]} · ~${mbOf(countyTileCount(src, z))} MB</option>`).join('');
  return `<div class="small" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:4px">${have}
    <select class="sm" data-mapz="${src.id}" style="max-width:150px">${opts}</select><button class="btn sm" data-mapgo="${src.id}">Save</button></div>`;
}
// Spots well inside a county (at least ~2.5 km from its outline), used to test whether a layer really covers it.
function interiorPoints(c, want = 6) {
  const [w, sth, e, n] = c.b, rings = c.g, pts = [];
  const segDist = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
  for (let i = 1; i < 9; i++) for (let j = 1; j < 9; j++) {
    const p = [w + (e - w) * i / 9, sth + (n - sth) * j / 9];
    if (!rings.some(r => inRing(p, r))) continue;
    let d = Infinity; for (const r of rings) for (let k = 0; k < r.length - 1; k++) d = Math.min(d, segDist(p, r[k], r[k + 1]));
    if (d > 0.025) pts.push(p);
  }
  // spread the picks across the county
  const step = Math.max(1, Math.floor(pts.length / want)); return pts.filter((_, i) => i % step === 0).slice(0, want);
}
// Share of those inside spots that have a parcel under them. Parcels tile the land, so a layer that truly
// covers the county scores near 100%; one that only has a neighbor county's parcels inside the box scores ~0%.
async function coverageOf(url, c, J) {
  const pts = interiorPoints(c); if (!pts.length) return null;
  const hits = await Promise.all(pts.map(p => J(`${url}/query?where=1%3D1&geometry=${[p[0] - 0.0004, p[1] - 0.0004, p[0] + 0.0004, p[1] + 0.0004].join(',')}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&returnCountOnly=true&f=json`)
    .then(j => (j.count || 0) > 0).catch(() => false)));
  return hits.filter(Boolean).length / pts.length;
}
// Which Georgia counties a layer's area touches (by county outline boxes), e.g. "Crawford, Peach, Bibb".
// Even Georgia's smallest counties have a couple thousand parcels; fewer than this in a county means it's not a parcel map.
const MIN_COUNTY_PARCELS = 300;
function coversText(bb) {
  if (!bb) return 'unknown area';
  const hit = GA.filter(c => c.b && c.b[0] < bb[2] && c.b[2] > bb[0] && c.b[1] < bb[3] && c.b[3] > bb[1]);
  const big = (bb[2] - bb[0]) * (bb[3] - bb[1]) > 4;
  return hit.length ? (hit.length > 6 ? `${hit.length} counties${big ? ', a large region' : ''} (${hit.slice(0, 4).map(c => c.n).join(', ')}…)` : hit.map(c => c.n).join(', ')) : 'no Georgia county';
}
/* Ask an added layer's server directly what it has, in plain words, and load the parcels if it answers.
   Uses the Georgia county the layer is named for when there is one, else the layer's own area. */
async function checkLayer(src, btn) {
  const st = LIVE[src.id], out = () => document.getElementById('chk_' + src.id), say = (t, cls) => { st.check = t; const el = out(); if (el) { el.className = 'small ' + (cls || ''); el.textContent = t; } };
  if (!navigator.onLine) return say('Needs signal to check.', 'warn');
  btn.disabled = true; say('Asking the server…', 'muted');
  const gaC = GA.find(c => src.name.toLowerCase() === (c.n + ' county').toLowerCase()), box = gaC ? gaC.b : src.bbox, where = gaC ? gaC.n + ' County' : 'its area';
  try {
    const total = (await getJ(`${src.url}/query?where=1%3D1&returnCountOnly=true&f=json`)).count;
    const inBox = (await getJ(`${src.url}/query?where=1%3D1&geometry=${box.join(',')}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&returnCountOnly=true&f=json`)).count;
    if (!total) { say('The server says this layer is empty. Remove it.', 'warn'); return; }
    if (!inBox) { say(`The server has ${total.toLocaleString()} parcels, but none in ${where}. Remove it.`, 'warn'); return; }
    if (inBox < MIN_COUNTY_PARCELS) { say(`This layer has only ${inBox.toLocaleString()} shape${inBox === 1 ? '' : 's'} in ${where}, so it isn't a parcel map (a county has thousands). Remove it.`, 'warn'); return; }
    if (gaC) {
      const cov = await coverageOf(src.url, gaC, u => getJ(u));
      if (cov != null && cov < 0.5) {
        const near = GA.filter(c => c !== gaC && c.b[0] < gaC.b[2] && c.b[2] > gaC.b[0] && c.b[1] < gaC.b[3] && c.b[3] > gaC.b[1]).map(c => c.n);
        say(`This layer has parcels near ${where} (likely ${near.slice(0, 3).join(', ')}), but ${cov ? 'almost ' : ''}none inside it. It won't show your land there. Remove it.`, 'warn'); return;
      }
    }
    if (inBox > 30000) { say(`Server OK: about ${inBox.toLocaleString()} parcels in ${where}. Too many to load at once; zoom in on the map to load them.`, 'good'); return; }
    say(`Server OK: ${inBox.toLocaleString()} parcels in ${where}. Loading them…`, 'muted');
    await fetchAll(src, `&geometry=${box.join(',')}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects`, n => say(`Loading ${n.toLocaleString()} of ${inBox.toLocaleString()}…`, 'muted'));
    saveLive(src);
    say(st.feat.size ? `Loaded ${st.feat.size.toLocaleString()} parcel${st.feat.size === 1 ? '' : 's'} ✔` : `The server listed ${inBox.toLocaleString()} parcels but sent none back. It may block outside apps.`, st.feat.size ? 'good' : 'warn');
    if (st.feat.size) setTimeout(renderSources, 1500);
  } catch (e) { say(`The server refused: ${String(e.message || e).slice(0, 100)}`, 'warn'); }
  finally { btn.disabled = false; }
}
function inGeorgia(bb) { return !bb || (bb[0] < -80.7 && bb[2] > -85.7 && bb[1] < 35.1 && bb[3] > 30.3); }
function renderSources() {
  const box = $('#srcList'); if (!box) return;
  const withSrc = GA.filter(c => c.s), own = GA.filter(c => c.s && c.s.f.owner);
  $('#catSummary').innerHTML = `Free property lines for <b>${withSrc.length} of ${GA.length}</b> Georgia counties (<b>${own.length}</b> with owner names). They load on their own as you zoom in. Anywhere you've looked stays on your phone for offline use. Save a whole county before you head out.`;
  const here = countyOf(map.getCenter().lat, map.getCenter().lng), hereSrc = here && srcForCounty(here);
  const show = PARCEL_SOURCES.filter(src => src === hereSrc || src.custom || LIVE[src.id]?.feat.size)
    .sort((a, b) => (!inGeorgia(a.bbox)) - (!inGeorgia(b.bbox)));
  const row = src => { const st = LIVE[src.id];
    return `<div class="camrow" style="cursor:default;padding:9px 10px"><div class="grow"><div class="nm">${esc(src.name)}${src === hereSrc ? ' <span class="badge" style="background:#1d3a2a;color:#9be3b5">ON MAP</span>' : ''}</div>
      <div class="small muted">by ${esc(src.by)}${src.edited ? ' · updated ' + new Date(src.edited).toLocaleDateString([], {month: 'short', year: 'numeric'}) : ''}${src.f && !src.f.owner ? ' · lines only' : ''}</div>
      <div class="small">${st.feat.size.toLocaleString()} parcels on this phone${st.done ? ' · <span class="good">lines saved ✔</span>' : ''}${st.refreshing ? ' · <span class="warn">getting newer data…</span>' : ''}</div>
      ${src.custom && !inGeorgia(src.bbox) ? '<div class="small warn">This layer isn\'t in Georgia. Remove it.</div>' : ''}
      ${st.err ? `<div class="small warn">Couldn't load: ${esc(st.err)}</div>` : ''}
      ${src.custom && inGeorgia(src.bbox) ? `<div class="small muted">Covers: ${esc(coversText(src.bbox))}</div>` : ''}
      ${src.custom && inGeorgia(src.bbox) ? `<div class="small" id="chk_${src.id}">${esc(st.check || '')}</div>` : ''}
      ${st.done ? countyMapLine(src) : ''}</div>
      <div style="display:flex;flex-direction:column;gap:6px;flex:none">${src.download && !st.done ? `<button class="btn sm" data-save="${src.id}">Save county</button>` : ''}${src.custom && inGeorgia(src.bbox) ? `<button class="btn sm" data-chk="${src.id}">Check</button>` : ''}${src.custom ? `<button class="btn sm" data-rm="${src.id}">Remove</button>` : ''}</div></div>`; };
  const ctr = map.getCenter(), mineHere = PARCEL_SOURCES.some(s => s.custom && inGeorgia(s.bbox) && s.bbox && ctr.lng > s.bbox[0] && ctr.lng < s.bbox[2] && ctr.lat > s.bbox[1] && ctr.lat < s.bbox[3] && !LIVE[s.id]?.err);
  box.innerHTML = (here && !hereSrc && !mineHere ? `<div class="small warn">The map is on ${esc(here.n)} County, which has no free property lines yet. Try "Find another layer" below, or load a county file.</div>` : '') +
    (show.length ? show.map(row).join('') : '<div class="small muted">Nothing saved yet. Pan to your land and zoom in.</div>');
  box.querySelectorAll('[data-save]').forEach(b => b.onclick = () => saveCounty(PARCEL_SOURCES.find(s => s.id === b.dataset.save), b));
  box.querySelectorAll('[data-chk]').forEach(b => b.onclick = () => checkLayer(PARCEL_SOURCES.find(s => s.id === b.dataset.chk), b));
  box.querySelectorAll('[data-mapgo]').forEach(b => b.onclick = () => { const id = b.dataset.mapgo, z = +box.querySelector(`[data-mapz="${id}"]`).value;
    saveCountyMap(PARCEL_SOURCES.find(s => s.id === id), z, b); });
  box.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => removeSource(b.dataset.rm));
}
function removeSource(id) {
  const i = PARCEL_SOURCES.findIndex(s => s.id === id); if (i < 0) return;
  PARCEL_SOURCES.splice(i, 1);
  parcelLayer.removeLayer(LIVE[id].layer); delete LIVE[id];
  for (let k = liveIndex.length - 1; k >= 0; k--) if (liveIndex[k].src === id) liveIndex.splice(k, 1);
  ls.set('customSrc', ls.get('customSrc', []).filter(c => c.id !== id));
  idbReq('kv', 'readwrite', t => { t.objectStore('kv').delete('live:' + id); }).catch(() => {});
  renderSources(); updateParcelHere(); zoomHint();
}

/* Find free public parcel layers for any county (searches ArcGIS Online's public catalog) */
let findCands = [];
async function findCounty() {
  const raw = $('#findCounty').value.trim(), box = $('#findResults');
  if (raw.length < 3) return toast('Type a county name');
  if (!navigator.onLine) return toast('Needs signal');
  const name = raw.replace(/\s*county\s*/i, ' ').trim(), key = name.toLowerCase(), run = ++findRun;
  // The Georgia county being asked about, with its outline box. Many county names exist in several states
  // (Crawford is in GA, AR, PA, OH...), so everything below is checked against this box.
  const gaC = GA.find(c => c.n.toLowerCase() === key), cbb = gaC ? gaC.b : null;
  const where = gaC ? `${gaC.n} County, Georgia` : `"${esc(raw)}" in Georgia`;
  if (findCache[key] && Date.now() - findCache[key].t < 30 * 60e3) { findCands = findCache[key].cands; return renderFind(findCands, {done: true, where, gaC, raw}); }
  // Every request gives up after 8 s, so one slow county server can't hold up the rest.
  const J = u => { const ac = new AbortController(), t = setTimeout(() => ac.abort(), 8000);
    return fetch(u, {signal: ac.signal}).then(r => r.json()).finally(() => clearTimeout(t)); };
  const stale = () => run !== findRun;
  box.innerHTML = '<div class="small muted">Searching public map layers…</div>';
  const searches = [`${name} parcels`, `${name} county tax parcels`, `${name} GA parcels`, `${name} County Georgia`].map(q => ({q}));
  // Also ask for any parcel layer whose area covers the county, which finds regional layers that don't say the county's name.
  if (cbb) ['parcels', 'tax parcels', 'parcel'].forEach(q => searches.push({q, bbox: cbb}));
  const seen = new Set(), items = [];
  await Promise.all(searches.map(async ({q, bbox}) => {
    try {
      const j = await J('https://www.arcgis.com/sharing/rest/search?f=json&num=40&q=' + encodeURIComponent(q + ' type:"Feature Service" access:public') + (bbox ? '&bbox=' + bbox.join(',') : ''));
      for (const it of j.results || []) if (it.url && !seen.has(it.url)) { seen.add(it.url); items.push(it); }
    } catch (e) {}
  }));
  if (stale()) return;
  const boxHit = (a, b) => a && b && a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
  const itemBox = it => Array.isArray(it.extent) && it.extent.length === 2 ? [it.extent[0][0], it.extent[0][1], it.extent[1][0], it.extent[1][1]] : null;
  const named = it => [it.title, it.snippet, it.name, (it.tags || []).join(' ')].join(' ').toLowerCase().includes(key);
  // Throw out anything whose catalog area is nowhere near the county before checking it in detail.
  const rel = items.filter(it => cbb ? (itemBox(it) ? boxHit(itemBox(it), cbb) : named(it)) : named(it))
    .sort((a, b) => named(b) - named(a)).slice(0, 18);
  const cands = []; let checked = 0;
  const progress = () => { if (!stale()) renderFind(cands, {done: false, where, gaC, raw, checked, total: rel.length}); };
  progress();
  const checkItem = async it => {
    try {
      const base = it.url.replace(/\/$/, '');
      const svc = await J(base + '?f=json');
      // An item can point at a whole service (with a list of layers) or straight at one layer.
      const layers = svc.layers ? svc.layers.slice(0, 8).map(l => ({u: base + '/' + l.id, gt: l.geometryType}))
        : svc.geometryType ? [{u: base, gt: svc.geometryType, info: svc}] : [];
      for (const l of layers) {
        if (l.gt && l.gt !== 'esriGeometryPolygon') continue;
        const u = l.u, info = l.info || await J(u + '?f=json');
        if (info.geometryType !== 'esriGeometryPolygon') continue;
        const names = (info.fields || []).map(f => f.name);
        const pf = k => (FEXACT[k] && names.find(n => FEXACT[k].includes(n.toUpperCase()))) || names.find(n => FRX[k].test(n) && !(FSKIP[k] && FSKIP[k].test(n))) || null;
        const f = {owner: pf('owner'), acres: pf('acres'), id: pf('id'), addr: pf('addr')};
        if (!f.id && !f.owner && !f.acres) continue;
        const caps = {kind: /geojson/i.test(info.supportedQueryFormats || '') ? 'geojson' : 'json',
          noPage: !(info.advancedQueryCapabilities && info.advancedQueryCapabilities.supportsPagination),
          oid: info.objectIdField || (info.fields || []).find(x => x.type === 'esriFieldTypeOID')?.name};
        const [cnt, ext] = await Promise.all([J(u + '/query?where=1%3D1&returnCountOnly=true&f=json'), J(u + '/query?where=1%3D1&returnExtentOnly=true&outSR=4326&f=json')]);
        const e = ext.extent; if (!e || !isFinite(e.xmin) || !cnt.count) continue;
        // How many of its parcels are actually in this Georgia county (by the county's box; edges can catch a few neighbors).
        let inCounty = null;
        if (cbb) {
          if (!boxHit([e.xmin, e.ymin, e.xmax, e.ymax], cbb)) continue;
          const ic = await J(u + `/query?where=1%3D1&geometry=${cbb.join(',')}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&returnCountOnly=true&f=json`);
          inCounty = ic.count || 0; if (inCounty < MIN_COUNTY_PARCELS) continue; // a few big shapes (a region outline, say) aren't a parcel map
          // The box around a county catches its neighbors' edges, so also test spots deep inside the county.
          const cov = await coverageOf(u, gaC, J); if (cov != null && cov < 0.5) continue;
          var coverage = cov;
        }
        // How current the records really are: the catalog's "updated" date is often just when someone edited the
        // description. Look inside the data for the newest edit, sale or tax-year value instead.
        const dataAsOf = await newestInData(u, info.fields || [], J).catch(() => null);
        let sample = [];
        if (f.owner) { const sm = await J(u + `/query?where=1%3D1&outFields=${encodeURIComponent(f.owner)}&returnGeometry=false&resultRecordCount=6&f=json`); sample = (sm.features || []).map(x => clean(x.attributes[f.owner])).filter(v => v && v.length > 3 && /[a-z]{2}/i.test(v)).slice(0, 2); if (!sample.length) f.owner = null; }
        const cx = (e.xmin + e.xmax) / 2, cy = (e.ymin + e.ymax) / 2, inGA = cx > -85.7 && cx < -80.7 && cy > 30.3 && cy < 35.1;
        if (!cbb && !inGA) continue; // Georgia only: other states' layers can't show your land
        cands.push({title: it.title, pub: it.owner, url: u, count: cnt.count, inCounty, coverage: cbb ? coverage : null, f, dataAsOf, caps, bbox: [e.xmin, e.ymin, e.xmax, e.ymax], edited: info.editingInfo?.lastEditDate || it.modified, sample, inGA, gaC});
        progress();
      }
    } catch (e) {}
    checked++; progress();
  };
  // Check several layers at once, but not all 18 together (phones and county servers both do better that way).
  const q = rel.slice(); await Promise.all(Array.from({length: 6}, async () => { while (q.length && !stale()) await checkItem(q.shift()); }));
  if (stale()) return;
  findCache[key] = {t: Date.now(), cands}; findCands = cands;
  renderFind(cands, {done: true, where, gaC, raw});
}
let findRun = 0; const findCache = {};
// Newest date found in a layer's records: edit/update dates first, then sale/deed dates, then a tax-year number.
async function newestInData(u, fields, J) {
  const now = Date.now(), pickF = (rx, type) => fields.filter(f => rx.test(f.name) && (!type || f.type === type)).slice(0, 2);
  const tries = [
    {kind: 'edited', fs: pickF(/edit|updat|modif|revis|last_?chg|load_?date|import/i, 'esriFieldTypeDate')},
    {kind: 'sale', fs: pickF(/sale|deed|sold|transfer|convey|record/i, 'esriFieldTypeDate')},
    {kind: 'year', fs: pickF(/tax_?yr|taxyear|tax_?year|roll_?yr|rollyear|digest|^yr$|^year$/i)},
  ];
  for (const {kind, fs} of tries) for (const fl of fs) {
    const st = encodeURIComponent(JSON.stringify([{statisticType: 'max', onStatisticField: fl.name, outStatisticFieldName: 'm'}]));
    const j = await J(`${u}/query?where=1%3D1&outStatistics=${st}&f=json`);
    let v = j.features?.[0]?.attributes?.m ?? j.features?.[0]?.attributes?.M;
    if (v == null) continue;
    if (kind === 'year') { v = parseInt(v); if (v < 1990 || v > new Date().getFullYear() + 1) continue; return {t: Date.UTC(v, 0, 1), kind, label: `tax year ${v}`}; }
    if (typeof v !== 'number' || v > now + 86400e3 * 31 || v < Date.UTC(1990, 0, 1)) continue; // skip junk like 2099 placeholders
    const d = new Date(v).toLocaleDateString([], {month: 'short', year: 'numeric'});
    return {t: v, kind, label: kind === 'edited' ? `records edited ${d}` : `newest sale ${d}`};
  }
  return null;
}
function renderFind(cands, {done, where, gaC, raw, checked = 0, total = 0}) {
  const box = $('#findResults');
  const fresh = c => c.dataAsOf ? c.dataAsOf.t : (c.edited || 0);
  const pool = cands.slice().sort((a, b) => (!!b.sample.length - !!a.sample.length) || (!!b.f.owner - !!a.f.owner) || (fresh(b) - fresh(a)));
  findCands = pool;
  const status = done ? '' : `<div class="small muted">Checking layers… ${checked} of ${total}${pool.length ? '. Usable ones show as they\'re found.' : ''}</div>`;
  if (!pool.length) {
    box.innerHTML = status || `<div class="small muted">No free public parcel layer covers ${where}.${gaC ? '' : ' Check the spelling of the county name.'} Layers with the same county name in other states are left out, since they can't show your land. You can still load a purchased county file below (Regrid and others sell single counties).</div>`;
    return;
  }
  box.innerHTML = status + pool.slice(0, 8).map((c, i) => `<div class="camrow" style="cursor:default;padding:9px 10px;align-items:flex-start"><div class="grow">
      <div class="nm">${esc(c.title)}</div><div class="small muted">by ${esc(c.pub)} · ${c.inCounty != null ? `covers ${c.coverage != null ? Math.round(c.coverage * 100) + '% of ' : ''}${esc(gaC.n)} County${c.count > c.inCounty * 1.3 ? ` (part of a wider layer, ${c.count.toLocaleString()} parcels)` : ''}` : c.count.toLocaleString() + ' parcels'}</div>
      <div class="small">${c.dataAsOf ? `Data: <b>${esc(c.dataAsOf.label)}</b>` : c.edited ? `Listing updated ${new Date(c.edited).toLocaleDateString([], {month: 'short', year: 'numeric'})} <span class="muted">(data date unknown)</span>` : ''}${i === 0 && pool.length > 1 ? ' · <span class="good">newest</span>' : ''}</div>
      <div class="small">${c.sample.length ? `<span class="good">Owner names ✓</span> <span class="muted">e.g. ${esc(c.sample[0])}</span>` : '<span class="warn">Lines only, no owner names</span>'}</div></div>
      <button class="btn sm primary" data-use="${i}">Use</button></div>`).join('') +
    (done ? '<div class="small muted">These are layers that counties, regional commissions, and others have shared publicly, newest data first. Owner names can be out of date in older layers; the county tax assessor (qPublic) has the current owner. Once added, the app re-downloads a layer on its own whenever its publisher posts newer data. After you add it, the map jumps to the county so you can check it covers the right area.</div>' : '');
  box.querySelectorAll('[data-use]').forEach(b => b.onclick = () => { findRun++; useCand(findCands[+b.dataset.use], raw); });
}
function useCand(c, label) {
  const dup = ls.get('customSrc', []).find(x => x.url === c.url);
  if (dup) { $('#findResults').innerHTML = ''; showPage('map'); const fb = c.gaC ? c.gaC.b : c.bbox; map.fitBounds([[fb[1], fb[0]], [fb[3], fb[2]]]); return toast(`Already added as ${dup.name}`); }
  const area = Math.max((c.bbox[2] - c.bbox[0]) * (c.bbox[3] - c.bbox[1]), 0.005), dense = c.count / area > 300000;
  const nm = c.gaC ? c.gaC.n + ' County' : /county/i.test(label) ? label.replace(/\b\w/g, ch => ch.toUpperCase()) : label.replace(/\b\w/g, ch => ch.toUpperCase()) + ' County';
  const cfg = Object.assign({id: 'c_' + uid(), name: nm, by: c.pub, url: c.url, fields: '*', bbox: c.bbox, minZoom: dense ? 15 : 13, cell: dense ? 0.008 : 0.03, download: c.count <= 30000, f: c.f, custom: true}, c.caps || {});
  ls.set('customSrc', [...ls.get('customSrc', []), cfg]);
  const src = makeCustom(cfg); PARCEL_SOURCES.push(src); initLive(src);
  $('#findResults').innerHTML = ''; $('#findCounty').value = '';
  renderSources(); showPage('map');
  const fb = c.gaC ? c.gaC.b : c.bbox; map.fitBounds([[fb[1], fb[0]], [fb[3], fb[2]]]);
  toast(`${nm} added. Zoom in to see property lines.`, 4000);
}
map.on('moveend', () => loadLiveParcels());

/* ---------- parcels ---------- */
const RX = {owner: /(^|_)(own|ownr|owner|owners|ownername|owner_name|ownernme1|name1|grantee|taxpayer)/i, acres: /acre|acrg|_ac$|^ac$|calc_?ac/i,
  id: /^(pin|apn|parcel|parcelid|parcel_id|parcelno|parcel_no|parcelnum|realkey|pid|parno|map_?parcel)$/i, addr: /situs|site_?addr|prop_?addr|location|parceladdr|address/i};
function pick(props, rx) { for (const k in props) if (rx.test(k) && props[k] != null && String(props[k]).trim() !== '') return [k, props[k]]; return null; }
function ringsOf(g) { if (!g) return []; if (g.type === 'Polygon') return [g.coordinates]; if (g.type === 'MultiPolygon') return g.coordinates; return []; }
function ringArea(r, lat0) { const k = 111320, kx = k * Math.cos(lat0 * rad); let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0]*kx)*(r[i][1]*k) - (r[i][0]*kx)*(r[j][1]*k); return Math.abs(a / 2); }
function acresOf(g) { const ps = ringsOf(g); if (!ps.length) return null; const lat0 = ps[0][0][0][1]; let m2 = 0; ps.forEach(p => p.forEach((r, i) => m2 += i === 0 ? ringArea(r, lat0) : -ringArea(r, lat0))); return m2 / 4046.86; }
function inRing(pt, r) { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [xi, yi] = r[i], [xj, yj] = r[j]; if (((yi > pt[1]) !== (yj > pt[1])) && (pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi)) c = !c; } return c; }
function inGeom(pt, g) { return ringsOf(g).some(p => inRing(pt, p[0]) && !p.slice(1).some(h => inRing(pt, h))); }
// County acreage often comes with 9 decimals (289.534714164); one is plenty.
const roundAc = v => { const n = typeof v === 'number' ? v : (v != null && /^\s*[\d.]+\s*$/.test(v) ? parseFloat(v) : NaN); return isFinite(n) ? Math.round(n * 10) / 10 : v; };
const psMemo = new WeakMap();
function parcelSummary(f) {
  const pr = f.properties || {};
  const hit = psMemo.get(f); if (hit && hit.pr === pr) return hit.v;
  const v = parcelSummaryRaw(f, pr); psMemo.set(f, {pr, v}); return v;
}
function parcelSummaryRaw(f, pr) {
  if ('Source' in pr && 'Owner' in pr) return {owner: pr.Owner || '(owner not in this free data)', acres: roundAc(pr.Acres ?? null), id: pr['Parcel ID'] ?? null, addr: pr.Address ?? null, calc: acresOf(f.geometry)};
  const o = pick(pr, RX.owner), a = pick(pr, RX.acres), id = pick(pr, RX.id), ad = pick(pr, RX.addr);
  return {owner: o ? o[1] : '(owner field not found)', acres: a ? roundAc(a[1]) : null, id: id ? id[1] : null, addr: ad ? ad[1] : null, calc: acresOf(f.geometry)};
}
/* Price: county layers name their value fields differently (FMV, TOT_APPR, SalePrice...), so match by pattern. */
const nk = k => String(k).toLowerCase().replace(/[^a-z0-9]/g, '');
const money = v => { if (v == null || v === '') return null; const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[$,\s]/g, '')); return isFinite(n) && n > 0 ? n : null; };
const usd = n => '$' + Math.round(n).toLocaleString();
const NOTVAL = /land|lnd|imp|bldg|bld|struct|acc|pct|code|cd$|yr|year|date|dt$|prev|prior|exempt|exm|homestead|tax$|taxdue|millage/;
function parcelPrice(pr) {
  const out = {value: null, assessed: null, land: null, sale: null, saleDate: null};
  for (const [k, v] of Object.entries(pr || {})) {
    const n = nk(k);
    if (/sale|sold|deed|consideration/.test(n) && /date|dt|yr|year/.test(n)) { if (out.saleDate == null && v != null && v !== '') out.saleDate = v; continue; }
    const m = money(v); if (m == null) continue;
    if (out.sale == null && (/^(price|consideration|saleprice|lastsaleprice)$/.test(n) || (/sale|sold/.test(n) && /price|prc|amt|amount|val/.test(n)))) out.sale = m;
    else if (out.land == null && /^(land|lnd)/.test(n) && /val|appr|fmv|mkt/.test(n)) out.land = m;
    else if (/assd|assess/.test(n) && !NOTVAL.test(n)) { if (out.assessed == null) out.assessed = m; }
    else if (/fmv|fairm|mktval|marketval|appr|totval|totalval|curval|currval|parcelval|propval|^value$|^totalvalue$/.test(n) && !NOTVAL.test(n) && !/sale/.test(n)) { if (out.value == null || m > out.value) out.value = m; }
  }
  return out;
}
function saleDateStr(v) {
  if (typeof v === 'number' && v > 1e11) return new Date(v).toLocaleDateString(undefined, {month: 'short', year: 'numeric'});
  return String(v).replace(/T.*$/, '').replace(/ 00:00:00.*$/, '');
}
function priceHTML(f, s) {
  const p = parcelPrice(f.properties), ac = parseFloat(s.acres) || s.calc || 0, parts = [];
  if (p.value) parts.push(`<b>${usd(p.value)}</b> value${ac >= 1 ? ` · ${usd(p.value / ac)}/ac` : ''}${p.land ? ` · land ${usd(p.land)}` : ''}`);
  else if (p.assessed) parts.push(`<b>${usd(p.assessed / 0.4)}</b> est. value <span class="muted">(assessed ${usd(p.assessed)} = 40% in GA)</span>`);
  else if (p.land) parts.push(`<b>${usd(p.land)}</b> land value${ac >= 1 ? ` · ${usd(p.land / ac)}/ac` : ''}`);
  if (p.sale) parts.push(`Last sale <b>${usd(p.sale)}</b>${p.saleDate ? ' · ' + esc(saleDateStr(p.saleDate)) : ''}${ac >= 1 ? ` · ${usd(p.sale / ac)}/ac` : ''}`);
  if (!parts.length) return `<div class="small muted" style="margin-top:4px">💲 No price in this county's free data</div>`;
  return parts.map(t => `<div class="small" style="margin-top:4px">💲 ${t}</div>`).join('');
}
function parcelPopup(f) {
  const s = parcelSummary(f), pr = f.properties || {};
  const rows = Object.entries(pr).filter(([k, v]) => v !== null && v !== '').map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('');
  return `<div><div style="font-size:16px;font-weight:700;color:var(--yellow)">${esc(s.owner)}</div>
    <div class="small">${s.id ? 'Parcel ' + esc(s.id) + ' · ' : ''}${s.acres != null ? esc(s.acres) + ' ac (tax)' : ''}${s.calc ? ` · ${s.calc.toFixed(1)} ac (drawn)` : ''}</div>
    ${s.addr ? `<div class="small muted">${esc(s.addr)}</div>` : ''}
    ${priceHTML(f, s)}
    ${pr['Land cover'] ? `<div class="small" style="margin-top:4px">🌲 ${esc(pr['Land cover'])}</div>` : ''}
    <details style="margin-top:6px"><summary class="small">All fields</summary><table class="attrs">${rows}</table></details></div>`;
}
let fileIndex = [];
const fileGroup = L.layerGroup().addTo(parcelLayer);
function buildParcelLayer() {
  fileGroup.clearLayers(); fileIndex = [];
  S.parcelSets.forEach(set => L.geoJSON(set.fc, {
    style: {color: '#ffd400', weight: 2, opacity: .95, fillColor: '#ffd400', fillOpacity: .03},
    onEachFeature: (f, l) => { l.bindPopup(() => parcelPopup(f)); fileIndex.push({f, l}); }
  }).addTo(fileGroup));
  syncParcelVisibility();
  const n = fileIndex.length;
  $('#parcelStatus').innerHTML = n ? `<b>${n.toLocaleString()}</b> parcels from ${S.parcelSets.map(s => esc(s.name)).join(', ')}` : 'No extra files loaded.';
  updateParcelHere(); scheduleOwnerLabels();
}
function updateParcelHere() {
  let top = '', cardHtml = '';
  const idx = allParcels();
  if (S.me && idx.length) {
    const hit = idx.find(x => inGeom([S.me[1], S.me[0]], x.f.geometry));
    if (hit) { const s = parcelSummary(hit.f); top = `🏠 On: ${s.owner}${s.acres != null ? ' · ' + s.acres + ' ac' : ''}`; cardHtml = `<h3>You're standing on</h3>` + parcelPopup(hit.f); }
    else top = '🏠 Not inside a loaded parcel';
  }
  $('#topParcel').textContent = top;
  const c = $('#landHereCard'); c.innerHTML = cardHtml; c.style.display = cardHtml ? 'block' : 'none';
}
/* ---------- owner names on big tracts ---------- */
const ownerLabelLayer = L.layerGroup().addTo(parcelLayer);
/* Only parcels near the screen stay in the map's drawing. Every parcel stays saved on the phone (and in
   liveIndex for search and "you're in this parcel"), but the map library recalculates every point of every
   drawn parcel each time the zoom settles; with tens of thousands across several counties, a fast pinch made
   that spike hard enough for iPhone to close the app. */
function cullParcels() {
  if (!map.hasLayer(parcelLayer)) return;
  const b = map.getBounds().pad(0.3), w = b.getWest(), e = b.getEast(), so = b.getSouth(), n = b.getNorth();
  for (const x of liveIndex) {
    const g = x.l._cullGroup; if (!g) continue;
    const bb = bbOf(x.f), want = !(bb[2] < w || bb[0] > e || bb[3] < so || bb[1] > n), on = g.hasLayer(x.l);
    if (want && !on) g.addLayer(x.l); else if (!want && on && !x.l.isPopupOpen()) g.removeLayer(x.l);
  }
}
let cullT = null; function cullSoon() { clearTimeout(cullT); cullT = setTimeout(() => { try { cullParcels(); } catch (e) {} }, 30); }
map.on('moveend', cullSoon);
// Opening a parcel that was culled (from search, say) puts it back first.
const _openPop = L.Layer.prototype.openPopup;
L.Layer.prototype.openPopup = function () { if (!this._map && this._cullGroup && map.hasLayer(parcelLayer)) this._cullGroup.addLayer(this); return _openPop.apply(this, arguments); };
const OWNER_LABEL_MIN_Z = 13, OWNER_LABEL_MAX = 120;
function bbOf(f) {
  if (f._bb) return f._bb;
  let w = 180, s = 90, e = -180, n = -90;
  ringsOf(f.geometry).forEach(p => p[0].forEach(([x, y]) => { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }));
  return f._bb = [w, s, e, n];
}
// A spot inside the tract for the name: the centroid of its biggest piece, or the nearest inside point if the shape is bent.
function labelPoint(f) {
  if (f._lp !== undefined) return f._lp;
  const polys = ringsOf(f.geometry); if (!polys.length) return f._lp = null;
  const lat0 = polys[0][0][0][1], big = polys.reduce((a, p) => ringArea(p[0], lat0) > ringArea(a[0], lat0) ? p : a), r = big[0];
  let A = 0, cx = 0, cy = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const c = r[j][0] * r[i][1] - r[i][0] * r[j][1]; A += c; cx += (r[j][0] + r[i][0]) * c; cy += (r[j][1] + r[i][1]) * c; }
  let pt = A ? [cx / (3 * A), cy / (3 * A)] : r[0];
  if (!inGeom(pt, {type: 'Polygon', coordinates: big})) {
    const [w, s, e, n] = bbOf(f); let best = null, bd = Infinity;
    for (let i = 1; i < 12; i++) for (let k = 1; k < 12; k++) {
      const q = [w + (e - w) * i / 12, s + (n - s) * k / 12];
      if (!inGeom(q, {type: 'Polygon', coordinates: big})) continue;
      const d = (q[0] - pt[0]) ** 2 + (q[1] - pt[1]) ** 2; if (d < bd) { bd = d; best = q; }
    }
    pt = best || pt;
  }
  return f._lp = [pt[1], pt[0]];
}
const niceName = t => { t = String(t).trim(); if (t === t.toUpperCase()) t = t.toLowerCase().replace(/\b([a-z])/g, c => c.toUpperCase()).replace(/\b(Llc|Lp|Inc|Ii|Iii|Iv)\b/g, w => w.toUpperCase()); return t.length > 30 ? t.slice(0, 29) + '…' : t; };
function renderOwnerLabels() {
  ownerLabelLayer.clearLayers();
  if (!S.ownerLabels || !S.showParcels || map.getZoom() < OWNER_LABEL_MIN_Z) return;
  const b = map.getBounds(), cand = [];
  for (const {f} of allParcels()) {
    const bb = bbOf(f); if (bb[2] < b.getWest() || bb[0] > b.getEast() || bb[3] < b.getSouth() || bb[1] > b.getNorth()) continue;
    const s = parcelSummary(f); if (!s.owner || /^\(owner/.test(s.owner)) continue;
    const ac = parseFloat(s.acres) || s.calc || 0; if (ac < S.labelMinAc) continue;
    cand.push({f, s, ac});
  }
  cand.sort((a, c) => c.ac - a.ac);
  const placed = [];
  for (const c of cand) {
    if (placed.length >= OWNER_LABEL_MAX) break;
    const bb = bbOf(c.f), p1 = map.latLngToContainerPoint([bb[1], bb[0]]), p2 = map.latLngToContainerPoint([bb[3], bb[2]]);
    if (Math.abs(p2.x - p1.x) < 60 || Math.abs(p2.y - p1.y) < 26) continue; // too small on screen to fit a name
    const ll = labelPoint(c.f); if (!ll) continue;
    const name = niceName(c.s.owner), pt = map.latLngToContainerPoint(ll), hw = Math.max(name.length * 3.6, 24) + 6;
    const box = [pt.x - hw, pt.y - 16, pt.x + hw, pt.y + 16];
    if (placed.some(o => !(box[2] < o[0] || box[0] > o[2] || box[3] < o[1] || box[1] > o[3]))) continue; // don't stack labels
    placed.push(box);
    L.marker(ll, {interactive: false, keyboard: false, icon: L.divIcon({className: 'own-lab', iconSize: null,
      html: `<div>${esc(name)}<span>${Math.round(c.ac).toLocaleString()} ac</span></div>`})}).addTo(ownerLabelLayer);
  }
}
let ownerLabelT = null;
function scheduleOwnerLabels() { clearTimeout(ownerLabelT); ownerLabelT = setTimeout(() => { try { renderOwnerLabels(); } catch (e) {} }, 40); }
map.on('moveend', scheduleOwnerLabels);
function normalizeFC(gj) {
  if (Array.isArray(gj)) gj = {type: 'FeatureCollection', features: gj.flatMap(x => x.features || [])};
  if (gj.type === 'Feature') gj = {type: 'FeatureCollection', features: [gj]};
  if (!gj.features) throw new Error('No features found in that file');
  gj.features = gj.features.filter(f => f.geometry && /Polygon/.test(f.geometry.type));
  if (!gj.features.length) throw new Error('No property polygons in that file');
  const c = gj.features[0].geometry.coordinates.flat(3);
  if (Math.abs(c[0]) > 180 || Math.abs(c[1]) > 90) throw new Error('This file is not in latitude/longitude. Zip the shapefile with its .prj, or export it as GeoJSON (WGS84).');
  return gj;
}
$('#bLoadParcels').onclick = () => $('#fParcels').click();
$('#bFindCounty').onclick = findCounty;
$('#findCounty').addEventListener('keydown', e => { if (e.key === 'Enter') findCounty(); });
$('#fParcels').onchange = async e => {
  const f = e.target.files[0]; if (!f) return; e.target.value = '';
  $('#parcelStatus').textContent = 'Reading ' + f.name + '…';
  try {
    const n = f.name.toLowerCase(); let gj;
    if (n.endsWith('.zip')) gj = await shp(await f.arrayBuffer());
    else if (n.endsWith('.kml')) gj = toGeoJSON.kml(new DOMParser().parseFromString(await f.text(), 'text/xml'));
    else gj = JSON.parse(await f.text());
    const fc = normalizeFC(gj);
    S.parcelSets.push({name: f.name, fc});
    try { await kvSet('parcels', S.parcelSets); } catch (err) { toast('Loaded, but it could not be saved for offline: ' + err.message, 5000); }
    buildParcelLayer();
    const b = L.geoJSON(fc).getBounds(); if (b.isValid()) { showPage('map'); map.fitBounds(b); }
    toast(`Loaded ${fc.features.length.toLocaleString()} parcels`);
  } catch (err) { $('#parcelStatus').innerHTML = `<span class="bad">${esc(err.message)}</span>`; }
};
$('#bClearParcels').onclick = async () => { S.parcelSets = []; try { await kvSet('parcels', []); } catch (e) {} buildParcelLayer(); };
$('#ownerSearch').oninput = e => {
  const q = e.target.value.trim().toLowerCase(), box = $('#ownerResults');
  if (q.length < 2) { box.innerHTML = ''; return; }
  const hits = []; for (const x of allParcels()) { const s = parcelSummary(x.f); if ([s.owner, s.id, s.addr].join(' ').toLowerCase().includes(q)) { hits.push({x, s}); if (hits.length >= 40) break; } }
  box.innerHTML = hits.length ? hits.map((h, i) => `<div class="camrow" data-i="${i}" style="padding:8px 10px;margin-top:8px"><div class="grow"><div class="nm">${esc(h.s.owner)}</div><div class="small muted">${h.s.acres != null ? esc(h.s.acres) + ' ac · ' : ''}${esc(h.s.id || '')} ${esc(h.s.addr || '')}</div></div></div>`).join('') : '<div class="small muted" style="margin-top:8px">No matches</div>';
  box.querySelectorAll('.camrow').forEach(el => el.onclick = () => { const h = hits[+el.dataset.i]; showPage('map'); map.fitBounds(h.x.l.getBounds(), {maxZoom: 17}); setTimeout(() => h.x.l.openPopup(h.x.l.getBounds().getCenter()), 350); });
};

/* =========================================================
   TRAIL CAMERAS
   ========================================================= */
const TAGS = [['buck','Buck'],['doe','Doe'],['fawn','Fawn'],['hog','Hog'],['turkey','Turkey'],['coyote','Coyote'],['bear','Bear'],['person','Person'],['other','Other'],['empty','Empty']];
const ANIMAL = new Set(['buck','doe','fawn','hog','turkey','coyote','bear','other']);
const thumbURL = new Map();
async function thumbOf(id) {
  if (thumbURL.has(id)) return thumbURL.get(id);
  const b = await blobGet(id); const u = b?.thumb ? URL.createObjectURL(b.thumb) : ''; thumbURL.set(id, u); return u;
}
const cams = () => S.pins.filter(p => p.type === 'camera');
const camName = id => { const c = S.pins.find(p => p.id === id); return c ? (c.name || 'Camera') : 'Unassigned'; };

/* EXIF DateTimeOriginal (trail cams write the camera's clock time) */
async function exifTime(file) {
  try {
    const buf = await file.slice(0, 262144).arrayBuffer(), v = new DataView(buf);
    if (v.getUint16(0) !== 0xFFD8) return null;
    let o = 2;
    while (o < v.byteLength - 4) {
      const m = v.getUint16(o); if ((m & 0xFF00) !== 0xFF00) break;
      const len = v.getUint16(o + 2);
      if (m === 0xFFE1 && v.getUint32(o + 4) === 0x45786966) {
        const t = o + 10, le = v.getUint16(t) === 0x4949;
        const g16 = p => v.getUint16(p, le), g32 = p => v.getUint32(p, le);
        const SZ = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
        const ifd = off => { const n = g16(t + off), out = {}; for (let i = 0; i < n; i++) { const e = t + off + 2 + i*12, tag = g16(e), type = g16(e + 2), cnt = g32(e + 4); out[tag] = {cnt, at: cnt * (SZ[type] || 1) > 4 ? t + g32(e + 8) : e + 8}; } return out; };
        const str = en => { let s = ''; for (let i = 0; i < en.cnt - 1; i++) s += String.fromCharCode(v.getUint8(en.at + i)); return s; };
        const i0 = ifd(g32(t + 4)); let dt = null;
        if (i0[0x8769]) { const ex = ifd(g32(i0[0x8769].at)); if (ex[0x9003]) dt = str(ex[0x9003]); }
        if (!dt && i0[0x0132]) dt = str(i0[0x0132]);
        const mm = dt && dt.match(/(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/);
        return mm ? new Date(+mm[1], mm[2] - 1, +mm[3], +mm[4], +mm[5], +mm[6]).getTime() : null;
      }
      o += 2 + len;
    }
  } catch (e) {}
  return null;
}
async function shrink(file, max, q) {
  let src;
  try { src = await createImageBitmap(file); }
  catch (e) { src = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); }); }
  const w = src.width, h = src.height, s = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas'); c.width = Math.round(w * s); c.height = Math.round(h * s);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return new Promise(r => c.toBlob(r, 'image/jpeg', q));
}

let importCam = null;
$('#fPhotos').onchange = async e => {
  const files = [...e.target.files]; e.target.value = '';
  if (!files.length || !importCam) return;
  try { await navigator.storage?.persist?.(); } catch (_) {}
  const prog = $('#impProg'), msg = $('#impMsg');
  if (prog) { prog.style.display = 'block'; prog.max = files.length; prog.value = 0; }
  let ok = 0, bad = 0;
  for (const f of files) {
    try {
      const t = (await exifTime(f)) || f.lastModified || Date.now();
      const [full, thumb] = [await shrink(f, 1800, 0.82), await shrink(f, 360, 0.7)];
      const meta = {id: uid(), cam: importCam, t, tags: [], w: null, name: f.name, added: Date.now()};
      await photoAdd(meta, {full, thumb}); S.photos.push(meta); ok++;
    } catch (err) { bad++; }
    if (prog) prog.value = ok + bad; if (msg) msg.textContent = `Importing ${ok + bad} of ${files.length}…`;
  }
  toast(`Added ${ok} photo${ok === 1 ? '' : 's'}${bad ? ` (${bad} failed)` : ''}`);
  renderCams(); enrichWeather();
};

/* weather at the time of each photo (Open-Meteo history) */
let enriching = false;
async function enrichWeather() {
  if (enriching || !navigator.onLine) return; enriching = true;
  try {
    const todo = S.photos.filter(p => !p.w && p.cam && S.pins.find(c => c.id === p.cam));
    const groups = {}; todo.forEach(p => (groups[p.cam] ||= []).push(p));
    for (const [camId, list] of Object.entries(groups)) {
      const c = S.pins.find(x => x.id === camId);
      const cutoff = Date.now() - 6 * 86400000;
      for (const part of [list.filter(p => p.t < cutoff), list.filter(p => p.t >= cutoff)]) {
        if (!part.length) continue;
        const d = x => new Date(x).toISOString().slice(0, 10);
        const t0 = Math.min(...part.map(p => p.t)), t1 = Math.max(...part.map(p => p.t));
        const host = part[0].t < cutoff ? 'https://archive-api.open-meteo.com/v1/archive' : 'https://api.open-meteo.com/v1/forecast';
        const u = `${host}?latitude=${c.lat.toFixed(4)}&longitude=${c.lon.toFixed(4)}&start_date=${d(t0 - 86400000)}&end_date=${d(Math.min(t1 + 86400000, Date.now()))}` +
          `&hourly=temperature_2m,wind_speed_10m,wind_direction_10m,pressure_msl&wind_speed_unit=mph&temperature_unit=fahrenheit&timezone=GMT`;
        try {
          const r = await fetch(u); if (!r.ok) continue; const j = await r.json(), h = j.hourly; if (!h?.time) continue;
          const ts = h.time.map(x => Date.parse(x + ':00Z'));
          for (const p of part) {
            const i = Math.round((p.t - ts[0]) / 3600000);
            if (i < 0 || i >= ts.length || h.wind_direction_10m[i] == null) continue;
            p.w = {wd: h.wind_direction_10m[i], ws: h.wind_speed_10m[i], temp: h.temperature_2m[i], p: h.pressure_msl[i]};
            await photoPutMeta(p);
          }
        } catch (_) {}
      }
    }
  } finally { enriching = false; }
}
const moonOf = t => SunCalc.getMoonIllumination(new Date(t)).phase;

/* --- camera pages --- */
let camView = null, tagFilter = 'all', selMode = false, selected = new Set();
function openCamera(id) { camView = id; tagFilter = 'all'; selMode = false; selected.clear(); showPage('cams'); }
async function renderCams() {
  const body = $('#camsBody'), act = $('#camsActions');
  if (!camView) {
    $('#camsTitle').textContent = 'Cameras';
    act.innerHTML = `<button class="btn sm primary" id="bNewCam">＋ Camera</button>`;
    $('#bNewCam').onclick = () => startDrop('camera', null, p => { toast('Camera placed. Name it, then add photos.'); pinMarkers[p.id].openPopup(); });
    const list = cams();
    if (!list.length) { body.innerHTML = `<div class="card"><h3>No cameras yet</h3><div class="muted small">Tap <b>＋ Camera</b> to place a trail camera on the map. Then load photos from its SD card or your camera roll. Each photo gets the wind, temperature, and moon phase from when it was taken, and that's what builds your activity charts.</div></div>`; return; }
    body.innerHTML = '<div class="list">' + list.map(c => {
      const ph = S.photos.filter(p => p.cam === c.id).sort((a, b) => b.t - a.t);
      const counts = {}; ph.forEach(p => p.tags.forEach(t => counts[t] = (counts[t] || 0) + 1));
      const top = Object.entries(counts).filter(([k]) => k !== 'empty').sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${TAGS.find(t => t[0] === k)[1]} ${n}`).join(' · ');
      return `<div class="camrow" data-id="${c.id}"><div class="camthumb" data-thumb="${ph[0]?.id || ''}">${ph.length ? '' : 'No photos'}</div>
        <div class="grow"><div class="nm">${esc(c.name || 'Unnamed camera')}</div><div class="small muted">${ph.length} photos${ph[0] ? ' · last ' + fmtDate(ph[0].t) : ''}</div><div class="small">${top || '<span class="muted">No tags yet</span>'}</div></div>
        <div class="muted">›</div></div>`;
    }).join('') + '</div>';
    body.querySelectorAll('.camrow').forEach(el => el.onclick = () => openCamera(el.dataset.id));
    body.querySelectorAll('[data-thumb]').forEach(async el => { if (el.dataset.thumb) el.style.backgroundImage = `url(${await thumbOf(el.dataset.thumb)})`; });
    return;
  }
  // single camera gallery
  const c = S.pins.find(p => p.id === camView); if (!c) { camView = null; return renderCams(); }
  $('#camsTitle').textContent = c.name || 'Unnamed camera';
  act.innerHTML = `<button class="btn sm" id="bCamBack">‹ All</button><button class="btn sm" id="bCamMap">Map</button><button class="btn sm primary" id="bCamAdd">＋ Photos</button>`;
  $('#bCamBack').onclick = () => { camView = null; renderCams(); };
  $('#bCamMap').onclick = () => { showPage('map'); map.setView([c.lat, c.lon], 17); };
  $('#bCamAdd').onclick = () => { importCam = c.id; $('#fPhotos').click(); };
  const all = S.photos.filter(p => p.cam === c.id).sort((a, b) => b.t - a.t);
  const counts = {untagged: all.filter(p => !p.tags.length).length}; all.forEach(p => p.tags.forEach(t => counts[t] = (counts[t] || 0) + 1));
  const chips = [['all', 'All', all.length], ['untagged', 'Untagged', counts.untagged], ...TAGS.filter(([k]) => counts[k]).map(([k, n]) => [k, n, counts[k]])];
  const shown = all.filter(p => tagFilter === 'all' ? true : tagFilter === 'untagged' ? !p.tags.length : p.tags.includes(tagFilter));
  let html = `<progress id="impProg" style="display:none"></progress><div class="small muted" id="impMsg"></div>
    <div class="chipbar">${chips.map(([k, n, ct]) => `<div class="chip${tagFilter === k ? ' on' : ''}" data-f="${k}">${n}<span class="n">${ct}</span></div>`).join('')}</div>
    <div class="row" style="justify-content:space-between;margin-bottom:4px"><span class="small muted">${shown.length} shown${all.some(p => !p.w) && navigator.onLine ? ' · adding weather…' : ''}</span><button class="btn sm" id="bSel">${selMode ? 'Done' : 'Select'}</button></div>`;
  if (!all.length) html += `<div class="card muted small">No photos yet. Tap <b>＋ Photos</b> and pick them from your camera roll, or from the SD card through a card reader. The date and time come from each photo's data.</div>`;
  let lastDay = '';
  html += '<div>';
  shown.forEach(p => {
    const day = fmtDate(p.t);
    if (day !== lastDay) { html += (lastDay ? '</div>' : '') + `<div class="dayhdr">${day}</div><div class="grid">`; lastDay = day; }
    html += `<div class="ph-cell${selected.has(p.id) ? ' sel' : ''}" data-id="${p.id}"><span class="tm">${fmtT(p.t)}</span>${p.tags.length ? `<span class="tg">${p.tags.map(t => TAGS.find(x => x[0] === t)[1]).join(', ')}</span>` : ''}</div>`;
  });
  html += (lastDay ? '</div>' : '') + '</div>';
  if (selMode) html += `<div id="selBar"><div class="small muted" style="margin-bottom:6px">${selected.size} selected · tag them all:</div><div class="chips">${TAGS.map(([k, n]) => `<div class="chip" data-bt="${k}">${n}</div>`).join('')}<div class="chip" data-bt="_clear">Clear tags</div><div class="chip" data-bt="_del" style="color:#ff8a80">Delete</div></div></div>`;
  body.innerHTML = html;
  body.querySelectorAll('.chip[data-f]').forEach(el => el.onclick = () => { tagFilter = el.dataset.f; renderCams(); });
  $('#bSel').onclick = () => { selMode = !selMode; selected.clear(); renderCams(); };
  body.querySelectorAll('.ph-cell').forEach(async el => {
    el.onclick = () => { if (selMode) { selected.has(el.dataset.id) ? selected.delete(el.dataset.id) : selected.add(el.dataset.id); el.classList.toggle('sel'); const s = $('#selBar .small'); if (s) s.textContent = `${selected.size} selected · tag them all:`; } else openViewer(shown.map(p => p.id), el.dataset.id); };
    el.style.backgroundImage = `url(${await thumbOf(el.dataset.id)})`;
  });
  body.querySelectorAll('[data-bt]').forEach(el => {
    let armed = false;
    el.onclick = async () => {
      const k = el.dataset.bt, ps = S.photos.filter(p => selected.has(p.id));
      if (!ps.length) return toast('Select some photos first');
      if (k === '_del') { if (!armed) { armed = true; el.textContent = `Delete ${ps.length}?`; return; } await photoDel(ps.map(p => p.id)); S.photos = S.photos.filter(p => !selected.has(p.id)); selected.clear(); renderCams(); return; }
      for (const p of ps) { p.tags = k === '_clear' ? [] : k === 'empty' ? ['empty'] : [...new Set([...p.tags.filter(t => t !== 'empty'), k])]; await photoPutMeta(p); }
      selected.clear(); toast('Tagged'); renderCams();
    };
  });
}

/* --- photo viewer --- */
let vList = [], vIdx = 0, vURL = null;
async function openViewer(ids, id) { vList = ids; vIdx = ids.indexOf(id); $('#viewer').classList.add('on'); await showPhoto(); }
async function showPhoto() {
  const p = S.photos.find(x => x.id === vList[vIdx]); if (!p) return closeViewer();
  if (vURL) URL.revokeObjectURL(vURL);
  const b = await blobGet(p.id); vURL = b?.full ? URL.createObjectURL(b.full) : ''; $('#vImg').src = vURL;
  $('#vTitle').innerHTML = `<b>${esc(camName(p.cam))}</b><br>${fmtDate(p.t)} · ${fmtT(p.t)} <span class="muted">(${vIdx + 1}/${vList.length})</span>`;
  const m = PHASES[phaseIdx(moonOf(p.t))];
  $('#vWx').innerHTML = p.w ? `<div class="row" style="gap:10px"><div style="width:30px;height:30px">${arrowSVG((p.w.wd + 180) % 360)}</div><div>Wind <b>${card(p.w.wd)} ${Math.round(p.w.ws)} mph</b> · ${Math.round(p.w.temp)}°F · ${(p.w.p / 33.8639).toFixed(2)} inHg<br><span class="muted">${m}</span></div></div>`
    : `<span class="muted">${m} · weather is added when you have signal</span>`;
  $('#vTags').innerHTML = TAGS.map(([k, n]) => `<div class="chip${p.tags.includes(k) ? ' on' : ''}" data-k="${k}">${n}</div>`).join('');
  $$('#vTags .chip').forEach(el => el.onclick = async () => {
    const k = el.dataset.k;
    if (p.tags.includes(k)) p.tags = p.tags.filter(t => t !== k);
    else p.tags = k === 'empty' ? ['empty'] : [...p.tags.filter(t => t !== 'empty'), k];
    await photoPutMeta(p); showPhoto();
  });
  $('#vPrev').style.visibility = vIdx > 0 ? 'visible' : 'hidden';
  $('#vNext').style.visibility = vIdx < vList.length - 1 ? 'visible' : 'hidden';
  $('#vDel').textContent = 'Delete'; vDelArmed = false;
}
let vDelArmed = false;
function closeViewer() { $('#viewer').classList.remove('on'); if (vURL) URL.revokeObjectURL(vURL); vURL = null; renderCams(); }
$('#vClose').onclick = closeViewer;
$('#vPrev').onclick = () => { if (vIdx > 0) { vIdx--; showPhoto(); } };
$('#vNext').onclick = () => { if (vIdx < vList.length - 1) { vIdx++; showPhoto(); } };
$('#vDel').onclick = async () => {
  if (!vDelArmed) { vDelArmed = true; $('#vDel').textContent = 'Tap again'; return; }
  const id = vList[vIdx]; await photoDel([id]); S.photos = S.photos.filter(p => p.id !== id); thumbURL.delete(id);
  vList.splice(vIdx, 1); if (!vList.length) return closeViewer(); vIdx = Math.min(vIdx, vList.length - 1); showPhoto();
};
(() => { let x0 = null; const el = $('.vimg');
  el.addEventListener('touchstart', e => x0 = e.touches[0].clientX, {passive: true});
  el.addEventListener('touchend', e => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 50) (dx < 0 ? $('#vNext') : $('#vPrev')).click(); x0 = null; }); })();

/* =========================================================
   ACTIVITY + GAME PLAN
   ========================================================= */
function fillFilters() {
  const fc = $('#fCam'), cur = fc.value;
  fc.innerHTML = '<option value="all">All cameras</option>' + cams().map(c => `<option value="${c.id}">${esc(c.name || 'Unnamed camera')}</option>`).join('');
  if ([...fc.options].some(o => o.value === cur)) fc.value = cur;
  const fs = $('#fSpecies'), cs = fs.value;
  fs.innerHTML = '<option value="all">All animals</option>' + TAGS.filter(([k]) => ANIMAL.has(k)).map(([k, n]) => `<option value="${k}">${n}</option>`).join('');
  fs.value = cs || 'all';
  if (!fs.value) fs.value = 'all';
}
['#fCam', '#fSpecies', '#fPeriod'].forEach(s => $(s).onchange = renderActivity);
/* A sighting = tagged photos at one camera, grouped when less than 10 minutes apart (one deer = one burst). */
function sightings() {
  const cam = $('#fCam').value, sp = $('#fSpecies').value, days = +$('#fPeriod').value;
  const since = days ? Date.now() - days * 86400000 : 0;
  const ps = S.photos.filter(p => (cam === 'all' || p.cam === cam) && p.t >= since && (sp === 'all' ? p.tags.some(t => ANIMAL.has(t)) : p.tags.includes(sp)))
    .sort((a, b) => a.cam === b.cam ? a.t - b.t : a.cam < b.cam ? -1 : 1);
  const ev = []; let last = null;
  ps.forEach(p => { if (last && last.cam === p.cam && p.t - last.t < 10 * 60000) { last = p; return; } ev.push(p); last = p; });
  return {ev, photos: ps.length};
}
function barChart(id, labels, values, opts = {}) {
  const W = 340, H = 130, pl = 24, pb = 18, n = values.length, max = Math.max(1, ...values);
  const bw = (W - pl) / n, gap = Math.min(4, bw * 0.25);
  const peak = values.indexOf(Math.max(...values));
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H + 4}" role="img" aria-label="${esc(opts.title || '')}">`;
  (opts.shade || []).forEach(i => s += `<rect class="night" x="${pl + i*bw}" y="0" width="${bw}" height="${H - pb}"/>`);
  [0, .5, 1].forEach(f => { const y = (H - pb) * (1 - f) + 2; s += `<line class="grid" x1="${pl}" x2="${W}" y1="${y}" y2="${y}"/><text x="${pl - 4}" y="${y + 3}" text-anchor="end">${Math.round(max * f)}</text>`; });
  values.forEach((v, i) => {
    const h = (H - pb - 2) * v / max, x = pl + i*bw + gap/2, y = H - pb - h, w = bw - gap, r = Math.min(4, w/2, h);
    if (v > 0) s += `<path class="bar${opts.shade?.includes(i) ? ' dim' : ''}" d="M${x} ${H - pb}V${y + r}a${r} ${r} 0 0 1 ${r} ${-r}h${w - 2*r}a${r} ${r} 0 0 1 ${r} ${r}V${H - pb}z"/>`;
    if (i === peak && v > 0) s += `<text class="lbl" x="${x + w/2}" y="${y - 4}" text-anchor="middle">${v}</text>`;
    if (labels[i]) s += `<text x="${x + w/2}" y="${H - 4}" text-anchor="middle">${labels[i]}</text>`;
    s += `<rect class="hit" data-chart="${id}" data-i="${i}" x="${pl + i*bw}" y="0" width="${bw}" height="${H}"/>`;
  });
  return s + '</svg>';
}
function renderActivity() {
  fillFilters();
  const body = $('#actBody'), {ev, photos} = sightings(), spName = $('#fSpecies').selectedOptions[0]?.text || '';
  const tagged = S.photos.filter(p => p.tags.length).length;
  if (!S.photos.length) { body.innerHTML = `<div class="card"><h3>No photos yet</h3><div class="small muted">Add a camera on the Cameras tab, load photos, and tag them (Buck, Doe, Hog…). The charts here show when and in what weather your animals move.</div></div>`; return; }
  if (!ev.length) { body.innerHTML = `<div class="card small muted">No ${spName.toLowerCase()} sightings match these filters. You have ${S.photos.length} photos, ${tagged} tagged.</div>`; return; }
  const hours = Array(24).fill(0), wind = Array(8).fill(0), moon = Array(8).fill(0); let nW = 0;
  ev.forEach(p => { hours[new Date(p.t).getHours()]++; moon[phaseIdx(moonOf(p.t))]++; if (p.w) { wind[sector8(p.w.wd)]++; nW++; } });
  const temps = ev.filter(p => p.w).map(p => p.w.temp);
  let tl = [], tv = [];
  if (temps.length) { const lo = Math.floor(Math.min(...temps) / 10) * 10, hi = Math.floor(Math.max(...temps) / 10) * 10; for (let b = lo; b <= hi; b += 10) { tl.push(b + '°'); tv.push(temps.filter(t => t >= b && t < b + 10).length); } }
  const at = cams().find(c => c.id === $('#fCam').value) || cams()[0] || {lat: hereLatLon()[0], lon: hereLatLon()[1]};
  const w = legalWindow(Date.now(), at.lat, at.lon), srH = new Date(w.sunrise).getHours(), ssH = new Date(w.sunset).getHours();
  const night = [...Array(24).keys()].filter(h => h < srH || h > ssH);
  const pk = hours.indexOf(Math.max(...hours)), daylight = ev.filter(p => { const h = new Date(p.t).getHours(); return h >= srH && h <= ssH; }).length;
  const tips = {};
  tips.hour = i => `${fmtHr(i)}–${fmtHr((i + 1) % 24)}: ${hours[i]} sighting${hours[i] === 1 ? '' : 's'}`;
  tips.wind = i => `Wind from ${DIR8[i]}: ${wind[i]} sighting${wind[i] === 1 ? '' : 's'}`;
  tips.temp = i => `${tl[i]}s °F: ${tv[i]} sightings`;
  tips.moon = i => `${PHASES[i]}: ${moon[i]} sightings`;
  body.innerHTML = `
    <div class="stat"><div><b>${ev.length}</b><span>${esc(spName)} sightings</span></div><div><b>${fmtHr(pk)}</b><span>Peak hour</span></div><div><b>${Math.round(daylight / ev.length * 100)}%</b><span>In daylight</span></div></div>
    <div class="card"><h3>Game plan · next 3 days</h3><div id="gpBody"></div></div>
    <div class="card"><h3>Time of day</h3>${barChart('hour', hours.map((_, i) => i % 3 === 0 ? fmtHr(i) : ''), hours, {shade: night, title: 'Sightings by hour'})}<div class="tip" id="tip-hour">Tap a bar. Shaded hours are dark.</div></div>
    <div class="card"><h3>Wind direction (blowing from)</h3>${nW ? barChart('wind', DIR8, wind, {title: 'Sightings by wind'}) + `<div class="tip" id="tip-wind">${nW} of ${ev.length} sightings have weather attached.</div>` : '<div class="small muted">Weather gets attached when you are online and the camera is placed on the map.</div>'}</div>
    ${tv.length ? `<div class="card"><h3>Temperature</h3>${barChart('temp', tl, tv, {title: 'Sightings by temperature'})}<div class="tip" id="tip-temp">&nbsp;</div></div>` : ''}
    <div class="card"><h3>Moon phase</h3>${barChart('moon', PHASE_SHORT, moon, {title: 'Sightings by moon phase'})}<div class="tip" id="tip-moon">&nbsp;</div></div>
    <div class="small muted">Photos less than 10 minutes apart at the same camera count as one sighting, so a burst of 8 pictures of one buck counts once. With fewer than about 30 sightings, the patterns are mostly noise. These charts don't account for how many days each camera was out.</div>`;
  body.querySelectorAll('.hit').forEach(r => r.onclick = () => { const id = r.dataset.chart; $('#tip-' + id).textContent = tips[id](+r.dataset.i); });
  renderGamePlan(ev, hours, wind, nW);
}
function renderGamePlan(ev, hours, wind, nW) {
  const el = $('#gpBody');
  if (!S.wx) { el.innerHTML = '<div class="small muted">Needs a forecast. Open the Weather tab with signal.</div>'; return; }
  if (ev.length < 12) { el.innerHTML = `<div class="small muted">Needs at least 12 sightings of this animal (you have ${ev.length}). Keep tagging photos.</div>`; return; }
  const N = ev.length, meanW = nW / 8;
  const rateH = hours.map(c => (c + 0.5) / (N + 12));
  const windF = s => nW >= 15 ? Math.min(1.8, Math.max(0.5, (wind[s] + 1) / (meanW + 1))) : 1;
  const days = {};
  S.wx.hours.filter(h => h.t > Date.now() - 3600000 && isLegal(h.t, S.wx.lat, S.wx.lon)).forEach(h => {
    const k = new Date(h.t).toDateString(); (days[k] ||= []).push({h, score: rateH[new Date(h.t).getHours()] * windF(sector8(h.wd))});
  });
  const all = Object.values(days).flat(); if (!all.length) { el.innerHTML = '<div class="small muted">No forecast hours left in legal light.</div>'; return; }
  const max = Math.max(...all.map(x => x.score));
  el.innerHTML = Object.values(days).slice(0, 3).map(arr => {
    const best = arr.reduce((a, b) => b.score > a.score ? b : a);
    return `<div class="gp-day"><div class="row" style="justify-content:space-between"><b>${fmtDate(arr[0].h.t)}</b><span class="small">Best: <b>${fmtH(best.h.t)}</b> · ${card(best.h.wd)} wind</span></div>
      <div class="heat" style="grid-template-columns:repeat(${arr.length},1fr)">${arr.map(x => `<div title="${fmtH(x.h.t)}" style="opacity:${(0.12 + 0.88 * x.score / max).toFixed(2)}"></div>`).join('')}</div>
      <div class="heat-lbl" style="grid-template-columns:repeat(${arr.length},1fr)">${arr.map((x, i) => `<span>${i % 2 === 0 ? fmtH(x.h.t) : ''}</span>`).join('')}</div></div>`;
  }).join('') + `<div class="small muted">Brighter means more likely, based only on your photos. It's scored by when your sightings happen${nW >= 15 ? ' and which winds they happen on' : ''}, matched against the forecast. It's a pattern-match from your own data, not a deer movement model.</div>`;
}

/* ---------- offline tiles ---------- */
const lon2x = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z);
const lat2y = (lat, z) => Math.floor((1 - Math.log(Math.tan(lat * rad) + 1 / Math.cos(lat * rad)) / Math.PI) / 2 * 2 ** z);
const clampLat = v => Math.max(-85, Math.min(85, v)), clampLon = v => Math.max(-180, Math.min(179.9999, v));
// Tile ranges for the view. Counted with arithmetic so a zoomed-out view never builds a giant list.
function tileRanges() {
  const b = map.getBounds(), maxZ = +$('#dlMaxZ').value, minZ = Math.max(11, Math.min(Math.floor(map.getZoom()), maxZ) - 3), out = [];
  for (let z = minZ; z <= maxZ; z++) {
    const x0 = lon2x(clampLon(b.getWest()), z), x1 = lon2x(clampLon(b.getEast()), z), y0 = lat2y(clampLat(b.getNorth()), z), y1 = lat2y(clampLat(b.getSouth()), z);
    out.push({z, x0, x1, y0, y1, n: (x1 - x0 + 1) * (y1 - y0 + 1)});
  }
  return out;
}
const TILE_CAP = 6000;
const tileCount = () => 2 * tileRanges().reduce((a, r) => a + r.n, 0);
function tileList() {
  if (tileCount() > TILE_CAP) return null;
  const out = [];
  for (const key of ['usgsImg', 'usgsTopo']) for (const r of tileRanges())
    for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) out.push(TILE[key].replace('{z}', r.z).replace('{x}', x).replace('{y}', y));
  return out;
}
function updateDlEstimate() {
  const el = $('#dlEstimate'); if (!el) return; const n = tileCount();
  el.innerHTML = n > TILE_CAP ? '<span class="warn">Area too big. Zoom the map in to your property first.</span>' : `${n.toLocaleString()} tiles, about ${Math.max(1, Math.round(n * 0.02))} MB`;
}
$('#dlMaxZ').onchange = updateDlEstimate;
const MB_PER_TILE = 0.02; // USGS aerial tiles average roughly 20 KB; real size varies with the ground (woods vs fields)
const usgsUrl = (key, z, x, y) => TILE[key].replace('{z}', z).replace('{x}', x).replace('{y}', y);
// Tiles covering a set of lat/lng boxes at maxZ, plus every zoom out to 11, as "z/x/y" keys.
function tilesForBoxes(boxes, maxZ) {
  const keys = new Set();
  for (const [w, sth, e, n] of boxes) {
    const x0 = lon2x(clampLon(w), maxZ), x1 = lon2x(clampLon(e), maxZ), y0 = lat2y(clampLat(n), maxZ), y1 = lat2y(clampLat(sth), maxZ);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = maxZ, xx = x, yy = y; z >= 11; z--, xx >>= 1, yy >>= 1) keys.add(`${z}/${xx}/${yy}`);
  }
  return keys;
}
// A county's map: only tiles that touch its parcels, so the empty corners of the county's box aren't saved.
function countyTileKeys(src, maxZ) { return tilesForBoxes([...LIVE[src.id].feat.values()].map(bbOf), maxZ); }
// Around pins: a box about 1.5 km (~1 mile) out from each pin.
function pinTileKeys(maxZ) {
  const dLat = 1.5 / 111;
  return tilesForBoxes(S.pins.filter(p => typeof p.lat === 'number').map(p => { const dLng = dLat / Math.cos(p.lat * rad); return [p.lng - dLng, p.lat - dLat, p.lng + dLng, p.lat + dLat]; }), maxZ);
}
const mbOf = n => Math.max(1, Math.round(n * MB_PER_TILE));
// Download through the service worker (which keeps USGS tiles); tiles already saved come straight back from the phone.
async function saveTiles(urls, onProg) {
  try { await navigator.storage?.persist?.(); } catch (e) {}
  let done = 0, fail = 0; const q = urls.slice();
  await Promise.all(Array.from({length: 6}, async () => { while (q.length) { const u = q.shift();
    try { await fetch(u, {mode: 'no-cors'}); } catch (e) { fail++; } onProg && onProg(++done, urls.length, fail); } }));
  return {done, fail};
}
async function saveCountyMap(src, maxZ, btn) {
  if (!navigator.serviceWorker?.controller) return toast('Offline saving needs the app opened from its web address. Reload once.');
  if (!navigator.onLine) return toast('Needs signal (WiFi is best)');
  const keys = [...countyTileKeys(src, maxZ)], urls = keys.map(k => { const [z, x, y] = k.split('/'); return usgsUrl('usgsImg', z, x, y); });
  btn.disabled = true; countyMapBusy[src.id] = true;
  const r = await saveTiles(urls, (d, n) => { btn.textContent = `Saving map… ${Math.round(d / n * 100)}%`; });
  countyMapBusy[src.id] = false;
  const cm = ls.get('countyMap', {}); cm[src.id] = {z: maxZ, n: urls.length, fail: r.fail, at: Date.now()}; ls.set('countyMap', cm);
  toast(r.fail ? `${src.name} map saved with ${r.fail} misses. Run it again on better signal.` : `${src.name} map saved for offline ✔`, 4000);
  renderSources(); renderOffStatus();
}
var countyMapBusy = {}; // var: the county list can draw before this line runs
$('#bSavePins').onclick = async () => {
  if (!S.pins.length) return toast('Drop some pins first (stands, gates, plots)');
  if (!navigator.serviceWorker?.controller || !navigator.onLine) return toast('Needs signal and the app opened from its web address');
  const maxZ = +$('#dlMaxZ').value, keys = [...pinTileKeys(maxZ)], urls = keys.map(k => { const [z, x, y] = k.split('/'); return usgsUrl('usgsImg', z, x, y); });
  const prog = $('#dlProg'), b = $('#bSavePins'); prog.style.display = 'block'; prog.max = urls.length; prog.value = 0; b.disabled = true;
  const r = await saveTiles(urls, (d, n) => { prog.value = d; $('#dlMsg').textContent = `${d} / ${n}`; });
  b.disabled = false;
  $('#dlMsg').innerHTML = r.fail ? `<span class="warn">Saved with ${r.fail} misses. Run it again on better signal.</span>` : `<span class="good">Aerial map around your ${S.pins.length} pins saved ✔</span>`;
  renderOffStatus();
};
function updatePinEstimate() { const el = $('#pinEstimate'); if (el) el.textContent = S.pins.length ? `about ${mbOf(pinTileKeys(+$('#dlMaxZ').value).size)} MB` : 'no pins yet'; }
$('#dlMaxZ').addEventListener('change', updatePinEstimate);
$('#bDownload').onclick = async () => {
  if (!navigator.serviceWorker?.controller) { $('#dlMsg').innerHTML = '<span class="warn">Offline saving needs the app opened from its web address. Reload once after the first visit.</span>'; return; }
  const urls = tileList(); if (!urls) { toast('Too big. Zoom the map in to your property first.'); return; }
  try { await navigator.storage?.persist?.(); } catch (e) {}
  const prog = $('#dlProg'); prog.style.display = 'block'; prog.max = urls.length; prog.value = 0; let done = 0, fail = 0; const q = urls.slice();
  $('#bDownload').disabled = true;
  await Promise.all(Array.from({length: 6}, async () => { while (q.length) { const u = q.shift(); try { await fetch(u, {mode: 'no-cors'}); } catch (e) { fail++; } prog.value = ++done; $('#dlMsg').textContent = `${done} / ${urls.length}`; } }));
  $('#bDownload').disabled = false;
  $('#dlMsg').innerHTML = fail ? `<span class="warn">Saved with ${fail} misses. Run it again on better signal.</span>` : '<span class="good">Area saved for offline ✔</span>';
  renderOffStatus();
};
$('#bClearTiles').onclick = async () => { try { await caches.delete('hm-tiles'); toast('Saved map cleared'); } catch (e) {} renderOffStatus(); };
async function renderOffStatus() {
  const sw = !!navigator.serviceWorker?.controller; let tiles = '—', used = '';
  try { if (self.caches) { const c = await caches.open('hm-tiles'); tiles = (await c.keys()).length.toLocaleString(); } } catch (e) {}
  try { const est = await navigator.storage.estimate(); used = `${(est.usage / 1048576).toFixed(0)} MB of ${(est.quota / 1073741824).toFixed(1)} GB`; } catch (e) {}
  updatePinEstimate();
  $('#offStatus').innerHTML = `<div>Connection</div><div>${navigator.onLine ? '<span class="good">Online</span>' : '<span class="warn">Offline</span>'}</div>
    <div>Offline mode</div><div>${sw ? '<span class="good">Ready</span>' : '<span class="warn">Not active yet</span>'}</div>
    <div>Saved tiles</div><div>${tiles}</div><div>Storage</div><div>${used || '—'}</div>
    <div>Forecast</div><div>${S.wx ? `saved ${fmtDur(Date.now() - S.wx.fetchedAt)} ago` : 'none yet'}</div>`;
}

/* ---------- backup ---------- */
$('#bExport').onclick = async () => {
  const data = JSON.stringify({app: 'huntmap', version: 2, exported: Date.now(), pins: S.pins, photoTags: S.photos.map(({id, cam, t, tags, w, name}) => ({id, cam, t, tags, w, name}))});
  try { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], {type: 'application/json'})); a.download = `huntmap-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click(); toast('Backup saved'); }
  catch (e) { try { await navigator.clipboard.writeText(data); toast('Backup copied'); } catch (_) { toast('Export failed'); } }
};
$('#bImportBtn').onclick = () => $('#fImport').click();
$('#fImport').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const j = JSON.parse(await f.text()); const ids = new Set(S.pins.map(p => p.id)); let n = 0;
    (j.pins || []).forEach(p => { if (p && typeof p.lat === 'number' && !ids.has(p.id)) { S.pins.push(p); n++; } });
    let t = 0; for (const pt of (j.photoTags || [])) { const p = S.photos.find(x => x.id === pt.id); if (p) { p.tags = pt.tags || []; p.w = p.w || pt.w; await photoPutMeta(p); t++; } }
    savePins(); renderPins(); toast(`Imported ${n} pins${t ? `, ${t} photo tags` : ''}`);
  } catch (err) { toast('That file is not a Hunt Map backup'); }
};

/* ---------- map search: counties, owner names and addresses, with suggestions ---------- */
const sq = $('#q'), sugg = $('#sugg');
let suggT = null, suggSeq = 0, suggOwners = [], geoHits = [], geoMarker = null;
const srcForCounty = c => PARCEL_SOURCES.find(s => s.counties && s.counties.includes(c.n));
function hideSugg() { sugg.style.display = 'none'; sugg.innerHTML = ''; }
function suggRow(icon, main, sub, data) { return `<div class="sg" ${data}><span class="sgi">${icon}</span><div class="grow"><div class="nm">${main}</div>${sub ? `<div class="small muted">${sub}</div>` : ''}</div></div>`; }
const looksLikeAddress = q => /^\d+[a-z]?\s+\S/i.test(q.trim());
function renderSugg(local, remote, loading) {
  const q = sq.value.trim(); if (q.length < 2) return hideSugg();
  let h = '';
  const ql = q.toLowerCase();
  const cs = GA.filter(c => c.n.toLowerCase().startsWith(ql)).concat(GA.filter(c => !c.n.toLowerCase().startsWith(ql) && c.n.toLowerCase().includes(ql))).slice(0, 4);
  if (cs.length) h += '<div class="sgh">Counties</div>' + cs.map(c => { const src = srcForCounty(c);
    return suggRow('📍', esc(c.n) + ' County', src ? (src.f.owner ? 'Property lines + owner names' : 'Property lines only') : 'No free property lines yet', `data-county="${c.fips}"`); }).join('');
  const geoRow = q.length >= 4 && navigator.onLine ? '<div class="sgh">Any address</div>' + suggRow('📫', 'Find address: ' + esc(q), 'Street address lookup · © OpenStreetMap', 'data-geo="1"') : '';
  if (looksLikeAddress(q)) h = geoRow + h;
  if (local.length) h += '<div class="sgh">On loaded parcels</div>' + local.map((x, i) => x.byAddr
    ? suggRow('🏡', esc(x.s.addr), [esc(x.s.owner), x.s.acres != null ? esc(x.s.acres) + ' ac' : ''].filter(Boolean).join(' · '), `data-local="${i}" data-addr="1"`)
    : suggRow('🏠', esc(x.s.owner), [x.s.acres != null ? esc(x.s.acres) + ' ac' : '', esc(x.s.id || '')].filter(Boolean).join(' · '), `data-local="${i}"`)).join('');
  if (remote.length) h += '<div class="sgh">Parcels nearby</div>' + remote.map((x, i) => x.byAddr
    ? suggRow('🏡', esc(x.addr), [esc(x.owner), esc(x.county), x.acres != null ? esc(x.acres) + ' ac' : ''].filter(Boolean).join(' · '), `data-remote="${i}" data-addr="1"`)
    : suggRow('🔎', esc(x.owner), [esc(x.county), x.acres != null ? esc(x.acres) + ' ac' : '', esc(x.pid || '')].filter(Boolean).join(' · '), `data-remote="${i}"`)).join('');
  if (loading) h += '<div class="sgh">Searching parcels nearby…</div>';
  if (!looksLikeAddress(q)) h += geoRow;
  if (!h) h = '<div class="sgh">No matches</div>';
  sugg.innerHTML = h; sugg.style.display = 'block';
  sugg.querySelectorAll('[data-county]').forEach(el => el.onclick = () => goCounty(GA.find(c => c.fips === el.dataset.county)));
  sugg.querySelectorAll('[data-local]').forEach(el => el.onclick = () => { const x = local[+el.dataset.local]; doneSearch(); map.fitBounds(x.l.getBounds(), {maxZoom: 17}); setTimeout(() => x.l.openPopup(x.l.getBounds().getCenter()), 350); });
  sugg.querySelectorAll('[data-remote]').forEach(el => el.onclick = () => goRemote(remote[+el.dataset.remote]));
  sugg.querySelectorAll('[data-geo]').forEach(el => el.onclick = () => findAddress(q));
}
function localOwnerHits(ql) {
  const out = [], seen = new Set();
  for (const x of allParcels()) {
    const s = parcelSummary(x.f), byOwner = s.owner && s.owner.toLowerCase().includes(ql), byAddr = !byOwner && s.addr && String(s.addr).toLowerCase().includes(ql);
    if ((byOwner || byAddr) && !seen.has(s.owner + s.id)) { seen.add(s.owner + s.id); out.push({x, s, l: x.l, byAddr}); if (out.length >= 5) break; }
  }
  return out;
}
// Ask the county servers near the map for owners matching the text (works for parcels you haven't loaded yet).
async function remoteOwnerHits(q, seq) {
  if (!navigator.onLine) return [];
  const c = map.getCenter(), b = map.getBounds().pad(0.6);
  const srcs = PARCEL_SOURCES.filter(src => src.f && (src.f.owner || src.f.addr) && bboxHits(b, src.bbox))
    .sort((a, z) => Math.hypot((a.bbox[0] + a.bbox[2]) / 2 - c.lng, (a.bbox[1] + a.bbox[3]) / 2 - c.lat) - Math.hypot((z.bbox[0] + z.bbox[2]) / 2 - c.lng, (z.bbox[1] + z.bbox[3]) / 2 - c.lat)).slice(0, 5);
  const like = q.toUpperCase().replace(/'/g, "''").replace(/[%_]/g, '');
  const res = await Promise.all(srcs.map(async src => {
    try {
      const flds = [src.oid || 'OBJECTID', src.f.owner, src.f.acres, src.f.id, src.f.addr].filter(Boolean).join(',');
      const where = [src.f.owner, src.f.addr].filter(Boolean).map(f => `UPPER(${f}) LIKE '%${like}%'`).join(' OR ');
      const u = `${src.url}/query?where=${encodeURIComponent(where)}&outFields=${encodeURIComponent(flds)}&returnGeometry=false&resultRecordCount=6&f=json`;
      const j = await fetch(u).then(r => r.json());
      return (j.features || []).map(ft => { const a = ft.attributes, owner = src.f.owner ? clean(a[src.f.owner]) : null, addr = src.f.addr ? clean(a[src.f.addr]) : null;
        return {src, oid: a[src.oid || 'OBJECTID'], owner: owner || '(owner not in this free data)', addr, byAddr: !!addr && !(owner && owner.toUpperCase().includes(like)) && addr.toUpperCase().includes(like),
          acres: src.f.acres ? a[src.f.acres] : null, pid: src.f.id ? clean(a[src.f.id]) : null, county: src.name}; });
    } catch (e) { return []; }
  }));
  return seq === suggSeq ? res.flat().filter(x => x.owner || x.addr).slice(0, 10) : null;
}
sq.addEventListener('input', () => {
  const q = sq.value.trim(), ql = q.toLowerCase(), seq = ++suggSeq;
  const local = q.length >= 3 ? localOwnerHits(ql) : [];
  renderSugg(local, [], q.length >= 3 && navigator.onLine);
  clearTimeout(suggT);
  if (q.length >= 3) suggT = setTimeout(async () => { let r = await remoteOwnerHits(q, seq); if (r) {
    const have = new Set(local.map(x => (x.s.owner + '|' + (x.s.id || '')).toUpperCase()));
    r = r.filter(x => !have.has((x.owner + '|' + (x.pid || '')).toUpperCase())); // already listed under loaded parcels
    suggOwners = r; renderSugg(local, r, false); } }, 400);
});
sq.addEventListener('focus', () => { if (sq.value.trim().length >= 2) sq.dispatchEvent(new Event('input')); });
sq.addEventListener('keydown', e => { if (e.key === 'Enter') { const q = sq.value.trim(); if (looksLikeAddress(q)) { const mine = sugg.querySelector('[data-addr]'); if (mine) { mine.click(); return; } if (navigator.onLine) { findAddress(q); return; } } const first = sugg.querySelector('.sg'); if (first) first.click(); } if (e.key === 'Escape') doneSearch(); });
$('#qClear').onclick = () => { sq.value = ''; hideSugg(); sq.blur(); };
map.on('click', () => { hideSugg(); sq.blur(); });
function doneSearch() { hideSugg(); sq.blur(); }
function goCounty(c) {
  doneSearch(); sq.value = c.n + ' County';
  map.fitBounds([[c.b[1], c.b[0]], [c.b[3], c.b[2]]]);
  const src = srcForCounty(c);
  toast(src ? `${c.n} County: zoom in to see property lines` : `${c.n} County has no free property lines yet. See More → County property lines.`, 3500);
}
async function goRemote(x) {
  doneSearch(); sq.value = x.byAddr ? x.addr : x.owner;
  try {
    const u = `${x.src.url}/query?objectIds=${x.oid}&outFields=*&outSR=4326&f=${x.src.kind === 'json' ? 'json' : 'geojson'}`;
    const j = await fetch(u).then(r => r.json());
    const fs = x.src.kind === 'json' ? esriToGeo(j, x.src.oid) : (j.features || []);
    addLive(x.src, fs); saveLive(x.src);
    const id = fs[0] && (fs[0].id ?? fs[0].properties?.[x.src.oid]);
    const hit = liveIndex.find(e => e.src === x.src.id && e.f.id === id);
    if (hit) { map.fitBounds(hit.l.getBounds(), {maxZoom: 17}); setTimeout(() => hit.l.openPopup(hit.l.getBounds().getCenter()), 400); }
    else toast('Could not load that parcel');
  } catch (e) { toast('Could not load that parcel'); }
}

/* Any street address: OpenStreetMap's Nominatim. Its rules allow a search when you ask (not on every keystroke),
   so it runs only when you tap "Find address" or press Enter. Results lean toward the area on screen and Georgia. */
async function findAddress(q) {
  if (!navigator.onLine) return toast('Address lookup needs signal');
  sugg.innerHTML = '<div class="sgh">Looking up address…</div>'; sugg.style.display = 'block';
  const c = map.getCenter(), d = 1.5, hasState = /\b(ga|georgia|al|fl|sc|nc|tn|\d{5})\b/i.test(q);
  const u = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&countrycodes=us&q=' + encodeURIComponent(hasState ? q : q + ', Georgia') +
    `&viewbox=${c.lng - d},${c.lat + d},${c.lng + d},${c.lat - d}`;
  let res = [];
  try { const r = await fetch(u + '&accept-language=en'); if (!r.ok) throw new Error('HTTP ' + r.status); res = await r.json(); }
  catch (e) { sugg.innerHTML = '<div class="sgh">Address lookup failed. Try again in a moment.</div>'; return; }
  geoHits = (res || []).filter(x => isFinite(+x.lat) && isFinite(+x.lon));
  if (!geoHits.length) { sugg.innerHTML = '<div class="sgh">No address found. Try adding the town, e.g. "123 Main St, Danville"</div>'; return; }
  if (geoHits.length === 1) return goAddress(geoHits[0]);
  sugg.innerHTML = '<div class="sgh">Addresses · © OpenStreetMap</div>' + geoHits.map((x, i) => {
    const [main, ...rest] = addrParts(x);
    return suggRow('📫', esc(main), esc(rest.slice(0, 3).join(', ')), `data-geoi="${i}"`);
  }).join('');
  sugg.querySelectorAll('[data-geoi]').forEach(el => el.onclick = () => goAddress(geoHits[+el.dataset.geoi]));
}
// Nominatim writes "1450, Deer Run Road, ...": put the house number back with its street.
function addrParts(x) { const p = String(x.display_name).split(', '); if (p.length > 1 && /^\d+[a-z]?$/i.test(p[0])) p.splice(0, 2, p[0] + ' ' + p[1]); return p; }
function goAddress(x) {
  doneSearch(); const ll = [+x.lat, +x.lon], label = addrParts(x).slice(0, 2).join(', ');
  sq.value = label;
  if (geoMarker) map.removeLayer(geoMarker);
  geoMarker = L.circleMarker(ll, {radius: 9, color: '#fff', weight: 3, fillColor: '#3b9cf5', fillOpacity: 1}).addTo(map).bindPopup(`<b>📫 ${esc(label)}</b>`);
  map.setView(ll, 17);
  // Open the property at that spot once its lines have loaded; otherwise just show the address pin.
  let tries = 0;
  const look = () => {
    const hit = allParcels().find(e => inGeom([ll[1], ll[0]], e.f.geometry));
    if (hit) return hit.l.openPopup(ll);
    if (++tries < 8) setTimeout(look, 600); else geoMarker.openPopup();
  };
  setTimeout(look, 500);
}

/* ---------- navigation ---------- */
let curPage = 'map';
function showPage(p) {
  curPage = p;
  $$('#nav button').forEach(b => b.classList.toggle('on', b.dataset.page === p));
  $$('.page').forEach(el => el.classList.toggle('on', el.id === 'pg-' + p));
  $('#layerMenu').style.display = 'none';
  if (p !== 'map') endDrop();
  if (p === 'map') setTimeout(() => map.invalidateSize(), 50);
  if (p === 'cams') renderCams();
  if (p === 'activity') renderActivity();
  if (p === 'weather') renderWx();
  if (p === 'more') { renderSources(); renderPinList(); renderOffStatus(); updateDlEstimate(); updateParcelHere(); }
}
$$('#nav button').forEach(b => b.onclick = () => { if (b.dataset.page === 'cams' && curPage === 'cams') camView = null; showPage(b.dataset.page); });
$('#bLayers').onclick = e => { e.stopPropagation(); endDrop(); const m = $('#layerMenu'); m.style.display = m.style.display === 'block' ? 'none' : 'block'; };
$$('#baseSeg button').forEach(b => b.onclick = () => setBase(b.dataset.base));
$('#chkParcels').checked = S.showParcels; $('#chkCone').checked = S.showCone; $('#chkLabels').checked = S.showLabels; $('#coneLen').value = String(S.coneLen);
$('#chkParcels').onchange = e => { S.showParcels = e.target.checked; ls.set('showParcels', S.showParcels); syncParcelVisibility(); scheduleOwnerLabels(); loadLiveParcels(); zoomHint(); };
$('#chkCone').onchange = e => { S.showCone = e.target.checked; ls.set('showCone', S.showCone); drawCone(); };
/* ---------- optional overlay: Bibb County fire hydrants (Macon Water Authority, public layer) ---------- */
const HYDRANTS = {url: 'https://services2.arcgis.com/zPFLSOZ5HzUzzTQb/ArcGIS/rest/services/FireTest5_WFL1/FeatureServer/0',
  bbox: [-83.90, 32.65, -83.45, 33.00], minZoom: 14};
const hydrantLayer = L.layerGroup(), hydrantSeen = new Set();
let hydrantsOn = ls.get('hydrants', false), hydrantBusy = false;
function hydrantStatus(t, cls) { const el = $('#hydStatus'); if (el) { el.textContent = t; el.className = 'small ' + (cls || 'muted'); el.style.display = t ? 'block' : 'none'; } }
async function loadHydrants() {
  if (!hydrantsOn) return hydrantStatus('');
  if (map.getZoom() < HYDRANTS.minZoom) return hydrantStatus('Zoom in closer to see hydrants (street level).');
  if (!navigator.onLine) return hydrantStatus('Needs signal.', 'warn');
  const b = map.getBounds(), hb = HYDRANTS.bbox;
  if (b.getEast() < hb[0] || b.getWest() > hb[2] || b.getNorth() < hb[1] || b.getSouth() > hb[3]) return hydrantStatus('Hydrants are only for Macon-Bibb. Move the map there.');
  if (hydrantBusy) return; hydrantBusy = true; hydrantStatus('Loading hydrants…');
  const env = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map(v => v.toFixed(5)).join(',');
  const q = fmt => `${HYDRANTS.url}/query?where=1%3D1&geometry=${env}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=*&outSR=4326&resultRecordCount=2000&f=${fmt}`;
  // Second source: hydrants people have mapped in OpenStreetMap (free; coverage varies street to street).
  const osm = fetch('https://overpass-api.de/api/interpreter', {method: 'POST', body: 'data=' + encodeURIComponent(
    `[out:json][timeout:20];node["emergency"="fire_hydrant"](${b.getSouth().toFixed(5)},${b.getWest().toFixed(5)},${b.getNorth().toFixed(5)},${b.getEast().toFixed(5)});out;`)})
    .then(r => r.ok ? r.json() : {elements: []}).then(j => (j.elements || []).map(e => ({id: 'osm' + e.id, ll: [e.lat, e.lon], pr: {src: 'OpenStreetMap', HydrantID: e.tags?.ref || ''}}))).catch(() => []);
  try {
    let pts;
    try { const j = await getJ(q('geojson')); pts = (j.features || []).filter(f => f.geometry?.type === 'Point').map(f => ({id: f.id ?? f.properties?.OBJECTID, ll: [f.geometry.coordinates[1], f.geometry.coordinates[0]], pr: f.properties || {}})); }
    catch (e) { const j = await getJ(q('json')); pts = (j.features || []).filter(f => f.geometry && isFinite(f.geometry.x)).map(f => ({id: f.attributes?.OBJECTID ?? f.attributes?.FID, ll: [f.geometry.y, f.geometry.x], pr: f.attributes || {}})); }
    const opts = await osm, mwa = pts.length; pts = pts.concat(opts);
    afterGesture(() => {
      for (const {id, ll, pr} of pts) {
        if (id == null || hydrantSeen.has(id)) continue; hydrantSeen.add(id);
        const tag = pr.HydrantID || pr.FACILITYID || pr.TAGNUM_INT || '';
        L.circleMarker(ll, {radius: 5, color: '#fff', weight: 1.5, fillColor: '#e53935', fillOpacity: 1})
          .bindPopup(`<b>🚒 Fire hydrant</b>${tag ? `<div class="small">ID ${esc(String(tag))}</div>` : ''}<div class="small muted">${pr.src === 'OpenStreetMap' ? 'OpenStreetMap data' : 'Macon Water Authority data'}</div>`).addTo(hydrantLayer);
      }
    });
    if (pts.length) hydrantStatus(`${pts.length} hydrant${pts.length === 1 ? '' : 's'} in this view (county ${mwa}, OpenStreetMap ${opts.length})`, 'good');
    else {
      // None here: say whether the county's layer is complete, or only a handful of points (a partial or test copy).
      let total = null; try { total = (await getJ(`${HYDRANTS.url}/query?where=1%3D1&returnCountOnly=true&f=json`)).count; } catch (e) {}
      hydrantStatus(total == null ? 'No hydrants found in this view.' : total < 500
        ? `No hydrants here. The county's layer only holds ${total.toLocaleString()} hydrant${total === 1 ? '' : 's'} in total, so it's a partial copy, not the full Macon map.`
        : `No hydrants in this view (the county's layer has ${total.toLocaleString()} in total, none mapped here, and none in OpenStreetMap).`, 'warn');
    }
  } catch (e) { hydrantStatus('The county\'s hydrant layer didn\'t answer: ' + String(e.message || e).slice(0, 90), 'warn'); }
  finally { hydrantBusy = false; }
}
function syncHydrants() { if (hydrantsOn) { hydrantLayer.addTo(map); loadHydrants(); } else { map.removeLayer(hydrantLayer); hydrantStatus(''); } }
map.on('moveend', () => loadHydrants());
$('#chkHydrants').checked = hydrantsOn;
$('#chkHydrants').onchange = e => { hydrantsOn = e.target.checked; ls.set('hydrants', hydrantsOn); syncHydrants();
};
syncHydrants();
$('#chkOwners').checked = S.ownerLabels; $('#labelMinAc').value = String(S.labelMinAc);
$('#chkOwners').onchange = e => { S.ownerLabels = e.target.checked; ls.set('ownerLabels', S.ownerLabels); scheduleOwnerLabels(); };
$('#labelMinAc').onchange = e => { S.labelMinAc = +e.target.value; ls.set('labelMinAc', S.labelMinAc); scheduleOwnerLabels(); };
$('#chkLabels').onchange = e => { S.showLabels = e.target.checked; ls.set('showLabels', S.showLabels); map.fire('zoomend'); };
$('#coneLen').onchange = e => { S.coneLen = +e.target.value; ls.set('coneLen', S.coneLen); drawCone(); };
window.addEventListener('online', () => { loadLiveParcels(); checkParcelUpdates(); syncOfflineUnderlay(); renderTop(); refreshWx(false); enrichWeather(); });
window.addEventListener('offline', () => { syncOfflineUnderlay(); renderWx(); toast('No signal: using saved map and data'); });

/* ---------- updates ---------- */
let swReg = null;
function askVersion() { navigator.serviceWorker?.controller?.postMessage('version'); }
async function checkUpdate(manual) {
  if (!swReg || !navigator.onLine) { if (manual) $('#updMsg').textContent = navigator.onLine ? 'Offline mode is not active yet.' : 'No signal. It will check next time you are online.'; return; }
  try { await swReg.update(); if (manual && !swReg.installing && !swReg.waiting) $('#updMsg').textContent = 'You have the latest version ✔'; }
  catch (e) { if (manual) $('#updMsg').textContent = 'Could not check: ' + e.message; }
}
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  const hadController = !!navigator.serviceWorker.controller;
  // Updates that land right at launch reload silently, so say so on the next screen: every phone hears about every update.
  // Only the first answer on each screen is the version actually running; later ones are a new version still waiting for a reload.
  let verChecked = false;
  navigator.serviceWorker.addEventListener('message', e => { if (e.data?.type !== 'version') return;
    const v = e.data.version; $('#appVer').textContent = v;
    if (verChecked) return; verChecked = true;
    const seen = ls.get('seenVer', null);
    if (seen && seen !== v) setTimeout(() => toast(`✨ Hunt Map updated to ${v}`, 4000), 1500);
    ls.set('seenVer', v); });
  const bootAt = Date.now();
  // A new version that arrives while the app is still opening reloads straight away; later ones ask first.
  navigator.serviceWorker.addEventListener('controllerchange', () => { askVersion(); if (!hadController) return; if (Date.now() - bootAt < 10000) location.reload(); else $('#updBar').style.display = 'flex'; });
  navigator.serviceWorker.register('sw.js', {updateViaCache: 'none'}).then(r => { swReg = r; askVersion(); checkUpdate(false); }).catch(() => {});
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { checkUpdate(false); checkParcelUpdates(); } });
  // A home-screen app coming back from the background doesn't always fire the event above.
  window.addEventListener('pageshow', () => checkUpdate(false));
  window.addEventListener('focus', () => checkUpdate(false));
  window.addEventListener('online', () => checkUpdate(false));
  setInterval(() => checkUpdate(false), 30 * 60000);
}
$('#bReload').onclick = () => location.reload();
$('#bCheckUpd').onclick = () => { $('#updMsg').textContent = 'Checking…'; checkUpdate(true); };

/* ---------- keep the app still: only the map zooms ---------- */
// Safari's own pinch gesture would zoom the whole app; the map uses touch events, so it keeps working.
['gesturestart', 'gesturechange', 'gestureend'].forEach(t => document.addEventListener(t, e => e.preventDefault(), {passive: false}));
document.addEventListener('touchmove', e => { if (e.touches.length > 1 && !e.target.closest('#map')) e.preventDefault(); }, {passive: false});
let lastTap = 0; // a quick double tap outside the map would zoom the page too
document.addEventListener('touchend', e => { const now = Date.now(); if (now - lastTap < 300 && !e.target.closest('#map, input, textarea, select')) e.preventDefault(); lastTap = now; }, {passive: false});
/* Tab bar on the real bottom edge. In the home-screen app, iPhone sometimes reports a screen shorter than it is
   (often after the keyboard closes), which leaves the tabs floating above an empty strip. Measure the real
   screen and push the bottom of the layout down by the difference. */
function fixBottom() {
  window.scrollTo(0, 0);
  let gap = 0;
  if (navigator.standalone) {
    const land = window.matchMedia('(orientation: landscape)').matches;
    const fullH = land ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
    gap = Math.max(0, Math.round(fullH - window.innerHeight));
    if (gap > fullH * 0.4) gap = 0; // a reading that far off is not this bug; leave the layout alone
  }
  document.documentElement.style.setProperty('--bFix', -gap + 'px');
  sizeMapInner(); map.invalidateSize();
}
['resize', 'orientationchange', 'pageshow'].forEach(t => window.addEventListener(t, () => setTimeout(fixBottom, 60)));
window.visualViewport?.addEventListener('resize', () => setTimeout(fixBottom, 60));
document.addEventListener('focusout', e => { if (e.target.matches('input, textarea, select')) setTimeout(fixBottom, 250); });
fixBottom();

/* ---------- crash note ----------
   If iPhone closes the app (usually for memory), the page gets no chance to say so. So the app keeps a short
   note of what it was doing; if the next start finds the note still marked "open", it was an unexpected close. */
function tilesHeld() { return mapEl.querySelectorAll('.leaflet-tile').length; }
function aliveNote(open) {
  try { ls.set('alive', {open, t: Date.now(), z: +map.getZoom().toFixed(1), base: BASES[S.base]?.name || S.base, rot: Math.round(mapRot), tiles: tilesHeld(), names: ownerLabelLayer.getLayers().length, v: $('#appVer').textContent}); } catch (e) {}
}
(() => {
  const prev = ls.get('alive', null);
  if (prev && prev.open && Date.now() - prev.t < 7 * 86400e3) ls.set('lastCrash', prev);
  const lc = ls.get('lastCrash', null), el = $('#crashNote');
  if (lc && el && Date.now() - lc.t < 7 * 86400e3) {
    el.textContent = `Last unexpected close: ${new Date(lc.t).toLocaleString([], {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})} · zoom ${lc.z} · ${lc.base} · ${lc.tiles} tiles · turned ${lc.rot}° · v${lc.v}`;
    el.style.display = 'block';
  }
  aliveNote(true);
  map.on('moveend', () => aliveNote(true));
  setInterval(() => { if (document.visibilityState === 'visible') aliveNote(true); }, 5000);
  document.addEventListener('visibilitychange', () => aliveNote(document.visibilityState === 'visible'));
  window.addEventListener('pagehide', () => aliveNote(false));
})();

/* ---------- boot ---------- */
setBase(S.base);
map.fire('zoomend');
renderPins(); renderWx();
kvGet('parcels').then(v => { if (Array.isArray(v)) S.parcelSets = v; buildParcelLayer(); }).catch(() => buildParcelLayer());
Promise.all(PARCEL_SOURCES.map(src => kvGet('live:' + src.id).then(async v => {
    const old = Object.keys(LEGACY).find(k => LEGACY[k] === src.fips && src.url.endsWith(LEGACY_URL[k]));
    if (!v && old) v = await kvGet('live:' + old).catch(() => null); // carry over parcels saved by earlier versions
    if (v) { addLive(src, v.features, true); (v.cells || []).forEach(c => LIVE[src.id].cells.add(c)); Object.assign(LIVE[src.id], {done: !!v.done, ver: v.ver || null, url: v.url || null, savedAt: v.savedAt || 0}); }
  }).catch(() => {})))
  .then(() => { loadLiveParcels(); zoomHint(); setTimeout(checkParcelUpdates, 8000); });
photosAll().then(ps => { S.photos = ps || []; enrichWeather(); }).catch(() => {});
startGPS();
if (!S.wx || Date.now() - S.wx.fetchedAt > 45 * 60000) refreshWx(false);
setInterval(() => { renderTop(); if (navigator.onLine && S.wx && Date.now() - S.wx.fetchedAt > 45 * 60000) refreshWx(false); }, 60000);
