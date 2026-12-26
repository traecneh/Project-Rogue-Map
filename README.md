# Project Rogue Map

Static Leaflet map for Project Rogue.

The map image and client-derived region layers are generated from local Project Rogue client data. The manual location and encounter JSON files are maintained by hand and should not be regenerated automatically.

## Important Paths

- Local client install: `C:\Users\traec\Desktop\Project Rogue\Client`
- Current extracted VPACK data: `.analysis\rogue_data_vpack_2026-12-23`
- Live map image served by the app: `img\Map_Combined.png`
- Lightweight external-preview image: `img\Map_Combined-preview.webp`
- Client-derived locale overlay: `img\Locales.png`
- Generated locale names, classifications, and label positions: `data\locales.json`
- Client-derived safe-zone overlay: `img\Safe_Zones.png`
- Client-derived warfront overlay: `img\Warfronts.png`
- Generated warfront names and label positions: `data\warfronts.json`
- App entry point: `index.html`
- Main app logic: `js\app.js`
- Smart Measure walking grids: `data\navigation\` (tile IDs `0`, `1`, `53`, `60`, `277` are blocked)

Smart Measure is enabled by default, can be unchecked for straight-line measuring,
and runs in a Web Worker without diagonal corner
cutting. Short routes use eight-way A*. Longer routes use precomputed crossings
of 32-tile clusters, followed by exact local A* and valid walking shortcuts.
Long routes are approximate shortest paths; distance always counts the actual
returned walking steps. It routes between clicked waypoints on the current floor,
with the existing 5 tiles/sec time estimate. Blocked or disconnected
destinations leave the current route intact. Search limits ask for a closer waypoint
rather than reporting a destination unreachable. Regenerate grids with
`python tools\generate_navigation.py` whenever the source map changes (see the update
runbook). Generation requires Node.js as well as the existing Python dependencies.
`python tools\generate_navigation.py --check` verifies grids and hierarchies are current.
Hierarchy downloads are lazy and cached per floor (about 3 MB Overworld and
0.24 MB Underground). Their gzip payloads are decoded with `DecompressionStream`
inside the worker; no routing graph is built on the UI thread. Short searches
fall back to the hierarchy after 40,000 discovered tiles or 500 ms; hierarchical
search plus refinement has a 4-second budget, excluding data loading.

Frontend JavaScript uses native browser ES modules. There is no bundled build step; run the app through a static server rather than opening `index.html` directly from disk.

GitHub Pages serves this as a static site. Keep the root `.nojekyll` file so Pages does not run Jekyll processing over the native ES module files.

The extracted data directory must contain at least `map.json`, `tiles.json`, `locales.json`, `safezones.json`, and `warfronts.json`. The renderer can also read the client atlas from `C:\Users\traec\Desktop\Project Rogue\Client\gf_json\tiles.json` when atlas-average experiments are needed, but the current live map uses the extracted tile RGB colors.

For the exact future update sequence, use the [future update runbook](docs/future-update-runbook.md).

## Map Render Rules

These are the rules that made the current Overworld and Underground line up correctly:

- Chunk source order is `ChunkMap[x][y]`.
- Tile source order is `Chunks[layer][chunk][x][y]`.
- Overworld uses page `q(0,0)`.
- Underground uses page `q(1,0)`.
- The map image uses no rotation or flip for the Underground. `identity` is the correct transform.
- The client blueprint layer rule is used: layer 1 wins when nonzero, otherwise layer 0 is used.
- The combined image is `8192x4096`: Overworld on the left, Underground on the right.

Do not rotate, flip, or transpose the Underground unless a future client update breaks these checks and the rendered candidate proves a different source layout.

## Game View

Classic is the default. Select Game View below the floor buttons to load `data/game-view.bin` once per page. Wide overviews use Classic. Detail begins at two pixels per game cell. The 1:1 button centers the current view at 16 pixels per cell, with one further zoom step for inspection. The Locales, Warfronts and Safe Zones patterns are lighter at close zoom. Turn those layers off to inspect unmodified sprites.

Archived objects are static first frames from the March 2026 placement archive. Some placements may be missing or outdated. Their visibility does not affect Smart Measure or other gameplay data. The preview excludes ambiguous types, conflicting objects and void placements. It omits dynamic lighting, actors and animations.

Rebuild from the matching terrain, graphics and Art Lab placement audit. From the repository root in PowerShell, run

```powershell
python tools\generate_game_view.py `
  --graphics ..\project-rogue-codex\generated-output\game-audit-2026-12-23\graphics `
  --placements "$HOME\Documents\ChatGPT\Project Rogue - Art\artifacts\pilots\object-location-audit\placements.json"
```

Use `--check` to compare without writing, and `--extracted-dir` for a newer export. Recheck the object audit when updating builds. The generator validates the Classic image against every cell and stops for review on new second layers, active frame overrides or changed placement terrain. Run `tests/game_view.browser.js` with Playwright CLI against the local map to test rendering and interaction.

## Coordinate Rules

The app maps game Y coordinates into Leaflet image latitude with `IMG_H - y`. That applies to both floors in `js/app.js`; do not special-case Underground marker Y in the app.

Coordinate deep links use `?x=<game-x>&y=<game-y>`. An optional `label` parameter displays a short name beside the focused marker, for example `?x=3415&y=3722&label=Town+Guide`.

Press `/` to focus search. Enter `1355, 3539`, `1355 3539` or `X: 1355 Y: 3539` to jump to a tile. X determines the floor (0–4095 Overworld, 4096–8191 Underground). Y ranges from 0 to 4095. Searching and pinning allow blocked tiles. Smart Measure still checks walkability.

Right-click or hold a tile for half a second to copy coordinates or a link, place or move a single pin, measure a route, add an elite position or find a Crim respawn. Click the pin to remove it. During measurement the menu also offers waypoint, undo and finish actions. The first Escape closes the menu without ending the measurement. Locale names come from the overlay's chunk grid, even when its layer is hidden.

Locale searches preserve the chosen floor in shared links, for example `?search=Isle+Of+Dread&floor=underground`. Older name-only links still work. On mobile, successful searches and coordinate links collapse the controls to reveal the destination. Monsters listed in the level catalog without encounter data are marked as unmapped.

The overlay checker has two modes because it works directly against PNG pixels:

- `invert` means app-style Leaflet coordinates.
- `direct` means direct map-pixel rows.

For the current Underground PNG, overlay QA must use `--underground-y-mode direct`. This does not contradict the app code; it is checking a different coordinate space.

## Manual Data Policy

These files are hand-maintained overlays and should remain manual:

- `data\zones.json`
- `data\encounters.json`
- `data\towns.json`
- `data\poi.json`
- `data\caves.json`
- `data\portals.json`
- `data\crim_spawns.json`

`data\towns.json` is retained as historical/manual reference data but is no longer loaded as a website layer. The generated Locales layer supplies current town regions and names.

The elite-zone overlay is not part of the current validation path.

## Future Client Update Workflow

1. Install or update the local client at `C:\Users\traec\Desktop\Project Rogue\Client`.
2. Extract the new client VPACK data into a dated directory under `.analysis`, for example `.analysis\rogue_data_vpack_YYYY-MM-DD`.
3. Render a non-destructive candidate:

   ```powershell
   python tools\render_map_candidate.py `
     --extracted-dir .analysis\rogue_data_vpack_YYYY-MM-DD `
     --output .analysis\rogue_data_vpack_YYYY-MM-DD\Map_Combined_candidate.png `
     --thumbnail .analysis\rogue_data_vpack_YYYY-MM-DD\map_candidate_thumbnail.png `
     --layer-rule client-blueprint `
     --overworld-qx 0 --overworld-qy 0 `
     --underground-qx 1 --underground-qy 0 `
     --underground-transform identity
   ```

4. Inspect the thumbnail and candidate. The Underground should use the correct individual tiles, not just a similar shape.
5. After visual validation, write the live map:

   ```powershell
   python tools\render_map_candidate.py `
     --extracted-dir .analysis\rogue_data_vpack_YYYY-MM-DD `
     --output img\Map_Combined.png `
     --allow-live-output `
     --layer-rule client-blueprint `
     --overworld-qx 0 --overworld-qy 0 `
     --underground-qx 1 --underground-qy 0 `
     --underground-transform identity
   ```

6. Regenerate the lightweight map preview:

   ```powershell
   python tools\generate_map_preview.py
   ```

7. Regenerate the client-derived safe-zone overlay:

   ```powershell
   python tools\generate_safezone_overlay.py `
     --extracted-dir .analysis\rogue_data_vpack_YYYY-MM-DD `
     --output img\Safe_Zones.png `
     --allow-live-output
   ```

8. Regenerate the client-derived locale overlay and searchable label metadata:

   ```powershell
   python tools\generate_locale_overlay.py `
     --extracted-dir .analysis\rogue_data_vpack_YYYY-MM-DD `
     --output-image img\Locales.png `
     --output-data data\locales.json `
     --allow-live-output
   ```

9. Regenerate the client-derived warfront overlay and label metadata:

   ```powershell
   python tools\generate_warfront_overlay.py `
     --extracted-dir .analysis\rogue_data_vpack_YYYY-MM-DD `
     --output-image img\Warfronts.png `
     --output-data data\warfronts.json `
     --allow-live-output
   ```

10. Run the full post-update health check:

   ```powershell
   python tools\run_map_update_checks.py --extracted-dir .analysis\rogue_data_vpack_YYYY-MM-DD
   ```

11. Start a local server and spot-check both floors:

   ```powershell
   python -m http.server 8001
   ```

   Open `http://localhost:8001/`, switch between Overworld and Underground, and confirm the image and overlay layers load.

12. Commit and push the regenerated map, generated client overlays, plus any intentional manual overlay updates.

## Verification

Run the full local check suite with:

```powershell
powershell -ExecutionPolicy Bypass -File tools\run_all_checks.ps1
```

GitHub Actions runs the repository-contained subset with:

```powershell
powershell -ExecutionPolicy Bypass -File tools\run_ci_checks.ps1
```

The CI subset does not replace the full local map health check because the extracted client data under `.analysis` is local-only.

Frontend helper unit tests can be run with:

```powershell
node --test tests\pure_utils.test.mjs
```

After pushing to GitHub Pages, run the deployment smoke check with:

```powershell
node tools\deploy_smoke.mjs
```

The `Live deploy smoke` GitHub Actions workflow also runs this check automatically on `main` pushes, with retries for Pages/CDN propagation delays. It can also be started manually from the Actions tab.

To check a different static deployment URL, pass it as the first argument:

```powershell
node tools\deploy_smoke.mjs https://example.com/Project-Rogue-Map/
```

## Health Check

`tools\run_map_update_checks.py` is the one-command regression guard for future map updates. It verifies:

- all Python map tools compile;
- a fresh render matches `img\Map_Combined.png`;
- `img\Map_Combined-preview.webp` matches the current live map;
- `img\Safe_Zones.png` exactly matches the extracted `safezones.json` grid;
- `img\Locales.png` and `data\locales.json` exactly match the extracted `locales.json` grid and explicit locale classification table;
- `img\Warfronts.png` and `data\warfronts.json` exactly match the extracted `warfronts.json` grid;
- the lineage guard still sees the Underground as source-order `q(1,0)` with `identity` orientation;
- live map colors are still from the extracted tile palette;
- manual overlay coordinates are in bounds;
- Underground POIs, portals, caves, towns, and spawn points are near visible terrain;
- Underground zone and encounter chunks still substantially overlap visible terrain.

The command writes diagnostic artifacts into the extracted data directory:

- `map_update_healthcheck_render.png`
- `map_update_healthcheck_thumbnail.png`
- `map_render_lineage_healthcheck_report.json`
- `overlay_alignment_healthcheck_report.json`
- `overlay_alignment_healthcheck.png`

If this check fails after a future update, inspect the candidate thumbnail and the two JSON reports before changing orientation rules. A shape match with wrong individual tiles usually means the chunk or tile array order is wrong, not that the Underground needs a simple rotate or flip.
