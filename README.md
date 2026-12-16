# OC Map: Bytown Relief

Live OC Transpo buses on an engraved, parliamentary-era survey plate of Ottawa. See [PLAN.md](PLAN.md) for the design.

## Run

```bash
npm install
npm run gtfs   # downloads static GTFS and builds public/data/routes.geojson + .cache/trips.json
npm run dev    # http://localhost:5173
```

Copy `.env.example` to `.env` and put your NexTrip subscription key after `OC_TRANSPO_KEY=`. `.env` is gitignored; never commit it. The dev server proxies `/api/vehicles` to the GTFS-RT feed, because the API has no CORS headers and the key must stay server-side. Re-run `npm run gtfs` daily; the schedule changes.

## Layout

- `scripts/build-gtfs.mjs`: static GTFS → route lines (one per route and direction), one file per route shape (`public/data/shapes/`) and a trip lookup
- `server/feed.ts`: fetches vehicle positions, caches them for 15 s, adds headsigns and shape IDs, and keeps each bus's previous fix. Written so it can be moved to a Cloudflare Worker.
- `src/plate.ts`: the day and night "plate" map styles (OpenFreeMap vector tiles plus hillshade)
- `src/motion.ts`: snaps each fix to its route shape and interpolates between fixes. The map plays about 1.5–2 min behind real time, because OC Transpo's fixes are already that old when they arrive. Trails are the stretch of route each bus just covered.
- `src/camera.ts`: opening shot, "Tour the capital" (seven landmark shots, each with a slow orbit), and follow-a-bus (click any bus). Any drag or scroll, or Esc, hands the camera back.
- `src/engrave.ts`: contour tiles generated from elevation data (maplibre-contour), plus canvas-drawn patterns for water hatching and woodland stipple
- `src/lettering.ts`: hand-placed serif lettering for the capital's big names
- `src/parliament.ts`: Parliament Hill in three.js: Centre, East and West Blocks and the Château Laurier on their real OSM footprints (`src/data/parliament.json`, © OpenStreetMap contributors), with copper mansard roofs and Gothic windows that light up at night, plus hand-built Peace Tower and Library of Parliament. Hides the plain OSM extrusions underneath.
- `src/rail.ts`: O-Trains placed by the published timetable (`public/data/rail.json`, built by `npm run gtfs`), since the live feed has no trains. Delays and disruptions don't show. Zoomed out each train is a line along the track; close up it's a row of 3D cars.
- `src/busart.ts`: how buses look. Zoomed out they're top-down bus icons; from zoom 16.6 they're small 3D buses (all red with a dark window band; windows lit at night), drawn larger than life until about zoom 18.
- `src/main.ts`: map, bus and trail layers, hover cards, plate toggle

The plates use MapLibre's 3D terrain (relief exaggerated 2.5×) with sky and fog; see `TERRAIN_EXAGGERATION` in `src/plate.ts`.
