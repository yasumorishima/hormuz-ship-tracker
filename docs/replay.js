// Moving through time: a play button, and the hour-by-hour replay of the
// 2026-03/04 AIS archive (docs/replay.json, scripts/build_replay.py).

const HOUR = 3600000;
const TRAIL_HOURS = 3;
// A straight line between two hourly positions that would need more than this
// is a false position, not a voyage; the same limit as the speed filter.
const MAX_KN = 40;
// Where the archive's receivers heard ships: the water off Dubai.
const VIEW = [[24.9, 54.5], [25.8, 55.7]];

/** A play/pause button. `step` moves on by one and resolves to false at the
 * end; each step is waited for, so a slow read slows the play instead of
 * skipping dates. */
export function player(button, step, delay, onStart = () => {}) {
  let run = 0;
  const face = on => {
    button.textContent = on ? '❚❚ Pause' : '▶ Play';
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
  face(false);
  return { stop, playing: () => run !== 0 };
}

const km = (a, b) => Math.hypot((a[1] - b[1]) * 110.95,
  (a[2] - b[2]) * 111.32 * Math.cos(a[1] * Math.PI / 180));

export function setupReplay({ map, esc, typeOf }) {
  const $ = id => document.getElementById(id);
  const [dayBar, hourBar, now, note] = ['day', 'hour', 'replay-now', 'replay-note'].map($);
  const layer = L.layerGroup();
  let data = null;
  let at = 0;
  let opened = false;

  const date = h => new Date(Date.parse(`${data.start}T00:00:00Z`) + h * HOUR).toISOString();

  function draw() {
    layer.clearLayers();
    const here = data.hours[at];
    dayBar.value = Math.floor(at / 24);
    hourBar.value = at % 24;
    const when = date(at);
    const text = `${when.slice(0, 10)} ${when.slice(11, 13)}:00–${when.slice(11, 13)}:59 UTC`;
    dayBar.setAttribute('aria-valuetext', when.slice(0, 10));
    hourBar.setAttribute('aria-valuetext', text);
    $('hour-back').disabled = at <= 0;
    $('hour-on').disabled = at >= data.hours.length - 1;
    now.innerHTML = `<b>${esc(text)}</b> — ` + (here.length
      ? `<b>${here.length}</b> ${here.length === 1 ? 'vessel' : 'vessels'} heard`
      : 'nothing received this hour: unknown, not empty');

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
      const dl = [['Type', t.name], ['Speed', `${r[3].toFixed(1)} kn`],
        ['Flag', flag || 'unrecognised prefix'], ['MMSI', mmsi], ['Heard', text]]
        .map(([k, val]) => `<dt>${k}</dt><dd>${esc(val)}</dd>`).join('');
      L.circleMarker([r[1], r[2]], { radius: 5, color: '#0a1a27', weight: 1,
        fillColor: t.colour, fillOpacity: 0.95 })
        .bindPopup(`<strong>${esc(name || 'Unnamed')}</strong><dl>${dl}</dl>`).addTo(layer);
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
  }, 450, () => { if (at >= data.hours.length - 1) go(0); });
  const byHand = h => { if (data) { play.stop(); go(h); } };
  dayBar.addEventListener('input', () => byHand(Number(dayBar.value) * 24 + at % 24));
  hourBar.addEventListener('input', () => byHand(Math.floor(at / 24) * 24 + Number(hourBar.value)));
  $('hour-back').addEventListener('click', () => byHand(at - 1));
  $('hour-on').addEventListener('click', () => byHand(at + 1));

  const controls = [dayBar, hourBar, $('hour-back'), $('hour-on'), $('replay-play')];
  let shown = false;
  return {
    async open() {
      shown = true;
      if (!data) {
        for (const c of controls) c.disabled = true;
        now.textContent = 'Reading the archive…';
        try {
          const r = await fetch('replay.json');
          if (!r.ok) throw new Error(`the archive returned ${r.status}`);
          data = await r.json();
        } catch (e) {
          now.textContent = `The archive did not load: ${e.message}.`;
          console.error(e);
          return;
        }
        dayBar.max = data.hours.length / 24 - 1;
        for (const c of controls) c.disabled = false;
        at = data.hours.findIndex(h => h.length);
      }
      if (!shown) return;               // the reader went back meanwhile
      layer.addTo(map);
      note.hidden = false;
      if (!opened) map.fitBounds(VIEW);
      opened = true;
      draw();
    },
    close() { shown = false; play.stop(); layer.remove(); },
  };
}
