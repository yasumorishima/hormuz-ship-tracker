// The 3D view. Two scenes over one coastline: the 2026-03/04 ship archive with
// time drawn as height, and the last thirty days of radar passes. The data and
// the rules for what is shown come from common.js, the same as the 2D map.

import * as THREE from './vendor/three-0.170.0.js';
import { SAR_BOX, SAR_MIN_SHORE_KM, SAR_MIN_SNR, TREE, TYPES, esc, label,
  listAll, nearestPlace, readPasses, readPlaces, recurColour, rowsFor, tone, typeOf } from './common.js';
import { HOUR, MAX_KN, dateMarks, km } from './replay.js';

const $ = id => document.getElementById(id);
const stage = $('stage');
const bar = $('clock');
const now = $('now');

const TRAIL_HOURS = 6;
const HOUR_KM = 3.5;              // how high one hour of the past stands
const LENGTH_KM = 0.03;           // height of a radar pillar per metre of length
const RADAR_DAYS = 30;
const MOVED_KM = 0.5;             // less than this in an hour is staying put
const MAX_SHIPS = 400;
const MAX_PILLARS = 1500;

// Kilometres east and south of a point between Dubai and the strait. Flat is
// good enough: the scene is about three degrees across.
const LAT0 = 26; const LON0 = 56;
const KX = 111.32 * Math.cos(LAT0 * Math.PI / 180); const KZ = 110.95;
const X = lon => (lon - LON0) * KX;
const Z = lat => -(lat - LAT0) * KZ;

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true });
} catch (e) {
  $('trouble').hidden = false;
  $('trouble').textContent = 'This browser cannot draw 3D (WebGL is off or missing). The map shows the same data.';
  now.textContent = '';
  throw e;
}
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
stage.prepend(renderer.domElement);
renderer.domElement.setAttribute('role', 'img');
renderer.domElement.setAttribute('aria-label', '3D view; the line above it says what is shown');

// Everything whose colour is not redrawn with the data: [colour, dark value].
const painted = [];
const themed = (thing, dark) => { painted.push([thing.color, dark]); return thing; };
const SEA = '#0a1a27';
const scene = new THREE.Scene();
scene.background = new THREE.Color(tone(SEA));
scene.fog = themed(new THREE.Fog(tone(SEA), 350, 900), SEA);
painted.push([scene.background, SEA]);
const camera = new THREE.PerspectiveCamera(42, 1, 1, 2000);
const controls = new THREE.OrbitControls(camera, renderer.domElement);
controls.maxPolarAngle = Math.PI * 0.47;       // never from under the sea
controls.minDistance = 12;
controls.maxDistance = 600;
controls.addEventListener('change', () => { dirty = true; });
scene.add(new THREE.AmbientLight('#ffffff', 1.6));
const sun = new THREE.DirectionalLight('#ffffff', 2);
sun.position.set(-120, 200, 80);
scene.add(sun);

let dirty = true;

function resize() {
  const [w, h] = [stage.clientWidth, stage.clientHeight];
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  dirty = true;
}
new ResizeObserver(resize).observe(stage);

// ------------------------------------------------------------- the ground --

async function drawLand() {
  const gj = await (await fetch('land_mask.geojson')).json();
  const material = themed(new THREE.MeshLambertMaterial({ color: tone('#34414f') }), '#34414f');
  const edge = themed(new THREE.LineBasicMaterial({ color: tone('#7f9dba') }), '#7f9dba');
  const ring = r => r.map(([lon, lat]) => new THREE.Vector2(X(lon), -Z(lat)));
  for (const f of gj.features) {
    const polygons = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
    for (const [outer, ...holes] of polygons) {
      const shape = new THREE.Shape(ring(outer));
      for (const h of holes) shape.holes.push(new THREE.Path(ring(h)));
      const land = new THREE.Mesh(
        new THREE.ExtrudeGeometry(shape, { depth: 0.5, bevelEnabled: false }), material);
      land.rotation.x = -Math.PI / 2;
      scene.add(land);
      const at = [];
      for (const r of [outer, ...holes]) {
        for (let i = 1; i < r.length; i += 1) {
          at.push(X(r[i - 1][0]), 0.55, Z(r[i - 1][1]), X(r[i][0]), 0.55, Z(r[i][1]));
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
      scene.add(new THREE.LineSegments(g, edge));
    }
  }
  dirty = true;
}

for (const [name, lat, lon] of [['Dubai', 25.13, 55.42], ['Jebel Ali', 24.9, 55.12],
  ['Abu Dhabi', 24.38, 54.5], ['Fujairah', 25.13, 56.28], ['Khasab', 26.1, 56.27],
  ['Bandar Abbas', 27.25, 56.28], ['Qeshm', 26.8, 55.85], ['Strait of Hormuz', 26.6, 56.6]]) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 96;
  const g = c.getContext('2d');
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = 'srgb';
  const write = () => {
    g.clearRect(0, 0, c.width, c.height);
    g.font = '600 52px system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineWidth = 10; g.strokeStyle = tone(SEA); g.strokeText(name, 256, 48);
    g.fillStyle = tone('#c4d2df'); g.fillText(name, 256, 48);
    texture.needsUpdate = true;
  };
  write();
  document.addEventListener('themechange', write);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture,
    depthTest: false, sizeAttenuation: false, transparent: true }));
  s.scale.set(0.24, 0.045, 1);
  s.position.set(X(lon), 1.5, Z(lat));
  scene.add(s);
}

// ------------------------------------------------- many of one small thing --

const UP = new THREE.Vector3(0, 1, 0);
const m4 = new THREE.Matrix4(); const quat = new THREE.Quaternion();
const pos = new THREE.Vector3(); const size = new THREE.Vector3(); const dir = new THREE.Vector3();
const paint = new THREE.Color();

function many(geometry, max, options = {}) {
  const mesh = new THREE.InstancedMesh(geometry,
    new THREE.MeshLambertMaterial({ transparent: true, ...options }), max);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.userData.info = [];
  return mesh;
}
function put(mesh, colour, info) {
  if (mesh.count >= mesh.instanceMatrix.count) return;
  m4.compose(pos, quat, size);
  mesh.setMatrixAt(mesh.count, m4);
  mesh.setColorAt(mesh.count, paint.set(colour));
  mesh.userData.info[mesh.count] = info;
  mesh.count += 1;
}
function finish(...meshes) {
  for (const m of meshes) {
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.boundingSphere = null;          // the ray test would use the old one
  }
  dirty = true;
}

// --------------------------------------------------------------- the ships --

const ships = new THREE.Group();
const hull = new THREE.ConeGeometry(0.7, 3, 10).rotateX(Math.PI / 2);     // points along +z
const moving = many(hull, MAX_SHIPS);
const still = many(new THREE.CylinderGeometry(0.75, 0.75, 0.8, 14), MAX_SHIPS);
const trail = many(new THREE.CylinderGeometry(0.16, 0.16, 1, 6), MAX_SHIPS * TRAIL_HOURS, { opacity: 0.75 });
ships.add(trail, moving, still);

const shipView = {
  group: ships, note: 'note-ships', data: null, at: 0,
  eye: [X(54.8), 42, Z(24.62)], look: [X(55.12), 6, Z(25.3)],
  key: () => TYPES.map(t => `<i style="background:${t.colour}"></i>${t.name}`).join('<br>'),
  async load() {
    const r = await fetch('replay.json');
    if (!r.ok) throw new Error(`the archive returned ${r.status}`);
    this.data = await r.json();
    this.byShip = this.data.hours.map(h => new Map(h.map(x => [x[0], x])));
    this.t0 = Date.parse(`${this.data.start}T00:00:00Z`);
    this.max = this.data.hours.length - 1;
    this.at = 2 * 24 + 15;               // 16 March: many ships heard for hours on end
  },
  marks: () => [],
  perSecond: 1.6,                         // hours
  draw() {
    const h = Math.min(this.max, Math.floor(this.at)); const part = this.at - h;
    for (const m of [moving, still, trail]) m.count = 0;
    for (const r of this.data.hours[h]) {
      const [mmsi, name, type, flag] = this.data.vessels[r[0]];
      const colour = typeOf(type).colour;
      const info = { name: name || 'Unnamed', rows: [['Type', typeOf(type).name],
        ['Speed', `${r[3].toFixed(1)} kn`], ['Flag', flag || 'unrecognised prefix'], ['MMSI', mmsi]] };
      const joins = (a, b) => a && b && km(a, b) <= MAX_KN * 1.852 * 2;
      const next = this.byShip[h + 1]?.get(r[0]);
      const prev = this.byShip[h - 1]?.get(r[0]);
      const goes = joins(r, next) ? next : r;
      const here = [X(r[2] + (goes[2] - r[2]) * part), Z(r[1] + (goes[1] - r[1]) * part)];
      const [a, b] = goes !== r ? [r, goes] : joins(r, prev) ? [prev, r] : [r, r];
      size.set(1, 1, 1);
      if (km(a, b) >= MOVED_KM) {
        dir.set(X(b[2]) - X(a[2]), 0, Z(b[1]) - Z(a[1])).normalize();
        quat.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
        pos.set(here[0], 0.7, here[1]);
        put(moving, colour, info);
      } else {
        quat.identity();
        pos.set(here[0], 0.4, here[1]);
        put(still, colour, info);
      }
      // The past stands above the ship, one step an hour.
      let from = [here[0], 0.6, here[1]]; let last = r;
      for (let k = 0; k < TRAIL_HOURS; k += 1) {
        const past = k === 0 ? r : this.byShip[h - k]?.get(r[0]);
        if (!joins(last, past)) break;
        const to = [X(past[2]), 0.6 + (part + k) * HOUR_KM, Z(past[1])];
        dir.set(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
        const long = dir.length();
        if (long > 0.01) {
          quat.setFromUnitVectors(UP, dir.divideScalar(long));
          pos.set((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2);
          size.set(1, long, 1);
          put(trail, colour, info);
        }
        from = to; last = past;
      }
    }
    finish(moving, still, trail);
    const n = this.data.hours[h].length;
    const when = new Date(this.t0 + h * HOUR).toISOString();
    now.innerHTML = `<b>${esc(when.slice(0, 10))} ${esc(when.slice(11, 13))}:00 UTC</b> `
      + (n ? `${n} ${n === 1 ? 'vessel' : 'vessels'} heard this hour`
        : 'nothing received this hour: unknown, not empty');
  },
};

// --------------------------------------------------------------- the radar --

const radar = new THREE.Group();
const pillars = many(new THREE.CylinderGeometry(0.45, 0.45, 1, 10), MAX_PILLARS);
radar.add(pillars);
{
  const [[s, w], [n, e]] = SAR_BOX;
  const at = [[w, s], [e, s], [e, n], [w, n], [w, s]].map(([lon, lat]) => [X(lon), 0.6, Z(lat)]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(
    at.slice(1).flatMap((p, i) => [...at[i], ...p]), 3));
  radar.add(new THREE.LineSegments(g, themed(new THREE.LineBasicMaterial({ color: tone('#4aa8ff') }), '#4aa8ff')));
}

const radarView = {
  group: radar, note: 'note-radar', at: 0, shown: null, drawn: null,
  eye: [X(56.5), 140, Z(24.55)], look: [X(56.5), 0, Z(26.25)],
  key: () => `<i style="background:${tone('#f2f5f8')}"></i>Radar detection<br>`
    + `<i style="background:${recurColour()}"></i>Recurs in the same place`,
  async load() {
    const listing = await listAll(TREE);
    [this.passes, this.places] = await Promise.all([readPasses(listing), readPlaces(listing)]);
    if (!this.passes.length) throw new Error('the table of radar passes is not there');
    this.passes.sort((a, b) => (a.when < b.when ? -1 : 1));
    this.end = Date.now();
    const first = Date.parse(this.passes[0].when);
    this.t0 = Math.max(first, Math.floor(this.end / HOUR) * HOUR - RADAR_DAYS * 24 * HOUR);
    this.max = (this.end - this.t0) / HOUR;
    this.at = this.max;
  },
  marks() { return this.passes.map(p => Date.parse(p.when)).filter(t => t >= this.t0); },
  perSecond: 20,
  /** The last pass before the clock; the play waits for it to be read. */
  draw() {
    const t = this.t0 + this.at * HOUR;
    const p = this.passes.filter(q => Date.parse(q.when) <= t + 1000).pop() || this.passes[0];
    const old = Math.max(0, (t - Date.parse(p.when)) / HOUR);
    pillars.material.opacity = Math.max(0.3, 1 - 0.7 * old / 72);
    const when = new Date(t).toISOString();
    const ago = old < 1 ? 'just now' : old < 48 ? `${Math.round(old)} h earlier` : `${Math.round(old / 24)} days earlier`;
    now.innerHTML = `<b>${esc(when.slice(0, 10))} ${esc(when.slice(11, 13))}:00 UTC</b> `
      + `${esc(p.strong)} strong detections in the last radar pass, ${esc(ago)} (${esc(label(p))}), `
      + `which saw ${esc(Math.min(100, Math.round(p.covered * 100)))}% of the box`;
    dirty = true;
    if (this.shown === p.pass) return this.reading;
    this.shown = p.pass;
    pillars.count = 0;                   // never another pass's pillars under this date
    this.reading = rowsFor(p).then(rows => {
      if (this.shown !== p.pass) return;
      pillars.count = 0;
      for (const r of rows) {
        if (!r.vessel_sized || r.latitude === null || r.longitude === null) continue;
        if (Number(r.dist_to_land_km) < SAR_MIN_SHORE_KM || !(Number(r.snr) > SAR_MIN_SNR)) continue;
        const place = this.places && nearestPlace(this.places, r.latitude, r.longitude);
        const metres = Number(r.length_m);
        const tall = metres * LENGTH_KM;
        quat.identity();
        pos.set(X(r.longitude), tall / 2, Z(r.latitude));
        size.set(1, tall, 1);
        put(pillars, place ? recurColour() : tone('#f2f5f8'), {
          name: place ? 'Recurs in the same place: a structure or an anchorage; may still be a ship'
            : 'Radar detection: a bright object of vessel size, not an identified ship',
          rows: [['Length', `about ${Math.round(metres)} m`], ['SNR', Number(r.snr).toFixed(1)],
            ['From shore', `${Number(r.dist_to_land_km).toFixed(1)} km`]] });
      }
      finish(pillars);
      stage.dataset.pillars = pillars.count;
      const next = this.passes[this.passes.indexOf(p) + 1];
      if (next) rowsFor(next).catch(() => {});   // read ahead
    }).catch(e => {
      if (this.shown !== p.pass) return;
      this.shown = null;
      stop();
      now.textContent = `The pass of ${label(p)} did not load: ${e.message}.`;
      console.error(e);
    });
    return this.reading;
  },
};

// ------------------------------------------------------------ time and view --

let view = null;
let playing = false;
let waiting = false;
let lastFrame = 0;
const playButton = $('play');

function stop() {
  playing = false;
  playButton.textContent = '▶ Play';
  playButton.setAttribute('aria-pressed', 'false');
}
function show(at) {
  view.at = Math.max(0, Math.min(view.max, at));
  bar.value = view.at;
  $('card').hidden = true;
  const r = view.draw();
  bar.setAttribute('aria-valuetext', now.textContent);
  return r;
}
function home() {
  camera.position.set(...view.eye);
  controls.target.set(...view.look);
  // A tall, narrow screen sees less to the sides, so stand further back.
  if (camera.aspect < 1) {
    camera.position.sub(controls.target).multiplyScalar(1.5).add(controls.target);
  }
  controls.update();
}

async function setView(next) {
  if (view === next) return;
  stop();
  view = next;
  const isShips = view === shipView;
  $('tab-ships').setAttribute('aria-pressed', String(isShips));
  $('tab-radar').setAttribute('aria-pressed', String(!isShips));
  for (const v of [shipView, radarView]) { v.group.visible = v === view; $(v.note).hidden = v !== view; }
  $('card').hidden = true;
  $('key').innerHTML = view.key();
  $('scale').replaceChildren();
  bar.disabled = playButton.disabled = true;
  now.textContent = 'Loading…';
  home();
  try {
    view.ready ??= view.load();
    await view.ready;
  } catch (e) {
    next.ready = null;                  // coming back tries again
    if (view === next) now.textContent = `This did not load: ${e.message}.`;
    console.error(e);
    return;
  }
  if (view !== next) return;
  const end = view.t0 + view.max * HOUR;
  const left = t => `${100 * (t - view.t0) / (end - view.t0)}%`;
  for (const t of view.marks()) {
    const m = document.createElement('i');
    m.style.left = left(t);
    $('scale').append(m);
  }
  dateMarks($('scale'), view.t0, end, left);
  bar.max = view.max;
  bar.disabled = playButton.disabled = false;
  show(view.at);
}

$('tab-ships').addEventListener('click', () => setView(shipView));
$('tab-radar').addEventListener('click', () => setView(radarView));
$('home').addEventListener('click', home);
bar.addEventListener('input', () => { stop(); show(Number(bar.value)); });
bar.addEventListener('keydown', e => {      // step="any" would move by a hundredth
  const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 24, PageDown: -24 }[e.key];
  if (!by) return;
  e.preventDefault();
  stop();
  show(Math.round(view.at) + by);
});
playButton.addEventListener('click', () => {
  if (playing) { stop(); return; }
  if (view.at >= view.max) show(0);
  playing = true;
  lastFrame = performance.now();
  playButton.textContent = '❚❚ Pause';
  playButton.setAttribute('aria-pressed', 'true');
});

// A tap, as opposed to a drag, asks what is under it.
let down = null;
const ray = new THREE.Raycaster();
renderer.domElement.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', e => {
  if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
  const box = renderer.domElement.getBoundingClientRect();
  let hit = null;
  // A few rays around the finger: the objects are small.
  for (const [dx, dy] of [[0, 0], [6, 0], [-6, 0], [0, 6], [0, -6], [11, 0], [-11, 0], [0, 11], [0, -11]]) {
    ray.setFromCamera(new THREE.Vector2(2 * (e.clientX + dx - box.left) / box.width - 1,
      1 - 2 * (e.clientY + dy - box.top) / box.height), camera);
    [hit] = ray.intersectObjects(view === shipView ? [moving, still, trail] : [pillars]);
    if (hit) break;
  }
  const card = $('card');
  card.hidden = !hit;
  if (!hit) return;
  const info = hit.object.userData.info[hit.instanceId];
  card.innerHTML = `<strong>${esc(info.name)}</strong><br>`
    + info.rows.map(([k, v]) => `${esc(k)}: ${esc(v)}`).join('<br>');
});

renderer.setAnimationLoop(t => {
  if (playing && !waiting) {
    // A hidden tab stops the frames; do not jump when it comes back.
    const seconds = Math.min(0.1, (t - lastFrame) / 1000);
    const r = show(view.at + seconds * view.perSecond);
    if (r) { waiting = true; r.finally(() => { waiting = false; lastFrame = performance.now(); }); }
    if (view.at >= view.max) stop();
  }
  lastFrame = t;
  if (dirty) { dirty = false; renderer.render(scene, camera); }
});

document.addEventListener('themechange', () => {
  for (const [colour, dark] of painted) colour.set(tone(dark));
  $('key').innerHTML = view.key();
  radarView.shown = null;               // its pillars carry the old colours
  if (!bar.disabled) view.draw();
  dirty = true;
});

scene.add(ships, radar);
resize();
drawLand().catch(e => console.error('land mask did not load', e));
setView(shipView);
