import { asyncBufferFromUrl, parquetReadObjects }
  from 'https://cdn.jsdelivr.net/npm/hyparquet@1.31.0/+esm';
import { compressors }
  from 'https://cdn.jsdelivr.net/npm/hyparquet-compressors@1.1.1/+esm';
import { HOUR, dateMarks, player, setupReplay } from './replay.js';

const REPO = 'yasumorishima/hormuz-ais';
const TREE = `https://huggingface.co/api/datasets/${REPO}/tree/main?recursive=true`;
const FILE = p => `https://huggingface.co/datasets/${REPO}/resolve/main/${p}`;

// Matches the collector's bounding box (src/ais_parse.py).
const BBOX = [[22.0, 48.0], [30.5, 60.0]];

// The AIS "not available" sentinel, and the receiver glitches above it. Same
// filter the rendered snapshots use, so the map and the PNGs agree.
const isAnomalous = v => v.speed === null || v.speed === undefined || v.speed >= 40;

const TYPES = [
  { name: 'Tanker',    colour: '#ff6b6b', test: t => t >= 80 && t <= 89 },
  { name: 'Cargo',     colour: '#4aa8ff', test: t => t >= 70 && t <= 79 },
  { name: 'Tug / pilot', colour: '#9b7bff', test: t => t >= 50 && t <= 59 },
  { name: 'Passenger', colour: '#4ade80', test: t => t >= 60 && t <= 69 },
  { name: 'Fishing',   colour: '#ffd166', test: t => t === 30 },
  { name: 'Other / unknown', colour: '#8fa3b6', test: () => true },
];
const typeOf = t => TYPES.find(x => x.test(Number(t)));

const status = document.getElementById('status');
const say = html => { status.innerHTML = html; };

// Anything that came from the dataset listing, an error, or a vessel record
// came from outside this page. `say` and the popups build markup, so every
// such value goes through here first.
const esc = v => String(v).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const map = L.map('map', { preferCanvas: true, attributionControl: false })
  .fitBounds(BBOX);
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
  .then(gj => L.geoJSON(gj, {
    pane: 'land',
    style: { color: '#5b7a99', weight: 1, fillColor: '#222c38', fillOpacity: 1 },
  }).addTo(map))
  .catch(e => console.error('land mask did not load', e));

L.rectangle(BBOX, { color: '#4aa8ff', weight: 1, dashArray: '5 5', fill: false })
  .addTo(map).bindTooltip('Collection area');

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
  window: 'the most recent 180-second collection window',
  day: 'the most recent compacted day',
  archive: 'the 2026-03 to 2026-04 archive, collected continuously on a Raspberry Pi',
};

// 'radar' (today's positions and one radar pass) or 'replay' (the archive).
// Never both: two dates on one map would read as one moment.
let mode = 'radar';
let liveLayer = null;

function draw(vessels) {
  const layer = L.layerGroup();
  liveLayer = layer;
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
    `<i style="background:${t.colour}"></i>${t.name}`).join('<br>');
  return div;
};

/** The tree endpoint pages at a thousand entries.
 *
 * `daily/` gains a file every day and nothing removes them, so one page stops
 * being the whole listing eventually — and a page that happens to omit the
 * newest file would leave the map quietly drawing stale data. The Hub exposes
 * `Link` to cross-origin readers, so the cursor is followable from here.
 */
async function listAll(url) {
  const entries = [];
  while (url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`the dataset listing returned ${r.status}`);
    entries.push(...await r.json());
    const link = r.headers.get('Link') || '';
    const next = link.match(/<([^>]+)>;\s*rel="next"/);
    url = next ? next[1] : null;
  }
  return entries;
}

async function load(listing) {
  const source = chooseSource(listing);
  if (!source) throw new Error('the dataset holds no parquet files yet');

  say(`Reading <b>${esc(source.path)}</b>…`);
  const file = await asyncBufferFromUrl({ url: FILE(source.path) });
  const rows = await parquetReadObjects({ file, compressors, columns: COLUMNS });
  const vessels = latestPerVessel(rows);

  draw(vessels);
  legend.addTo(map);

  const newest = vessels.reduce(
    (a, v) => (a === null || String(v.timestamp) > a ? String(v.timestamp) : a), null);
  const age = newest ? ago(newest) : null;
  say(`<b>${vessels.length}</b> vessels from ${KIND[source.kind]}`
    + (age ? `, reported <b>${age}</b>` : '')
    + ` — <code>${esc(source.path)}</code>, read from the dataset in your browser.`
    + (source.kind === 'archive'
      ? ' <b>Collection has not started yet</b>, so this is history, not now.' : ''));
}

// ------------------------------------------------------------------ radar --

// Sentinel-1 detections, drawn from the newest pass on the Hub. Kept apart
// from the AIS layer in every way: its own status line, its own legend entry,
// its own failure. A radar detection is a bright object of the right size,
// not a ship, and nothing here joins it to an AIS identity.
//
// What is shown by default, measured over the 74 scenes on the Hub on
// 2026-11-07 (src/sar_survey.py; docs/PIPELINE.md "What the map shows, and
// why"; raw output docs/sar_survey.json):
// - SAR_MIN_SHORE_KM: from 3 km out the rate of vessel-sized detections is
//   near the open-sea rate (6.2 at 3-10 km, 4.5 beyond, per 100 km^2); at
//   0.2-1 km it is 98.
// - SAR_MIN_SNR: beyond 3 km, 89% of detections above SNR 20 also stand out
//   in the VH channel, against under 1% at random water; at or below 20, 6%.
//   The weak ones may be small craft VH misses or sea clutter; the table
//   cannot say which, so they are drawn only on request.
// Both are held equal to sar_columns by tests/test_site.py.
const SAR_MIN_SHORE_KM = 3;
const SAR_MIN_SNR = 20;
const SAR_DET = 'sar/det/v1/';
const SAR_SCENES = 'sar/scenes/v1/';
// Places strong detections keep returning to (src/sar_places.py; rule in
// docs/sar_recur_flag.md). A latest-pass detection within SAR_RECUR_M of a
// flagged place is drawn apart: "a structure or an anchorage" — never "not a
// ship", because anchorages recur too (docs/sar_recur_s2.md). Held equal to
// sar_places by tests/test_site.py.
const SAR_PLACES = 'sar/places/v1/places.parquet';
const SAR_RECUR_M = 100;
const SAR_RECUR_COLOUR = '#e9a23b';
// One row per pass (src/sar_places.py build_passes), for looking back. Counts
// are compared within a `slot` only: passes of one slot follow the same track
// and see the same water to within 1%, while the four slots see 30% to 96% of
// the box.
const SAR_PASSES = 'sar/passes/v1/passes.parquet';
const SAR_PASS_COLUMNS = ['pass', 'acq_time', 'slot', 'platform', 'orbit_state', 'scene_ids',
                          'aoi_covered_frac', 'sea_median_dn', 'n_strong'];
// How far the clock moves per tick of the play button: a day in about 1.2 s.
const PLAY_HOURS = 2;
// The radar box (sar_columns AOI), a small corner of the collection area.
const SAR_BOX = [[25.5, 55.6], [27.3, 57.4]];
const SAR_SCENE_COLUMNS = ['scene_id', 'acq_time', 'status', 'aoi_covered_frac'];
const SAR_COLUMNS = ['acq_time', 'platform', 'orbit_state', 'latitude', 'longitude',
                     'dist_to_land_km', 'length_m', 'snr', 'vessel_sized'];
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
    .filter(e => e.type === 'file' && e.path.startsWith(SAR_SCENES) && e.path.endsWith('.parquet'))
    .map(e => e.path.slice(SAR_SCENES.length, -'.parquet'.length));
  const start = id => id.slice(17, 32);
  const byPass = new Map();
  for (const id of ids) {
    const k = passOf(id);
    byPass.set(k, [...(byPass.get(k) || []), id]);
  }
  const newestStart = slices => slices.map(start).sort().pop();
  return [...byPass.values()].sort((x, y) => (newestStart(x) < newestStart(y) ? 1 : -1));
}

async function readRows(path, columns) {
  const file = await asyncBufferFromUrl({ url: FILE(path) });
  return parquetReadObjects({ file, compressors, columns });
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
      scenes.push(...await readRows(`${SAR_SCENES}${id}.parquet`, SAR_SCENE_COLUMNS));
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
  { name: `Radar, ${SAR_MIN_SHORE_KM} km or more from shore, SNR over ${SAR_MIN_SNR}`, on: true,
    test: (d, snr) => d >= SAR_MIN_SHORE_KM && snr > SAR_MIN_SNR, colour: '#f2f5f8' },
  { name: `Radar, ${SAR_MIN_SHORE_KM} km or more from shore, weak (mostly unconfirmed)`, on: false,
    test: (d, snr) => d >= SAR_MIN_SHORE_KM && !(snr > SAR_MIN_SNR), colour: '#7f93a8' },
  { name: `Radar, 1–${SAR_MIN_SHORE_KM} km from shore`, on: false,
    test: d => d >= 1 && d < SAR_MIN_SHORE_KM, colour: '#c9b27c' },
  { name: 'Radar, within 1 km of shore (mixed with terrain)', on: false,
    test: d => d < 1, colour: '#9a7b52' },
];

/** The flagged place within SAR_RECUR_M of a point, or null. A flat scan:
 * there are a few dozen flagged places and a few hundred detections. */
function nearestPlace(places, lat, lon) {
  const kmLat = 110.95;
  const kmLon = 111.32 * Math.cos(lat * Math.PI / 180);
  let best = null;
  let bestM = SAR_RECUR_M;
  for (const p of places) {
    const m = 1000 * Math.hypot((p.latitude - lat) * kmLat, (p.longitude - lon) * kmLon);
    if (m <= bestM) { best = p; bestM = m; }
  }
  return best;
}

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
      radius: 3, color: place ? SAR_RECUR_COLOUR : SAR_BANDS[i].colour, weight: 1.5, fill: false,
    }).bindPopup(`${head}<dl>${dl}</dl>`).addTo(place ? recurLayer : layers[i]);
    if (place) recur += 1; else counts[i] += 1;
  }
  const overlays = {};
  SAR_BANDS.forEach((b, i) => {
    overlays[`<span style="color:${b.colour}">&#9675;</span> ${b.name} (${counts[i]})`] = layers[i];
    if (sarShown.on[i]) layers[i].addTo(map);
    if (i === 0 && places) {
      overlays[`<span style="color:${SAR_RECUR_COLOUR}">&#9675;</span> Radar, strong, recurs `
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

/** Flagged places, or null when the table is missing or unreadable — the
 * layer then draws exactly as it did before the flag existed. */
async function readPlaces(listing) {
  if (!listing.some(e => e.type === 'file' && e.path === SAR_PLACES)) return null;
  try {
    const rows = await readRows(SAR_PLACES, ['longitude', 'latitude', 'n_passes', 'n_slots',
      'first_seen', 'last_seen', 'recurring']);
    return rows.filter(p => p.recurring).map(p => ({ ...p,
      n_passes: Number(p.n_passes), n_slots: Number(p.n_slots),
      first_seen: String(p.first_seen), last_seen: String(p.last_seen) }));
  } catch (e) {
    console.error(e);
    return null;
  }
}

const median = xs => {
  const v = [...xs].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

/** Every pass on record, oldest first, or [] when the table is missing or
 * unreadable — the page then shows the newest pass only, as it used to. */
async function readPasses(listing) {
  if (!listing.some(e => e.type === 'file' && e.path === SAR_PASSES)) return [];
  try {
    return (await readRows(SAR_PASSES, SAR_PASS_COLUMNS)).map(p => ({
      pass: String(p.pass), when: String(p.acq_time), slot: String(p.slot),
      orbit: String(p.orbit_state), ids: String(p.scene_ids).split(','),
      covered: Number(p.aoi_covered_frac), sea: Number(p.sea_median_dn),
      strong: Number(p.n_strong) }));
  } catch (e) {
    console.error(e);
    return [];
  }
}

const day = p => p.when.slice(0, 10);
// The same rule as sar_places.slot_of.
const slotOf = when => when.slice(11, 15);
const label = p => `${day(p)} ${p.when.slice(11, 16)} UTC`;

const rowsOfPass = new Map();
async function rowsFor(p) {
  if (!rowsOfPass.has(p.pass)) {
    const parts = await Promise.all(p.ids.map(id => readRows(`${SAR_DET}${id}.parquet`, SAR_COLUMNS)));
    rowsOfPass.set(p.pass, parts.flat());
  }
  return rowsOfPass.get(p.pass);
}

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
    + `, which saw about <b>${esc(seen)}%</b> of the radar box — the rest is unobserved, not empty.`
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
      + `sees ${seen}% of the box, ${own.length} passes`;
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
      + ` (${esc(label(p))}), saw ${esc(seen)}% of the box</span>`;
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
    // The lines above the map must not change height under the reader's thumb.
    sarStatus.style.minHeight = `${sarStatus.offsetHeight}px`;
    // A read that fails must not leave another pass's circles under this
    // date, so the old ones go before the new ones are fetched.
    clearSar();
    saySar(`Radar: reading the pass of <b>${esc(label(p))}</b>…`);
    if (passes.length > 1) drawHistory(passes, id, q => { play?.stop(); jump(q); });
    try {
      const rows = await rowsFor(p);
      if (turn !== asked) return false;       // another pass was picked meanwhile
      const { counts, recur } = drawSar(rows, places);
      fadeSar(hoursOld());
      describePass(p, p.pass === newest.pass, passes, places, counts, recur);
      map.invalidateSize();           // the text above the map changed height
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
    legend.addTo(map);
    replay.open().then(() => map.invalidateSize());
  } else {
    replay.close();
    liveLayer?.addTo(map);
    radar?.show();
  }
  map.invalidateSize();
}
document.getElementById('tab-radar').addEventListener('click', () => setMode('radar'));
document.getElementById('tab-replay').addEventListener('click', () => setMode('replay'));

async function main() {
  const listing = await listAll(TREE);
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
