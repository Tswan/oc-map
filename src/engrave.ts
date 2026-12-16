// Engraving materials: contour tiles generated from the DEM, and the pattern images
// (water hatching, woodland stipple) drawn on canvas in each plate's ink.
import mlcontour from 'maplibre-contour';
import type { Map as MLMap } from 'maplibre-gl';
import { PLATES, type PlateName } from './plate';

let contourUrl = '';
/** Register the contour protocol once and return the tile URL for the style. */
export function setupContours(maplibre: Parameters<InstanceType<typeof mlcontour.DemSource>['setupMaplibre']>[0]) {
  if (contourUrl) return contourUrl;
  const dem = new mlcontour.DemSource({
    url: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
    encoding: 'terrarium',
    maxzoom: 13,
    worker: true,
  });
  dem.setupMaplibre(maplibre);
  contourUrl = dem.contourProtocolUrl({
    // zoom: [minor interval, index interval] in metres
    thresholds: { 9: [50, 100], 11: [20, 100], 12: [10, 50], 14: [5, 25] },
    contourLayer: 'contours',
    elevationKey: 'ele',
    levelKey: 'level',
    extent: 4096,
    buffer: 1,
  });
  return contourUrl;
}

const PX = 2; // patterns drawn at 2× for crisp lines on high-DPI screens

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w * PX;
  c.height = h * PX;
  const g = c.getContext('2d')!;
  g.scale(PX, PX);
  return { c, g };
}

// Seeded random so patterns look identical every load.
function rng(seed: number) {
  return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
}

/** Fine horizontal engraving lines, gently wavering, for open water. */
function waterLines(ink: string) {
  const W = 64, H = 16;
  const { c, g } = canvas(W, H);
  g.strokeStyle = ink;
  g.lineWidth = 0.5;
  for (let y = 2; y < H; y += 4) {
    g.beginPath();
    for (let x = 0; x <= W; x += 2) g.lineTo(x, y + Math.sin((x / W) * Math.PI * 2 + y) * 0.6);
    g.stroke();
  }
  return g.getImageData(0, 0, c.width, c.height);
}

/** Stippled dots and small tree marks for woods and parks. */
function stipple(ink: string) {
  const S = 48;
  const { c, g } = canvas(S, S);
  const r = rng(7);
  g.fillStyle = ink;
  g.strokeStyle = ink;
  for (let i = 0; i < 26; i++) {
    g.globalAlpha = 0.35 + r() * 0.4;
    g.beginPath();
    g.arc(r() * S, r() * S, 0.35 + r() * 0.45, 0, Math.PI * 2);
    g.fill();
  }
  // a few "lollipop" tree marks, the old cartographer's woodland symbol
  g.globalAlpha = 0.7;
  g.lineWidth = 0.6;
  for (let i = 0; i < 3; i++) {
    const x = 6 + r() * (S - 12), y = 6 + r() * (S - 12);
    g.beginPath();
    g.arc(x, y - 1.6, 1.6, 0, Math.PI * 2);
    g.moveTo(x, y);
    g.lineTo(x, y + 2.2);
    g.stroke();
  }
  return g.getImageData(0, 0, c.width, c.height);
}

/** Supply pattern images the style asks for (`waterlines-day`, `stipple-night`, …). */
export function providePatterns(map: MLMap) {
  map.on('styleimagemissing', (e: { id: string }) => {
    const m = /^(waterlines|stipple)-(day|night)$/.exec(e.id);
    if (!m || map.hasImage(e.id)) return;
    const p = PLATES[m[2] as PlateName];
    const img = m[1] === 'waterlines' ? waterLines(p.waterInk) : stipple(p.ink);
    map.addImage(e.id, img, { pixelRatio: PX });
  });
}
