# Offline map packs

The headunit's Drive page has a **Map** style: a monochrome, label-free, heading-up map beside the speed.
The Pi 4 cannot render vector maps (no WebGL), and third-party basemaps either need a key or forbid in-vehicle use.
So the tiles are our own. They are rendered here from OpenStreetMap data, one **pack** per area. The headunit
downloads a pack on request in **Settings → Offline maps**, and from then on the map works offline.

```
areas.yaml ──► render (headless Chromium + MapLibre, OpenFreeMap vector tiles)
                 └► out/<id>-dark.pmtiles, out/<id>-light.pmtiles, out/index.json
                        └► GitHub release `maps` (CI) ◄── headunit
```

- **Areas.** Add a venue to [`areas.yaml`](areas.yaml) and merge it to main; CI publishes the pack. Each pack covers z16–19, which is what the
  headunit's speed-adaptive zoom draws with. It takes about 1 MB per km² per theme (Herrenberg, ~9 km²: 5.3 + 5.8 MB).
- **Look.** The look is defined in [`render/src/style.ts`](render/src/style.ts): a MapLibre style on the OpenMapTiles
  schema, with ground, water, buildings and roads, and raceways a shade brighter. There are no symbol layers, so no labels.
- **Format.** Each pack is a single-file [PMTiles](https://github.com/protomaps/PMTiles) v3 archive of 256 px WebP
  tiles. It is written by [`render/src/pmtiles-writer.ts`](render/src/pmtiles-writer.ts) and read on the headunit with
  the official `pmtiles` reader. `index.json` lists each pack's files with size and sha256, and the headunit checks both
  before it replaces anything.
- **Version.** Each entry carries the render date plus a hash of the inputs. A different version makes the headunit
  offer an **Update**.
- **Licence.** The map data is © OpenStreetMap contributors (ODbL), via OpenMapTiles/OpenFreeMap. The headunit shows
  the attribution on the map.

The rendered packs are build output and stay out of git.

## Publish

[`ci-maps.yml`](../../.github/workflows/ci-maps.yml) renders every area and replaces the files on the repo's
[`maps` release](https://github.com/Aerospace-Lab-e-V/asl-gokart/releases/tag/maps) when this folder changes on main.
Run it by hand (*Actions → Maps → Run workflow*, on main) for fresh OpenStreetMap data. The render needs network access to
tiles.openfreemap.org.

The packs are not served by the analytics stack on purpose: the data is public, and the border Nginx admits karts
outside the lab only to `/mqtt` ([ADR-0004](../docs/adr/0004-device-access-to-the-broker.md)). The headunit already gets its app updates
from GitHub.

## Develop the render

```bash
cd render
bun install
bun test                 # tile math, areas.yaml validation, PMTiles writer (round trip through the official reader)
bun run typecheck
bun run render           # ../areas.yaml → ../out; uses Playwright's Chromium (bunx playwright install chromium)
MAP_AREAS=my-areas.yaml MAP_OUT=/tmp/maps bun run render
```

To try a local render on the headunit, serve it and start the headunit with the mock kart:

```bash
python3 -m http.server 8090 --bind 127.0.0.1 --directory out        # in analytics/maps
HEADUNIT_MAP_SERVER=http://127.0.0.1:8090/ bun run start            # in infotainment/headunit
```
