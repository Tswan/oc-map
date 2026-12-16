// Reads the compact trip index written by scripts/build-gtfs.mjs (writeTripIndex).
// No parsing to speak of: the binary file is viewed in place and searched, so it fits easily in a
// Cloudflare function's CPU budget.

export type TripInfo = [route: string, headsign: string, dir: number, shape: string];
export interface TripVariants {
  variants: TripInfo[];
  collisions: Record<string, number>;
}

/** FNV-1a, 32-bit. Keep in step with writeTripIndex in scripts/build-gtfs.mjs. */
export function fnv1a(str: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

export class TripLookup {
  private hashes: Uint32Array;
  private vars: Uint16Array;

  constructor(bin: ArrayBuffer, private meta: TripVariants) {
    const n = new Uint32Array(bin, 0, 1)[0];
    this.hashes = new Uint32Array(bin, 4, n);
    this.vars = new Uint16Array(bin, 4 + n * 4, n);
  }

  get(tripId: string): TripInfo | undefined {
    const c = this.meta.collisions[tripId];
    if (c !== undefined) return this.meta.variants[c];
    const h = fnv1a(tripId);
    let lo = 0, hi = this.hashes.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const v = this.hashes[mid];
      if (v === h) return this.meta.variants[this.vars[mid]];
      if (v < h) lo = mid + 1;
      else hi = mid - 1;
    }
    return undefined;
  }
}
