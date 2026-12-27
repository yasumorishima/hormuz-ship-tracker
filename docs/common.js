// What the 2D map and the 3D view must agree on: where the data is, how it is
// read, and which radar detections are shown.

import { asyncBufferFromUrl, parquetReadObjects }
  from 'https://cdn.jsdelivr.net/npm/hyparquet@1.31.0/+esm';
import { compressors }
  from 'https://cdn.jsdelivr.net/npm/hyparquet-compressors@1.1.1/+esm';

export const REPO = 'yasumorishima/hormuz-ais';
export const TREE = `https://huggingface.co/api/datasets/${REPO}/tree/main?recursive=true`;
export const FILE = p => `https://huggingface.co/datasets/${REPO}/resolve/main/${p}`;

// Colours are written as on the dark page; this is what each becomes on the
// light one. Asked for at every draw, because the reader can switch.
const ON_LIGHT = {
  '#ff6b6b': '#cf2e2e', '#4aa8ff': '#1565c0', '#9b7bff': '#6a3fd1', '#4ade80': '#157a3c',
  '#ffd166': '#a06a00', '#8fa3b6': '#5a6b7b',                       // vessel types
  '#f2f5f8': '#14202b', '#7f93a8': '#5f7488', '#c9b27c': '#8a6d1f', '#9a7b52': '#7a5a30',
  '#e9a23b': '#c25700',                                             // radar
  '#0a1a27': '#d3e4f1', '#222c38': '#f3efe5', '#5b7a99': '#7c93a8', // sea, land, coast
  '#34414f': '#f3ecdc', '#7f9dba': '#7c93a8', '#c4d2df': '#22313f', // the same in 3D
};
export const isLight = () => document.documentElement.dataset.theme === 'light';
export const tone = dark => (isLight() ? ON_LIGHT[dark] : dark);

// The map is in Japanese or English (lang.js); the 3D view says lang="en".
export const isJa = () => document.documentElement.lang === 'ja';
export const tr = (en, ja) => (isJa() ? ja : en);

export const TYPES = [
  { name: 'Tanker', ja: 'タンカー', get colour() { return tone('#ff6b6b'); }, test: t => t >= 80 && t <= 89 },
  { name: 'Cargo', ja: '貨物船', get colour() { return tone('#4aa8ff'); }, test: t => t >= 70 && t <= 79 },
  { name: 'Tug / pilot', ja: 'タグボート・水先船', get colour() { return tone('#9b7bff'); }, test: t => t >= 50 && t <= 59 },
  { name: 'Passenger', ja: '客船', get colour() { return tone('#4ade80'); }, test: t => t >= 60 && t <= 69 },
  { name: 'Fishing', ja: '漁船', get colour() { return tone('#ffd166'); }, test: t => t === 30 },
  { name: 'Other / unknown', ja: 'その他・不明', get colour() { return tone('#8fa3b6'); }, test: () => true },
];
export const typeOf = t => TYPES.find(x => x.test(Number(t)));
export const typeName = t => tr(t.name, t.ja);

// Anything that came from the dataset listing, an error, or a vessel record
// came from outside this page. `say` and the popups build markup, so every
// such value goes through here first.
export const esc = v => String(v).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** The tree endpoint pages at a thousand entries.
 *
 * `daily/` gains a file every day and nothing removes them, so one page stops
 * being the whole listing eventually — and a page that happens to omit the
 * newest file would leave the map quietly drawing stale data. The Hub exposes
 * `Link` to cross-origin readers, so the cursor is followable from here.
 */
export async function listAll(url) {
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
export const SAR_MIN_SHORE_KM = 3;
export const SAR_MIN_SNR = 20;
// The detector version read. A new one is filled in over a day or two; its
// passes table is written last (src/sar_collect.py), so the page moves to it
// when that file appears and reads the whole of the old one until then. Held
// equal to sar_columns by tests/test_site.py.
export const SAR_VERSIONS = ['v2', 'v1'];
let version = SAR_VERSIONS.at(-1);
export const sarPath = kind => `sar/${kind}/${version}/`;
export function useVersion(listing) {
  const have = new Set(listing.map(e => e.path));
  version = SAR_VERSIONS.find(v => have.has(`sar/passes/${v}/passes.parquet`)) || version;
  // What is only true of one version is marked `for-v1` or `for-v2` in the page.
  for (const v of SAR_VERSIONS) {
    for (const el of document.querySelectorAll(`.for-${v}`)) el.hidden = v !== version;
  }
}
// Places strong detections keep returning to (src/sar_places.py; rule in
// docs/sar_recur_flag.md). A latest-pass detection within SAR_RECUR_M of a
// flagged place is drawn apart: "a structure or an anchorage" — never "not a
// ship", because anchorages recur too (docs/sar_recur_s2.md). Held equal to
// sar_places by tests/test_site.py.
export const SAR_RECUR_M = 100;
export const recurColour = () => tone('#e9a23b');
// One row per pass (src/sar_places.py build_passes), for looking back. Counts
// are compared within a `slot` only: passes of one slot follow the same track
// and see the same water to within 1%, while the four slots see 30% to 96% of
// the box.
export const SAR_PASS_COLUMNS = ['pass', 'acq_time', 'slot', 'platform', 'orbit_state', 'scene_ids',
                          'aoi_covered_frac', 'sea_median_dn', 'n_strong'];
// How far the clock moves per tick of the play button: a day in about 1.2 s.
export const PLAY_HOURS = 2;
// The radar box (sar_columns AOI), a small corner of the collection area.
export const SAR_BOX = [[25.5, 55.6], [27.3, 57.4]];
export const SAR_SCENE_COLUMNS = ['scene_id', 'acq_time', 'status', 'aoi_covered_frac'];
export const SAR_COLUMNS = ['acq_time', 'platform', 'orbit_state', 'latitude', 'longitude',
                     'dist_to_land_km', 'length_m', 'snr', 'vessel_sized'];

export async function readRows(path, columns) {
  const file = await asyncBufferFromUrl({ url: FILE(path) });
  return parquetReadObjects({ file, compressors, columns });
}

/** The flagged place within SAR_RECUR_M of a point, or null. A flat scan:
 * there are a few dozen flagged places and a few hundred detections. */
export function nearestPlace(places, lat, lon) {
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

/** Flagged places, or null when the table is missing or unreadable — the
 * layer then draws exactly as it did before the flag existed. */
export async function readPlaces(listing) {
  const path = `${sarPath('places')}places.parquet`;
  if (!listing.some(e => e.type === 'file' && e.path === path)) return null;
  try {
    const rows = await readRows(path, ['longitude', 'latitude', 'n_passes', 'n_slots',
      'first_seen', 'last_seen', 'recurring']);
    return rows.filter(p => p.recurring).map(p => ({ ...p,
      n_passes: Number(p.n_passes), n_slots: Number(p.n_slots),
      first_seen: String(p.first_seen), last_seen: String(p.last_seen) }));
  } catch (e) {
    console.error(e);
    return null;
  }
}

/** Every pass on record, oldest first, or [] when the table is missing or
 * unreadable — the page then shows the newest pass only, as it used to. */
export async function readPasses(listing) {
  const path = `${sarPath('passes')}passes.parquet`;
  if (!listing.some(e => e.type === 'file' && e.path === path)) return [];
  try {
    return (await readRows(path, SAR_PASS_COLUMNS)).map(p => ({
      pass: String(p.pass), when: String(p.acq_time), slot: String(p.slot),
      orbit: String(p.orbit_state), ids: String(p.scene_ids).split(','),
      covered: Number(p.aoi_covered_frac), sea: Number(p.sea_median_dn),
      strong: Number(p.n_strong) }));
  } catch (e) {
    console.error(e);
    return [];
  }
}

export const rowsOfPass = new Map();
export async function rowsFor(p) {
  if (!rowsOfPass.has(p.pass)) {
    const parts = await Promise.all(p.ids.map(id => readRows(`${sarPath('det')}${id}.parquet`, SAR_COLUMNS)));
    rowsOfPass.set(p.pass, parts.flat());
  }
  return rowsOfPass.get(p.pass);
}

export const day = p => p.when.slice(0, 10);
// The same rule as sar_places.slot_of.
export const slotOf = when => when.slice(11, 15);
export const label = p => `${day(p)} ${p.when.slice(11, 16)} UTC`;

/** Milliseconds of a time written by the collector, which is UTC with or
 * without saying so. */
export const utc = s => Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(String(s)) ? String(s) : `${s}Z`);
/** A moment for the reader: Japan time on the Japanese page, UTC on the other. */
export function moment(ms) {
  if (Number.isNaN(ms)) return tr('unknown', '不明');
  const d = new Date(ms + (isJa() ? 9 * 3600000 : 0));
  const clock = d.toISOString().slice(11, 16);
  if (!isJa()) {
    return `${d.getUTCDate()} ${d.toLocaleString('en', { month: 'short', timeZone: 'UTC' })} `
      + `${d.getUTCFullYear()}, ${clock} UTC`;
  }
  const year = d.getUTCFullYear() === new Date(Date.now() + 9 * 3600000).getUTCFullYear()
    ? '' : `${d.getUTCFullYear()}年`;
  return `${year}${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${clock}`;
}
