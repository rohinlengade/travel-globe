# Travel Globe

A minimal 3D globe of the countries, US states and cities I've visited, the trips coming up, and a few photos from each.
The Earth is drawn like Apple's globe wallpaper: real NASA imagery with a live day/night terminator for the current time. The day side uses Blue Marble, the night side uses Black Marble city lights, and there's a soft twilight band and an atmospheric glow.

**Live:** https://rohinlengade.github.io/travel-globe/

It's a static site with no build step: plain HTML, CSS and JS, with d3, topojson-client, JSZip and the UI fonts vendored in `vendor/`, the map and city data in `data/`, and the Earth textures in `textures/`.

## Day & night

- `earth.js` renders the globe with a small WebGL2 shader. It reprojects the textures with the same orthographic rotation d3 uses, so country and state outlines, overlays and pins line up exactly. The sun position is computed from the real date and time (subsolar point, accurate to about 0.1°) and refreshed every 30 s. It stays fixed to real time while you spin the globe.
- The background and glass panels shift gently with *your* local time: deep space at night, a bluer hint by day, and a warm glow near sunrise and sunset.
- The small clock chip under the title shows the live time. Click it to scrub ±12 h and see the terminator move; **Now** goes back to live.
- Phones load the 2k textures. Desktops load the 2k textures first, then swap in 4k. Without WebGL2 the site falls back to the flat dark globe.

## Updating my places

Edits save to this repo **automatically** once a device is connected to GitHub. `places.json` (plus `photos/`) is the source of truth.

### One-time setup per device (about a minute)

1. Open [GitHub's new-token page](https://github.com/settings/personal-access-tokens/new?name=Travel%20Globe%20autosave&description=Lets%20rohinlengade.github.io%2Ftravel-globe%20save%20edits%20to%20the%20travel-globe%20repo&expires_in=366&contents=write). The link pre-fills the name, a 366-day expiry and the **Contents** permission. GitHub's links can't pre-select a repository, so you must do step 2 yourself.
2. **Repository access → Only select repositories → `rohinlengade/travel-globe`.** The default, "Public repositories (read-only)", cannot write and is the usual reason Connect fails with 403.
3. **Permissions → Repository permissions → Contents → Read and write.** Check it still says that after step 2 (the page can reset it). Metadata: Read-only is added automatically. Click **Generate token** and copy the whole `github_pat_…` string.
4. On the site click **Edit**, then the **Not connected** chip (or **Export → GitHub sync…**), paste the token and click **Connect**.

Connect checks the token without writing anything: it reads the repo and branch, then re-points `main` at the commit it is already on, which GitHub only allows with *Contents: write*. If that fails, the dialog shows GitHub's own status and message (never the token) plus what to fix. Whitespace, line breaks, quotes and a leading `Bearer ` are stripped from what you paste. The token is stored only in that browser's localStorage and only ever sent to `api.github.com`. It is never committed or logged. **Disconnect** removes it. You can use one token on several devices, or make one per device, and revoke it on GitHub under *Settings → Developer settings → Fine-grained tokens*.

### How autosave works

- Every change saves on its own: place status, cities, photos added, removed or reordered, captions and the cover. About 3.5 s after your last edit, the site makes **one commit** (`Update places (n changes)`) with `places.json` and any added or removed files under `photos/`, using the GitHub Git Data API (blobs → tree → commit → ref).
- Status chip: *Saving…* → *Saved*. *Offline · will retry* means it's waiting on the network or a rate limit, with backoff and a retry when you come back online. *Not connected · saved on this device* means you haven't connected yet. If you close the tab with unsaved changes, the browser warns you.
- Two devices: if the repo changed since you opened the page (say, another device saved), the site fetches the latest copy and merges per place. Your edits win only for the places you changed. Then it retries the commit.
- **Every device shows the latest saved data.** On open, when you switch back to the tab, and every couple of minutes, the site reads `places.json` straight from GitHub: the API with the token if connected, otherwise `raw.githubusercontent.com` with a unique URL, then the unauthenticated API. The GitHub Pages copy is only the last resort for a first visit, because Pages builds can lag by minutes or fail after rapid commits. If GitHub can't be reached, the last copy read from it is shown and the chip says Offline. Newly saved photos fall back to `raw.githubusercontent.com` until Pages catches up.
- This device's own edits are kept as a small queue of *pending changes*, each with its time. They are layered on top of the latest repo data and are dropped once the repo has them. Unconnected devices, or devices with changes older than about 30 minutes, ask whether to keep or discard them. Connecting asks whether to merge changes made before you connected.
- Visitors without a token can look but not save: anything they click stays in their own browser.
- Because the site commits to `main`, run `git pull` in your local clone before editing files by hand.

### Manual backup / no token

**Export → Download .zip** still gives you `places.json` plus `photos/`. You can keep it as a backup, or unzip it into the repo and push by hand:

```bash
git add -A && git commit -m "Update places" && git push
```

> ⚠️ **This repo is public, so every saved photo is public.** Re-encoding in the browser drops EXIF data, including GPS.

### Places, cities and photos on the site

- Turn on **Edit**, click a country or US state (or use **Search**) and pick *Visited*, *Upcoming* or *Clear*.
- **Cities (optional):** search for a city by name, or use **＋ City** on a state or country. It opens a search inside that region that stays open, so you can add several cities in a row. Each city appears as a chip in the pill with its own Visited/Upcoming toggle, a photos button and a ✕. **Done** (or Esc) closes the search. The pill always lists every city in the region (it scrolls if there are many). Marking a city also marks its state (US) or country if that region is unmarked. Visited outranks Upcoming, and a region is never downgraded.
- **Photos (optional):** **▣ Photos** takes up to 5 images per place. They're resized in the browser to 1600px JPEGs. You can add captions, reorder them, and use ★ to set the cover. In view mode, **Photos ›** opens the gallery.

### places.json format

Every key is optional, so older files with only `visited`/`upcoming` still work.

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
- Fonts are self-hosted in `vendor/fonts/` (latin + latin-extended woff2, no runtime request to Google Fonts). [Special Elite](https://fonts.google.com/specimen/Special+Elite) by Astigmatic (Brian J. Bonislawsky) is used for the title, stat numbers and dialog headings, and is licensed under [Apache 2.0](vendor/fonts/LICENSE-SpecialElite.txt). [Courier Prime](https://github.com/quoteunquoteapps/CourierPrime) by Alan Dague-Greene / Quote-Unquote Apps is used for the rest of the UI, and is licensed under the [SIL Open Font License 1.1](vendor/fonts/OFL-CourierPrime.txt).
