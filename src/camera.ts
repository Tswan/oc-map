// Camera direction: an opening establishing shot, an ambient tour of the capital, and
// follow-a-bus. Any drag, scroll or pinch by the user hands control straight back to them.
import type { Map as MLMap, LngLatLike } from 'maplibre-gl';
import type { LngLat } from './motion';

interface Shot {
  label: string;
  center: LngLatLike;
  zoom: number;
  pitch: number;
  bearing: number;
  /**
   * Degrees the camera circles during the hold. Positive moves the camera clockwise around the
   * centre (seen from above); negative moves it counter-clockwise. Default 25.
   */
  orbit?: number;
}

/** Looking north over the city, the river and the Gatineau Hills on the horizon. */
/**
 * Shots are framed for a desktop window. A phone is about a third as wide, so pull back a little
 * (up to 0.8 zoom levels) to keep roughly the same scene in view.
 */
export function framed<T extends { zoom: number }>(shot: T): T {
  const w = Math.min(window.innerWidth, window.innerHeight * 1.3);
  return { ...shot, zoom: shot.zoom + Math.max(-0.8, Math.min(0, Math.log2(w / 1000) * 0.8)) };
}

export const HOME: Shot = { label: 'The capital', center: [-75.695, 45.402], zoom: 12.6, pitch: 62, bearing: -20 };

const TOUR: Shot[] = [
  { label: 'Parliament Hill, from the Ottawa River', center: [-75.7005, 45.4245], zoom: 16.2, pitch: 68, bearing: 195 },
  // From the Rideau Centre side, looking south-west across the canal (which runs NW–SE here)
  // to the NAC, Confederation Park and Confederation Square.
  { label: 'Rideau Canal and Confederation Square', center: [-75.6935, 45.4226], zoom: 16.2, pitch: 62, bearing: 225, orbit: 12 },
  { label: 'ByWard Market and Lowertown', center: [-75.6915, 45.4285], zoom: 15.4, pitch: 62, bearing: 250 },
  { label: 'Hurdman and the Rideau River', center: [-75.666, 45.413], zoom: 14.6, pitch: 62, bearing: -55 },
  { label: 'The Gatineau Hills, looking south to the city', center: [-75.79, 45.475], zoom: 11.6, pitch: 72, bearing: 150, orbit: -25 },
  { label: "Westboro and Tunney's Pasture", center: [-75.738, 45.401], zoom: 14.6, pitch: 62, bearing: 75, orbit: -25 },
  HOME,
];

export interface Tracked {
  pos: LngLat;
  bearing: number;
  route: string;
  headsign: string;
}

type Mode = { kind: 'free' } | { kind: 'tour'; i: number } | { kind: 'follow'; id: string };

const angleDiff = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;

export class Camera {
  private mode: Mode = { kind: 'free' };
  private followBearing = 0;
  private timer = 0;
  private userMoved = false;
  onChange: (caption: string | null, mode: Mode['kind']) => void = () => {};

  constructor(
    private map: MLMap,
    private lookup: (id: string) => Tracked | undefined,
  ) {
    // Any user gesture takes the camera back. Camera moves we make have no originalEvent.
    map.on('movestart', (e) => {
      if (!(e as { originalEvent?: Event }).originalEvent) return;
      this.userMoved = true;
      this.stop();
    });
    addEventListener('keydown', (e) => e.key === 'Escape' && this.stop());
  }

  get kind() {
    return this.mode.kind;
  }

  /** Opening shot: straight down from high above, then a slow sweep into the 3D view. */
  intro() {
    this.map.jumpTo(framed({ center: [-75.72, 45.43] as LngLatLike, zoom: 10.2, pitch: 0, bearing: 0 }));
    // Wait for the first tiles (not 'idle': live buses repaint every frame, so it never fires).
    const start = performance.now();
    const go = () => {
      if (!this.map.areTilesLoaded() && performance.now() - start < 6000) return void setTimeout(go, 250);
      if (this.mode.kind === 'free' && !this.userMoved) this.map.flyTo({ ...framed(HOME), duration: 7000, curve: 1.2, essential: true });
    };
    go();
  }

  overview() {
    this.stop();
    this.map.flyTo({ ...framed(HOME), duration: 3500, essential: true });
  }

  toggleTour() {
    if (this.mode.kind === 'tour') return this.stop();
    this.stop();
    this.mode = { kind: 'tour', i: 0 };
    this.nextShot();
  }

  private nextShot() {
    if (this.mode.kind !== 'tour') return;
    const shot = TOUR[this.mode.i % TOUR.length];
    this.onChange(shot.label, 'tour');
    this.map.flyTo({ ...framed(shot), duration: 9000, curve: 1.3, essential: true });
    this.map.once('moveend', () => {
      if (this.mode.kind !== 'tour') return;
      // Hold the shot with a slow orbit, then move on.
      this.map.easeTo({ bearing: shot.bearing + (shot.orbit ?? 25), duration: 14000, easing: (t) => t, essential: true });
      this.timer = window.setTimeout(() => {
        if (this.mode.kind !== 'tour') return;
        this.mode.i++;
        this.nextShot();
      }, 14000);
    });
  }

  follow(id: string) {
    const t = this.lookup(id);
    if (!t) return;
    this.stop();
    this.mode = { kind: 'follow', id };
    this.followBearing = this.map.getBearing();
    this.onChange(`Following ${t.route}${t.headsign ? ` → ${t.headsign}` : ''}`, 'follow');
  }

  stop() {
    if (this.mode.kind === 'free') return;
    clearTimeout(this.timer);
    this.mode = { kind: 'free' };
    this.map.stop();
    this.onChange(null, 'free');
  }

  /** Called every animation frame, after the buses have moved. */
  tick(dt: number) {
    if (this.mode.kind !== 'follow') return;
    const t = this.lookup(this.mode.id);
    if (!t) return this.stop(); // bus finished its trip
    const k = (s: number) => 1 - Math.exp(-dt / s);
    const c = this.map.getCenter();
    // Look along the bus's heading from behind and above; turn slowly so corners feel gentle.
    this.followBearing += angleDiff(this.followBearing, t.bearing) * k(1.6);
    this.map.jumpTo({
      center: [c.lng + (t.pos[0] - c.lng) * k(0.5), c.lat + (t.pos[1] - c.lat) * k(0.5)],
      zoom: this.map.getZoom() + (17.4 - this.map.getZoom()) * k(0.8), // close enough to see the 3D bus
      pitch: this.map.getPitch() + (66 - this.map.getPitch()) * k(0.8),
      bearing: this.followBearing,
    });
  }
}
