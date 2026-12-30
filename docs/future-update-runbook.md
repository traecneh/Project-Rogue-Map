# Future Update Runbook

Use this when Project Rogue ships a client update and the map needs to be regenerated.

## Assumptions

- Run commands from the repository root.
- Local client install is `C:\Users\traec\Desktop\Project Rogue\Client`.
- Extracted client data is in a dated `.analysis` directory, such as `.analysis\rogue_data_vpack_YYYY-MM-DD`.
- The extracted directory contains `map.json`, `tiles.json`, `locales.json`, `safezones.json`, and `warfronts.json`.
- Manual overlay JSON files stay manual unless you are intentionally updating known in-game locations by hand.
- The elite-zone overlay is not part of the current validation path.
- The repository root `.nojekyll` file must stay present because GitHub Pages serves this as a static native-ESM site.

## 1. Verify Inputs

```powershell
Test-Path "C:\Users\traec\Desktop\Project Rogue\Client"
Test-Path ".analysis\rogue_data_vpack_YYYY-MM-DD\map.json"
Test-Path ".analysis\rogue_data_vpack_YYYY-MM-DD\tiles.json"
Test-Path ".analysis\rogue_data_vpack_YYYY-MM-DD\locales.json"
Test-Path ".analysis\rogue_data_vpack_YYYY-MM-DD\safezones.json"
Test-Path ".analysis\rogue_data_vpack_YYYY-MM-DD\warfronts.json"
```

All six commands should print `True`.

Record the client build when extracting the data. Use the last confirmed installation in the launcher log.

```powershell
Select-String -LiteralPath "C:\Users\traec\Desktop\Project Rogue\Updater\updater.log" -Pattern '(?:Installed release|Up to date, release) (\d{4}-\d{2}-\d{2}_\d{6})$' |
  Select-Object -Last 1 | ForEach-Object { $_.Matches[0].Groups[1].Value }
```

## 2. Render A Candidate

Render to `.analysis` first. Do not write directly to `img\Map_Combined.png` until the candidate is inspected.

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

The expected current layout is:

- Overworld: `q(0,0)`
- Underground: `q(1,0)`
- Underground transform: `identity`
- Layer rule: `client-blueprint`

If the candidate has the right large shape but wrong individual tiles, check source array order and tile palette handling before trying rotations or flips.

## 3. Inspect The Candidate

Open these files:

- `.analysis\rogue_data_vpack_YYYY-MM-DD\map_candidate_thumbnail.png`
- `.analysis\rogue_data_vpack_YYYY-MM-DD\Map_Combined_candidate.png`

Check both floors at zoomed-in detail. The Underground should use the correct individual tiles, not only a similar silhouette.

## 4. Write The Live Map

Only after the candidate is visually accepted, replace the live image:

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

Regenerate Smart Measure's walking grids and cluster routing hierarchies from the
same extracted map (requires Node.js and the existing Python dependencies). These
block tile IDs `0`, `1`, `53`, `60`, `277`, `497`, and `504`, using the map's client-blueprint layer rule.
Gray mountain variants include `277` at Overworld `(1355, 3539)` and `497` at `(1252, 1930)`.
Brown mountain variant `504` appears at Underground `(7232, 693)`.
Tiles `497` and `504` use the artwork of `53` and `60` respectively, with shadow emission disabled.

```powershell
python tools\generate_navigation.py --extracted-dir .analysis\rogue_data_vpack_YYYY-MM-DD
python tools\generate_navigation.py --extracted-dir .analysis\rogue_data_vpack_YYYY-MM-DD --check
```

Commit `data/navigation/manifest.json` and all four `.bin` files with the map
update: a walking grid and a compressed hierarchy for each floor. The manifest
checksums bind each hierarchy to its grid; `--check` catches stale grids or graphs.

Regenerate the lightweight image used by external map previews:

```powershell
python tools\generate_map_preview.py
```

Regenerate the client-derived safe-zone overlay. This is not one of the hand-maintained JSON overlays:

```powershell
python tools\generate_safezone_overlay.py `
  --extracted-dir .analysis\rogue_data_vpack_YYYY-MM-DD `
  --output img\Safe_Zones.png `
  --allow-live-output
```

Regenerate the client-derived locale overlay and its searchable labels. The locale names and classifications are explicit in the generator; review that table if a future client adds an unknown ID or changes a name:

```powershell
python tools\generate_locale_overlay.py `
  --extracted-dir .analysis\rogue_data_vpack_YYYY-MM-DD `
  --output-image img\Locales.png `
  --output-data data\locales.json `
  --allow-live-output
```

Regenerate the client-derived warfront overlay and its zoom-stable label metadata:

```powershell
python tools\generate_warfront_overlay.py `
  --extracted-dir .analysis\rogue_data_vpack_YYYY-MM-DD `
  --output-image img\Warfronts.png `
  --output-data data\warfronts.json `
  --allow-live-output
```

## 5. Run Map Health Checks

When promoting the reviewed map, set the `.client-release strong` text in `index.html` to the build recorded at extraction. This keeps the map label accurate even when the Codex or launcher updates independently.

```powershell
python tools\run_map_update_checks.py --extracted-dir .analysis\rogue_data_vpack_YYYY-MM-DD
```

Review any generated report before changing render assumptions:

- `.analysis\rogue_data_vpack_YYYY-MM-DD\map_render_lineage_healthcheck_report.json`
- `.analysis\rogue_data_vpack_YYYY-MM-DD\overlay_alignment_healthcheck_report.json`
- `.analysis\rogue_data_vpack_YYYY-MM-DD\overlay_alignment_healthcheck.png`

## 6. Run The Full Local Suite

```powershell
powershell -ExecutionPolicy Bypass -File tools\run_all_checks.ps1
```

This includes JavaScript syntax checks, helper unit tests, deployment smoke unit tests, search/layer regression coverage, Python unit tests, and the map update health check.

GitHub Actions runs `tools\run_ci_checks.ps1`, which covers repository-contained syntax and unit checks. It does not run the map update health check because `.analysis` extracted client data is local-only.

## 7. Browser Spot Check

Start a local static server:

```powershell
python -m http.server 8001
```

Open `http://localhost:8001/` and check:

- Overworld image loads.
- Underground image loads.
- POIs, caves, portals, crim spawns, zones, encounters, Locales, Safe Zones, and Warfronts can be toggled.
- Searching for a locale enables Locales, focuses the correct floor, and outlines the matching locale region.
- Searching for a monster from the dropdown does not hide already-enabled Locale or POI layers.

## 8. Deploy And Smoke Test

Commit and push the regenerated map plus any intentional manual overlay edits. After GitHub Pages finishes deploying, run:

```powershell
node tools\deploy_smoke.mjs
```

The `Live deploy smoke` GitHub Actions workflow runs the same check automatically on `main` pushes. Use the manual command above when you want immediate local confirmation or need to check a different URL.

The smoke check should pass `index.html`, `module app script`, every checked `js/*.js` helper module, `map image`, `map preview image`, `safe-zone image`, `locale image`, `locale data`, `warfront image`, and `warfront data`.
