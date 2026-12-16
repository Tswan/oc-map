// What a bus looks like on the plate.
//   Zoomed out: a top-down bus icon, all red, with a dark windscreen at the front.
//   Zoomed in:  a small 3D bus, all red, with a dark window band, extruded on the street.
import type * as GeoJSON from 'geojson';
import type { PlateName } from './plate';
import type { LngLat } from './motion';

const LIVERY = {
  // stripe/ac/skirt are darker reds so the body still has some shape
  day: { roof: '#C0242E', outline: '#3E3426', stripe: '#8E1A22', glass: '#26303B', ac: '#9E1E27', skirt: '#9A1D26' },
  // At night the windows are lit from inside, like the buses on a winter evening.
  night: { roof: '#D2353D', outline: '#FFB547', stripe: '#9E232B', glass: '#FFD27A', ac: '#A82830', skirt: '#8E2229' },
};

/** Top-down bus icon, front pointing up (north), so `icon-rotate` = bearing. 14 × 40 css px at 2×. */
export function busIcon(plate: PlateName): ImageData {
  const L = LIVERY[plate];
  const W = 28, H = 80, c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  const rr = (x: number, y: number, w: number, h: number, r: number | number[]) => {
    g.beginPath();
    g.roundRect(x, y, w, h, r);
  };
  if (plate === 'night') {
    g.shadowColor = L.outline;
    g.shadowBlur = 5;
  }
  // body / roof
  rr(3, 3, W - 6, H - 6, [7, 7, 4, 4]);
  g.fillStyle = L.roof;
  g.fill();
  g.shadowBlur = 0;
  g.lineWidth = 2;
  g.strokeStyle = L.outline;
  g.stroke();
  // livery stripes down both sides
  g.fillStyle = L.stripe;
  g.fillRect(5, 17, 2.5, H - 26);
  g.fillRect(W - 7.5, 17, 2.5, H - 26);
  // windscreen (front) and rear window
  g.fillStyle = L.glass;
  rr(5, 5, W - 10, 9, [5, 5, 1, 1]);
  g.fill();
  g.fillRect(7, H - 8, W - 14, 3);
  // roof air-conditioning unit
  g.fillStyle = L.ac;
  rr(9, 30, W - 18, 18, 2);
  g.fill();
  g.strokeStyle = L.outline;
  g.globalAlpha = 0.35;
  g.lineWidth = 1;
  for (let y = 34; y < 48; y += 4) {
    g.beginPath();
    g.moveTo(10, y);
    g.lineTo(W - 10, y);
    g.stroke();
  }
  return g.getImageData(0, 0, W, H);
}

const KX = 111320 * Math.cos((45.4 * Math.PI) / 180);
const KY = 110540;

/**
 * A 3D bus as three stacked extrusions (skirt, window band, roof), facing `bearing`.
 * `scale` enlarges it beyond life size so it still reads when the camera is not right on top of it.
 */
export function bus3d(id: string, pos: LngLat, bearing: number, scale: number, plate: PlateName): GeoJSON.Feature[] {
  const L = LIVERY[plate];
  const len = 12 * scale, wid = 2.6 * scale, ch = 0.5 * scale; // ch: chamfer at the front corners
  const t = (bearing * Math.PI) / 180;
  const fx = Math.sin(t), fy = Math.cos(t); // forward (east, north)
  const rx = Math.cos(t), ry = -Math.sin(t); // right
  const pt = (f: number, r: number): LngLat => [pos[0] + (f * fx + r * rx) / KX, pos[1] + (f * fy + r * ry) / KY];
  const hl = len / 2, hw = wid / 2;
  const ring = (inset: number) => [
    pt(hl - inset, -hw + ch + inset),
    pt(hl - inset, hw - ch - inset),
    pt(hl - ch - inset, hw - inset),
    pt(-hl + inset, hw - inset),
    pt(-hl + inset, -hw + inset),
    pt(hl - ch - inset, -hw + inset),
    pt(hl - inset, -hw + ch + inset),
  ];
  const part = (b: number, h: number, color: string, inset = 0): GeoJSON.Feature => ({
    type: 'Feature',
    properties: { id, b: b * scale, h: h * scale, color },
    geometry: { type: 'Polygon', coordinates: [ring(inset * scale)] },
  });
  return [part(0.25, 1.0, L.skirt), part(1.0, 2.4, L.glass), part(2.4, 3.1, L.roof, 0.05)];
}
