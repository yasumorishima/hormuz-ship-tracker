// Drive the real pages in headless Chromium on the real published data, and
// say pass or fail. Usage: node check.js <docs> <work from setup.sh> <out>
// Exit code 0 only if every line is "ok". Screenshots go to <out>.
const { chromium } = require('playwright'), fs = require('fs'), path = require('path'), http = require('http');
const { execFileSync } = require('child_process');
const [, , docs, work, out] = process.argv;
if (!out) { console.error('usage: node check.js <docs> <work> <out>'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });
const read = f => JSON.parse(fs.readFileSync(f));
const truth = read(work + '/truth.json'), listing = read(work + '/listing.json');
const hours = read(docs + '/replay.json').hours;
let failed = 0, ran = 0;
const ok = (name, good, detail = '') => {
  ran++; if (!good) failed++;
  console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : '  ' + JSON.stringify(detail)}`);
};
const DESK = { width: 1280, height: 860 }, PHONE = { width: 390, height: 844 };
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.geojson': 'application/json' };

const server = http.createServer((q, r) => {
  const f = path.join(docs, q.url === '/' ? 'index.html' : q.url.split('?')[0]);
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
});

async function serveOutside(route) {
  const q = route.request(), u = q.url();
  const headers = { 'access-control-allow-origin': '*', 'access-control-expose-headers': '*' };
  const lib = (f, contentType) => route.fulfill({ path: `${work}/lib/${f}`, headers, contentType });
  if (u.includes('unpkg.com/leaflet')) return lib('node_modules/leaflet/dist/' + path.basename(u), u.endsWith('css') ? 'text/css' : 'text/javascript');
  if (u.includes('/hyparquet-compressors@')) return lib('hyparquet-compressors.js', 'text/javascript');
  if (u.includes('/hyparquet@')) return lib('hyparquet.js', 'text/javascript');
  if (u.includes('services9.arcgis.com')) {                  // the page's own question, asked for it by curl
    const f = `${work}/${u.includes('outStatistics') ? 'months' : 'week'}.json`;
    execFileSync('curl', ['-sSf', '--retry', '3', '-m', '40', '-o', f, u]);
    return route.fulfill({ path: f, headers, contentType: 'application/json' });
  }
  if (u.includes('/tree/')) return route.fulfill({ headers, json: listing });
  const f = `${work}/hub/${u.split('/resolve/main/')[1]}`;
  if (!fs.existsSync(f)) return route.fulfill({ status: 404, headers, body: '' });
  const buf = fs.readFileSync(f), range = (q.headers().range || '').match(/(\d+)-(\d*)/);
  if (q.method() === 'HEAD') return route.fulfill({ headers: { ...headers, 'content-length': '' + buf.length, 'accept-ranges': 'bytes' }, body: buf });
  if (!range) return route.fulfill({ headers, body: buf });
  const a = +range[1], z = range[2] ? +range[2] : buf.length - 1;
  return route.fulfill({ status: 206, headers: { ...headers, 'content-range': `bytes ${a}-${z}/${buf.length}` }, body: buf.subarray(a, z + 1) });
}

let browser, base;
const wait = (p, ms) => p.waitForTimeout(ms);
const text = (p, s) => p.textContent(s);
const slide = (p, id, v) => p.evaluate(([id, v]) => {
  const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true }));
}, [id, v]);
const theme = p => p.evaluate(() => document.documentElement.dataset.theme);
const shot = (p, name) => p.screenshot({ path: `${out}/${name}.png` });

/** One view: its own browser context, and every console error counts. */
async function view(name, viewport, colorScheme, page, drive) {
  const context = await browser.newContext({ viewport, colorScheme, hasTouch: viewport.width < 500 });
  const errors = [];
  context.on('page', p => {
    p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    p.on('pageerror', e => errors.push(e.message));
  });
  await context.route(/^https:/, serveOutside);
  const open = async page => {
    const p = await context.newPage(); await p.goto(base + page);
    await p.waitForFunction(() => {
      const a = document.getElementById('now');
      return a ? /heard|nothing/.test(a.textContent) : 'strong' in document.getElementById('map').dataset;
    }, null, { timeout: 40000 });
    return p;
  };
  try {
    const p = await open(page);
    await drive(p, (what, good, detail) => ok(`${name}: ${what}`, good, detail), open);
    ok(`${name}: no sideways scroll`, await p.evaluate(() => document.documentElement.scrollWidth) <= viewport.width);
  } catch (e) { ok(`${name}: ran to the end`, false, e.message.slice(0, 400)); }
  ok(`${name}: no console errors`, !errors.length, errors);
  await context.close();
}

// The map writes the hour of its clock, the pass and the strong marks it drew on #map.
const drawn = p => p.evaluate(() => ({ ...document.getElementById('map').dataset }));
const minute = iso => iso.slice(0, 16).replace('T', ' ');
const passAt = t => truth.filter(x => x.at <= t).pop();

async function mapRadar(p, check) {
  await p.click('.more summary');
  await p.selectOption('#period', '0'); await wait(p, 500);
  const max = +await p.getAttribute('#clock', 'max'), bad = []; let n = 0;
  for (let h = 0; h <= max && bad.length < 3; h += 31, n++) {
    await slide(p, 'clock', h);
    const now = minute((await drawn(p)).clock), want = passAt(now);
    try {
      await p.waitForFunction(at => {
        const d = document.getElementById('map').dataset; return d.pass.slice(0, 16).replace('T', ' ') === at && 'strong' in d;
      }, want.at, { timeout: 9000 });
      const got = await p.evaluate(() => +document.getElementById('n-ring').textContent + +document.getElementById('n-again').textContent);
      if (got !== want.n || +(await drawn(p)).strong !== want.n) bad.push([now, want, got]);
    } catch (e) { bad.push([now, want, 'timeout']); }
  }
  check(`counts equal the detections at ${n} times`, !bad.length && n > 20, bad);
  await p.selectOption('#period', '30'); await slide(p, 'clock', 100); await wait(p, 500);
  const clock = async () => (await drawn(p)).clock;
  const from = await clock();
  await p.click('#play'); await wait(p, 1500); await p.click('#play');
  const at = await clock(); await wait(p, 700);
  check('play moves the clock', at > from, [from, at]);
  check('pause holds it', at === await clock());
  await shot(p, 'map-radar-dark');
  await p.click('#transits summary');
  await p.waitForSelector('#transit-chart .bar', { timeout: 9000 });
  const rows = f => read(`${work}/${f}.json`).features.map(x => x.attributes);
  const week = rows('week'), months = rows('months');
  const mean = week.reduce((s, r) => s + r.n_total, 0) / week.length;
  const bars = await p.locator('#transit-chart .bar').evaluateAll(a => a.map(b => b.getAttribute('aria-label')));
  const off = months.filter((r, i) => Math.abs(parseFloat(bars[i].split(': ')[1]) - r.ships / r.days) > .5);
  check('the IMF count is the one the service sent', bars.length === months.length && !off.length
    && Math.abs(parseFloat((await text(p, '#transit-now')).split('counted ')[1]) - mean) <= .5, [bars, off]);
  await p.locator('#transits').scrollIntoViewIfNeeded(); await p.locator('#transits').screenshot({ path: `${out}/transits-dark.png` });
}

async function mapReplay(p, check) {
  await p.click('#tab-replay'); await wait(p, 800);
  const bad = []; let n = 0;
  for (let k = 0; k < hours.length; k += 5, n++) {
    await slide(p, 'hours', k);
    const m = (await text(p, '#replay-now')).match(/UTC (\d+)/);
    if ((m ? +m[1] : 0) !== hours[k].length) bad.push([k, hours[k].length, m && m[1]]);
  }
  check(`vessel counts equal the file at ${n} hours`, n > 100 && !bad.length, bad);
  await slide(p, 'hours', 63); await wait(p, 400);
  await p.click('.folds details:last-child summary');
  await p.click('#theme'); await wait(p, 400);
  check('switching theme keeps the hour', (await text(p, '#replay-now')).includes('2026-03-16 15:00'));
  await shot(p, 'map-replay-dark');
}

const blips = p => p.evaluate(() => +document.getElementById('stage').dataset.blips);
async function threeD(p, check, open) {
  await p.waitForFunction(() => document.getElementById('stage').dataset.relief > 0, null, { timeout: 30000 });
  check('the mountains are drawn', true);
  await wait(p, 800); await shot(p, '3d-ships-dark');
  const box = await p.locator('#stage').boundingBox(); let card = '';
  for (let y = .25; y < .8 && !card; y += .03) {
    for (let x = .2; x < .8 && !card; x += .04) {
      await p.mouse.click(box.x + box.width * x, box.y + box.height * y);
      if (await p.isVisible('#card')) card = await p.innerText('#card');
    }
  }
  check('tapping an object opens its card', /MMSI/.test(card), card);
  const clock = () => p.evaluate(() => document.getElementById('stage').dataset.clock);
  const from = await clock(); await p.click('#play'); await wait(p, 2000); await p.click('#play');
  check('play moves the clock', await clock() > from, from);
  await p.click('#tab-radar');
  await p.waitForFunction(() => document.getElementById('stage').dataset.blips > 0, null, { timeout: 30000 });
  const max = +await p.getAttribute('#clock', 'max'), bad = []; let n = 0;
  for (let h = 0; h <= max && bad.length < 3; h += 19, n++) {
    await slide(p, 'clock', h);
    const now = minute(await clock()), want = passAt(now);
    try {
      await p.waitForFunction(k => +document.getElementById('stage').dataset.blips === k, want.n, { timeout: 9000 });
      const at = minute(await p.evaluate(() => document.getElementById('stage').dataset.pass));
      if (at !== want.at) bad.push([now, want, at]);
    } catch (e) { bad.push([now, want, await blips(p)]); }
  }
  check(`marks equal the detections at ${n} times`, !bad.length && n > 20, bad);
  // Away and back before the first read ends: once drew every mark twice.
  const a = Math.round(max / 2); await p.reload();
  await p.waitForFunction(() => document.getElementById('stage').dataset.relief > 0, null, { timeout: 30000 });
  await p.click('#tab-radar'); await p.waitForFunction(() => document.getElementById('stage').dataset.blips > 0, null, { timeout: 30000 });
  for (const v of [a, 0, a]) await slide(p, 'clock', v);
  await wait(p, 1500);
  const want = passAt(minute(await clock())).n;
  check('a quick scrub draws each mark once', await blips(p) === want, [await blips(p), want]);
  const before = await blips(p);
  await p.click('.folds details:last-child summary');
  await p.click('#theme'); await wait(p, 1200);
  check('light theme, same marks', await theme(p) === 'light' && await blips(p) === before);
  await shot(p, '3d-radar-light');
  const other = await open('');
  check('the choice carries to the map', await theme(other) === 'light', await theme(other));
  await other.close();
}

async function phoneMap(p, check) {
  check('follows the system theme', await theme(p) === 'light');
  await shot(p, 'phone-map-top');
  const top = await p.locator('#map').boundingBox();
  check('the map is on the first screen', top.y < PHONE.height * .5, top);
  await p.evaluate(() => document.getElementById('map').scrollIntoView()); await wait(p, 500);
  const m = await p.locator('#clock').boundingBox();
  check('controls and map share the screen', m.y + m.height < PHONE.height, m);
  await shot(p, 'phone-map-light');
  check('every mark is explained', await p.locator('.live .marks > li').count() === 3 && await p.locator('.live .marks').isVisible());
  await p.click('#lang'); await wait(p, 500);
  check('it turns Japanese', await p.locator('h1 [lang="ja"]').isVisible() && !await p.locator('h1 [lang="en"]').isVisible()
    && /衛星が通った時/.test(await text(p, '#pass-now')));
  await shot(p, 'phone-map-ja');
  await p.click('#transits summary'); await p.waitForSelector('#transit-chart .bar', { timeout: 9000 });
  await p.locator('#transit-chart .bar').nth(14).click();
  check('a bar of the IMF count tells its month', /2026年3月：1日に/.test(await text(p, '#transit-tip')));
  await p.locator('#transits').screenshot({ path: `${out}/transits-phone-ja.png` });
}
async function phone3d(p, check) {
  await wait(p, 800); await shot(p, 'phone-3d-ships');
  await p.tap('#tab-radar');
  await p.waitForFunction(() => document.getElementById('stage').dataset.blips > 0, null, { timeout: 30000 });
  await wait(p, 800); check('radar draws', await blips(p) > 0); await shot(p, 'phone-3d-radar');
  await p.click('#lang'); await wait(p, 500);
  check('it turns Japanese', await p.locator('h1 [lang="ja"]').isVisible() && !await p.locator('h1 [lang="en"]').isVisible()
    && /衛星が通った/.test(await text(p, '#now')) && /写った物/.test(await text(p, '#key')));
  await p.evaluate(() => scrollTo(0, 0));
  await p.setViewportSize({ width: 750, height: 342 }); await wait(p, 600);
  const s = await p.locator('#stage').boundingBox();
  check('on its side, the scene fits the screen', s.y + s.height <= 343 && s.height > 180, s);
  await shot(p, 'phone-3d-side');
  await p.setViewportSize(PHONE); await wait(p, 400);
}

server.listen(0, async () => {
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  await Promise.all([
    view('map radar', DESK, 'dark', '', mapRadar), view('map replay', DESK, 'light', '', mapReplay),
    view('3d', DESK, 'dark', '3d.html', threeD),
    view('phone map', PHONE, 'light', '', phoneMap), view('phone 3d', PHONE, 'dark', '3d.html', phone3d),
  ]);
  await browser.close(); server.close();
  console.log(`${ran - failed} of ${ran} ok`); process.exit(failed ? 1 : 0);
});
