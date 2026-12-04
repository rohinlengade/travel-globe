# Travel Globe

A minimal 3D globe of the countries and US states I've visited, plus the trips coming up.

**Live:** https://rohinlengade.github.io/travel-globe/

It's a static site with no build step: plain HTML, CSS and JS, with d3 and topojson-client vendored in `vendor/` and the map data in `data/`.

## Updating my places

`places.json` is the source of truth for the public site:

```json
{
  "visited":  { "countries": ["Japan"], "us_states": ["California"] },
  "upcoming": { "countries": ["Portugal"], "us_states": ["Montana"] }
}
```

There are two ways to update it:

1. **From the site (easiest):** open the site and turn on **Edit**. Click any country or US state (or use **Search**) and pick *Visited*, *Upcoming* or *Clear*. Edits save in that browser only. Click **Export**, then **Download** (or **Copy**) and replace `places.json` in this repo with the file.
2. **By hand:** edit `places.json` directly. Names must match the map names. Search on the site shows the exact spelling, e.g. `United Kingdom`, `Czechia`, `Bosnia and Herzegovina`. US states go in `us_states`, and the US itself is counted automatically once any state is visited.

Then publish:

```bash
git add places.json && git commit -m "Update places" && git push
```

GitHub Pages redeploys in a minute or so. Once your browser edits are published, they match `places.json` and the Export button disappears. Use **Discard local edits** in the Export dialog to drop browser-only changes.

## Run locally

```bash
python3 -m http.server 8000   # then open http://localhost:8000
```

## Notes

- Stats: *Countries* counts visited countries out of 195. *US states* is out of 50 (DC can be marked but doesn't count). *% of the world* is visited countries / 195.
- Map data: [world-atlas](https://github.com/topojson/world-atlas) 1:50m, plus 1:110m used while spinning, and [us-atlas](https://github.com/topojson/us-atlas) states. Both come from Natural Earth / US Census (public domain).
- Shortcuts: `E` toggles edit, `/` opens search, `Esc` closes things.
