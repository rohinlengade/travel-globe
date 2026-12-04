# Travel Globe

A minimal 3D globe of the countries, US states and cities I've visited, the trips coming up, and a few photos from each.
The Earth is drawn like Apple's globe wallpaper: real NASA imagery with a live day/night terminator for the current time. The day side uses Blue Marble, the night side uses Black Marble city lights, and there's a soft twilight band and an atmospheric glow.

**Live:** https://rohinlengade.github.io/travel-globe/

It's a static site with no build step: plain HTML, CSS and JS, with d3, topojson-client and JSZip vendored in `vendor/`, the map and city data in `data/`, and the Earth textures in `textures/`.

## Day & night

- `earth.js` renders the globe with a small WebGL2 shader. It reprojects the textures with the same orthographic rotation d3 uses, so country and state outlines, overlays and pins line up exactly. The sun position is computed from the real date and time (subsolar point, accurate to about 0.1°) and refreshed every 30 s. It stays fixed to real time while you spin the globe.
- The background and glass panels shift gently with *your* local time: deep space at night, a bluer hint by day, and a warm glow near sunrise and sunset.
- The small clock chip under the title shows the live time. Click it to scrub ±12 h and see the terminator move; **Now** goes back to live.
- Phones load the 2k textures. Desktops load the 2k textures first, then swap in 4k. Without WebGL2 the site falls back to the flat dark globe.

## Updating my places

`places.json` is the source of truth for the public site. Every key is optional, so older files with only `visited`/`upcoming` still work.

```json
{
  "visited":  { "countries": ["Japan"], "us_states": ["California"] },
  "upcoming": { "countries": ["Portugal"], "us_states": ["Montana"] },
  "cities": [
    { "name": "Kyoto", "region": "Kyoto", "country": "Japan", "lat": 35.021, "lon": 135.754, "status": "visited" }
  ],
  "photos": {
    "country:Japan": [ { "src": "photos/country-japan/ab12cd34.jpg", "caption": "Fushimi Inari at dawn" } ]
  }
}
```

### Easiest: edit on the site, then export

1. Open the site and turn on **Edit**.
2. Click a country or US state, or use **Search**, and pick *Visited*, *Upcoming* or *Clear*.
3. **Cities (optional):** search for a city by name, or click a state or country and choose **＋ City** to search cities inside it. Set it to *Visited* / *Upcoming*, or *Remove* it. Marking a city also marks its state (US) or country if that region is unmarked. Visited outranks Upcoming, and a region is never downgraded.
4. **Photos (optional):** in the pill choose **▣ Photos** and drop in up to **5** images per place (country, state or city). They are resized in the browser (1600px long edge, JPEG). You can add a caption to each, reorder them, and use ★ to set the cover (the first photo). In view mode, clicking a place with photos shows its cover and a **Photos ›** button that opens the gallery (arrow keys or swipe).
5. Edits are kept in that browser only: the place list in localStorage, the photos in IndexedDB. Click **Export → Download .zip**.
6. Unzip it into this repo, replacing `places.json` and the whole `photos/` folder, then push:

```bash
git add -A && git commit -m "Update places" && git push
```

GitHub Pages redeploys in a minute or so. Once your browser edits are published they match `places.json` and the Export button disappears. Use **Discard local edits** in the Export dialog to drop browser-only changes.

> ⚠️ **This repo is public, so any photo you publish is public.** Strip anything private before exporting. JPEG re-encoding in the browser also drops EXIF data, including GPS.

### Editing by hand

Names must match the map names. Search on the site shows the exact spelling, e.g. `United Kingdom`, `Czechia`, `Bosnia and Herzegovina`. US states go in `us_states`, and the US itself counts as visited once any state is. Photo keys are `country:<name>`, `state:<name>` or `city:<name>, <region>, <country>`.

## Run locally

```bash
python3 -m http.server 8000   # then open http://localhost:8000
```

## Notes

- Stats: *Countries* counts visited countries out of 195. *US states* is out of 50 (DC can be marked but doesn't count). *Cities* counts visited cities. *Upcoming* counts every upcoming place. *% of world* is visited countries / 195.
- Shortcuts: `E` toggles edit, `/` opens search, `Esc` closes things, `←` / `→` move through the gallery.

## Data & licenses

- Earth imagery: NASA Earth Observatory / Visible Earth, which is public domain. Day: [Blue Marble Next Generation](https://visibleearth.nasa.gov/collection/1484/blue-marble), August 2004, with topography and bathymetry (Reto Stöckli, NASA GSFC). Night: [Black Marble 2016](https://earthobservatory.nasa.gov/features/NightLights) (NASA Earth Observatory / Joshua Stevens, Suomi NPP VIIRS data, Miguel Román, NASA GSFC). Both are downscaled to 4096×2048 and 2048×1024 JPEGs in `textures/`.

- Countries: [world-atlas](https://github.com/topojson/world-atlas) 1:50m, plus 1:110m used while spinning, from Natural Earth (public domain).
- US states: [us-atlas](https://github.com/topojson/us-atlas), from the US Census Bureau (public domain).
- Cities: [GeoNames](https://www.geonames.org/) `cities15000` (~34k cities with population ≥ 15,000), trimmed to name, region, country, lat/lon and population in `data/cities.json`. Licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), with attribution shown in the search panel. The file is only loaded when you turn on Edit or open Search.
- [JSZip](https://stuk.github.io/jszip/) 3.10.1, MIT (dual MIT/GPLv3). [d3](https://d3js.org/) and [topojson-client](https://github.com/topojson/topojson-client), ISC.
