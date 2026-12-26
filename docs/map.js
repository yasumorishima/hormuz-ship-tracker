import {
  REPO, TREE, TYPES, typeOf, esc, listAll, SAR_MIN_SHORE_KM, SAR_MIN_SNR, sarPath, useVersion,
  recurColour, tone, PLAY_HOURS, SAR_BOX, SAR_SCENE_COLUMNS, readRows, nearestPlace,
  readPlaces, readPasses, rowsFor, day, slotOf, label,
} from './common.js';
import { HOUR, dateMarks, player, setupReplay } from './replay.js';

// Matches the collector's bounding box (src/ais_parse.py).
const BBOX = [[22.0, 48.0], [30.5, 60.0]];

// The AIS "not available" sentinel, and the receiver glitches above it. Same
// filter the rendered snapshots use, so the map and the PNGs agree.
const isAnomalous = v => v.speed === null || v.speed === undefined || v.speed >= 40;

const status = document.getElementById('status');
const say = html => { status.innerHTML = html; };

const map = L.map('map', { preferCanvas: true, zoomSnap: 0.25, attributionControl: false })
  // The whole Gulf turns the strait into one blot, so the map opens on the
  // strait and the waters off Dubai, where most of the vessels heard are.
  .fitBounds([[24.95, 54.9], SAR_BOX[1]], { padding: [0, 0] });
map.createPane('land');
map.getPane('land').style.zIndex = 250;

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
  .addTo(map).bindTooltip('Where ships are listened for');
// What radar searches; not on the map beside the archive.
const radarFrame = L.rectangle(SAR_BOX, { color: tone('#4aa8ff'), weight: 1.5, opacity: 0.8, fill: false })
  .addTo(map).bindTooltip('Searched by radar');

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
  // `timestamp` is naive UTC; `Z` makes that explicit to Date.
  const t = Date.parse(String(iso).endsWith('Z') ? iso : iso + 'Z');
  if (Number.isNaN(t)) return null;
  const mins = Math.round((Date.now() - t) / 60000);
  if (mins < 90) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

const KIND = {
  window: 'the most recent collection window',
  day: 'the most recent compacted day',
  archive: 'the 2026-03 to 2026-04 archive, collected continuously on a Raspberry Pi',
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
    const speed = v.speed === null || v.speed === undefined
      ? 'unknown' : `${Number(v.speed).toFixed(1)} kn`;
    const dl = [
      ['Type', t.name], ['Speed', speed],
      ['Course', v.course === null || v.course === undefined
        ? 'unknown' : `${Math.round(Number(v.course))}°`],
      ['Destination', v.destination || '—'],
      ['Flag', v.flag || 'unrecognised prefix'],
      ['MMSI', v.mmsi], ['Reported', `${v.timestamp} UTC`],
    ].map(([k, val]) => `<dt>${k}</dt><dd>${esc(val)}</dd>`).join('');
    L.circleMarker([v.latitude, v.longitude], {
      radius: 4, color: t.colour, weight: 1, fillColor: t.colour, fillOpacity: 0.75,
    }).bindPopup(`<strong>${esc(v.ship_name || 'Unnamed')}</strong><dl>${dl}</dl>`)
      .addTo(layer);
  }
  return layer;
}

const legend = L.control({ position: 'bottomright' });
legend.onAdd = () => {
  const div = L.DomUtil.create('div', 'legend');
  div.innerHTML = TYPES.map(t =>
    `<i style="background:${t.colour}"></i>${t.name}`).join('<br>')
    + (mode === 'radar' ? `<hr><i style="border:2px solid ${tone('#f2f5f8')}"></i>Seen by radar`
      + `<br><i style="border:2px solid ${recurColour()}"></i>Same place again` : '');
  return div;
};

/** Vessels the reader cannot see from here should not read as missing. */
function countInView() {
  const el = document.getElementById('in-view');
  if (!el || mode !== 'radar') return;
  const out = liveVessels.filter(v => !map.getBounds().contains([v.latitude, v.longitude])).length;
  el.textContent = out ? ` (${out === liveVessels.length ? 'all' : out} outside this view: zoom out)` : '';
}
map.on('moveend', countInView);

async function load(listing) {
  const source = chooseSource(listing);
  if (!source) throw new Error('the dataset holds no parquet files yet');

  say(`Reading <b>${esc(source.path)}</b>…`);
  const rows = await readRows(source.path, COLUMNS);
  const vessels = latestPerVessel(rows);

  draw(vessels);
  legend.addTo(map);

  const newest = vessels.reduce(
    (a, v) => (a === null || String(v.timestamp) > a ? String(v.timestamp) : a), null);
  const age = newest ? ago(newest) : null;
  say(`<b>${vessels.length}</b> vessels<span id="in-view"></span> from ${KIND[source.kind]}`
    + (age ? `, reported <b>${age}</b>` : '')
    + ` — <code>${esc(source.path)}</code>, read from the dataset in your browser.`
    + (source.kind === 'archive'
      ? ' <b>Collection has not started yet</b>, so this is history, not now.' : ''));
  countInView();
}

// ------------------------------------------------------------------ radar --

// Sentinel-1 detections, drawn from the newest pass on the Hub. Kept apart
// from the AIS layer in every way: its own status line, its own legend entry,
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
  { name: `Radar, ${SAR_MIN_SHORE_KM} km or more from shore, strong (SNR over ${SAR_MIN_SNR})`, on: true,
    test: (d, snr) => d >= SAR_MIN_SHORE_KM && snr > SAR_MIN_SNR, get colour() { return tone('#f2f5f8'); } },
  { name: `Radar, ${SAR_MIN_SHORE_KM} km or more from shore, weak (mostly unconfirmed)`, on: false,
    test: (d, snr) => d >= SAR_MIN_SHORE_KM && !(snr > SAR_MIN_SNR), get colour() { return tone('#7f93a8'); } },
  { name: `Radar, 1–${SAR_MIN_SHORE_KM} km from shore`, on: false,
    test: d => d >= 1 && d < SAR_MIN_SHORE_KM, get colour() { return tone('#c9b27c'); } },
  { name: 'Radar, within 1 km of shore (mixed with terrain)', on: false,
    test: d => d < 1, get colour() { return tone('#9a7b52'); } },
];

// What is on the map now, and which layers the reader has switched on; both
// outlive a change of pass.
const sarShown = { control: null, layers: [], on: SAR_BANDS.map(b => b.on), recurOn: true };

function clearSar() {
  if (!sarShown.control) return;
  sarShown.on = sarShown.layers.map(l => map.hasLayer(l));
  if (sarShown.recur) sarShown.recurOn = map.hasLayer(sarShown.recur);
  for (const l of [...sarShown.layers, sarShown.recur]) if (l) l.remove();
  sarShown.control.remove();
  sarShown.control = null;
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
      ['Seen', `${r.acq_time} (${r.platform}, ${r.orbit_state})`],
      ['Length', `about ${Math.round(Number(r.length_m))} m`],
      ['SNR', Number(r.snr).toFixed(1)],
      ['From shore', `${d.toFixed(1)} km`],
    ];
    if (place) {
      rowsDl.push(['This spot', `a strong detection in ${place.n_passes} passes, `
        + `${place.first_seen.slice(0, 10)} to ${place.last_seen.slice(0, 10)}, `
        + `from ${place.n_slots} viewing geometries`]);
    }
    const dl = rowsDl.map(([k, val]) => `<dt>${k}</dt><dd>${esc(val)}</dd>`).join('');
    const head = place
      ? '<strong>Radar detection that recurs in the same place</strong> — '
        + 'most likely a structure or an anchorage; at an anchorage this one may '
        + 'still be a ship'
      : '<strong>Radar detection</strong> — a bright object of vessel size, '
        + 'not an identified ship';
    L.circleMarker([r.latitude, r.longitude], {
      radius: 3, color: place ? recurColour() : SAR_BANDS[i].colour, weight: 1.5, fill: false,
    }).bindPopup(`${head}<dl>${dl}</dl>`).addTo(place ? recurLayer : layers[i]);
    if (place) recur += 1; else counts[i] += 1;
  }
  const overlays = {};
  SAR_BANDS.forEach((b, i) => {
    overlays[`<span style="color:${b.colour}">&#9675;</span> ${b.name} (${counts[i]})`] = layers[i];
    if (sarShown.on[i]) layers[i].addTo(map);
    if (i === 0 && places) {
      overlays[`<span style="color:${recurColour()}">&#9675;</span> Radar, strong, recurs `
        + `in the same place: structure or anchorage (${recur})`] = recurLayer;
      if (sarShown.recurOn) recurLayer.addTo(map);
    }
  });
  sarShown.layers = layers;
  sarShown.recur = places ? recurLayer : null;
  sarShown.control = L.control.layers(null, overlays,
    { collapsed: false, position: 'topright' }).addTo(map);
  // On a phone the list would cover the strait, and Leaflet's own collapsed
  // form closes again on the tap that opens it, so it goes above the map.
  const narrow = map.getSize().x < 640;
  const box = document.getElementById('layers');
  box.hidden = !narrow;
  if (narrow) box.append(sarShown.control.getContainer());
  return { counts, recur };
}

const median = xs => {
  const v = [...xs].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

function describePass(p, isLatest, passes, places, counts, recur) {
  const age = ago(p.when);
  const seen = Math.min(100, Math.round(p.covered * 100));
  const recurNote = places
    ? ` Another <b>${recur}</b> strong ${recur === 1 ? 'one sits' : 'ones sit'} where strong `
      + 'detections recur pass after pass (orange): a structure or an anchorage.'
    : ' (The flag for spots that recur pass after pass is not available.)';
  // Compared with its own slot only, and with the spread beside the median, so
  // that an ordinary pass does not read as news.
  const same = passes.filter(q => q.slot === p.slot);
  const strong = counts[0] + recur;
  const context = same.length >= 5
    ? ` Together <b>${strong}</b>; the ${same.length} passes on this track had a median of `
      + `${median(same.map(q => q.strong))} (${Math.min(...same.map(q => q.strong))}–`
      + `${Math.max(...same.map(q => q.strong))}).`
    : '';
  saySar(`Radar: <b>${counts[0]}</b> strong vessel-sized detections ${SAR_MIN_SHORE_KM} km or more `
    + `from shore in the ${isLatest ? 'latest ' : '<b>past</b> '}Sentinel-1 pass, `
    + `<b>${esc(label(p))}</b>`
    + (age ? ` (${esc(age)})` : '')
    + `, which saw about <b>${esc(seen)}%</b> of the blue frame — the rest is unobserved, not empty.`
    + recurNote + context
    + ` One instant, not a track. ${counts[1]} weak ones and ${counts[2] + counts[3]} `
    + 'nearer the shore are off by default.');
}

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
    cap.textContent = `About ${own[own.length - 1].when.slice(11, 16)} UTC, ${own[0].orbit}: `
      + `sees ${seen}% of the blue frame, ${own.length} passes`;
    const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group',
      'aria-label': `Strong detections per pass, ${cap.textContent}` });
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
        when.toLocaleString('en', { month: 'short', timeZone: 'UTC' });
      d = Date.UTC(when.getUTCFullYear(), when.getUTCMonth() + 1, 1);
    }
    svg('polyline', { points: own.map(p => `${x(p)},${y(p.strong)}`).join(' '), class: 'run' }, g);
    for (const p of own) {
      const on = p.pass === selected;
      const text = `${label(p)}: ${p.strong} strong detections (median on this track ${mid}); `
        + `sea brightness ${Math.round(p.sea)}, usually ${Math.round(median(own.map(q => q.sea)))}`;
      const dot = svg('g', { class: on ? 'dot on' : 'dot', tabindex: 0, role: 'button',
        'aria-label': `${text}. Show on the map`, 'aria-pressed': on }, g);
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
  if (!newest) { saySar('Radar: no processed Sentinel-1 pass over the strait on the Hub yet.'); return null; }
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
  const at = p => Date.parse(p.when);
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
    const now = new Date(clock).toISOString();
    barNow.innerHTML = `<b class="clock">${esc(now.slice(0, 10))} ${esc(now.slice(11, 13))}:00 UTC</b> `
      + `<span>last radar pass ${esc(h < 1 ? 'just now' : h < 48 ? `${h} h earlier` : `${Math.round(h / 24)} days earlier`)}`
      + ` (${esc(label(p))}), saw ${esc(seen)}% of the blue frame</span>`;
    bar.setAttribute('aria-valuetext', barNow.textContent);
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
    saySar(`Radar: reading the pass of <b>${esc(label(p))}</b>…`);
    if (passes.length > 1) drawHistory(passes, id, q => {
      play?.stop();
      jump(q);
      document.getElementById('map').scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    try {
      const rows = await rowsFor(p);
      if (turn !== asked) return false;       // another pass was picked meanwhile
      const { counts, recur } = drawSar(rows, places);
      fadeSar(hoursOld());
      describePass(p, p.pass === newest.pass, passes, places, counts, recur);
      return true;
    } catch (e) {
      if (turn !== asked) return false;
      saySar(`Radar: the pass of ${esc(label(p))} did not load: ${esc(e.message)}.`);
      console.error(e);
      return false;
    }
  }

  let play = null;
  if (choices.length > 1) {
    for (const p of [...choices].reverse()) {
      const o = document.createElement('option');
      o.value = p.pass;
      o.textContent = label(p) + (p.strong === undefined ? '' : ` — ${p.strong} strong`)
        + `, saw ${Math.min(100, Math.round(p.covered * 100))}%`;
      picker.appendChild(o);
    }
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
      const other = p.pass !== current || !sarShown.control;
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
    document.getElementById('history-more').addEventListener('toggle', () => map.invalidateSize());
  }
  document.getElementById('layers').addEventListener('toggle', () => map.invalidateSize());
  await show(newest.pass);
  return {
    hide() { play?.stop(); asked += 1; clearSar(); },
    show() { return show(current); },
    repaint() { if (sarShown.control) return show(current); },  // else one is on its way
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
    legend.remove();
    legend.addTo(map);
    replay.open().then(() => map.invalidateSize());
  } else {
    replay.close();
    liveLayer?.addTo(map);
    radarFrame.addTo(map);
    legend.remove();
    legend.addTo(map);
    radar?.show();
  }
  map.invalidateSize();
}
document.addEventListener('themechange', () => {
  area.setStyle({ color: tone('#4aa8ff') });
  radarFrame.setStyle({ color: tone('#4aa8ff') });
  if (liveLayer) { liveLayer.remove(); draw(liveVessels); }
  if (legend.getContainer?.()) { legend.remove(); legend.addTo(map); }
  if (mode === 'replay') replay.redraw(); else radar?.repaint();
});
// A link to the Japanese text opens it.
const openJa = () => { if (location.hash === '#ja') document.getElementById('ja').open = true; };
window.addEventListener('hashchange', openJa);
document.querySelector('#lead a[href="#ja"]').addEventListener('click', () => { document.getElementById('ja').open = true; });
openJa();
document.getElementById('tab-radar').addEventListener('click', () => setMode('radar'));
document.getElementById('tab-replay').addEventListener('click', () => setMode('replay'));

async function main() {
  const listing = await listAll(TREE);
  useVersion(listing);
  // Neither layer waits for, or fails with, the other.
  await Promise.all([
    load(listing).catch(e => {
      say(`Could not draw the map: ${esc(e.message)}. The data is still there — `
        + `<a href="https://huggingface.co/datasets/${REPO}">browse the dataset</a>.`);
      console.error(e);
    }),
    loadSar(listing).then(r => { radar = r; if (mode === 'replay') r?.hide(); }).catch(e => {
      saySar(`Radar layer did not load: ${esc(e.message)}.`);
      console.error(e);
    }),
  ]);
}

main().catch(e => {
  say(`Could not list the dataset: ${esc(e.message)}. `
    + `<a href="https://huggingface.co/datasets/${REPO}">Browse it directly</a>.`);
  saySar('Radar layer did not load: the dataset could not be listed.');
  console.error(e);
});
