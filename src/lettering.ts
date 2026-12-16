// Hand-placed lettering for the capital's great names, set in Cormorant like an engraver's
// hand: lying flat on the plate, turned to follow rivers, scaled with the map.
// The vector tiles only carry sans-serif glyphs, so these are HTML markers rather than symbols.
import * as maplibregl from 'maplibre-gl';
import type { Map as MLMap } from 'maplibre-gl';

interface Letter {
  text: string;
  at: [number, number];
  kind: 'city' | 'region' | 'landmark' | 'water';
  size: number; // px at zoom z0
  z0: number;
  min: number; // visible zoom range
  max: number;
  rotate?: number; // degrees clockwise, relative to north-up
}

const LETTERS: Letter[] = [
  { text: 'Ottawa', at: [-75.688, 45.411], kind: 'city', size: 30, z0: 12, min: 9.5, max: 13.6 },
  { text: 'Gatineau', at: [-75.738, 45.458], kind: 'city', size: 28, z0: 12, min: 9.5, max: 13.6 },
  { text: 'The Gatineau Hills', at: [-75.86, 45.505], kind: 'region', size: 22, z0: 11, min: 9, max: 12.6, rotate: -28 },
  { text: 'Greenbelt', at: [-75.77, 45.335], kind: 'region', size: 16, z0: 11, min: 9.5, max: 12.4 },
  { text: 'Ottawa River', at: [-75.738, 45.417], kind: 'water', size: 17, z0: 13, min: 10.8, max: 15.5, rotate: -22 },
  { text: 'Rivière des Outaouais', at: [-75.648, 45.451], kind: 'water', size: 15, z0: 13, min: 10.8, max: 15, rotate: -14 },
  { text: 'Rideau Canal', at: [-75.6935, 45.405], kind: 'water', size: 13, z0: 14, min: 12.6, max: 16.5, rotate: -62 },
  { text: 'Rideau River', at: [-75.668, 45.405], kind: 'water', size: 13, z0: 14, min: 12.6, max: 16.5, rotate: -78 },
  { text: 'Dows Lake', at: [-75.7035, 45.3965], kind: 'water', size: 13, z0: 15, min: 13.6, max: 17.5 },
  { text: 'Parliament Hill', at: [-75.6996, 45.4238], kind: 'landmark', size: 15, z0: 15, min: 13.4, max: 17.5 },
  { text: 'ByWard Market', at: [-75.6915, 45.4282], kind: 'landmark', size: 13, z0: 15, min: 14, max: 17.5 },
  { text: 'Rideau Hall', at: [-75.6862, 45.4442], kind: 'landmark', size: 13, z0: 15, min: 14, max: 17.5 },
  { text: 'Lansdowne', at: [-75.6838, 45.3985], kind: 'landmark', size: 13, z0: 15, min: 14, max: 17.5 },
  { text: 'Major’s Hill', at: [-75.6955, 45.4275], kind: 'landmark', size: 11, z0: 16, min: 15, max: 18 },
];

export function addLettering(map: MLMap) {
  const items = LETTERS.map((l) => {
    const el = document.createElement('div');
    el.className = `lettering ${l.kind}`;
    el.textContent = l.text;
    const marker = new maplibregl.Marker({
      element: el,
      rotation: l.rotate ?? 0,
      rotationAlignment: 'map',
      pitchAlignment: 'map',
    })
      .setLngLat(l.at)
      .addTo(map);
    return { l, el, marker };
  });

  const update = () => {
    const z = map.getZoom();
    for (const { l, el } of items) {
      const fade = Math.min(1, (z - l.min) * 2, (l.max - z) * 2);
      el.style.opacity = String(Math.max(0, fade));
      el.style.visibility = fade <= 0 ? 'hidden' : 'visible';
      // Grow with the map, but gently (half the map's rate), so names stay legible at every zoom.
      el.style.fontSize = `${(l.size * 2 ** ((z - l.z0) * 0.5)).toFixed(1)}px`;
    }
  };
  map.on('zoom', update);
  update();
}
