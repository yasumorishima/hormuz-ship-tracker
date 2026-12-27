// Moving through time: a play button, and the hour-by-hour replay of the
// 2026-03/04 AIS archive (docs/replay.json, scripts/build_replay.py).

import { isJa, isLight, tr, typeName } from './common.js';

export const HOUR = 3600000;
const TRAIL_HOURS = 3;
// A straight line between two hourly positions that would need more than this
// is a false position, not a voyage; the same limit as the speed filter.
export const MAX_KN = 40;
// Where the archive's receivers heard ships: the water off Dubai.
const VIEW = [[24.9, 54.5], [25.8, 55.7]];

/** A play/pause button. `step` moves on by one and resolves to false at the
 * end; each step is waited for, so a slow read slows the play instead of
 * skipping dates. */
export function player(button, step, delay, onStart = () => {}) {
  let run = 0;
  const face = on => {
    button.textContent = on ? tr('❚❚ Pause', '❚❚ 止める') : tr('▶ Play', '▶ 再生');
    button.setAttribute('aria-pressed', String(on));
  };
  const stop = () => { run = 0; face(false); };
  async function start() {
    const mine = run = Date.now() + Math.random();
    face(true);
    onStart();
    while (run === mine) {
      const more = await step();
      if (run !== mine) return;
      if (!more) { stop(); return; }
      await new Promise(r => setTimeout(r, delay));
    }
  }
  button.addEventListener('click', () => (run ? stop() : start()));
  document.addEventListener('langchange', () => face(run !== 0));
  face(false);
  return { stop, playing: () => run !== 0 };
}

/** Write about five dates under a time slider, each where its midnight is:
 * midnight in Japan on the Japanese page, UTC on the others. */
export function dateMarks(scale, start, end, left) {
  const DAY = 24 * HOUR;
  const zone = isJa() ? 9 * HOUR : 0;
  const every = Math.max(1, Math.ceil((end - start) / DAY / 5));
  for (let t = Math.ceil((start + zone) / DAY) * DAY - zone; t <= end - 0.04 * (end - start); t += every * DAY) {
    const el = document.createElement('span');
    el.style.left = left(t);
    const d = new Date(t + zone);
    el.textContent = `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
    scale.append(el);
  }
}

export const km = (a, b) => Math.hypot((a[1] - b[1]) * 110.95,
  (a[2] - b[2]) * 111.32 * Math.cos(a[1] * Math.PI / 180));

export function setupReplay({ map, esc, typeOf }) {
  const $ = id => document.getElementById(id);
  const [bar, now] = ['hours', 'replay-now'].map($);
  const layer = L.layerGroup();
  let data = null;
  let at = 0;
  let opened = false;

  const date = h => new Date(Date.parse(`${data.start}T00:00:00Z`) + h * HOUR + (isJa() ? 9 * HOUR : 0))
    .toISOString();
  const scale = () => {
    const t0 = Date.parse(`${data.start}T00:00:00Z`);
    const t1 = t0 + (data.hours.length - 1) * HOUR;
    $('replay-scale').replaceChildren();
    dateMarks($('replay-scale'), t0, t1, t => `${100 * (t - t0) / (t1 - t0)}%`);
  };

  function draw() {
    layer.clearLayers();
    const here = data.hours[at];
    bar.value = at;
    const when = date(at);
    const h = when.slice(11, 13);
    const text = tr(`${when.slice(0, 10)} ${h}:00–${h}:59 UTC`,
      `2026年${Number(when.slice(5, 7))}月${Number(when.slice(8, 10))}日 ${Number(h)}時台`);
    bar.setAttribute('aria-valuetext', text);
    $('hour-back').disabled = at <= 0;
    $('hour-on').disabled = at >= data.hours.length - 1;
    now.innerHTML = `<b class="clock">${esc(text)}</b> ` + (here.length
      ? tr(`<b>${here.length}</b> ${here.length === 1 ? 'vessel' : 'vessels'} heard`,
        `<span>電波が届いた船は<b>${here.length}</b>隻（日本時間）</span>`)
      : tr('nothing received this hour: unknown, not empty',
        'この1時間は、電波が届いていません。「いない」のではなく「分からない」時間です'));

    const past = [];
    for (let k = 1; k <= TRAIL_HOURS && at - k >= 0; k += 1) {
      past.push(new Map(data.hours[at - k].map(r => [r[0], r])));
    }
    for (const r of here) {
      const [mmsi, name, type, flag] = data.vessels[r[0]];
      const t = typeOf(type);
      let from = r;
      for (let k = 0; k < past.length; k += 1) {
        const to = past[k].get(r[0]);
        // Hourly positions can be nearly two hours apart.
        if (!to || km(from, to) > MAX_KN * 1.852 * 2) break;
        L.polyline([[from[1], from[2]], [to[1], to[2]]],
          { color: t.colour, weight: 2, opacity: 0.75 - 0.22 * k, interactive: false }).addTo(layer);
        from = to;
      }
      const dl = [[tr('Type', '種類'), typeName(t)],
        [tr('Speed', '速さ'), tr(`${r[3].toFixed(1)} kn`, `${r[3].toFixed(1)}ノット`)],
        [tr('Flag', '船籍'), flag || tr('unrecognised prefix', '不明')], ['MMSI', mmsi],
        [tr('Heard', '届いた時'), text]]
        .map(([k, val]) => `<dt>${k}</dt><dd>${esc(val)}</dd>`).join('');
      L.circleMarker([r[1], r[2]], { radius: 5, color: isLight() ? '#ffffff' : '#0a1a27', weight: 1,
        fillColor: t.colour, fillOpacity: 0.95 })
        .bindPopup(`<strong>${esc(name || tr('Unnamed', '名前なし'))}</strong><dl>${dl}</dl>`).addTo(layer);
    }
  }

  const go = h => {
    at = Math.max(0, Math.min(data.hours.length - 1, h));
    draw();
  };
  const play = player($('replay-play'), () => {
    if (at >= data.hours.length - 1) return false;
    go(at + 1);
    return true;
  }, 250, () => { if (at >= data.hours.length - 1) go(0); });
  const byHand = h => { if (data) { play.stop(); go(h); } };
  bar.addEventListener('input', () => byHand(Number(bar.value)));
  $('hour-back').addEventListener('click', () => byHand(at - 1));
  $('hour-on').addEventListener('click', () => byHand(at + 1));

  const controls = [bar, $('hour-back'), $('hour-on'), $('replay-play')];
  let shown = false;
  return {
    async open() {
      shown = true;
      if (!data) {
        for (const c of controls) c.disabled = true;
        now.textContent = tr('Reading the archive…', '記録を読み込んでいます');
        try {
          const r = await fetch('replay.json');
          if (!r.ok) throw new Error(`the archive returned ${r.status}`);
          data = await r.json();
        } catch (e) {
          now.textContent = tr(`The archive did not load: ${e.message}.`, `記録を読み込めませんでした（${e.message}）。`);
          console.error(e);
          return;
        }
        bar.max = data.hours.length - 1;
        scale();
        for (const c of controls) c.disabled = false;
        at = data.hours.findIndex(h => h.length);
      }
      if (!shown) return;               // the reader went back meanwhile
      layer.addTo(map);
      if (!opened) map.fitBounds(VIEW);
      opened = true;
      draw();
    },
    redraw() { if (data) scale(); if (data && shown) draw(); },
    close() { shown = false; play.stop(); layer.remove(); },
  };
}
