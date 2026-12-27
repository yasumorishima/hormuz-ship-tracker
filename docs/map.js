import {
  REPO, TREE, TYPES, typeOf, esc, listAll, SAR_MIN_SHORE_KM, SAR_MIN_SNR, sarPath, useVersion,
  recurColour, tone, PLAY_HOURS, SAR_BOX, SAR_SCENE_COLUMNS, readRows, nearestPlace,
  readPlaces, readPasses, rowsFor, slotOf, label, tr, typeName, moment, utc,
} from './common.js';
import { HOUR, dateMarks, player, setupReplay } from './replay.js';

// Matches the collector's bounding box (src/ais_parse.py).
const BBOX = [[22.0, 48.0], [30.5, 60.0]];

// The AIS "not available" sentinel, and the receiver glitches above it. Same
// filter the rendered snapshots use, so the map and the PNGs agree.
const isAnomalous = v => v.speed === null || v.speed === undefined || v.speed >= 40;

const status = document.getElementById('status');
const say = html => { status.innerHTML = html; };

const narrow = document.getElementById('map').clientWidth < 640;
const map = L.map('map', { preferCanvas: true, zoomSnap: 0.25, attributionControl: false })
  // The whole Gulf turns the strait into one blot, so the map opens on the
  // strait and the waters off Dubai, where most of the vessels heard are. On a
  // phone that is too small to tell circles apart: the radar box only, and a
  // line on the map says where the vessels are.
  .fitBounds(narrow ? SAR_BOX : [[24.95, 54.9], SAR_BOX[1]], { padding: [0, 0] });
map.createPane('land');
map.getPane('land').style.zIndex = 250;
map.createPane('names');
map.getPane('names').style.zIndex = 390;               // under the marks
map.getPane('names').style.pointerEvents = 'none';

// Where things are, for a reader who has never seen this coast.
const PLACES = [
  [27.18, 56.85, 'Iran', 'イラン'], [26.45, 56.1, 'Strait of Hormuz', 'ホルムズ海峡', 'big'],
  [26.8, 55.9, 'Qeshm', 'ケシム島'], [26.1, 56.25, 'Oman', 'オマーン'],
  [25.5, 55.98, 'U.A.E.', 'アラブ首長国連邦'], [25.12, 55.3, 'Dubai', 'ドバイ'],
  [25.95, 54.95, 'Persian Gulf', 'ペルシャ湾', 'big'], [25.25, 57.1, 'Gulf of Oman', 'オマーン湾', 'big'],
];
const names = L.layerGroup().addTo(map);
function drawNames() {
  names.clearLayers();
  if (map.getZoom() < map.getBoundsZoom([[24.95, 54.9], SAR_BOX[1]]) - 1) return;   // they would overlap
  for (const [lat, lon, en, ja, size] of PLACES) {
    L.marker([lat, lon], { pane: 'names', interactive: false, keyboard: false,
      icon: L.divIcon({ className: `place ${size || ''}`, iconSize: [0, 0], html: `<span>${tr(en, ja)}</span>` }) })
      .addTo(names);
  }
}
map.on('zoomend', drawNames);

// No tile provider. CARTO's keyless dark tiles now stamp "API KEY REQUIRED"
// across the map, every alternative worth using wants a key too, and a key is
// a paid dependency waiting to happen. The coastline is what a vessel map
// actually needs, and this repository already ships it: the same Natural
// Earth polygons the rendered snapshots are drawn on. Public domain, 72 kB,
// served from this site, nothing to expire.
fetch('land_mask.geojson')
  .then(r => r.json())
  .then(gj => {
    const style = () => ({ color: tone('#5b7a99'), weight: 1, fillColor: tone('#222c38'), fillOpacity: 1 });
    const land = L.geoJSON(gj, { pane: 'land', style }).addTo(map);
    document.addEventListener('themechange', () => land.setStyle(style()));
  })
  .catch(e => console.error('land mask did not load', e));

const area = L.rectangle(BBOX, { color: tone('#4aa8ff'), weight: 1, dashArray: '5 5', fill: false })
  .addTo(map).bindTooltip(() => tr('Where ships are listened for', '船の電波を聞いている範囲'));
// What radar searches; not on the map beside the archive.
const radarFrame = L.rectangle(SAR_BOX, { color: tone('#4aa8ff'), weight: 1.5, opacity: 0.8, fill: false })
  .addTo(map).bindTooltip(() => tr('Searched by radar', 'レーダーで調べている範囲'));

/** Newest file worth drawing, and an honest label for it. */
function chooseSource(entries) {
  const files = entries.filter(e => e.type === 'file' && e.path.endsWith('.parquet'));
  const newest = prefix => files
    .filter(f => f.path.startsWith(prefix))
    .sort((a, b) => a.path < b.path ? 1 : -1)[0];

  const shard = newest('raw/');
  if (shard) return { path: shard.path, kind: 'window' };
  const day = newest('daily/');
  if (day) return { path: day.path, kind: 'day' };
  if (files.some(f => f.path === 'positions.parquet')) {
    return { path: 'positions.parquet', kind: 'archive' };
  }
  return null;
}

/** Latest row per vessel, anomalies dropped. */
function latestPerVessel(rows) {
  const seen = new Map();
  for (const r of rows) {
    if (r.latitude === null || r.longitude === null) continue;
    if (isAnomalous(r)) continue;
    const prev = seen.get(r.mmsi);
    if (!prev || String(r.timestamp) > String(prev.timestamp)) seen.set(r.mmsi, r);
  }
  return [...seen.values()];
}

const COLUMNS = ['mmsi', 'timestamp', 'latitude', 'longitude', 'speed',
                 'course', 'ship_name', 'ship_type', 'destination', 'flag'];

function ago(iso) {
  const t = utc(iso);
  if (Number.isNaN(t)) return null;
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 90) return tr(`${mins} min ago`, `${mins}分前`);
  const hours = Math.round(mins / 60);
  if (hours < 48) return tr(`${hours} h ago`, `${hours}時間前`);
  return tr(`${Math.round(hours / 24)} days ago`, `${Math.round(hours / 24)}日前`);
}

const KIND = {
  window: ['the most recent collection window', '最後に電波を聞いた時'],
  day: ['the most recent compacted day', '最後の1日分'],
  archive: ['the 2026-03 to 2026-04 archive, collected continuously on a Raspberry Pi', '2026年3〜4月'],
};

// 'radar' (today's positions and one radar pass) or 'replay' (the archive).
// Never both: two dates on one map would read as one moment.
let mode = 'radar';
let liveLayer = null;
let liveVessels = [];

function draw(vessels) {
  const layer = L.layerGroup();
  liveLayer = layer;
  liveVessels = vessels;
  if (mode === 'radar') layer.addTo(map);
  for (const v of vessels) {
    const t = typeOf(v.ship_type);
    const unknown = tr('unknown', '不明');
    const speed = v.speed === null || v.speed === undefined
      ? unknown : tr(`${Number(v.speed).toFixed(1)} kn`, `${Number(v.speed).toFixed(1)}ノット`);
    const dl = [
      [tr('Type', '種類'), typeName(t)], [tr('Speed', '速さ'), speed],
      [tr('Course', '進む向き'), v.course === null || v.course === undefined
        ? unknown : tr(`${Math.round(Number(v.course))}°`, `北から右回りに${Math.round(Number(v.course))}度`)],
      [tr('Destination', '行き先'), v.destination || '—'],
      [tr('Flag', '船籍'), v.flag || tr('unrecognised prefix', '不明')],
      ['MMSI', v.mmsi], [tr('Reported', '届いた時'), moment(utc(v.timestamp))],
    ].map(([k, val]) => `<dt>${k}</dt><dd>${esc(val)}</dd>`).join('');
    L.circleMarker([v.latitude, v.longitude], {
      radius: 4, color: t.colour, weight: 1, fillColor: t.colour, fillOpacity: 0.75,
    }).bindPopup(`<strong>${esc(v.ship_name || tr('Unnamed', '名前なし'))}</strong><dl>${dl}</dl>`)
      .addTo(layer);
  }
  return layer;
}

/** The colours of the ship types, beside the mark they belong to. */
function drawTypes() {
  for (const host of document.querySelectorAll('.types')) {
    host.innerHTML = TYPES.map(t => `<span><i style="background:${t.colour}"></i>${typeName(t)}</span>`).join('');
  }
}

/** Vessels the reader cannot see from here should not read as missing. */
function countInView() {
  const el = document.getElementById('in-view');
  const away = liveVessels.filter(v => !map.getBounds().contains([v.latitude, v.longitude]));
  el.hidden = !away.length;
  const all = away.length === liveVessels.length;
  const dubai = away.filter(v => v.latitude < 25.9 && v.longitude < 55.9).length > away.length / 2;
  el.textContent = tr(`${all ? `All ${away.length}` : `${away.length} of the ${liveVessels.length}`} filled dots are outside this view`
      + `${dubai ? ', mostly off Dubai to the south-west' : ''}: zoom out`,
    `塗った丸は、${liveVessels.length}つ${all ? 'とも' : `のうち${away.length}つが`}画面の外です${dubai ? '（多くは左下のドバイの沖）' : ''}。縮小すると見えます`);
}
map.on('moveend', countInView);

/** What the page says about the vessels; said again when the language changes. */
let sayVessels = () => {};

async function load(listing) {
  const source = chooseSource(listing);
  if (!source) throw new Error('the dataset holds no parquet files yet');

  const rows = await readRows(source.path, COLUMNS);
  const vessels = latestPerVessel(rows);

  draw(vessels);
  document.getElementById('n-ship').textContent = vessels.length;

  const newest = vessels.reduce(
    (a, v) => (a === null || String(v.timestamp) > a ? String(v.timestamp) : a), null);
  sayVessels = () => {
    const age = newest ? ago(newest) : null;
    say(tr(`These are from ${KIND[source.kind][0]}${age ? `, reported <b>${age}</b>` : ''}.`
        + (source.kind === 'archive' ? ' <b>Collection has not started yet</b>, so this is history, not now.' : ''),
      `${KIND[source.kind][1]}の記録で、${age ? `いちばん新しいもので<b>${age}</b>` : 'いつのものかは分かりません'}です。`));
    document.getElementById('source').innerHTML = tr(`The vessels on the map were read from <code>${esc(source.path)}</code>.`,
      `いま地図に出している船は <code>${esc(source.path)}</code> から読みました。`);
    countInView();
  };
  sayVessels();
}

// ------------------------------------------------------------------ radar --

// Sentinel-1 detections, drawn from the newest pass on the Hub. Kept apart
// from the AIS layer in every way: its own status line, its own marks,
// its own failure. A radar detection is a bright object of the right size,
// not a ship, and nothing here joins it to an AIS identity.
//
const sarStatus = document.getElementById('sar-status');
const saySar = html => { sarStatus.innerHTML = html; };

const passOf = id => id.slice(0, 3) + id.slice(17, 25);

/** Passes on the Hub, newest first: every slice of one platform's datatake
 * on one date, as scene ids.
 *
 * A pass arrives as two or three slices, each its own file; drawing only the
 * newest slice would show a third of what the satellite saw. The id's
 * platform and start date name the pass (see sar_survey.pass_of). The scene
 * table is the ledger, so the passes are read from it, not from the
 * detections. */
function passesNewestFirst(entries) {
  const ids = entries
    .filter(e => e.type === 'file' && e.path.startsWith(sarPath('scenes')) && e.path.endsWith('.parquet'))
    .map(e => e.path.slice(sarPath('scenes').length, -'.parquet'.length));
  const start = id => id.slice(17, 32);
  const byPass = new Map();
  for (const id of ids) {
    const k = passOf(id);
    byPass.set(k, [...(byPass.get(k) || []), id]);
  }
  const newestStart = slices => slices.map(start).sort().pop();
  return [...byPass.values()].sort((x, y) => (newestStart(x) < newestStart(y) ? 1 : -1));
}

/** The newest pass that actually looked at the AOI.
 *
 * A pass that only clips a corner gets scene rows with status `no_overlap`
 * and empty detection files; drawing it would print "0 detections" for a
 * pass that saw nothing. So passes are tried newest first until one has a
 * slice with status `ok`, and only those slices are drawn. */
async function newestSeenPass(entries, tries = 6) {
  for (const slices of passesNewestFirst(entries).slice(0, tries)) {
    const scenes = [];
    for (const id of slices) {
      scenes.push(...await readRows(`${sarPath('scenes')}${id}.parquet`, SAR_SCENE_COLUMNS));
    }
    const ok = scenes.filter(r => r.status === 'ok');
    if (ok.length) {
      return {
        pass: passOf(ok[0].scene_id),
        when: ok.map(r => String(r.acq_time)).sort()[0],
        ids: ok.map(r => r.scene_id),
        // Slices of one datatake barely overlap, so the sum is close to the union.
        covered: ok.reduce((a, r) => a + Number(r.aoi_covered_frac), 0),
      };
    }
  }
  return null;
}

const SAR_BANDS = [
  { get name() { return tr(`Strong, ${SAR_MIN_SHORE_KM} km or more from shore (SNR over ${SAR_MIN_SNR})`, `強く写った物（岸から${SAR_MIN_SHORE_KM}km以上）`); },
    on: true, test: (d, snr) => d >= SAR_MIN_SHORE_KM && snr > SAR_MIN_SNR, get colour() { return tone('#f2f5f8'); } },
  { get name() { return tr(`Weak, ${SAR_MIN_SHORE_KM} km or more from shore (mostly unconfirmed)`, `弱く写った物（岸から${SAR_MIN_SHORE_KM}km以上）。ほとんどは確かめられていません`); },
    on: false, test: (d, snr) => d >= SAR_MIN_SHORE_KM && !(snr > SAR_MIN_SNR), get colour() { return tone('#7f93a8'); } },
  { get name() { return tr(`1–${SAR_MIN_SHORE_KM} km from shore`, `岸から1〜${SAR_MIN_SHORE_KM}kmの物`); },
    on: false, test: d => d >= 1 && d < SAR_MIN_SHORE_KM, get colour() { return tone('#c9b27c'); } },
  { get name() { return tr('Within 1 km of shore (mixed with terrain)', '岸から1km以内の物。山の写り込みが混ざります'); },
    on: false, test: d => d < 1, get colour() { return tone('#9a7b52'); } },
];

// What is on the map now, and which layers the reader has switched on; both
// outlive a change of pass.
const sarShown = { drawn: false, layers: [], recur: null, on: SAR_BANDS.map(b => b.on), recurOn: true };
const mapBox = document.getElementById('map');

function clearSar() {
  if (!sarShown.drawn) return;
  for (const l of [...sarShown.layers, sarShown.recur]) l?.remove();
  sarShown.drawn = false;
  for (const id of ['n-ring', 'n-again']) document.getElementById(id).textContent = '–';
  delete mapBox.dataset.strong;
}

/** The switches for what is drawn, with how many of each this pass has. */
function drawSwitches(counts, recur) {
  const host = document.getElementById('layer-list');
  const focused = [...host.querySelectorAll('input')].indexOf(document.activeElement);
  host.replaceChildren();
  const add = (name, colour, n, layer, on, keep) => {
    const row = document.createElement('label');
    row.className = 'check';
    row.innerHTML = `<input type="checkbox"><i class="mark" style="border-color:${colour}"></i><span>${name}</span><b>${n}</b>`;
    const box = row.querySelector('input');
    box.checked = on;
    box.addEventListener('change', () => {
      keep(box.checked);
      if (box.checked) layer.addTo(map); else layer.remove();
    });
    host.append(row);
  };
  SAR_BANDS.forEach((b, i) => {
    add(b.name, b.colour, counts[i], sarShown.layers[i], sarShown.on[i], v => { sarShown.on[i] = v; });
    if (i === 0 && sarShown.recur) {
      add(tr('Strong, recurs in the same place: structure or anchorage', '何度も同じ場所に強く写った物（海の施設か、船が泊まる場所）'),
        recurColour(), recur, sarShown.recur, sarShown.recurOn, v => { sarShown.recurOn = v; });
    }
  });
  if (focused >= 0) host.querySelectorAll('input')[focused]?.focus();
  document.getElementById('layers').hidden = false;
}

/** A pass is one instant; the longer ago it was, the less it says. */
function fadeSar(hours) {
  const opacity = Math.max(0.3, 1 - 0.7 * hours / 72);
  for (const l of [...sarShown.layers, sarShown.recur]) l?.eachLayer(c => c.setStyle({ opacity }));
}

function drawSar(rows, places) {
  clearSar();
  const layers = SAR_BANDS.map(() => L.layerGroup());
  const counts = SAR_BANDS.map(() => 0);
  const recurLayer = L.layerGroup();
  let recur = 0;
  for (const r of rows) {
    if (!r.vessel_sized || r.latitude === null || r.longitude === null) continue;
    const d = Number(r.dist_to_land_km);
    const i = SAR_BANDS.findIndex(b => b.test(d, Number(r.snr)));
    if (i < 0) continue;
    // Only the default layer is flagged: the places are built from it.
    const place = i === 0 && places ? nearestPlace(places, r.latitude, r.longitude) : null;
    const rowsDl = [
      [tr('Seen', '写った時'), `${moment(utc(r.acq_time))} (${r.platform}, ${orbitName(r.orbit_state)})`],
      [tr('Length', '長さ'), tr(`about ${Math.round(Number(r.length_m))} m`, `約${Math.round(Number(r.length_m))}m`)],
      [tr('SNR', '写りの強さ'), Number(r.snr).toFixed(1)],
      [tr('From shore', '岸から'), `${d.toFixed(1)} km`],
    ];
    if (place) {
      const [from, to] = [place.first_seen.slice(0, 10), place.last_seen.slice(0, 10)];
      rowsDl.push([tr('This spot', 'この場所'), tr(`a strong detection in ${place.n_passes} passes, `
        + `${from} to ${to}, from ${place.n_slots} viewing geometries`,
        `${from}から${to}までに${place.n_passes}回、${place.n_slots}通りの道すじから強く写っています`)]);
    }
    const dl = rowsDl.map(([k, val]) => `<dt>${k}</dt><dd>${esc(val)}</dd>`).join('');
    const head = place
      ? tr('<strong>Radar detection that recurs in the same place</strong> — '
        + 'most likely a structure or an anchorage; at an anchorage this one may '
        + 'still be a ship',
        '<strong>何度も同じ場所に写った物</strong><br>海の施設か、船が泊まる場所です。船のこともあります')
      : tr('<strong>Radar detection</strong> — a bright object of vessel size, '
        + 'not an identified ship',
        '<strong>レーダーに写った物</strong><br>船くらいの大きさの、明るく写った物です。船とは確かめていません');
    L.circleMarker([r.latitude, r.longitude], {
      radius: 3, color: place ? recurColour() : SAR_BANDS[i].colour, weight: 1.5, fill: false,
    }).bindPopup(`${head}<dl>${dl}</dl>`).addTo(place ? recurLayer : layers[i]);
    if (place) recur += 1; else counts[i] += 1;
  }
  SAR_BANDS.forEach((b, i) => { if (sarShown.on[i]) layers[i].addTo(map); });
  if (places && sarShown.recurOn) recurLayer.addTo(map);
  Object.assign(sarShown, { drawn: true, layers, recur: places ? recurLayer : null });
  drawSwitches(counts, recur);
  document.getElementById('n-ring').textContent = counts[0];
  document.getElementById('n-again').textContent = places ? recur : tr('n/a', '不明');
  mapBox.dataset.strong = counts[0] + recur;            // what check.js reads
  return { counts, recur };
}

const median = xs => {
  const v = [...xs].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

/** The count of one pass beside its own track's, and with the spread beside
 * the median, so that an ordinary pass does not read as news. */
function describePass(p, passes, places, counts, recur) {
  const same = passes.filter(q => q.slot === p.slot).map(q => q.strong);
  const strong = counts[0] + recur;
  const [mid, low, high] = [median(same), Math.min(...same), Math.max(...same)];
  saySar(tr(`<b>${strong}</b> strong vessel-sized detections in this pass`
      + (same.length >= 5 ? `; the ${same.length} passes on the same track had a median of ${mid} (${low}–${high})` : '')
      + '. Not a ship count.',
    `この時に強く写った物は、合わせて<b>${strong}</b>。`
      + (same.length >= 5 ? `同じ道すじの${same.length}回では、まんなかが${mid}（${low}〜${high}）です。` : '')
      + '船の数ではありません。')
    + (places ? '' : tr(' The flag for spots that recur pass after pass is not available.',
      '何度も同じ場所に写った物の印は、いま使えません。')));
}

const orbitName = o => tr(o, { ascending: '北へ進みながら', descending: '南へ進みながら' }[o] || o);

// ------------------------------------------------------------ the history --

const SVG = 'http://www.w3.org/2000/svg';
function svg(tag, attrs, parent) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (parent) parent.appendChild(el);
  return el;
}

/** One small chart per slot, sharing the time axis. Each has its own count
 * axis from zero, because the slots see different amounts of water and their
 * counts are not comparable with one another. */
function drawHistory(passes, selected, pick) {
  const host = document.getElementById('history-charts');
  const tip = document.getElementById('history-tip');
  const hadFocus = host.contains(document.activeElement);
  host.replaceChildren();
  tip.textContent = '';
  const times = passes.map(p => Date.parse(p.when));
  const [t0, t1] = [Math.min(...times), Math.max(...times)];
  const slots = [...new Set(passes.map(p => p.slot))].sort();
  const W = 340; const H = 104; const left = 34; const right = 12; const top = 10; const bottom = 20;
  for (const slot of slots) {
    const own = passes.filter(p => p.slot === slot);
    const mid = median(own.map(p => p.strong));
    const peak = Math.max(1, ...own.map(p => p.strong));
    const x = p => left + (W - left - right) * (t1 === t0 ? 0.5
      : (Date.parse(p.when) - t0) / (t1 - t0));
    const y = n => H - bottom - (H - top - bottom) * n / peak;

    const fig = document.createElement('figure');
    const cap = document.createElement('figcaption');
    const seen = Math.round(100 * median(own.map(p => p.covered)));
    const at = own[own.length - 1].when;
    cap.textContent = tr(`About ${at.slice(11, 16)} UTC, ${own[0].orbit}: `
      + `sees ${seen}% of the blue frame, ${own.length} passes`,
    `日本時間の${moment(utc(at)).slice(-5)}ごろに、${orbitName(own[0].orbit)}見る道すじ：青い枠の${seen}%が見える・${own.length}回`);
    const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group',
      'aria-label': tr(`Strong detections per pass, ${cap.textContent}`, `通った時ごとの、強く写った物の数。${cap.textContent}`) });
    for (const n of [0, peak]) {
      svg('line', { x1: left, x2: W - right, y1: y(n), y2: y(n), class: 'grid' }, g);
      svg('text', { x: left - 6, y: y(n) + 4, 'text-anchor': 'end' }, g).textContent = n;
    }
    svg('line', { x1: left, x2: W - right, y1: y(mid), y2: y(mid), class: 'mid' }, g);
    if (peak - mid > peak * 0.18) {
      svg('text', { x: left - 6, y: y(mid) + 4, 'text-anchor': 'end' }, g).textContent = Math.round(mid);
    }
    // Month starts, the same in every chart.
    const m = new Date(t0);
    for (let d = Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 1); d <= t1;) {
      const when = new Date(d);
      const px = x({ when: when.toISOString() });
      svg('line', { x1: px, x2: px, y1: top, y2: H - bottom, class: 'grid' }, g);
      svg('text', { x: px, y: H - 5, 'text-anchor': 'middle' }, g).textContent =
        tr(when.toLocaleString('en', { month: 'short', timeZone: 'UTC' }), `${when.getUTCMonth() + 1}月`);
      d = Date.UTC(when.getUTCFullYear(), when.getUTCMonth() + 1, 1);
    }
    svg('polyline', { points: own.map(p => `${x(p)},${y(p.strong)}`).join(' '), class: 'run' }, g);
    for (const p of own) {
      const on = p.pass === selected;
      const usual = Math.round(median(own.map(q => q.sea)));
      const text = tr(`${label(p)}: ${p.strong} strong detections (median on this track ${mid}); `
        + `sea brightness ${Math.round(p.sea)}, usually ${usual}`,
      `${moment(utc(p.when))}：強く写った物 ${p.strong}（この道すじのまんなかは${mid}）。`
        + `海の明るさ ${Math.round(p.sea)}（ふだんは${usual}。明るいほど荒れた海）`);
      const dot = svg('g', { class: on ? 'dot on' : 'dot', tabindex: 0, role: 'button',
        'aria-label': tr(`${text}. Show on the map`, `${text}。押すと地図に出します`), 'aria-pressed': on }, g);
      svg('circle', { cx: x(p), cy: y(p.strong), r: 9, class: 'hit' }, dot);
      svg('circle', { cx: x(p), cy: y(p.strong), r: on ? 5.5 : 4 }, dot);
      const show = () => { tip.textContent = text; };
      dot.addEventListener('mouseenter', show);
      dot.addEventListener('focus', show);
      dot.addEventListener('click', () => pick(p.pass));
      dot.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(p.pass); }
      });
    }
    fig.append(cap, g);
    host.appendChild(fig);
  }
  // The dots are redrawn on every pick; keep a keyboard reader's place.
  if (hadFocus) host.querySelector('.dot.on')?.focus();
}

async function loadSar(listing) {
  const newest = await newestSeenPass(listing);
  if (!newest) { saySar(tr('Radar: no processed Sentinel-1 pass over the strait on the Hub yet.', 'レーダーの記録がまだありません。')); return null; }
  newest.slot = slotOf(newest.when);
  const [places, passes] = await Promise.all([readPlaces(listing), readPasses(listing)]);
  // The scene files are the ledger; the table is built after them, so the
  // newest pass can be a run ahead of it.
  const choices = passes.some(p => p.pass === newest.pass) ? passes : [...passes, newest];
  choices.sort((a, b) => (a.when < b.when ? -1 : 1));

  const picker = document.getElementById('pass');
  const older = document.getElementById('older');
  const newer = document.getElementById('newer');
  const bar = document.getElementById('clock');
  const barNow = document.getElementById('pass-now');
  const period = document.getElementById('period');
  const sameTrack = document.getElementById('same-track');
  // The slider is a clock, one step an hour, not a list of passes: the map
  // shows the last pass before that hour, fading as it gets older.
  const at = p => utc(p.when);
  const end = Math.max(Date.now(), at(newest) + HOUR);
  let current = newest.pass;            // the pass on the map
  let start = at(choices[0]);
  let clock = end;
  const line = () => {
    const slot = choices.find(p => p.pass === current).slot;
    return sameTrack.checked ? choices.filter(p => p.slot === slot) : choices;
  };
  const passAt = t => line().filter(p => at(p) <= t).pop() || line()[0];
  const hoursOld = () => Math.max(0, (clock - at(choices.find(p => p.pass === current))) / HOUR);

  /** Lay the bar over the chosen period, with dates and a mark per pass. */
  function layBar() {
    const days = Number(period.value);
    const first = Math.ceil(at(line()[0]) / HOUR) * HOUR;    // nothing to show before it
    start = days ? Math.max(first, Math.floor(end / HOUR) * HOUR - days * 24 * HOUR) : first;
    bar.max = Math.ceil((end - start) / HOUR);
    const at100 = t => `${100 * (t - start) / (Number(bar.max) * HOUR)}%`;
    const scale = document.getElementById('scale');
    scale.replaceChildren();
    for (const p of line()) {
      if (at(p) < start - HOUR) continue;
      const m = document.createElement('i');
      m.style.left = at100(Math.max(start, at(p)));
      scale.append(m);
    }
    dateMarks(scale, start, end, at100);
  }
  const place = () => {
    const own = line();
    const i = own.findIndex(p => p.pass === current);
    const p = own[i];
    const seen = Math.min(100, Math.round(p.covered * 100));
    const h = Math.round(hoursOld());
    bar.value = Math.round((clock - start) / HOUR);
    older.disabled = i <= 0;
    newer.disabled = i >= own.length - 1;
    // Now, or the hour under the thumb: how old the picture is at that moment.
    const old = tr(h < 1 ? 'just before' : h < 48 ? `${h} h before` : `${Math.round(h / 24)} days before`,
      h < 1 ? 'すぐあと' : h < 48 ? `${h}時間あと` : `${Math.round(h / 24)}日あと`);
    const age = ago(p.when);
    const where = clock >= end - HOUR
      ? tr(`${esc(age)}.`, `いまから${esc(age)}です。`)
      : tr(`That is ${old} the time on the slider, ${moment(clock)}.`, `時間の棒で選んでいる${moment(clock)}は、その${old}です。`);
    barNow.innerHTML = `<b class="clock">${tr(`Radar pass of ${esc(moment(at(p)))}`, `${esc(moment(at(p)))}に衛星が通った時`)}</b>`
      + `<span>${tr('', '日本時間。')}${esc(where)}${tr(` It saw ${esc(seen)}% of the blue frame; the rest is unobserved, not empty.`,
        `青い枠の中の${esc(seen)}%が見えました。残りは「何もない」のではなく「見ていない」所です。`)}</span>`;
    bar.setAttribute('aria-valuetext', barNow.textContent);
    Object.assign(mapBox.dataset, { clock: new Date(clock).toISOString(), pass: new Date(at(p)).toISOString() });
    fadeSar(h);
  };
  let asked = 0;
  let zoomed = false;
  // Passes cannot be told apart at the scale of the whole Gulf, so the first
  // one the reader picks brings the radar box up close. Once: after that the
  // view is theirs.
  const pick = id => {
    if (!zoomed && map.getZoom() < map.getBoundsZoom(SAR_BOX)) map.fitBounds(SAR_BOX);
    zoomed = true;
    return show(id);
  };
  // To a pass by name: the clock goes to the hour just after it.
  const jump = id => {
    current = id;
    clock = Math.min(end, Math.ceil(at(choices.find(p => p.pass === id)) / HOUR) * HOUR);
    if (clock < start) { period.value = '0'; }
    layBar();
    return pick(id);
  };

  async function show(id) {
    const turn = ++asked;
    const p = choices.find(q => q.pass === id);
    current = id;
    picker.value = id;
    place();
    // The lines under the map must not change height under the reader's thumb.
    sarStatus.style.minHeight = `${sarStatus.offsetHeight}px`;
    // A read that fails must not leave another pass's circles under this
    // date, so the old ones go before the new ones are fetched.
    clearSar();
    saySar(tr(`Radar: reading the pass of <b>${esc(label(p))}</b>…`, `${esc(moment(at(p)))}の記録を読み込んでいます`));
    if (passes.length > 1) drawHistory(passes, id, q => {
      play?.stop();
      jump(q);
      mapBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    try {
      const rows = await rowsFor(p);
      if (turn !== asked) return false;       // another pass was picked meanwhile
      const { counts, recur } = drawSar(rows, places);
      fadeSar(hoursOld());
      describePass(p, passes, places, counts, recur);
      return true;
    } catch (e) {
      if (turn !== asked) return false;
      saySar(tr(`Radar: the pass of ${esc(label(p))} did not load: ${esc(e.message)}.`,
        `${esc(moment(at(p)))}の記録を読み込めませんでした（${esc(e.message)}）。`));
      console.error(e);
      return false;
    }
  }

  let play = null;
  function fillPicker() {
    picker.replaceChildren(...[...choices].reverse().map(p => {
      const o = document.createElement('option');
      const seen = Math.min(100, Math.round(p.covered * 100));
      o.value = p.pass;
      o.textContent = tr(label(p) + (p.strong === undefined ? '' : ` — ${p.strong} strong`) + `, saw ${seen}%`,
        `${moment(at(p))}（${p.strong === undefined ? '' : `強く写った物 ${p.strong}・`}${seen}%が見えた）`);
      return o;
    }));
    picker.value = current;
  }
  if (choices.length > 1) {
    fillPicker();
    const beside = k => line()[line().findIndex(p => p.pass === current) + k];
    const step = k => () => { play.stop(); if (beside(k)) jump(beside(k).pass); };
    /** Move the clock; read a pass only when the hour belongs to another one. */
    async function goTo(t) {
      clock = Math.min(end, t);
      const p = passAt(clock);
      if (p.pass !== current) return pick(p.pass);
      place();
      return true;
    }
    let rewound = false;
    play = player(document.getElementById('play'), async () => {
      if (clock >= end) return false;
      const ok = await goTo(rewound ? start : clock + PLAY_HOURS * HOUR);
      rewound = false;
      if (ok && beside(1)) rowsFor(beside(1)).catch(() => {});   // read ahead
      return ok;
    }, 100, () => {
      rewound = clock >= end;
      if (rewound) clock = start;
    });
    let settle = 0;
    bar.addEventListener('input', () => {
      play.stop();
      asked += 1;                     // a read still under way is out of date
      clock = Math.min(end, start + Number(bar.value) * HOUR);
      const p = passAt(clock);
      const other = p.pass !== current || !sarShown.drawn;
      current = p.pass;
      place();                        // the date follows the thumb at once
      clearTimeout(settle);
      if (other) { clearSar(); settle = setTimeout(() => pick(current), 120); }
    });
    const reset = () => {
      play.stop();
      layBar();
      clock = Math.max(clock, start);
      goTo(clock);
    };
    sameTrack.addEventListener('change', reset);
    period.addEventListener('change', reset);
    layBar();
    window.addEventListener('resize', () => { sarStatus.style.minHeight = ''; });
    picker.addEventListener('change', () => { play.stop(); jump(picker.value); });
    older.addEventListener('click', step(-1));
    newer.addEventListener('click', step(1));
    document.getElementById('history').hidden = false;
    document.getElementById('history-more').hidden = passes.length < 2;
  }
  await show(newest.pass);
  return {
    hide() { play?.stop(); asked += 1; clearSar(); },
    show() { return show(current); },
    repaint() { if (sarShown.drawn) return show(current); },  // else one is on its way
    reword() { if (choices.length > 1) { fillPicker(); layBar(); } place(); if (sarShown.drawn) return show(current); },
  };
}

// ---------------------------------------------------------- the two views --

let radar = null;
const replay = setupReplay({ map, esc, typeOf });

function setMode(next) {
  if (next === mode) return;
  mode = next;
  const old = mode === 'replay';
  document.getElementById('tab-radar').setAttribute('aria-pressed', String(!old));
  document.getElementById('tab-replay').setAttribute('aria-pressed', String(old));
  document.getElementById('replay').hidden = !old;
  document.body.classList.toggle('replaying', old);
  if (old) {
    radar?.hide();
    liveLayer?.remove();
    radarFrame.remove();
    replay.open().then(() => map.invalidateSize());
  } else {
    replay.close();
    liveLayer?.addTo(map);
    radarFrame.addTo(map);
    if (stale) radar?.reword();
    stale = false;
    radar?.show();
  }
  map.invalidateSize();
}
document.addEventListener('themechange', () => {
  area.setStyle({ color: tone('#4aa8ff') });
  radarFrame.setStyle({ color: tone('#4aa8ff') });
  if (liveLayer) { liveLayer.remove(); draw(liveVessels); }
  drawTypes();
  if (mode === 'replay') replay.redraw(); else radar?.repaint();
});
/** Everything the scripts wrote, in the language chosen now (lang.js does the page's own words). */
function reword() {
  map.closePopup();
  drawTypes();
  drawNames();
  const zoom = map.zoomControl;
  for (const [button, en, ja] of [[zoom._zoomInButton, 'Zoom in', '近づく'], [zoom._zoomOutButton, 'Zoom out', '引く']]) {
    button.title = tr(en, ja);
    button.setAttribute('aria-label', button.title);
  }
}
document.addEventListener('langchange', () => {
  reword();
  if (liveLayer) { liveLayer.remove(); draw(liveVessels); }
  sayVessels();
  replay.redraw();
  if (mode === 'radar') radar?.reword(); else stale = true;
});
let stale = false;                      // the radar's words are of the other language
reword();
document.getElementById('tab-radar').addEventListener('click', () => setMode('radar'));
document.getElementById('tab-replay').addEventListener('click', () => setMode('replay'));

async function main() {
  const listing = await listAll(TREE);
  useVersion(listing);
  // Neither layer waits for, or fails with, the other.
  await Promise.all([
    load(listing).catch(e => {
      sayVessels = () => say(tr(`Could not draw the vessels: ${esc(e.message)}. The data is still there: `
        + `<a href="https://huggingface.co/datasets/${REPO}">browse the dataset</a>.`,
      `船の記録を読み込めませんでした（${esc(e.message)}）。<a href="https://huggingface.co/datasets/${REPO}">元のデータ</a>は見られます。`));
      sayVessels();
      console.error(e);
    }),
    loadSar(listing).then(r => { radar = r; if (mode === 'replay') r?.hide(); }).catch(e => {
      saySar(tr(`Radar layer did not load: ${esc(e.message)}.`, `レーダーの記録を読み込めませんでした（${esc(e.message)}）。`));
      console.error(e);
    }),
  ]);
}

main().catch(e => {
  say(tr(`Could not list the dataset: ${esc(e.message)}. `
    + `<a href="https://huggingface.co/datasets/${REPO}">Browse it directly</a>.`,
  `データの一覧を読み込めませんでした（${esc(e.message)}）。<a href="https://huggingface.co/datasets/${REPO}">元のデータを直接見る</a>`));
  saySar(tr('Radar layer did not load: the dataset could not be listed.', 'データの一覧を読めないため、レーダーの記録も出せません。'));
  console.error(e);
});
