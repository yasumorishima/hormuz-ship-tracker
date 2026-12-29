// The 3D view. Two scenes over one coastline: the 2026-03/04 ship archive, and
// the last thirty days of radar passes. Only the land has height: what is on
// the sea lies on the sea. The data and
// the rules for what is shown come from common.js, the same as the 2D map.

import * as THREE from './vendor/three-0.170.0.js';
import { SAR_BOX, SAR_MIN_SHORE_KM, SAR_MIN_SNR, TREE, TYPES, esc, isJa, isLight,
  listAll, moment, nearestPlace, readPasses, readPlaces, recurColour, rowsFor, tone, tr,
  typeName, typeOf, useVersion } from './common.js';
import { HOUR, MAX_KN, dateMarks, km } from './replay.js';

const $ = id => document.getElementById(id);
const stage = $('stage');
const bar = $('clock');
const now = $('now');

const TRAIL_HOURS = 6;
const BLIP = m => 0.4 + 0.003 * m;  // radius of a radar mark for a length in metres, from afar
const RELIEF = 4;                 // the land's height, times the true one
const ROUGH = 0.4;                // how far, in scene units, a slope may be off (100 m)
const TOP_M = 4500;               // what a byte of terrain.gz counts up to
const RADAR_DAYS = 30;
const MOVED_KM = 0.5;             // less than this in an hour is staying put
const MAX_SHIPS = 400;
const MAX_BLIPS = 1500;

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
  $('home').hidden = true;
  now.textContent = '';
  throw e;
}
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
stage.prepend(renderer.domElement);
renderer.domElement.setAttribute('role', 'img');
/** Words this script writes once; those that go with the data are in `draw`. */
const nameScene = () => renderer.domElement.setAttribute('aria-label',
  tr('3D view; the line under it says what is shown', '立体の図。写っているものは、下の行に書いてあります'));
nameScene();
/** A moment, always with its year: the archive is from another season. */
const moments = ms => {
  if (!isJa()) return moment(ms);
  const d = new Date(ms + 9 * HOUR).toISOString();
  return `${d.slice(0, 4)}年${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日 ${Number(d.slice(11, 13))}:${d.slice(14, 16)}`;
};
/** What stands in for the readout, kept as a function so that it can be said
 * again in the other language. */
let notice = null;
const say = words => { notice = words; now.textContent = words(); };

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
controls.zoomToCursor = true;                  // to what the reader points at, not the middle
controls.addEventListener('change', () => {
  // Never inside a mountain: its far side is not drawn.
  camera.position.y = Math.max(camera.position.y, groundAt(camera.position.x, camera.position.z) + 1.5);
  rescale();
  dirty = true;
});
scene.add(new THREE.AmbientLight('#ffffff', 1.2));
const sun = new THREE.DirectionalLight('#ffffff', 3.6);
sun.position.set(-160, 110, 60);           // low, so that slopes show
scene.add(sun);

let dirty = true;

/** Marks have to be far larger than life to be seen, and then they hide one
 * another. So they shrink on the map as the reader comes closer, though they
 * still grow on the screen: `from` is the distance they are designed for. */
let drawnAt = 0;
const closeness = from => Math.min(1.3, (camera.position.distanceTo(controls.target) / from) ** 0.6);
function rescale() {
  const d = camera.position.distanceTo(controls.target);
  if (!view || Math.abs(d / drawnAt - 1) < 0.04) return;
  drawnAt = d;
  view.resize();
}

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

/** Mountains on the flat land (scripts/build_terrain.py). A node of height 0
 * has sea beside it or is at sea level: the flat land shows there, so the
 * coast stays the one above. Without the file the land is simply flat. */
const reliefs = [];
let grids = [];
const heightOf = code => (code ? 0.5 + RELIEF * TOP_M * (code / 255) ** 2 / 1000 : 0.3);
/** The highest node around a point of the scene, on whichever grid is higher. */
function groundAt(x, z) {
  let top = 0;
  for (const g of grids) {
    const c = Math.floor((x / KX + LON0 - g.west) / g.step);
    const r = Math.floor((g.north - LAT0 + z / KZ) / g.step);
    if (c < 0 || r < 0 || c + 1 >= g.columns || r + 1 >= g.rows) continue;
    for (const i of [0, 1, g.columns, g.columns + 1]) {
      top = Math.max(top, heightOf(g.code[r * g.columns + c + i]));
    }
  }
  return top;
}
function paintRelief() {
  const lift = isLight() ? -0.35 : 2.2;
  for (const { colours, heights } of reliefs) {
    for (let i = 0; i < heights.length; i += 1) {
      colours.array.fill(1 + lift * Math.min(1, heights[i] / 2500), i * 3, i * 3 + 3);
    }
    colours.needsUpdate = true;
  }
}
/** Fewer triangles where the land is plain: right triangles halved until none
 * is off by more than ROUGH (the RTIN method, as in mapbox/martini). They meet
 * without gaps. Kept whole: the ring beside the sea, so that no face crosses
 * the water, and the line where the two grids meet. */
function simplify(g, inner) {
  const side = 2 ** Math.ceil(Math.log2(Math.max(g.columns, g.rows) - 1));
  const n = side + 1;
  const h = new Float32Array(n * n);
  const off = new Float32Array(n * n);
  const code = (c, r) => (c < 0 || r < 0 || c >= g.columns || r >= g.rows ? 0 : g.code[r * g.columns + c]);
  for (let r = 0; r < g.rows; r += 1) {
    for (let c = 0; c < g.columns; c += 1) {
      const i = r * n + c;
      h[i] = heightOf(code(c, r));
      let keep = r === 0 || c === 0 || r === g.rows - 1 || c === g.columns - 1;
      if (!keep && !code(c, r)) {
        for (let k = 0; k < 9 && !keep; k += 1) keep = code(c - 1 + k % 3, r - 1 + Math.floor(k / 3)) > 0;
      }
      if (inner && !keep) {
        const x = c - Math.round((inner.west - g.west) / g.step); const y = r - Math.round((g.north - inner.north) / g.step);
        const w = Math.round((inner.columns - 1) * inner.step / g.step); const t = Math.round((inner.rows - 1) * inner.step / g.step);
        keep = ((x === 0 || x === w) && y >= 0 && y <= t) || ((y === 0 || y === t) && x >= 0 && x <= w);
      }
      if (keep) off[i] = Infinity;
    }
  }
  // Smallest triangles first. m is the middle of a long side from a to b; the
  // rest are the middles of the triangles it would be cut into.
  const worst = (m, a, b, ...rest) => {
    let w = Math.max(off[m], Math.abs((h[a] + h[b]) / 2 - h[m]));
    for (const q of rest) if (off[q] > w) w = off[q];
    off[m] = w;
  };
  for (let k = 1; k < side; k *= 2) {
    const q = k / 2;
    for (let y = 0; y <= side; y += k) {                  // long side along the grid
      for (let x = (y / k) % 2 ? 0 : k; x <= side; x += 2 * k) {
        const m = y * n + x; const d = (y / k) % 2 ? k * n : k;
        if (k === 1) { worst(m, m - d, m + d); continue; }
        const near = [];
        for (const [u, v] of [[-q, -q], [q, -q], [-q, q], [q, q]]) {
          if (x + u >= 0 && x + u <= side && y + v >= 0 && y + v <= side) near.push((y + v) * n + x + u);
        }
        worst(m, m - d, m + d, ...near);
      }
    }
    for (let y = k; y < side; y += 2 * k) {               // long side across a square
      for (let x = k; x < side; x += 2 * k) {
        const m = y * n + x; const d = k * n + (((x - k) + (y - k)) / (2 * k) % 2 ? -k : k);
        worst(m, m - d, m + d, m - k, m + k, m - k * n, m + k * n);
      }
    }
  }
  const out = [];
  const inside = (c, r) => c < g.columns && r < g.rows;
  const cut = (ax, ay, bx, by, cx, cy) => {
    const mx = (ax + bx) >> 1; const my = (ay + by) >> 1;
    if (Math.abs(ax - cx) + Math.abs(ay - cy) > 1 && off[my * n + mx] > ROUGH) {
      cut(cx, cy, ax, ay, mx, my);
      cut(bx, by, cx, cy, mx, my);
    } else if (inside(ax, ay) && inside(bx, by) && inside(cx, cy)) out.push([ax, ay, bx, by, cx, cy]);
  };
  cut(0, 0, side, side, side, 0);
  cut(side, side, 0, 0, 0, side);
  return out;
}
async function drawRelief() {
  const packed = await fetch('terrain.gz');
  if (!packed.ok) throw new Error(`terrain.gz returned ${packed.status}`);
  let bytes = await packed.arrayBuffer();
  const [m0, m1] = new Uint8Array(bytes);
  if (m0 === 0x1f && m1 === 0x8b) {       // unless the server had it unpacked already
    bytes = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }
  const head = new DataView(bytes);
  const read = [];
  for (let at = 0; at < bytes.byteLength;) {
    const [west, north, step] = [0, 4, 8].map(k => head.getFloat32(at + k, true));
    const [columns, rows] = [12, 14].map(k => head.getUint16(at + k, true));
    read.push({ west, north, step, columns, rows, code: new Uint8Array(bytes, at + 16, columns * rows) });
    at += 16 + columns * rows;
  }
  grids = read;
  const material = themed(new THREE.MeshLambertMaterial({ color: tone('#34414f'), vertexColors: true }), '#34414f');
  for (const [n, g] of grids.entries()) {
    const inner = n === 0 ? grids[1] : null;
    const high = (c, r) => heightOf(g.code[Math.min(r, g.rows - 1) * g.columns + Math.min(c, g.columns - 1)]);
    const covered = (c, r) => {         // the finer grid is drawn there
      const lon = g.west + c * g.step; const lat = g.north - r * g.step;
      return lon > inner.west && lon < inner.west + (inner.columns - 1) * inner.step
        && lat < inner.north && lat > inner.north - (inner.rows - 1) * inner.step;
    };
    const id = new Map();
    const at = []; const normals = []; const faces = []; const heights = [];
    const node = (c, r) => {
      const i = r * g.columns + c;
      if (!id.has(i)) {
        id.set(i, heights.length);
        heights.push(TOP_M * (g.code[i] / 255) ** 2);
        at.push(X(g.west + c * g.step), high(c, r), Z(g.north - r * g.step));
        // The slope of the full grid, so that shading keeps what the faces drop.
        const n = new THREE.Vector3(
          (high(Math.max(0, c - 1), r) - high(c + 1, r)) / (2 * g.step * KX), 1,
          (high(c, Math.max(0, r - 1)) - high(c, r + 1)) / (2 * g.step * KZ)).normalize();
        normals.push(n.x, n.y, n.z);
      }
      return id.get(i);
    };
    for (const [ax, ay, bx, by, cx, cy] of simplify(g, inner)) {
      if (!(g.code[ay * g.columns + ax] || g.code[by * g.columns + bx] || g.code[cy * g.columns + cx])) continue;
      if (inner && covered((ax + bx + cx) / 3, (ay + by + cy) / 3)) continue;
      faces.push(node(ax, ay), node(bx, by), node(cx, cy));
    }
    const shape = new THREE.BufferGeometry();
    shape.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
    shape.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    const colours = new THREE.Float32BufferAttribute(new Float32Array(at.length), 3);
    shape.setAttribute('color', colours);
    shape.setIndex(faces);
    const mesh = new THREE.Mesh(shape, material);
    mesh.renderOrder = -1;             // first, so the flat land under it is not painted
    reliefs.push({ colours, heights, mesh });
    scene.add(mesh);
  }
  paintRelief();
  stage.dataset.relief = reliefs.reduce((s, x) => s + x.heights.length, 0);
  dirty = true;
}

for (const [en, ja, lat, lon] of [['Dubai', 'ドバイ', 25.13, 55.42], ['Jebel Ali', 'ジュベル・アリ', 24.9, 55.12],
  ['Abu Dhabi', 'アブダビ', 24.38, 54.5], ['Fujairah', 'フジャイラ', 25.13, 56.28], ['Khasab', 'ハサブ', 26.1, 56.27],
  ['Bandar Abbas', 'バンダルアッバス', 27.25, 56.28], ['Qeshm', 'ケシム島', 26.8, 55.85],
  ['Strait of Hormuz', 'ホルムズ海峡', 26.6, 56.6]]) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 96;
  const g = c.getContext('2d');
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = 'srgb';
  const write = () => {
    const name = tr(en, ja);
    g.clearRect(0, 0, c.width, c.height);
    g.font = '600 52px "Noto Sans JP", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineWidth = 10; g.strokeStyle = tone(SEA); g.strokeText(name, 256, 48);
    g.fillStyle = tone('#c4d2df'); g.fillText(name, 256, 48);
    texture.needsUpdate = true;
  };
  write();
  document.addEventListener('themechange', write);
  document.addEventListener('langchange', write);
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
/** A disc with an edge, so that two that overlap still read as two. The edge
 * is a multiple of the disc's colour: darker, or lighter where the disc is
 * nearly black. Drawn in the order given, without writing depth. */
function discs(max, onLight) {
  const g = new THREE.CylinderGeometry(0.76, 1, 1, 20);
  const up = g.attributes.normal;
  const edge = new THREE.Float32BufferAttribute(new Float32Array(up.count * 3), 3);
  g.setAttribute('color', edge);
  const paintEdge = () => {
    for (let i = 0; i < up.count; i += 1) edge.array.fill(up.getY(i) > 0.9 ? 1 : isLight() ? onLight : 0.12, i * 3, i * 3 + 3);
    edge.needsUpdate = true;
  };
  paintEdge();
  document.addEventListener('themechange', paintEdge);
  const mesh = many(g, max, { vertexColors: true, depthWrite: false });
  mesh.userData.flat = true;
  mesh.renderOrder = 1;                // over the lines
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
const still = discs(MAX_SHIPS, 0.35);
const trail = many(new THREE.CylinderGeometry(0.2, 0.2, 1, 6), MAX_SHIPS * TRAIL_HOURS);
ships.add(trail, moving, still);

const faded = new THREE.Color();
const sea = themed({ color: new THREE.Color(tone(SEA)) }, SEA).color;

const shipView = {
  group: ships, name: 'ships', data: null, at: 0,
  eye: [X(54.8), 40, Z(24.5)], look: [X(55.25), 0, Z(25.4)], back: 1.5,
  key: () => TYPES.map(t => [t.colour, typeName(t)]),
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
  resize() { if (this.data) this.draw(); },
  draw() {
    const k0 = closeness(92);
    const h = Math.min(this.max, Math.floor(this.at)); const part = this.at - h;
    for (const m of [moving, still, trail]) m.count = 0;
    for (const r of this.data.hours[h]) {
      const [mmsi, name, type, flag] = this.data.vessels[r[0]];
      const colour = typeOf(type).colour;
      const info = { name: name || tr('Unnamed', '名前なし'), rows: [[tr('Type', '種類'), typeName(typeOf(type))],
        [tr('Speed', '速さ'), tr(`${r[3].toFixed(1)} kn`, `${r[3].toFixed(1)}ノット`)],
        [tr('Flag', '船籍'), flag || tr('unrecognised prefix', '不明')], ['MMSI', mmsi]] };
      const joins = (a, b) => a && b && km(a, b) <= MAX_KN * 1.852 * 2;
      const next = this.byShip[h + 1]?.get(r[0]);
      const prev = this.byShip[h - 1]?.get(r[0]);
      const goes = joins(r, next) ? next : r;
      const here = [X(r[2] + (goes[2] - r[2]) * part), Z(r[1] + (goes[1] - r[1]) * part)];
      const [a, b] = goes !== r ? [r, goes] : joins(r, prev) ? [prev, r] : [r, r];
      size.setScalar(k0);
      if (km(a, b) >= MOVED_KM) {
        dir.set(X(b[2]) - X(a[2]), 0, Z(b[1]) - Z(a[1])).normalize();
        quat.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
        pos.set(here[0], 0.7, here[1]);
        put(moving, colour, info);
      } else {
        quat.identity();
        pos.set(here[0], 0.3, here[1]);
        size.set(0.8 * k0, 0.5 * k0, 0.8 * k0);
        put(still, colour, info);
      }
      // Where it came from, on the water, fading with age.
      let from = here; let last = r; let drawn = r;
      for (let k = 0; k < TRAIL_HOURS; k += 1) {
        const past = k === 0 ? r : this.byShip[h - k]?.get(r[0]);
        if (!joins(last, past)) break;
        last = past;
        if (k > 0 && km(drawn, past) < MOVED_KM) continue;     // the jitter of a ship at rest
        const to = [X(past[2]), Z(past[1])];
        dir.set(to[0] - from[0], 0, to[1] - from[1]);
        const long = dir.length();
        if (long > 0.01) {
          quat.setFromUnitVectors(UP, dir.divideScalar(long));
          pos.set((from[0] + to[0]) / 2, 0.25, (from[1] + to[1]) / 2);
          size.set(k0, long, k0);
          put(trail, faded.set(colour).lerp(sea, 0.65 * k / TRAIL_HOURS), info);
        }
        from = to; drawn = past;
      }
    }
    finish(moving, still, trail);
    const n = this.data.hours[h].length;
    stage.dataset.clock = new Date(this.t0 + h * HOUR).toISOString();
    now.innerHTML = `<b>${esc(moments(this.t0 + h * HOUR))}</b> <span>`
      + (n ? tr(`${n} ${n === 1 ? 'vessel' : 'vessels'} heard this hour`, `受信した船 ${n}隻`)
        : tr('nothing received this hour: unknown, not empty',
          'この1時間は受信なし（船がいないという意味ではありません）')) + '</span>';
  },
};

// --------------------------------------------------------------- the radar --

const radar = new THREE.Group();
// Round, and its size the length: the measured direction of something a few
// pixels long would look like a heading.
const blips = discs(MAX_BLIPS, 5);
radar.add(blips);
{
  const [[s, w], [n, e]] = SAR_BOX;
  const at = [[w, s], [e, s], [e, n], [w, n], [w, s]].map(([lon, lat]) => [X(lon), 0.6, Z(lat)]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(
    at.slice(1).flatMap((p, i) => [...at[i], ...p]), 3));
  // Over the mountains too: broken off at a slope it would look like its end.
  const box = new THREE.LineSegments(g, themed(new THREE.LineBasicMaterial({ color: tone('#4aa8ff'),
    depthTest: false, transparent: true, opacity: 0.8 }), '#4aa8ff'));
  box.renderOrder = -1;                // but behind the marks
  radar.add(box);
}

const passed = p => moment(Date.parse(p.when));
const radarView = {
  group: radar, name: 'radar', at: 0, objects: [], shown: null, drawn: null,
  eye: [X(56.5), 195, Z(25.1)], look: [X(56.5), 0, Z(26.22)], back: 1.15,
  key: () => [[tone('#f2f5f8'), tr('Radar detection', '写った物')],
    [recurColour(), tr('Recurs in the same place', '何度も同じ場所に写る物')]],
  async load() {
    const listing = await listAll(TREE);
    useVersion(listing);
    [this.passes, this.places] = await Promise.all([readPasses(listing), readPlaces(listing)]);
    if (!this.passes.length) throw new Error('the table of radar passes is not there');
    this.passes.sort((a, b) => (a.when < b.when ? -1 : 1));
    this.end = Date.now();
    const first = Date.parse(this.passes[0].when);
    this.t0 = Math.max(first, Math.floor(this.end / HOUR) * HOUR - RADAR_DAYS * 24 * HOUR);
    this.max = (this.end - this.t0) / HOUR;
    this.at = this.max;
  },
  resize() {
    const k = closeness(235);
    quat.identity();
    blips.count = 0;
    for (const b of this.objects) {
      const r = BLIP(b.metres) * k;
      pos.set(b.x, 0.3, b.z);
      size.set(r, 0.5 * k, r);
      put(blips, b.colour, b.info);
    }
    finish(blips);
  },
  marks() { return this.passes.map(p => Date.parse(p.when)).filter(t => t >= this.t0); },
  perSecond: 20,
  /** The last pass before the clock; the play waits for it to be read. */
  draw() {
    const t = this.t0 + this.at * HOUR;
    const p = this.passes.filter(q => Date.parse(q.when) <= t + 1000).pop() || this.passes[0];
    const old = Math.max(0, (t - Date.parse(p.when)) / HOUR);
    blips.material.opacity = Math.max(0.3, 1 - 0.7 * old / 72);
    const ago = old < 1 ? tr('just now', 'いま')
      : old < 48 ? tr(`${Math.round(old)} h earlier`, `${Math.round(old)}時間前`)
        : tr(`${Math.round(old / 24)} days earlier`, `${Math.round(old / 24)}日前`);
    const seen = Math.min(100, Math.round(p.covered * 100));
    stage.dataset.clock = new Date(t).toISOString();
    stage.dataset.pass = p.when;
    now.innerHTML = `<b>${esc(moments(Math.floor(t / HOUR) * HOUR))}</b> <span>` + tr(
      `${esc(p.strong)} strong detections in the last radar pass, ${esc(ago)} (${esc(passed(p))}), `
        + `which saw ${esc(seen)}% of the blue frame`,
      `最後に衛星が通ったのは${esc(ago)}（${esc(passed(p))}）。強く写った物は${esc(p.strong)}個、`
        + `見えたのは青い枠の${esc(seen)}%です。`) + '</span>';
    dirty = true;
    if (this.shown === p.pass) return this.reading;
    this.shown = p.pass;
    this.objects = [];
    blips.count = 0;                   // never another pass's marks under this date
    this.reading = rowsFor(p).then(rows => {
      if (this.shown !== p.pass) return;
      const found = [];                // two reads of one pass can both end here
      for (const r of rows) {
        if (!r.vessel_sized || r.latitude === null || r.longitude === null) continue;
        if (Number(r.dist_to_land_km) < SAR_MIN_SHORE_KM || !(Number(r.snr) > SAR_MIN_SNR)) continue;
        const place = this.places && nearestPlace(this.places, r.latitude, r.longitude);
        const metres = Number(r.length_m);
        found.push({ metres, x: X(r.longitude), z: Z(r.latitude),
          colour: place ? recurColour() : tone('#f2f5f8'), info: {
          name: place ? tr('Recurs in the same place: a structure or an anchorage; may still be a ship',
            '何度も同じ場所に写る物。海の施設か、船が泊まる場所。写っているのは船かもしれません')
            : tr('Radar detection: a bright object of vessel size, not an identified ship',
              'レーダーに写った、船くらいの大きさの物。船と確かめたものではありません'),
          rows: [[tr('Length', '長さ'), tr(`about ${Math.round(metres)} m`, `約${Math.round(metres)}m`)],
            [tr('SNR', '写りの強さ（SNR）'), Number(r.snr).toFixed(1)],
            [tr('From shore', '岸から'), `${Number(r.dist_to_land_km).toFixed(1)}${tr(' km', 'km')}`]] } });
      }
      this.objects = found.sort((a, b) => b.metres - a.metres);     // the small ones on top
      this.resize();
      stage.dataset.blips = blips.count;
      const next = this.passes[this.passes.indexOf(p) + 1];
      if (next) rowsFor(next).catch(() => {});   // read ahead
    }).catch(e => {
      if (this.shown !== p.pass) return;
      this.shown = null;
      stop();
      say(() => tr(`The pass of ${passed(p)} did not load: ${e.message}.`,
        `${passed(p)}の分を読み込めませんでした（${e.message}）。`));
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

function facePlay() {
  playButton.textContent = playing ? tr('❚❚ Pause', '❚❚ 止める') : tr('▶ Play', '▶ 再生');
  playButton.setAttribute('aria-pressed', String(playing));
}
function stop() {
  playing = false;
  facePlay();
}
function showKey() {
  $('key').innerHTML = view.key()
    .map(([colour, name]) => `<li><i style="background:${colour}"></i>${esc(name)}</li>`).join('');
}
function show(at) {
  view.at = Math.max(0, Math.min(view.max, at));
  bar.value = view.at;
  $('card').hidden = true;
  notice = null;
  const r = view.draw();
  bar.setAttribute('aria-valuetext', now.textContent);
  return r;
}
function home() {
  camera.position.set(...view.eye);
  controls.target.set(...view.look);
  // A narrow picture sees less to the sides, so stand further back.
  const back = Math.min(view.back, Math.max(1, 1.6 / camera.aspect));
  camera.position.sub(controls.target).multiplyScalar(back).add(controls.target);
  controls.update();
}

async function setView(next) {
  if (view === next) return;
  stop();
  view = next;
  drawnAt = 0;
  const isShips = view === shipView;
  $('tab-ships').setAttribute('aria-pressed', String(isShips));
  $('tab-radar').setAttribute('aria-pressed', String(!isShips));
  for (const v of [shipView, radarView]) v.group.visible = v === view;
  for (const el of document.querySelectorAll('[data-for]')) el.hidden = el.dataset.for !== view.name;
  document.body.classList.toggle('radar', !isShips);
  $('card').hidden = true;
  showKey();
  $('scale').replaceChildren();
  bar.disabled = playButton.disabled = true;
  say(() => tr('Loading…', '読み込んでいます…'));
  home();
  try {
    view.ready ??= view.load();
    await view.ready;
  } catch (e) {
    next.ready = null;                  // coming back tries again
    if (view === next) say(() => tr(`This did not load: ${e.message}.`, `読み込めませんでした（${e.message}）。`));
    console.error(e);
    return;
  }
  if (view !== next) return;
  writeScale();
  bar.max = view.max;
  bar.disabled = playButton.disabled = false;
  show(view.at);
}
function writeScale() {
  $('scale').replaceChildren();
  const end = view.t0 + view.max * HOUR;
  const left = t => `${100 * (t - view.t0) / (end - view.t0)}%`;
  for (const t of view.marks()) {
    const m = document.createElement('i');
    m.style.left = left(t);
    $('scale').append(m);
  }
  dateMarks($('scale'), view.t0, end, left);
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
  facePlay();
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
    const hits = ray.intersectObjects(view === shipView ? [moving, still, trail] : [blips]);
    [hit] = hits;
    if (hit?.object.userData.flat) {    // the disc painted last is the one in sight
      hit = hits.filter(q => q.object === hit.object).reduce((a, b) => (b.instanceId > a.instanceId ? b : a));
    }
    if (hit) break;
  }
  if (hit) {                           // not through a mountain
    const [slope] = ray.intersectObjects(reliefs.map(x => x.mesh));
    if (slope && slope.distance < hit.distance) hit = null;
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
  paintRelief();
  redraw();
});
/** The same moment again, in other colours or words. */
function redraw() {
  showKey();
  $('card').hidden = true;
  radarView.shown = null;               // its marks carry the old ones
  if (!bar.disabled) { notice = null; view.draw(); bar.setAttribute('aria-valuetext', now.textContent); }
  dirty = true;
}
document.addEventListener('langchange', () => {
  nameScene();
  facePlay();
  if (notice) now.textContent = notice();
  if (!bar.disabled) writeScale();
  redraw();
});

scene.add(ships, radar);
resize();
drawLand().catch(e => console.error('land mask did not load', e));
drawRelief().catch(e => {
  $('relief-note').hidden = true;
  $('flat-note').hidden = false;
  console.error('terrain did not load', e);
});
setView(shipView);
