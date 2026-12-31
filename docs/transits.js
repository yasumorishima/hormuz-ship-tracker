// Cargo ships and tankers that went through the strait, as counted by IMF PortWatch from AIS.
// Read from the IMF's own service when the reader opens the section, and only
// what the section shows: one row a month and the latest seven days. Nothing is
// copied here: their terms ask for the source and forbid bulk downloads.
import { tr } from './common.js';

const SERVICE = 'https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/Daily_Chokepoints_Data/FeatureServer/0/query';
const STRAIT = "portid='chokepoint6'";
const FROM = 2025;                      // the last whole year before the traffic fell

async function ask(query) {
  const r = await fetch(`${SERVICE}?${new URLSearchParams({ f: 'json', ...query })}`, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`PortWatch returned ${r.status}`);
  const d = await r.json();             // the service reports its errors with status 200
  if (d.error || !d.features?.length) throw new Error('PortWatch sent no rows');
  return d.features.map(f => f.attributes);
}

const read = () => Promise.all([
  ask({
    where: `${STRAIT} AND date>=DATE '${FROM}-01-01'`,
    outStatistics: JSON.stringify([['sum', 'ships'], ['count', 'days']].map(([statisticType, outStatisticFieldName]) =>
      ({ statisticType, onStatisticField: 'n_total', outStatisticFieldName }))),
    groupByFieldsForStatistics: 'year,month', orderByFields: 'year,month',
  }),
  ask({ where: STRAIT, outFields: 'date,n_total', orderByFields: 'date DESC', resultRecordCount: 7 }),
]);

const total = (rows, key) => rows.reduce((sum, r) => sum + Number(r[key]), 0);
const mean = rows => total(rows, 'ships') / total(rows, 'days');
const round = n => (n < 10 ? n.toFixed(1) : String(Math.round(n)));
const monthName = (m, long) => new Date(Date.UTC(2025, m - 1, 1))
  .toLocaleString('en', { month: long ? 'long' : 'short', timeZone: 'UTC' });
const day = iso => {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return tr(`${d} ${monthName(m)} ${y}`, `${y}年${m}月${d}日`);
};

function svg(name, attrs, parent) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  parent?.appendChild(el);
  return el;
}

function draw([months, week]) {
  const now = document.getElementById('transit-now');
  const tip = document.getElementById('transit-tip');
  const host = document.getElementById('transit-chart');
  const before = months.filter(r => r.year === FROM);
  const usual = before.length ? round(mean(before)) : null;
  const latest = round(total(week, 'n_total') / week.length);
  const [first, last] = [day(week.at(-1).date), day(week[0].date)];
  now.textContent = tr(`The IMF counted ${latest} a day on average, ${first} to ${last}${usual ? `; in ${FROM}, ${usual} a day` : ''}.`,
    `IMFが数えたのは、1日に${latest}隻（${first}から${last}までの平均）。${usual ? `${FROM}年は1日に${usual}隻でした。` : ''}`);

  const W = 340; const H = 150; const left = 30; const right = 4; const top = 10; const bottom = 34;
  const peak = Math.ceil(Math.max(...months.map(r => r.ships / r.days)) / 50) * 50;
  // By the calendar, so that a month without rows leaves its place empty.
  const place = r => (r.year - FROM) * 12 + r.month - 1;
  const step = (W - left - right) / (place(months.at(-1)) + 1);
  const y = n => H - bottom - (H - top - bottom) * n / peak;
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group',
    'aria-label': tr('Cargo ships and tankers through the strait per day, average of each month', '海峡を通った貨物船とタンカーの数。月ごとの、1日の平均') });
  for (let n = 0; n <= peak; n += 50) {
    svg('line', { x1: left, x2: W - right, y1: y(n), y2: y(n), class: 'grid' }, g);
    svg('text', { x: left - 6, y: y(n) + 4, 'text-anchor': 'end' }, g).textContent = n;
  }
  months.forEach((r, i) => {
    const x = left + place(r) * step;
    const edge = x + 36 > W - right;       // a new year's first months
    if (r.month === 1) svg('text', { x: edge ? W - right : x, y: H - 4, 'text-anchor': edge ? 'end' : 'start' }, g).textContent = tr(r.year, `${r.year}年`);
    if (r.month % 3 === 1) svg('text', { x: x + step / 2, y: H - 19, 'text-anchor': 'middle' }, g).textContent = tr(monthName(r.month), r.month);
    const n = r.ships / r.days;
    const whole = r.days === new Date(Date.UTC(r.year, r.month, 0)).getUTCDate();
    const text = tr(`${monthName(r.month, true)} ${r.year}: ${round(n)} ships a day${whole ? '' : ` (${r.days} days${i === months.length - 1 ? ' so far' : ' of data'})`}`,
      `${r.year}年${r.month}月：1日に${round(n)}隻${whole ? '' : `（${r.days}日分${i === months.length - 1 ? 'まで' : 'だけ'}）`}`);
    const bar = svg('g', { class: whole ? 'bar' : 'bar part', tabindex: 0, role: 'img', 'aria-label': text }, g);
    svg('rect', { x, y: top, width: step, height: H - top - bottom, class: 'hit' }, bar);
    svg('rect', { x: x + 1, y: Math.min(y(n), y(0) - 1), width: step - 2, height: Math.max(1, y(0) - y(n)), rx: 1.5 }, bar);
    for (const event of ['mouseenter', 'focus', 'click']) bar.addEventListener(event, () => { tip.textContent = text; });
  });
  host.replaceChildren(g);
  tip.textContent = tr('Choose a bar for its number.', '棒を押すと、その月の数が出ます。');
}

/** Fills the section the first time it is opened; again after a failure. */
export function setupTransits(fold) {
  let data = null;
  let asking = null;
  let failed = false;
  const say = () => {
    const now = document.getElementById('transit-now');
    if (data) draw(data);
    else if (failed) now.textContent = tr('The IMF\'s numbers could not be read. Close this and open it again to retry.', 'IMFの数字を読み込めませんでした。閉じて開き直すと、もう一度読みます。');
    else now.textContent = tr('Reading the IMF\'s numbers…', 'IMFの数字を読み込んでいます');
  };
  fold.addEventListener('toggle', () => {
    if (!fold.open || data || asking) return;
    failed = false;
    say();
    asking = read().then(d => { data = d; }, e => { failed = true; console.warn('PortWatch', e); })
      .finally(() => { asking = null; say(); });
  });
  document.addEventListener('langchange', () => { if (fold.open || data || failed) say(); });
}
