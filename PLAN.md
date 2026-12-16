# OC Map — "Bytown Relief" Transit Map

A 3D relief map of Ottawa–Gatineau, drawn as an engraved parliamentary-era survey plate, with every OC Transpo bus moving across it live.

---

## 1. Art direction

**Idea:** a cartographer's plate from the Dominion survey office of the 1860s, with the transit network running across it as light. Classical: the paper, the engraving and the typography. Futuristic: the live motion, the light and the camera.

| Layer | Classical source | How it shows on the map |
|---|---|---|
| Paper / land | Survey maps of Bytown, engraved banknotes | Warm parchment (`#EDE4D0`) with a fine paper grain, no flat colour fills |
| Relief | Hand-engraved hachures, like your Las Vegas reference | Hillshade drawn as hachure strokes (shader). Height exaggerated about 3–4×, because Ottawa is flat and the Gatineau Hills to the north give the drama |
| Water | Engraved wave lines on old charts | Ottawa River, Rideau Canal and Rideau River in pale verdigris with fine parallel ripple lines |
| Buildings | Parliament's Gothic Revival: Nepean sandstone, Ohio limestone | Downtown blocks extruded in sandstone tones. Parliament Hill, the Library and the Peace Tower as hand-modelled landmark models with **copper-patina green roofs** (`#5E9C8F`) |
| Routes | Gilt lettering, brass instruments | Routes drawn as thin gold lines. Frequent routes heavier; O-Train lines double-ruled like railways on period maps |
| Buses | — (the "future" layer) | Small glowing points of light with short comet trails, tinted by route colour, like the pins glowing in your second reference |
| Type | Parliamentary inscriptions | Engraved serif caps for places (Cormorant / IM Fell); a clean mono for live data |
| Frame | Plate borders, cartouches | Ornamental border, a cartouche title block ("City of Ottawa · Transit Survey · Live"), compass rose, scale bar in chains and km |

**Time of day:** the plate darkens after sunset (ink-on-navy "night plate") so the buses read like lanterns. The live feed has about 220 buses at 9:40 pm, more at rush hour.

---

## 2. Data: what's verified

Tested with your key on 2026-12-15:

| Feed | Endpoint | Result |
|---|---|---|
| Vehicle positions | `GET https://nextrip-public-api.azure-api.net/octranspo/gtfs-rt-vp/beta/v1/VehiclePositions?format=json` | ✅ 200, ~240 KB JSON, 224 vehicles on 73 routes, all with bearing |
| Trip updates | `GET .../gtfs-rt-tp/beta/v1/TripUpdates?format=json` | ✅ 200, ~3.3 MB JSON (use protobuf here, it is much smaller) |
| Service alerts | — | ❌ The portal says it is not available yet |
| Static GTFS | `https://oct-gtfs-emasagcnfmcgeham.z01.azurefd.net/public-access/GTFSExport.zip` | ✅ 37 MB, updated 11 Dec. Routes, stops, shapes and schedules |

Auth header: `Ocp-Apim-Subscription-Key`. The key is saved in `.env`, which `.gitignore` keeps out of git.

Findings that shape the design:

- **There are no CORS headers.** A browser can't call the API directly, so a small proxy is required. The proxy also keeps the key out of the page.
- **The feed's header refreshes about every 30–60 s.** Individual vehicle fixes are about 14 s old on average. Buses that only jumped every 30 s would look dead, so the client has to **interpolate along the route shape**.
- **The O-Train (Lines 1, 2, 4) didn't appear in vehicle positions** in tonight's sample. Plan to draw the lines from static GTFS and, if there's no live data, animate trains from the schedule (`stop_times`). Re-check during the day.
- Positions are GPS points, not snapped to roads. Snapping them to `shapes.txt` fixes jitter and lets trails follow the street.

---

## 3. Architecture

```
            nightly (01:00 ET)                         every 15 s
 GTFSExport.zip ──► build script ──► static/      Proxy (Cloudflare Worker / Node)
                    (Node)           routes.geojson   │  holds API key, caches 15 s,
                                     stops.geojson    │  protobuf → slim JSON
                                     trips.json       │  {id, route, trip, lat, lon, bearing, ts}
                                     (trip→shape)     ▼
                                                 Browser app
                                                 MapLibre GL (terrain, tiles, camera)
                                                 + deck.gl overlay (routes, buses, trails)
                                                 + three.js layer (Parliament landmark models)
```

**Stack**

- **Vite + TypeScript**
- **MapLibre GL JS**: 3D terrain and camera. Terrain from the free AWS Terrarium DEM tiles. Base vector tiles from OpenFreeMap or Protomaps (OSM), restyled to the engraved look.
- **deck.gl** over MapLibre (`MapboxOverlay`): `PathLayer` for routes, `TripsLayer` for animated trails, `ScatterplotLayer` / `IconLayer` for the glowing buses
- **three.js** custom layer for the hero landmark models (glTF): Centre Block, Peace Tower, Library of Parliament, Château Laurier
- **Proxy:** a Cloudflare Worker (free tier, key stored as a secret) or a 30-line Node/Express server for local use
- **Static GTFS processing:** a Node script with `gtfs-utils` or plain CSV parsing. It writes simplified route geometry (the 37 MB zip becomes a few MB).

**Bus motion model**

1. Each poll gives a fix (lat, lon, ts) per vehicle.
2. Project the fix onto its trip's shape, which gives a distance along the route.
3. Animate from the previous position to the new one over the poll interval, along the shape, not in a straight line. Dead-reckon slightly ahead with a speed estimate so motion never pauses.
4. A `TripsLayer` with a fading trail about 90 s long gives the comet look.

---

## 4. Features

**MVP**

- 3D engraved relief of the Ottawa–Gatineau core, from Parliament out to the Greenbelt
- Every route drawn in gold; live buses moving smoothly
- Hover a bus: route, headsign and delay (from TripUpdates)
- Ornamental frame and cartouche; live counter ("224 vehicles in service")

**Phase 2**

- Parliament Hill landmark models with patina roofs, plus a slow "establishing shot" camera flyover
- Day plate and night plate, following the real sunset time
- Click a route to isolate it: other routes fade to faint engraving, and that route's buses brighten
- O-Train lines with trains animated from live data or the schedule
- Delay heat: buses running late glow amber-red

**Phase 3 (stretch)**

- Kiosk / ambient mode: auto-touring camera, suited to a wall display (like the museum table in your first photo)
- Historical overlay: fade in the 1870s Bytown street plan or the old Ottawa Electric Railway streetcar lines under today's network
- Replay a whole day at 60× speed from recorded positions

---

## 5. Build order

1. **Data spike.** Proxy plus the GTFS build script. Output: `routes.geojson`, and live JSON served from `localhost`.
2. **Flat prototype.** MapLibre with routes and buses as dots updating each poll. Proves the data path end to end.
3. **Motion.** Snapping to shapes, interpolation, trails.
4. **3D and terrain.** Turn on terrain with exaggeration, tilted camera, extruded buildings.
5. **Art pass.** Engraved style: paper texture, hachure shader, water lines, typography, frame and cartouche. This is the longest step and where the look gets made.
6. **Landmarks.** Parliament models (source CC-licensed models, or model simple stylised versions).
7. **Polish and deploy.** Static hosting (Cloudflare Pages) plus the Worker proxy.

---

## 6. Open questions

1. **Where will it run?** A personal web page, a wall-mounted kiosk or a shareable public site? This decides how much interaction and how much ambient camera work to build.
2. **Map extent.** Downtown core only (most detail, Parliament as the centrepiece) or the whole city out to Kanata and Orléans (more buses, less detail)?
3. **Default plate.** Day (parchment) or night (navy ink with lantern buses)?
4. **Landmark fidelity.** Stylised low-poly Parliament, or source detailed models?
