// "Bytown Relief" base style: an engraved survey plate drawn from OpenStreetMap
// vector tiles (OpenFreeMap, OpenMapTiles schema) plus a hillshade from AWS Terrarium DEM.
import type { ExpressionSpecification, StyleSpecification } from 'maplibre-gl';
import { REPLACED_BUILDING_IDS } from './parliament';

export type PlateName = 'day' | 'night';

export interface Plate {
  paper: string;
  paperDeep: string; // parks, wood
  water: string;
  waterInk: string;
  ink: string; // roads, outlines
  inkSoft: string;
  building: string;
  shadow: string;
  highlight: string;
  label: string;
  labelHalo: string;
  route: string; // gilt
  routeGlow: string;
  bus: string;
  busGlow: string;
  sky: string;
  horizon: string;
  fog: string;
}

export const PLATES: Record<PlateName, Plate> = {
  day: {
    paper: '#EDE4D0',
    paperDeep: '#E2D7BC',
    water: '#BFD3CB',
    waterInk: '#7FA69B',
    ink: '#6B5A45',
    inkSoft: '#B9A988',
    building: '#D9C9A8',
    shadow: '#5A4A35',
    highlight: '#FFF8E8',
    label: '#3E3426',
    labelHalo: '#EDE4D0',
    route: '#B08D3C',
    routeGlow: '#D9B864',
    bus: '#7A1E1E',
    busGlow: '#E07A3C',
    sky: '#C9D3D0', // pale engraving-plate sky
    horizon: '#F1E8D4',
    fog: '#EDE4D0',
  },
  night: {
    paper: '#141C2B',
    paperDeep: '#18233A',
    water: '#0C1320',
    waterInk: '#2E5A63',
    ink: '#5C6C86',
    inkSoft: '#2A3650',
    building: '#22304A',
    shadow: '#05080F',
    highlight: '#3A4A68',
    label: '#C9BE9F',
    labelHalo: '#141C2B',
    route: '#8C7338',
    routeGlow: '#E3B95A',
    bus: '#FFE7A8',
    busGlow: '#FFB547',
    sky: '#05080F',
    horizon: '#2A3350', // faint city glow on the horizon
    fog: '#141C2B',
  },
};

const FONT = ['Noto Sans Regular'];
const FONT_ITALIC = ['Noto Sans Italic'];
// Ottawa is flat; the drama is the Gatineau Hills and the river escarpments. Exaggerate relief.
export const TERRAIN_EXAGGERATION = 2.5;

const DEM_TILES = ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'];

const NAME: ExpressionSpecification = ['coalesce', ['get', 'name:en'], ['get', 'name']];

/**
 * @param name     plate name; pattern images are generated per plate (see engrave.ts)
 * @param contours vector-tile URL for contour lines generated from the DEM (maplibre-contour)
 */
export function buildStyle(p: Plate, name: PlateName, contours: string): StyleSpecification {
  const night = name === 'night';
  return {
    version: 8,
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      osm: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: '© OpenStreetMap · OpenFreeMap' },
      // Hillshade and 3D terrain read the same tiles but need separate sources in MapLibre.
      dem: { type: 'raster-dem', tiles: DEM_TILES, encoding: 'terrarium', tileSize: 256, maxzoom: 14, attribution: 'Terrain: Mapzen / AWS' },
      terrain: { type: 'raster-dem', tiles: DEM_TILES, encoding: 'terrarium', tileSize: 256, maxzoom: 14 },
      contours: { type: 'vector', tiles: [contours], maxzoom: 15 },
    },
    terrain: { source: 'terrain', exaggeration: TERRAIN_EXAGGERATION },
    sky: {
      'sky-color': p.sky,
      'horizon-color': p.horizon,
      'fog-color': p.fog,
      'sky-horizon-blend': 0.6,
      'horizon-fog-blend': 0.7,
      'fog-ground-blend': 0.35,
      'atmosphere-blend': 0,
    },
    layers: [
      { id: 'paper', type: 'background', paint: { 'background-color': p.paper } },
      {
        id: 'wood',
        type: 'fill',
        source: 'osm',
        'source-layer': 'landcover',
        filter: ['in', ['get', 'class'], ['literal', ['wood', 'grass']]],
        paint: { 'fill-color': p.paperDeep, 'fill-opacity': 0.8 },
      },
      {
        id: 'park',
        type: 'fill',
        source: 'osm',
        'source-layer': 'park',
        paint: { 'fill-color': p.paperDeep, 'fill-outline-color': p.inkSoft },
      },
      {
        // Old survey maps mark woodland with stippled tree marks rather than flat green.
        id: 'wood-stipple',
        type: 'fill',
        source: 'osm',
        'source-layer': 'landcover',
        filter: ['==', ['get', 'class'], 'wood'],
        paint: { 'fill-pattern': `stipple-${name}`, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 9, 0.5, 13, 0.9] },
      },
      {
        id: 'park-stipple',
        type: 'fill',
        source: 'osm',
        'source-layer': 'park',
        paint: { 'fill-pattern': `stipple-${name}`, 'fill-opacity': 0.6 },
      },
      {
        id: 'relief',
        type: 'hillshade',
        source: 'dem',
        paint: {
          'hillshade-exaggeration': 0.75,
          'hillshade-shadow-color': p.shadow,
          'hillshade-highlight-color': p.highlight,
          'hillshade-accent-color': p.shadow,
          'hillshade-illumination-direction': 315,
        },
      },
      // Contours: every 10 m in the city (index line every 50 m), sparser when zoomed out.
      {
        id: 'contour',
        type: 'line',
        source: 'contours',
        'source-layer': 'contours',
        layout: { 'line-join': 'round' },
        paint: {
          'line-color': p.ink,
          'line-opacity': ['match', ['get', 'level'], 1, night ? 0.35 : 0.4, night ? 0.18 : 0.2],
          'line-width': ['match', ['get', 'level'], 1, 0.9, 0.45],
        },
      },
      {
        id: 'contour-label',
        type: 'symbol',
        source: 'contours',
        'source-layer': 'contours',
        filter: ['>', ['get', 'level'], 0],
        minzoom: 12,
        layout: {
          'symbol-placement': 'line',
          'text-field': ['concat', ['number-format', ['get', 'ele'], {}], ' m'],
          'text-font': FONT_ITALIC,
          'text-size': 9,
          'symbol-spacing': 400,
        },
        paint: { 'text-color': p.ink, 'text-opacity': 0.7, 'text-halo-color': p.paper, 'text-halo-width': 1.5 },
      },
      { id: 'water', type: 'fill', source: 'osm', 'source-layer': 'water', paint: { 'fill-color': p.water } },
      {
        // Engraved horizontal hatching across open water.
        id: 'water-hatch',
        type: 'fill',
        source: 'osm',
        'source-layer': 'water',
        paint: { 'fill-pattern': `waterlines-${name}`, 'fill-opacity': night ? 0.5 : 0.55 },
      },
      {
        id: 'water-edge',
        type: 'line',
        source: 'osm',
        'source-layer': 'water',
        paint: { 'line-color': p.waterInk, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.5, 15, 1.5] },
      },
      // Water-lining: graduated lines following the shore inward, as on 19th-century charts.
      {
        id: 'water-lining-0',
        type: 'line',
        source: 'osm',
        'source-layer': 'water',
        minzoom: 10,
        paint: { 'line-color': p.waterInk, 'line-width': 0.7, 'line-offset': 3, 'line-opacity': 0.6 },
      },
      {
        id: 'water-lining-1',
        type: 'line',
        source: 'osm',
        'source-layer': 'water',
        minzoom: 10,
        paint: { 'line-color': p.waterInk, 'line-width': 0.7, 'line-offset': 7, 'line-opacity': 0.4 },
      },
      {
        id: 'water-lining-2',
        type: 'line',
        source: 'osm',
        'source-layer': 'water',
        minzoom: 10,
        paint: { 'line-color': p.waterInk, 'line-width': 0.7, 'line-offset': 12, 'line-opacity': 0.22 },
      },
      {
        id: 'water-lining-3',
        type: 'line',
        source: 'osm',
        'source-layer': 'water',
        minzoom: 10,
        paint: { 'line-color': p.waterInk, 'line-width': 0.7, 'line-offset': 18, 'line-opacity': 0.12 },
      },
      {
        id: 'waterway',
        type: 'line',
        source: 'osm',
        'source-layer': 'waterway',
        paint: { 'line-color': p.waterInk, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.4, 16, 2] },
      },
      {
        id: 'roads-minor',
        type: 'line',
        source: 'osm',
        'source-layer': 'transportation',
        minzoom: 12,
        filter: ['in', ['get', 'class'], ['literal', ['minor', 'service', 'tertiary']]],
        paint: { 'line-color': p.inkSoft, 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.3, 17, 3] },
      },
      {
        id: 'roads-major',
        type: 'line',
        source: 'osm',
        'source-layer': 'transportation',
        filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary']]],
        paint: { 'line-color': p.ink, 'line-opacity': 0.55, 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.4, 16, 3.5] },
      },
      {
        id: 'railway',
        type: 'line',
        source: 'osm',
        'source-layer': 'transportation',
        filter: ['==', ['get', 'class'], 'rail'],
        paint: { 'line-color': p.ink, 'line-width': 0.8, 'line-dasharray': [4, 2], 'line-opacity': 0.6 },
      },
      {
        id: 'buildings',
        type: 'fill-extrusion',
        source: 'osm',
        'source-layer': 'building',
        minzoom: 13,
        // Parliament's buildings are drawn as models (parliament.ts) instead of flat extrusions.
        filter: ['!', ['in', ['id'], ['literal', REPLACED_BUILDING_IDS]]],
        paint: {
          'fill-extrusion-color': p.building,
          'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 6],
          'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
          'fill-extrusion-opacity': 0.85,
        },
      },
      {
        id: 'water-name',
        type: 'symbol',
        source: 'osm',
        'source-layer': 'water_name',
        minzoom: 14, // the river and canal are hand-lettered below this
        layout: { 'text-field': NAME, 'text-font': FONT_ITALIC, 'text-size': 13, 'text-letter-spacing': 0.2 },
        paint: { 'text-color': p.waterInk, 'text-halo-color': p.water, 'text-halo-width': 1 },
      },
      {
        id: 'waterway-name',
        type: 'symbol',
        source: 'osm',
        'source-layer': 'waterway',
        minzoom: 12,
        layout: { 'text-field': NAME, 'text-font': FONT_ITALIC, 'text-size': 12, 'symbol-placement': 'line', 'text-letter-spacing': 0.2 },
        paint: { 'text-color': p.waterInk, 'text-halo-color': p.paper, 'text-halo-width': 1 },
      },
      {
        id: 'place',
        type: 'symbol',
        source: 'osm',
        'source-layer': 'place',
        // The capital's big names are hand-lettered (lettering.ts); tiles supply the rest.
        filter: ['in', ['get', 'class'], ['literal', ['town', 'suburb', 'neighbourhood', 'quarter']]],
        layout: {
          'text-field': ['upcase', NAME],
          'text-font': FONT,
          'text-size': ['match', ['get', 'class'], 'city', 18, 'town', 14, 'suburb', 12, 10],
          'text-letter-spacing': 0.25,
          'text-max-width': 8,
        },
        paint: { 'text-color': p.label, 'text-halo-color': p.labelHalo, 'text-halo-width': 1.5 },
      },
    ],
  };
}
