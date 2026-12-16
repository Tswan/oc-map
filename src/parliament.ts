// Parliament Hill as stylised 3D models, drawn into the map with three.js.
//
// Walls are the real OpenStreetMap footprints raised in Nepean sandstone, with rows of
// pointed Gothic windows; roofs are steep copper mansards gone green with patina. The Peace Tower
// and the Library of Parliament are modelled by hand: clock faces, spire, drum, buttresses and
// lantern. At night the windows light up and the stone is floodlit.
import * as THREE from 'three';
import * as maplibregl from 'maplibre-gl';
import type { CustomLayerInterface, Map as MLMap } from 'maplibre-gl';
import raw from './data/parliament.json';
import type { PlateName } from './plate';

type Ring = [number, number][];
interface Footprint {
  osm: number[];
  outer: Ring;
  inner?: Ring;
}
type Name = 'centreBlock' | 'peaceTower' | 'library' | 'westBlock' | 'eastBlock' | 'chateau';
const { attribution: _attribution, ...footprints } = raw as unknown as Record<Name, Footprint> & { attribution: string };
const data: Record<Name, Footprint> = footprints;

/** OSM ids of the flat extrusions these models replace, in OpenMapTiles' feature-id encoding. */
export const REPLACED_BUILDING_IDS: number[] = Object.values(data)
  .flatMap((b) => b.osm)
  .flatMap((id) => [id * 10, id * 10 + 1, id * 10 + 2, id * 10 + 3, id * 10 + 4]);

function inRing(p: [number, number], r: Ring) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Metres in a local frame, for the overlap tests below.
const MX = 111320 * Math.cos((45.42 * Math.PI) / 180), MY = 110540;
type P = [number, number];
const toM = (r: Ring): P[] => r.map(([x, y]) => [x * MX, y * MY]);

function segDist(p: P, a: P, b: P) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}
function segsCross(a: P, b: P, c: P, d: P) {
  const o = (p: P, q: P, r: P) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
}
const TOUCH_M = 2.5; // anything this close to a model counts as touching it

/** True if two footprints overlap, share an edge, or come within TOUCH_M of each other. */
function touches(a: P[], b: P[]) {
  for (const p of a) if (inRing(p, b)) return true;
  for (const p of b) if (inRing(p, a)) return true;
  for (let i = 0; i < a.length - 1; i++) {
    for (let j = 0; j < b.length - 1; j++) {
      if (segsCross(a[i], a[i + 1], b[j], b[j + 1])) return true;
      if (segDist(a[i], b[j], b[j + 1]) < TOUCH_M || segDist(b[j], a[i], a[i + 1]) < TOUCH_M) return true;
    }
  }
  return false;
}

/**
 * Hide every OSM building that touches a model. OSM maps towers and wings as separate
 * "building parts" with their own ids, so known ids alone aren't enough.
 */
export function hideReplacedBuildings(map: MLMap, layerId = 'buildings') {
  const hidden = new Set(REPLACED_BUILDING_IDS);
  const models = Object.values(data).map((b) => {
    const m = toM(b.outer);
    const xs = m.map((p) => p[0]), ys = m.map((p) => p[1]);
    return { m, box: [Math.min(...xs) - TOUCH_M, Math.min(...ys) - TOUCH_M, Math.max(...xs) + TOUCH_M, Math.max(...ys) + TOUCH_M] };
  });
  const apply = () => map.getLayer(layerId) && map.setFilter(layerId, ['!', ['in', ['id'], ['literal', [...hidden]]]]);
  const scan = () => {
    if (!map.getLayer(layerId) || map.getZoom() < 13) return;
    let added = false;
    for (const f of map.querySourceFeatures('osm', { sourceLayer: 'building' })) {
      const id = f.id as number | undefined;
      if (id === undefined || hidden.has(id)) continue;
      const g = f.geometry;
      const rings = g.type === 'Polygon' ? [g.coordinates[0]] : g.type === 'MultiPolygon' ? g.coordinates.map((p) => p[0]) : [];
      for (const r of rings) {
        const m = toM(r as Ring);
        if (m.length < 3) continue;
        const xs = m.map((p) => p[0]), ys = m.map((p) => p[1]);
        const [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
        // Cheap bounding-box test first, then the exact one.
        const hit = models.some(({ m: mm, box }) => x1 >= box[0] && x0 <= box[2] && y1 >= box[1] && y0 <= box[3] && touches(m, mm));
        if (hit) {
          hidden.add(id);
          added = true;
          break;
        }
      }
    }
    if (added) apply();
  };
  map.on('style.load', apply);
  // Not 'idle': the live buses repaint every frame, so the map is never idle.
  // Re-scan shortly after any building tiles arrive (debounced).
  let t = 0;
  map.on('sourcedata', (e) => {
    if (e.sourceId !== 'osm') return;
    clearTimeout(t);
    t = window.setTimeout(scan, 300);
  });
}

// ---- Local frame: metres east (x), north (y), up (z) from the Peace Tower. ----
const ORIGIN = centroid(data.peaceTower.outer);
const KX = 111320 * Math.cos((ORIGIN[1] * Math.PI) / 180);
const KY = 110540;
const local = ([lon, lat]: [number, number]) => new THREE.Vector2((lon - ORIGIN[0]) * KX, (lat - ORIGIN[1]) * KY);

function centroid(r: Ring): [number, number] {
  const pts = r.slice(0, -1);
  return [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
}

/** Local ring, closing point dropped, near-duplicate and collinear points removed, counter-clockwise. */
function toLocalRing(r: Ring, ccw = true): THREE.Vector2[] {
  let pts = r.map(local);
  if (pts[0].distanceTo(pts[pts.length - 1]) < 0.01) pts.pop();
  pts = pts.filter((p, i) => p.distanceTo(pts[(i + 1) % pts.length]) > 0.6);
  pts = pts.filter((p, i) => {
    const a = pts[(i - 1 + pts.length) % pts.length], b = pts[(i + 1) % pts.length];
    const cross = (p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x);
    return Math.abs(cross) / (a.distanceTo(p) * p.distanceTo(b) + 1e-9) > 0.02;
  });
  const ccwNow = THREE.ShapeUtils.area(pts) > 0;
  return ccwNow === ccw ? pts : pts.reverse();
}

/** Offset a ring inward by d metres (mitered, with the miter capped). */
function inset(pts: THREE.Vector2[], d: number): THREE.Vector2[] {
  const n = pts.length;
  return pts.map((p, i) => {
    const a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n];
    const e1 = p.clone().sub(a).normalize(), e2 = b.clone().sub(p).normalize();
    // For a CCW ring the interior lies to the left: normal (-y, x)
    const n1 = new THREE.Vector2(-e1.y, e1.x), n2 = new THREE.Vector2(-e2.y, e2.x);
    const bis = n1.add(n2);
    if (bis.lengthSq() < 1e-6) return p.clone().add(new THREE.Vector2(-e1.y, e1.x).multiplyScalar(d));
    bis.normalize();
    const cos = Math.max(0.4, bis.dot(new THREE.Vector2(-e2.y, e2.x)));
    return p.clone().add(bis.multiplyScalar(d / cos));
  });
}

// ---- Materials ----
function windowTexture(night: boolean) {
  // One bay: 4.2 m wide × 4.5 m tall, a lancet (pointed-arch) window in sandstone.
  const W = 64, H = 72, c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  g.fillStyle = night ? '#000' : '#fff';
  g.fillRect(0, 0, W, H);
  g.fillStyle = night ? '#fff' : '#4a4038';
  const x0 = 22, x1 = 42, top = 18, bottom = 60;
  g.beginPath();
  g.moveTo(x0, bottom);
  g.lineTo(x0, top + 10);
  g.quadraticCurveTo(x0, top, (x0 + x1) / 2, top - 6);
  g.quadraticCurveTo(x1, top, x1, top + 10);
  g.lineTo(x1, bottom);
  g.closePath();
  g.fill();
  // string course between storeys
  g.fillStyle = night ? '#000' : '#b39a70';
  g.fillRect(0, H - 4, W, 2);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1 / 4.2, 1 / 4.5);
  t.colorSpace = night ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

const PALETTE = {
  day: { stone: '#D2B98C', stoneDark: '#A98F66', copper: '#6FA597', gold: '#C9A14A', glow: '#000000', glowI: 0 },
  night: { stone: '#7E766E', stoneDark: '#5A544F', copper: '#4F948B', gold: '#F2C86B', glow: '#FFC46B', glowI: 1.3 },
};

class Materials {
  stone = new THREE.MeshStandardMaterial({ roughness: 0.95, flatShading: true });
  stoneCap = new THREE.MeshStandardMaterial({ roughness: 0.95, flatShading: true });
  stoneDark = new THREE.MeshStandardMaterial({ roughness: 1, flatShading: true });
  copper = new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0.15, flatShading: true, side: THREE.DoubleSide });
  copperFlat = new THREE.MeshStandardMaterial({ roughness: 0.8, flatShading: true });
  gold = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.6 });
  flag = new THREE.MeshBasicMaterial({ color: '#C8102E', side: THREE.DoubleSide });
  private maps = { day: windowTexture(false), night: windowTexture(true) };

  set(plate: PlateName) {
    const p = PALETTE[plate];
    this.stone.color.set(p.stone);
    this.stoneCap.color.set(p.stone);
    this.stoneDark.color.set(p.stoneDark);
    this.copper.color.set(p.copper);
    this.copperFlat.color.set(p.copper).multiplyScalar(0.8); // flat roof tops read darker than the slopes
    this.gold.color.set(p.gold);
    this.gold.emissive.set(plate === 'night' ? '#8a6a20' : '#000');
    // Day: windows are painted into the stone. Night: they are an emissive mask, lit from within.
    this.stone.map = plate === 'day' ? this.maps.day : null;
    this.stone.emissiveMap = plate === 'night' ? this.maps.night : null;
    this.stone.emissive.set(p.glow);
    this.stone.emissiveIntensity = p.glowI;
    this.stone.needsUpdate = true;
  }
}

// ---- Geometry builders (z up) ----
function walls(outer: THREE.Vector2[], holes: THREE.Vector2[][], h: number, m: Materials, base = 0) {
  const shape = new THREE.Shape(outer);
  shape.holes = holes.map((hp) => new THREE.Path(hp));
  const geo = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false });
  const mesh = new THREE.Mesh(geo, [m.stoneCap, m.stone]); // groups: 0 caps, 1 sides
  mesh.position.z = base;
  return mesh;
}

/** A copper mansard: slopes rising inward from the wall top, then a flat crown. */
function mansard(outer: THREE.Vector2[], holes: THREE.Vector2[][], h: number, rise: number, d: number, m: Materials) {
  const pos: number[] = [];
  const ringRoof = (ring: THREE.Vector2[], inner: THREE.Vector2[]) => {
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length;
      const a = ring[i], b = ring[j], c = inner[j], e = inner[i];
      pos.push(a.x, a.y, h, b.x, b.y, h, c.x, c.y, h + rise);
      pos.push(a.x, a.y, h, c.x, c.y, h + rise, e.x, e.y, h + rise);
    }
  };
  const top = inset(outer, d);
  ringRoof(outer, top);
  // Courtyards: their ring runs clockwise, so "inset" pushes away from the courtyard, into the roof.
  const holeTops = holes.map((hr) => inset(hr, d));
  holes.forEach((hr, i) => ringRoof(hr, holeTops[i]));
  const slopes = new THREE.BufferGeometry();
  slopes.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  slopes.computeVertexNormals();
  const crownShape = new THREE.Shape(top);
  crownShape.holes = holeTops.map((hp) => new THREE.Path(hp));
  const crown = new THREE.ShapeGeometry(crownShape);
  crown.translate(0, 0, h + rise);
  const g = new THREE.Group();
  g.add(new THREE.Mesh(slopes, m.copper), new THREE.Mesh(crown, m.copperFlat));
  return g;
}

/** Corner turrets with copper caps where the footprint turns a sharp outside corner. */
function turrets(outer: THREE.Vector2[], h: number, m: Materials, every = 1) {
  const g = new THREE.Group();
  const n = outer.length;
  outer.forEach((p, i) => {
    if (i % every) return;
    const a = outer[(i - 1 + n) % n], b = outer[(i + 1) % n];
    const cross = (p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x);
    if (cross <= 0 || a.distanceTo(p) < 8 || p.distanceTo(b) < 8) return; // convex, substantial corners only
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.6, h + 4, 8).rotateX(Math.PI / 2), m.stone);
    shaft.position.set(p.x, p.y, (h + 4) / 2);
    const cap = new THREE.Mesh(new THREE.ConeGeometry(2, 7, 8).rotateX(Math.PI / 2), m.copper);
    cap.position.set(p.x, p.y, h + 4 + 3.5);
    g.add(shaft, cap);
  });
  return g;
}

function block(def: Footprint, h: number, rise: number, d: number, m: Materials, turretEvery = 0) {
  const outer = toLocalRing(def.outer, true);
  const holes = def.inner ? [toLocalRing(def.inner, false)] : [];
  const g = new THREE.Group();
  g.add(walls(outer, holes, h, m), mansard(outer, holes, h, rise, d, m));
  if (turretEvery) g.add(turrets(outer, h, m, turretEvery));
  return g;
}

/** Long axis of a footprint, in radians from east. */
function axis(pts: THREE.Vector2[]) {
  let best = 0, ang = 0;
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length], l = p.distanceTo(q);
    if (l > best) (best = l), (ang = Math.atan2(q.y - p.y, q.x - p.x));
  });
  return ang;
}

function peaceTower(m: Materials) {
  const pts = toLocalRing(data.peaceTower.outer);
  const ang = axis(pts);
  const half = Math.max(...pts.map((p) => Math.abs(p.clone().rotateAround(new THREE.Vector2(), -ang).x))) * 0.92;
  const g = new THREE.Group();
  const shaft = new THREE.Mesh(new THREE.BoxGeometry(half * 2, half * 2, 62), [m.stone, m.stone, m.stone, m.stone, m.stoneCap, m.stoneCap]);
  shaft.position.z = 31;
  const belfry = new THREE.Mesh(new THREE.BoxGeometry(half * 1.8, half * 1.8, 14), m.stoneDark);
  belfry.position.z = 69;
  g.add(shaft, belfry);
  // Clock faces on all four sides
  for (let k = 0; k < 4; k++) {
    const face = new THREE.Mesh(new THREE.CircleGeometry(half * 0.55, 24), m.gold);
    const a = (k * Math.PI) / 2;
    face.position.set(Math.cos(a) * (half * 0.9 + 0.05), Math.sin(a) * (half * 0.9 + 0.05), 70);
    face.up.set(0, 0, 1);
    face.lookAt(face.position.clone().multiplyScalar(2).setZ(70));
    g.add(face);
  }
  // Corner pinnacles and the copper spire
  for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const p = new THREE.Mesh(new THREE.ConeGeometry(1.1, 7, 6).rotateX(Math.PI / 2), m.copper);
    p.position.set(sx * half * 0.85, sy * half * 0.85, 79.5);
    g.add(p);
  }
  const spire = new THREE.Mesh(new THREE.ConeGeometry(half * 1.2, 16, 4).rotateX(Math.PI / 2), m.copper);
  spire.rotation.z = Math.PI / 4;
  spire.position.z = 76 + 8;
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 9, 6).rotateX(Math.PI / 2), m.stoneDark);
  pole.position.z = 92 + 4.5;
  const flag = new THREE.Mesh(new THREE.PlaneGeometry(4.5, 2.25).rotateX(Math.PI / 2), m.flag);
  flag.position.set(2.25, 0, 99.5);
  g.add(spire, pole, flag);
  g.rotation.z = ang;
  const c = local(centroid(data.peaceTower.outer));
  g.position.set(c.x, c.y, 0);
  return g;
}

function library(m: Materials) {
  const pts = toLocalRing(data.library.outer);
  const c = pts.reduce((a, p) => a.add(p), new THREE.Vector2()).divideScalar(pts.length);
  const r = pts.reduce((a, p) => a + p.distanceTo(c), 0) / pts.length;
  const up = (geo: THREE.BufferGeometry) => geo.rotateX(Math.PI / 2);
  const g = new THREE.Group();
  const drum = new THREE.Mesh(up(new THREE.CylinderGeometry(r * 0.78, r * 0.82, 24, 16)), m.stone);
  drum.position.z = 12;
  g.add(drum);
  for (let k = 0; k < 16; k++) {
    // Flying buttresses, simplified to leaning piers
    const a = (k / 16) * Math.PI * 2 + Math.PI / 16;
    const pier = new THREE.Mesh(new THREE.BoxGeometry(1.4, r * 0.25, 19), m.stoneDark);
    pier.position.set(Math.cos(a) * r * 0.92, Math.sin(a) * r * 0.92, 9.5);
    pier.rotation.z = a + Math.PI / 2;
    const finial = new THREE.Mesh(up(new THREE.ConeGeometry(0.9, 4, 6)), m.copper);
    finial.position.set(pier.position.x, pier.position.y, 21);
    g.add(pier, finial);
  }
  const roof = new THREE.Mesh(up(new THREE.ConeGeometry(r * 0.86, 19, 16)), m.copper);
  roof.position.z = 24 + 9.5;
  const lantern = new THREE.Mesh(up(new THREE.CylinderGeometry(r * 0.22, r * 0.24, 7, 16)), m.stone);
  lantern.position.z = 41;
  const cap = new THREE.Mesh(up(new THREE.ConeGeometry(r * 0.27, 13, 16)), m.copper);
  cap.position.z = 44.5 + 6.5;
  g.add(roof, lantern, cap);
  g.position.set(c.x, c.y, 0);
  return g;
}

// ---- The layer ----
export class ParliamentLayer implements CustomLayerInterface {
  readonly id = 'parliament';
  readonly type = 'custom';
  readonly renderingMode = '3d';
  private map!: MLMap;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.Camera();
  private mats = new Materials();
  private buildings: { obj: THREE.Object3D; at: [number, number] }[] = [];
  private originMerc = maplibregl.MercatorCoordinate.fromLngLat(ORIGIN, 0);
  private groundOrigin = 0;
  private hemi = new THREE.HemisphereLight();
  private sun = new THREE.DirectionalLight();
  private flood = new THREE.DirectionalLight();

  constructor() {
    const m = this.mats;
    const add = (obj: THREE.Object3D, at: Ring) => {
      this.scene.add(obj);
      this.buildings.push({ obj, at: centroid(at) });
    };
    add(block(data.centreBlock, 26, 11, 8, m, 3), data.centreBlock.outer);
    add(block(data.westBlock, 20, 10, 8, m, 4), data.westBlock.outer);
    add(block(data.eastBlock, 20, 10, 7, m, 4), data.eastBlock.outer);
    add(block(data.chateau, 36, 12, 6, m, 5), data.chateau.outer);
    add(peaceTower(m), data.peaceTower.outer);
    add(library(m), data.library.outer);
    // Sun from the north-west, matching the hillshade's light
    this.hemi.position.set(0, 0, 1); // sky overhead in our z-up frame
    this.sun.position.set(-1, 1, 1.4);
    this.flood.position.set(0.3, -1, 0.15); // floodlights from Wellington Street (south), raking upward
    this.scene.add(this.hemi, this.sun, this.flood);
    this.setPlate('day');
  }

  setPlate(plate: PlateName) {
    this.mats.set(plate);
    const night = plate === 'night';
    this.hemi.color.set(night ? '#5a6a8a' : '#fff6e6');
    this.hemi.groundColor.set(night ? '#2a2018' : '#8a7a60');
    this.hemi.intensity = night ? 0.9 : 1.6;
    this.sun.color.set(night ? '#9fb3d9' : '#fff1d6');
    this.sun.intensity = night ? 0.25 : 2.2;
    this.flood.color.set('#ffd49a');
    this.flood.intensity = night ? 1.6 : 0;
    this.map?.triggerRepaint();
  }

  onAdd(map: MLMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.map = map;
    this.renderer ??= new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl as WebGL2RenderingContext, antialias: true });
    this.renderer.autoClear = false;
  }

  /** Seat each building on the (exaggerated) terrain under it. */
  private seat() {
    const g0 = this.map.queryTerrainElevation(ORIGIN);
    if (g0 === null) return;
    this.groundOrigin = g0;
    for (const b of this.buildings) {
      const g = this.map.queryTerrainElevation(b.at) ?? g0;
      b.obj.position.z = g - g0;
    }
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: { defaultProjectionData: { mainMatrix: ArrayLike<number> } }) {
    if (!this.renderer || this.map.getZoom() < 12) return;
    this.seat();
    const s = this.originMerc.meterInMercatorCoordinateUnits();
    const origin = maplibregl.MercatorCoordinate.fromLngLat(ORIGIN, this.groundOrigin);
    const model = new THREE.Matrix4()
      .makeTranslation(origin.x, origin.y, origin.z)
      .scale(new THREE.Vector3(s, -s, s)); // mercator y runs south; ours runs north
    this.camera.projectionMatrix = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix as number[]).multiply(model);
    this.renderer.resetState();
    this.renderer.render(this.scene, this.camera);
  }
}
