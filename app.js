/* Travel Globe — static, no build step. d3 orthographic globe on canvas.
   Places: countries, US states, optional cities, up to 5 photos per place. */
(() => {
'use strict';
const COLORS = { visited:'#5eead4', upcoming:'#f5b84b', land:'#262c3a', border:'#0a0e18' };
const RGB = { visited:'94,234,212', upcoming:'245,184,75', pending:'255,255,255' };
const STORE_KEY = 'travelglobe.places.v1';
const WORLD_COUNT = 195, MAX_PHOTOS = 5, MAX_EDGE = 1600, JPEG_Q = 0.82;
const RANK = { upcoming: 1, visited: 2 };
const $ = s => document.querySelector(s);
const canvas = $('#globe'), ctx = canvas.getContext('2d');
const starsCv = $('#stars');

let W = 0, H = 0, DPR = 1, R0 = 300, CX = 0, CY = 0;
let zoom = 1, rot = [100, -24, 0];
const proj = d3.geoOrthographic().clipAngle(90).precision(0.4);
const path = d3.geoPath(proj, ctx);
const graticule = d3.geoGraticule10();

let features = [], byId = new Map();
let hiLand, loLand, hiBorders, loBorders, stateBorders;
let status = new Map();       // feature id -> 'visited' | 'upcoming'
let cities = new Map();       // city key -> {key,name,region,country,lat,lon,status}
let photos = new Map();       // place key -> [{id?|src?, caption, url}]
let published = null;
let filter = 'all', editing = false;
let hover = null;             // place
let selected = null;          // place
let dirty = true, interacting = false, anim = null, animDone = null, lastInteract = 0, hiCost = 0;
const isPhone = () => W < 860;

// ---------- places ----------
// place = {type:'region', f, key, name}  |  {type:'city', c, key, name, pending}
const regionKey = f => (f.kind === 'state' ? 'state:' : 'country:') + f.name;
const cityKey = c => 'city:' + [c.name, c.region, c.country].filter(Boolean).join(', ');
const regionPlace = f => ({ type: 'region', f, key: regionKey(f), name: f.name });
const cityPlace = c => ({ type: 'city', c, key: c.key || cityKey(c), name: c.name, pending: !cities.has(c.key || cityKey(c)) });
const placeStatus = p => p.type === 'region' ? status.get(p.f.id) : (cities.get(p.key)?.status);
const placeAnchor = p => p.type === 'region' ? p.f.anchor : [p.c.lon, p.c.lat];
const subLabel = p => p.type === 'city' ? [p.c.region, p.c.country].filter(Boolean).join(', ') : (p.f.kind === 'state' ? 'US state' : '');
const sameKey = (a, b) => a && b && a.key === b.key;
function regionOfCity(c) {
  if (c.country === 'United States') return features.find(f => f.kind === 'state' && f.name === c.region) || null;
  return features.find(f => f.kind === 'country' && f.name === c.country) || null;
}
const citiesIn = f => [...cities.values()].filter(c => regionOfCity(c) === f);

// ---------- data ----------
async function load() {
  const [world, worldLo, us, pub] = await Promise.all([
    fetch('data/countries.json').then(r => r.json()),
    fetch('data/countries-lo.json').then(r => r.json()),
    fetch('data/us-states.json').then(r => r.json()),
    fetchRemote(),
  ]);
  const countries = topojson.feature(world, world.objects.countries).features;
  hiLand = { type:'FeatureCollection', features: countries };
  loLand = topojson.feature(worldLo, worldLo.objects.countries);
  hiBorders = topojson.mesh(world, world.objects.countries, (a, b) => a !== b);
  loBorders = topojson.mesh(worldLo, worldLo.objects.countries, (a, b) => a !== b);
  stateBorders = topojson.mesh(us, us.objects.states, (a, b) => a !== b);
  for (const f of countries) if (f.properties.name !== 'United States') add(f, 'country');
  for (const f of topojson.feature(us, us.objects.states).features) add(f, 'state');
  const remote = pub;   // null when GitHub/Pages could not be read at all
  remoteOk = !!remote;
  published = remote ? canon(normalize(remote)) : (readRemoteCache() || canon(normalize({})));
  if (remote) writeRemoteCache(published);
  const local = readLocal();
  if (local && countPending(local.pending)) {
    // the repo is the source of truth; only this device's genuinely unsynced edits are layered on top
    pendingMeta = metaOf(local.pending);
    await applyPlaces(applyPending(published, local.pending));
    if (!isDirty()) { localStorage.removeItem(STORE_KEY); pendingMeta = {}; await applyPlaces(published); }
    else { save(); if (token && remoteOk) scheduleSync(1500); }
  } else { localStorage.removeItem(STORE_KEY); await applyPlaces(published); }
  if (!remoteOk) { setSync('offline'); scheduleRemoteRetry(); }
  if (remoteOk) setSync(token ? 'saved' : 'local');
  gcPhotos();
  if (!token && countPending(readLocal()?.pending) && oldestPending() < Date.now() - 30 * 60000 && Date.now() > snoozeUntil()) askPending('load');
}
function add(f, kind) {
  const name = f.properties.name;
  const o = { id: (kind === 'state' ? 's:' : 'c:') + name, name, kind, geo: f, bbox: d3.geoBounds(f), anchor: anchorOf(f) };
  features.push(o); byId.set(o.id, o);
}
function anchorOf(f) {
  if (f.geometry.type !== 'MultiPolygon') return d3.geoCentroid(f);
  let best = null, area = -1;
  for (const coords of f.geometry.coordinates) {
    const p = { type:'Polygon', coordinates: coords }, a = d3.geoArea(p);
    if (a > area) { area = a; best = p; }
  }
  return d3.geoCentroid(best);
}
// places.json schema (all keys optional; v1 files with only visited/upcoming still work)
function normalize(p, allowLocal = false) {
  const g = (a, b) => Array.isArray(p?.[a]?.[b]) ? p[a][b].filter(x => typeof x === 'string') : [];
  const out = { visited: { countries: g('visited','countries'), us_states: g('visited','us_states') },
                upcoming: { countries: g('upcoming','countries'), us_states: g('upcoming','us_states') },
                cities: [], photos: {} };
  for (const c of Array.isArray(p?.cities) ? p.cities : []) {
    if (!c || typeof c.name !== 'string' || !isFinite(+c.lat) || !isFinite(+c.lon)) continue;
    out.cities.push({ name: c.name, region: String(c.region || c.state || ''), country: String(c.country || ''),
      lat: +(+c.lat).toFixed(4), lon: +(+c.lon).toFixed(4), status: c.status === 'upcoming' ? 'upcoming' : 'visited' });
  }
  if (p?.photos && typeof p.photos === 'object') for (const [k, arr] of Object.entries(p.photos)) {
    if (!Array.isArray(arr)) continue;
    const items = arr.filter(x => x && (typeof x.src === 'string' || (allowLocal && typeof x.id === 'string')))
      .slice(0, MAX_PHOTOS).map(x => {
        const o = { caption: typeof x.caption === 'string' ? x.caption : '' };
        if (allowLocal && x.id) o.id = x.id; else o.src = x.src;
        return o;
      });
    if (items.length) out.photos[k] = items;
  }
  return out;
}
function canon(p) {
  const c = JSON.parse(JSON.stringify(p));
  for (const st of ['visited','upcoming']) for (const k of ['countries','us_states']) c[st][k] = [...new Set(c[st][k])].sort((a, b) => a.localeCompare(b));
  c.cities.sort((a, b) => (a.country + a.region + a.name).localeCompare(b.country + b.region + b.name));
  c.photos = Object.fromEntries(Object.keys(c.photos).sort().map(k => [k, c.photos[k]]));
  return c;
}
const lookup = (name, kind) => { const n = name.trim().toLowerCase(); return features.find(f => f.kind === kind && f.name.toLowerCase() === n); };
async function applyPlaces(p) {
  status = new Map(); cities = new Map();
  for (const ph of photos.values()) for (const x of ph) if (x.id && x.url) URL.revokeObjectURL(x.url);
  photos = new Map();
  const unknown = [];
  for (const st of ['visited', 'upcoming']) for (const [key, kind] of [['countries','country'], ['us_states','state']])
    for (const name of p[st][key]) { const f = lookup(name, kind); if (f) status.set(f.id, st); else unknown.push(name); }
  for (const c of p.cities) { const o = { ...c }; o.key = cityKey(o); cities.set(o.key, o); }
  for (const [k, arr] of Object.entries(p.photos)) {
    const items = [];
    for (const x of arr) {
      if (x.src) items.push({ src: x.src, caption: x.caption, url: x.src });
      else { const blob = await idb.get(x.id).catch(() => null); if (blob) items.push({ id: x.id, caption: x.caption, url: URL.createObjectURL(blob) }); }
    }
    if (items.length) photos.set(k, items);
  }
  if (unknown.length) { console.warn('places.json: unknown names', unknown); toast('Unknown in places.json: ' + unknown.join(', ')); }
  refresh();
}
const slug = k => k.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const photoSrc = (key, x) => x.src || `photos/${slug(key)}/${x.id}.jpg`;
function serialize(local = false) {
  const out = { visited:{countries:[],us_states:[]}, upcoming:{countries:[],us_states:[]}, cities: [], photos: {} };
  for (const [id, st] of status) { const f = byId.get(id); out[st][f.kind === 'state' ? 'us_states' : 'countries'].push(f.name); }
  for (const c of cities.values()) out.cities.push({ name: c.name, region: c.region, country: c.country, lat: c.lat, lon: c.lon, status: c.status });
  for (const [k, arr] of photos) if (arr.length) out.photos[k] = arr.map(x => local && x.id ? { id: x.id, caption: x.caption } : { src: photoSrc(k, x), caption: x.caption });
  return canon(out);
}
const pretty = o => JSON.stringify(o, null, 2) + '\n';
const isDirty = () => published && pretty(serialize()) !== pretty(published);
// ----- local persistence = a queue of pending changes (not a snapshot), each with the time it was made -----
const STORE_V = 2, REMOTE_KEY = 'travelglobe.remote.v1', SNOOZE_KEY = 'travelglobe.snooze.v1';
let pendingMeta = {}, remoteOk = true;
const PCATS = ['regions', 'cs', 'ph'];
function computePending(base, oursPlaces, when = Date.now()) {
  const b = toMaps(base), o = toMaps(oursPlaces), out = { regions: {}, cs: {}, ph: {} };
  for (const cat of PCATS) for (const k of new Set([...b[cat].keys(), ...o[cat].keys()])) {
    const bv = b[cat].get(k), ov = o[cat].get(k);
    if (bv?.cmp === ov?.cmp) continue;
    const prev = pendingMeta[cat + '|' + k], cmp = ov ? ov.cmp : null;
    out[cat][k] = { v: ov ? ov.val : null, cmp, t: prev && prev.cmp === cmp ? prev.t : when };
  }
  return out;
}
function applyPending(pubPlaces, pend) {
  const t = toMaps(pubPlaces);
  for (const cat of PCATS) for (const [k, e] of Object.entries(pend[cat] || {})) {
    if (e.v === null) t[cat].delete(k);
    else if (t[cat].get(k)?.cmp !== e.cmp) t[cat].set(k, { cmp: e.cmp, val: e.v });
  }
  return fromMaps(t);
}
const countPending = p => p ? PCATS.reduce((n, c) => n + Object.keys(p[c] || {}).length, 0) : 0;
const metaOf = p => { const m = {}; for (const c of PCATS) for (const [k, e] of Object.entries(p[c] || {})) m[c + '|' + k] = { cmp: e.cmp, t: e.t }; return m; };
const oldestPending = () => { const ts = Object.values(pendingMeta).map(m => m.t); return ts.length ? Math.min(...ts) : Infinity; };
function readLocal() {
  let raw = null; try { raw = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { raw = null; }
  if (!raw) return null;
  if (raw.v === STORE_V && raw.pending) return raw;
  if (raw.places) { // v1 snapshot -> pending queue (everything that differed from the repo copy it was based on)
    const base = raw.base ? canon(normalize(raw.base)) : canon(normalize({}));
    const when = Date.parse(raw.savedAt) || Date.now();
    return { v: STORE_V, pending: computePending(base, canon(normalize(raw.places, true)), when), base, savedAt: raw.savedAt };
  }
  return null;
}
function readRemoteCache() { try { const r = JSON.parse(localStorage.getItem(REMOTE_KEY) || 'null'); return r?.places ? canon(normalize(r.places)) : null; } catch (e) { return null; } }
function writeRemoteCache(p) { try { localStorage.setItem(REMOTE_KEY, JSON.stringify({ places: p, at: Date.now() })); } catch (e) { /* quota */ } }
const snoozeUntil = () => +localStorage.getItem(SNOOZE_KEY) || 0;
function save() {
  const pend = computePending(published, serialize(true));
  if (countPending(pend)) { pendingMeta = metaOf(pend); localStorage.setItem(STORE_KEY, JSON.stringify({ v: STORE_V, pending: pend, base: published, savedAt: new Date().toISOString() })); }
  else { pendingMeta = {}; localStorage.removeItem(STORE_KEY); }
}
function changed() { save(); refresh(); updatePop(); if (token) { setSync('pending'); scheduleSync(); } else setSync('local'); }

// ---------- three-way merge (base = last synced repo copy, ours = this device, theirs = repo now) ----------
function toMaps(p) {
  const regions = new Map(), cs = new Map(), ph = new Map();
  for (const st of ['visited', 'upcoming']) {
    for (const n of p[st].countries) regions.set('country:' + n, { cmp: st, val: st });
    for (const n of p[st].us_states) regions.set('state:' + n, { cmp: st, val: st });
  }
  for (const c of p.cities) { const v = { name: c.name, region: c.region, country: c.country, lat: c.lat, lon: c.lon, status: c.status }; cs.set(cityKey(v), { cmp: JSON.stringify(v), val: v }); }
  for (const [k, arr] of Object.entries(p.photos)) ph.set(k, { cmp: JSON.stringify(arr.map(x => [photoSrc(k, x), x.caption || ''])), val: arr });
  return { regions, cs, ph };
}
function fromMaps(m) {
  const out = { visited:{countries:[],us_states:[]}, upcoming:{countries:[],us_states:[]}, cities: [], photos: {} };
  for (const [k, { val }] of m.regions) { const [kind, ...rest] = k.split(':'); out[val][kind === 'state' ? 'us_states' : 'countries'].push(rest.join(':')); }
  for (const { val } of m.cs.values()) out.cities.push(val);
  for (const [k, { val }] of m.ph) out.photos[k] = val.slice(0, MAX_PHOTOS);
  return canon(out);
}
function merge3(base, ours, theirs) {
  const b = toMaps(base), o = toMaps(ours), t = toMaps(theirs), m = {};
  for (const cat of ['regions', 'cs', 'ph']) {
    m[cat] = new Map();
    for (const k of new Set([...b[cat].keys(), ...o[cat].keys(), ...t[cat].keys()])) {
      const bv = b[cat].get(k), ov = o[cat].get(k), tv = t[cat].get(k);
      const pick = (ov?.cmp === bv?.cmp) ? tv : ov;   // unchanged here -> take repo; changed here -> keep ours
      if (pick) m[cat].set(k, pick);
    }
  }
  return fromMaps(m);
}
function countChanges(a, b) {
  const x = toMaps(a), y = toMaps(b); let n = 0;
  for (const cat of ['regions', 'cs', 'ph']) for (const k of new Set([...x[cat].keys(), ...y[cat].keys()])) if (x[cat].get(k)?.cmp !== y[cat].get(k)?.cmp) n++;
  return n;
}
const publicForm = p => { const c = JSON.parse(JSON.stringify(p)); for (const [k, arr] of Object.entries(c.photos)) c.photos[k] = arr.map(x => ({ src: photoSrc(k, x), caption: x.caption || '' })); return canon(c); };

// ---------- GitHub autosave (fine-grained token stored on this device only) ----------
const GH = { owner: 'rohinlengade', repo: 'travel-globe', branch: 'main' };
const RAW = `https://raw.githubusercontent.com/${GH.owner}/${GH.repo}/${GH.branch}/`;
const TOKEN_KEY = 'travelglobe.gh.v1';
const tokenRec = (() => { try { return JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null') || {}; } catch (e) { return {}; } })();
let token = tokenRec.token || null, authScheme = tokenRec.scheme === 'token' ? 'token' : 'Bearer';
// pasted text -> bare token: drops spaces/newlines/zero-width characters and a leading "Bearer"/"token"/quotes
const cleanToken = raw => { const m = String(raw || '').replace(/[\s\u200b-\u200d\u2060\ufeff"'`]/g, '').match(/(github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})/); return m ? m[1] : ''; };
let syncState = 'local', syncTimer = null, syncing = false, syncAgain = false, retryDelay = 5000, savedAt = 0;
const API = (p) => `/repos/${GH.owner}/${GH.repo}${p}`;
async function gh(path, opts = {}, tok = token, scheme = authScheme) {
  let r;
  try {
    r = await fetch('https://api.github.com' + path, { method: opts.method || 'GET', body: opts.body, cache: 'no-store',
      headers: { Authorization: `${scheme} ${tok}`, Accept: opts.accept || 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
  } catch (e) { const err = new Error('network'); err.offline = true; throw err; }
  if (!r.ok) {
    const err = new Error(`GitHub ${r.status}`); err.status = r.status;
    err.remaining = r.headers.get('x-ratelimit-remaining'); err.reset = r.headers.get('x-ratelimit-reset'); err.retryAfter = r.headers.get('retry-after');
    try { err.msg = (await r.json()).message || ''; } catch (e) { err.msg = ''; }
    throw err;
  }
  if (opts.raw) return r.text();
  return r.status === 204 ? null : r.json();
}
// Newest committed places.json, bypassing GitHub Pages (whose builds lag or fail after rapid commits).
// Returns the parsed object, {} if the file doesn't exist yet, or null if nothing could be read.
async function fetchRemote() {
  const J = async r => { if (r.status === 404) return {}; if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
  const tries = [];
  if (token) tries.push(async () => { try { return JSON.parse(await gh(API(`/contents/places.json?ref=${GH.branch}`), { accept: 'application/vnd.github.raw+json', raw: true })); } catch (e) { if (e.status === 404) return {}; throw e; } });
  tries.push(() => fetch(`${RAW}places.json?t=${Date.now()}`, { cache: 'no-store' }).then(J));                       // raw CDN, unique URL = always fresh, no rate limit
  tries.push(() => fetch(`https://api.github.com${API(`/contents/places.json?ref=${GH.branch}`)}`, { cache: 'no-store', headers: { Accept: 'application/vnd.github.raw+json' } }).then(J)); // unauthenticated API (60/h/IP)
  // the Pages copy is only a last resort for a first visit: it can be many minutes (or failed builds) behind, so never prefer it over what we last read from GitHub
  tries.push(() => { if (readRemoteCache()) throw new Error('using last copy read from GitHub'); return fetch('places.json?t=' + Date.now(), { cache: 'no-store' }).then(J); });
  for (const t of tries) { try { return await t(); } catch (e) { console.warn('places.json source failed:', e.message); } }
  return null;
}
// pick up what other devices saved: on load, when the tab comes back, and after being offline
let lastRemoteCheck = Date.now(), refreshing = false, remoteRetryT = null;
async function refreshRemote(force = false) {
  if (refreshing || syncing || !published) return;
  if (!force && Date.now() - lastRemoteCheck < 20000) return;
  if (!phModal.classList.contains('hidden') || !lb.classList.contains('hidden') || !ghModal.classList.contains('hidden') || !$('#pendModal').classList.contains('hidden')) return;
  if (addOpen && document.activeElement === $('#popQ')) return;
  refreshing = true; lastRemoteCheck = Date.now();
  try {
    const raw = await fetchRemote();
    if (!raw) { remoteOk = false; if (token) setSync('offline'); scheduleRemoteRetry(); return; }
    const fresh = canon(normalize(raw)); writeRemoteCache(fresh);
    const was = remoteOk; remoteOk = true;
    if (pretty(fresh) !== pretty(published)) {
      const ours = canon(normalize(serialize(true), true));
      const merged = merge3(published, ours, fresh);
      published = fresh;
      await applyPlaces(merged); save(); refresh(); if (selected) updatePop();
      if (token && isDirty()) { setSync('pending'); scheduleSync(800); } else setSync(token ? 'saved' : 'local');
      toast('Updated from GitHub');
    } else if (!was) { published = fresh; if (token && isDirty()) scheduleSync(800); setSync(token ? 'saved' : 'local'); }
  } finally { refreshing = false; }
}
function scheduleRemoteRetry() { clearTimeout(remoteRetryT); remoteRetryT = setTimeout(() => refreshRemote(true), 15000); }
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshRemote(); });
addEventListener('focus', () => refreshRemote());
addEventListener('pageshow', e => { if (e.persisted) refreshRemote(true); });
addEventListener('online', () => refreshRemote(true));
setInterval(() => { if (!document.hidden) refreshRemote(); }, 120000);
function scheduleSync(ms = 3500) {
  if (!token) return;
  clearTimeout(syncTimer); syncTimer = setTimeout(runSync, ms);
}
async function runSync() {
  if (!token) return;
  if (syncing) { syncAgain = true; return; }
  if (!remoteOk) { setSync('offline'); scheduleRemoteRetry(); return; }
  if (!isDirty()) { setSync('saved'); return; }
  syncing = true; setSync('saving');
  try { await pushOnce(); retryDelay = 5000; }
  catch (e) {
    const rate = (e.status === 403 || e.status === 429) && (e.remaining === '0' || e.retryAfter);
    if (e.status === 401 || (e.status === 403 && !rate) || e.status === 404) { setSync('auth'); console.warn('GitHub save refused:', e.status, e.msg); }
    else {
      let wait = retryDelay;
      if (rate) wait = e.retryAfter ? +e.retryAfter * 1000 : Math.max(5000, (+e.reset || 0) * 1000 - Date.now() + 1000);
      wait = Math.min(wait, 15 * 60000);
      setSync('offline'); console.warn('GitHub save will retry in', Math.round(wait / 1000), 's:', e.message);
      clearTimeout(syncTimer); syncTimer = setTimeout(runSync, wait);
      retryDelay = Math.min(retryDelay * 2, 5 * 60000);
    }
  } finally {
    syncing = false;
    if (syncAgain) { syncAgain = false; scheduleSync(1200); }
  }
}
const b64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
async function pushOnce() {
  for (let attempt = 0; attempt < 4; attempt++) {
    const head = (await gh(API(`/git/ref/heads/${GH.branch}`))).object.sha;
    const baseTree = (await gh(API(`/git/commits/${head}`))).tree.sha;
    const tree = await gh(API(`/git/trees/${baseTree}?recursive=1`));
    const existing = new Set(tree.tree.filter(e => e.type === 'blob').map(e => e.path));
    let theirsRaw = {};
    if (existing.has('places.json')) theirsRaw = JSON.parse(await gh(API(`/contents/places.json?ref=${head}`), { accept: 'application/vnd.github.raw+json', raw: true }));
    const theirs = canon(normalize(theirsRaw));
    const snap = pretty(serialize(true));
    const ours = canon(normalize(JSON.parse(snap), true));
    const merged = merge3(published, ours, theirs);
    const pub = publicForm(merged);
    const json = pretty(pub);
    const entries = [];
    if (json !== pretty(theirs) || !existing.has('places.json')) entries.push({ path: 'places.json', mode: '100644', type: 'blob', content: json });
    const refd = new Set(Object.values(pub.photos).flat().map(x => x.src));
    for (const [k, arr] of Object.entries(merged.photos)) for (const x of arr) {
      if (!x.id) continue;
      const path = photoSrc(k, x); if (existing.has(path)) continue;
      const blob = await idb.get(x.id).catch(() => null); if (!blob) continue;
      const sha = (await gh(API('/git/blobs'), { method: 'POST', body: JSON.stringify({ content: await b64(blob), encoding: 'base64' }) })).sha;
      entries.push({ path, mode: '100644', type: 'blob', sha });
    }
    const before = new Set([...Object.values(theirs.photos), ...Object.values(published.photos)].flat().map(x => x.src).filter(Boolean));
    for (const p of before) if (!refd.has(p) && existing.has(p) && p.startsWith('photos/')) entries.push({ path: p, mode: '100644', type: 'blob', sha: null });
    if (entries.length) {
      const n = Math.max(1, countChanges(theirs, pub));
      const nt = await gh(API('/git/trees'), { method: 'POST', body: JSON.stringify({ base_tree: baseTree, tree: entries }) });
      const c = await gh(API('/git/commits'), { method: 'POST', body: JSON.stringify({ message: `Update places (${n} change${n > 1 ? 's' : ''})`, tree: nt.sha, parents: [head] }) });
      try { await gh(API(`/git/refs/heads/${GH.branch}`), { method: 'PATCH', body: JSON.stringify({ sha: c.sha, force: false }) }); }
      catch (e) { if (e.status === 422 || e.status === 409) { await new Promise(r => setTimeout(r, 400 * (attempt + 1))); continue; } throw e; }
    }
    published = canon(pub);
    const now = pretty(serialize(true));
    if (now === snap) { if (pretty(merged) !== pretty(ours)) await applyPlaces(merged); }
    else await applyPlaces(merge3(ours, canon(normalize(JSON.parse(now), true)), merged)); // edits made while saving
    save(); refresh(); updatePop();
    if (isDirty()) { setSync('pending'); scheduleSync(1200); } else { savedAt = Date.now(); setSync('saved'); }
    return;
  }
  const e = new Error('ref kept moving'); throw e;
}
function setSync(st) {
  syncState = st;
  const el = $('#syncChip'); if (!el) return;
  const map = {
    local: ['Not connected · saved on this device', 'n'], pending: ['Unsaved changes', 'u'], saving: ['Saving…', 'u pulse'],
    saved: ['Saved', 'v'], offline: ['Offline · will retry', 'u'], auth: ['GitHub token problem · reconnect', 'x'],
  };
  const [txt, dot] = map[st] || map.local;
  el.innerHTML = `<i class="dot ${dot}"></i><span>${txt}</span>`;
  el.dataset.state = st;
  const show = editing || st === 'saving' || st === 'offline' || st === 'auth' || st === 'pending' || (st === 'local' && isDirty()) || (st === 'saved' && Date.now() - savedAt < 4000);
  el.classList.toggle('hidden', !show);
  if (st === 'saved' && !editing) setTimeout(() => { if (syncState === 'saved' && !editing) el.classList.add('hidden'); }, 4200);
}
addEventListener('online', () => { if (token && isDirty()) scheduleSync(500); });
addEventListener('beforeunload', e => { if (token && (syncing || isDirty())) { e.preventDefault(); e.returnValue = ''; } });
// published photos may not be on Pages yet right after a save: fall back to the raw file on GitHub
document.addEventListener('error', e => {
  const img = e.target; if (!(img instanceof HTMLImageElement) || img.dataset.rawTried) return;
  const m = (img.getAttribute('src') || '').match(/(?:^|\/)(photos\/.+)$/); if (!m || img.src.startsWith(RAW)) return;
  img.dataset.rawTried = '1'; img.src = RAW + m[1];
}, true);

function setRegionStatus(f, st) {
  if (st === 'clear') status.delete(f.id); else { status.delete(f.id); status.set(f.id, st); }
}
function promoteRegion(c) { // a city marks its region too, never downgrading
  const f = regionOfCity(c); if (!f) return;
  const cur = status.get(f.id);
  if (!cur || RANK[c.status] > RANK[cur]) setRegionStatus(f, c.status);
}
function setStatus(p, st) {
  if (p.type === 'region') setRegionStatus(p.f, st);
  else {
    if (st === 'clear') return removeCity(p.key, p);
    else {
      const c = cities.get(p.key) || { ...p.c, key: p.key };
      c.status = st; cities.set(p.key, c); p.c = c; p.pending = false; promoteRegion(c);
    }
  }
  changed();
}

function removeCity(key, p) {
  const c = cities.get(key); if (!c) return;
  const ph = photos.get(key) || [];
  if (ph.length && !confirm(`Remove ${c.name} and its ${ph.length} photo${ph.length > 1 ? 's' : ''}?`)) return;
  for (const x of ph) if (x.id) { try { URL.revokeObjectURL(x.url); } catch (e) {} idb.del(x.id).catch(() => {}); }
  photos.delete(key); cities.delete(key); if (p) p.pending = true;
  changed();
}

// ---------- IndexedDB for local photos ----------
const idb = (() => {
  let dbp;
  const db = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('travelglobe', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('photos');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => { const d = await db(); return new Promise((res, rej) => { const t = d.transaction('photos', mode); const q = fn(t.objectStore('photos')); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); }); };
  return { put: (k, v) => tx('readwrite', s => s.put(v, k)), get: k => tx('readonly', s => s.get(k)), del: k => tx('readwrite', s => s.delete(k)), keys: () => tx('readonly', s => s.getAllKeys()) };
})();
async function gcPhotos() {
  try {
    const used = new Set(); for (const arr of photos.values()) for (const x of arr) if (x.id) used.add(x.id);
    for (const k of await idb.keys()) if (!used.has(k)) await idb.del(k);
  } catch (e) { /* private mode etc. */ }
}

// ---------- cities dataset (lazy) ----------
let cityData = null, cityLoading = null;
function loadCities() {
  if (cityData) return Promise.resolve(cityData);
  return cityLoading || (cityLoading = fetch('data/cities.json').then(r => r.json()).then(d => {
    d.n = d.d.map(r => norm(r[0])); cityData = d; return d;
  }).catch(e => { cityLoading = null; console.warn('cities.json failed', e); toast('Could not load cities'); return null; }));
}
const cityFromRow = r => { const c = { name: r[0], region: cityData.a[r[1]], country: cityData.c[r[2]], lat: r[3], lon: r[4], pop: r[5] }; c.key = cityKey(c); return c; };

// ---------- layout & render ----------
function resize() {
  W = innerWidth; H = innerHeight; DPR = Math.min(devicePixelRatio || 1, 2);
  for (const c of [canvas, starsCv]) { c.width = Math.round(W * DPR); c.height = Math.round(H * DPR); }
  if (isPhone()) { R0 = Math.min(W * 0.6, H * 0.33); CX = W / 2; CY = H * 0.47; }
  else { R0 = Math.min(W * 0.4, H * 0.6); CX = W / 2; CY = H * 0.68; }
  drawStars(); dirty = true;
}
function drawStars() {
  const c = starsCv.getContext('2d'); c.setTransform(DPR, 0, 0, DPR, 0, 0); c.clearRect(0, 0, W, H);
  const rnd = d3.randomLcg(42), n = Math.round(W * H / 5200);
  for (let i = 0; i < n; i++) { c.globalAlpha = rnd() * 0.5 + 0.08; c.fillStyle = '#fff'; c.beginPath(); c.arc(rnd() * W, rnd() * H, rnd() * 1.05 + 0.2, 0, 7); c.fill(); }
}
const R = () => R0 * zoom;
const center = () => [-rot[0], -rot[1]];
const onFront = (ll, m = 0) => d3.geoDistance(ll, center()) < Math.PI / 2 - m;
const showSt = st => filter === 'all' || filter === st;
function visiblePins() {
  const out = [];
  const list = [...cities.values()].filter(c => showSt(c.status)).map(c => ({ c, st: c.status }));
  if (selected && selected.type === 'city' && selected.pending) list.push({ c: selected.c, st: 'pending' });
  for (const p of list) { const ll = [p.c.lon, p.c.lat]; if (onFront(ll, 0.02)) { const [x, y] = proj(ll); out.push({ ...p, x, y }); } }
  return out;
}
let timeOffset = 0; // minutes, from the time scrubber
const simNow = () => new Date(Date.now() + timeOffset * 60000);
function sunView() {
  const [lon, lat] = d3.geoRotation(rot)(Earth.subsolar(simNow()));
  const l = lon * Math.PI / 180, p = lat * Math.PI / 180;
  return [Math.cos(p) * Math.sin(l), Math.sin(p), Math.cos(p) * Math.cos(l)];
}
function render() {
  const t0 = performance.now();
  const lo = (interacting || anim || autoSpin()) && hiCost > 14;
  proj.scale(R()).translate([CX, CY]).rotate(rot);
  const real = Earth.ok && Earth.ready;
  if (Earth.ok) Earth.render({ w: canvas.width, h: canvas.height, cx: CX * DPR, cy: CY * DPR, r: R() * DPR, rot, sun: sunView() });
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.clearRect(0, 0, W, H);
  const r = R();
  let g;
  if (!real) { // flat fallback (no WebGL2, or textures still loading)
    g = ctx.createRadialGradient(CX, CY, r * 0.96, CX, CY, r * 1.22);
    g.addColorStop(0, 'rgba(59,130,246,.38)'); g.addColorStop(0.35, 'rgba(59,130,246,.12)'); g.addColorStop(1, 'rgba(59,130,246,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(CX, CY, r * 1.22, 0, 7); ctx.fill();
    g = ctx.createRadialGradient(CX - r * 0.3, CY - r * 0.35, r * 0.05, CX, CY, r);
    g.addColorStop(0, '#141d31'); g.addColorStop(1, '#0a0e18');
    ctx.fillStyle = g; ctx.beginPath(); path({ type:'Sphere' }); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.04)'; ctx.lineWidth = 0.6; ctx.beginPath(); path(graticule); ctx.stroke();
    ctx.fillStyle = COLORS.land; ctx.beginPath(); path(lo ? loLand : hiLand); ctx.fill();
  }
  // borders first (subtle on imagery), then marked places on top
  ctx.lineWidth = real ? 0.55 : 0.6; ctx.strokeStyle = real ? 'rgba(255,255,255,.2)' : COLORS.border;
  ctx.beginPath(); path(lo ? loBorders : hiBorders); ctx.stroke();
  ctx.lineWidth = 0.5; ctx.strokeStyle = real ? 'rgba(255,255,255,.13)' : 'rgba(8,11,19,.85)'; ctx.beginPath(); path(stateBorders); ctx.stroke();
  for (const st of ['visited', 'upcoming']) {
    if (!showSt(st)) continue;
    ctx.beginPath(); let any = false;
    for (const [id, s] of status) if (s === st) { path(byId.get(id).geo); any = true; }
    if (!any) continue;
    if (real) {
      ctx.fillStyle = `rgba(${RGB[st]},.34)`; ctx.fill();
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(4,8,16,.45)'; ctx.stroke();
      ctx.lineWidth = 1.5; ctx.strokeStyle = `rgba(${RGB[st]},.95)`; ctx.stroke();
    } else { ctx.fillStyle = COLORS[st]; ctx.fill(); }
  }
  if (hover && hover.type === 'region') { ctx.beginPath(); path(hover.f.geo); ctx.fillStyle = 'rgba(255,255,255,.14)'; ctx.fill(); if (real) { ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.stroke(); } }
  if (selected && selected.type === 'region') { ctx.beginPath(); path(selected.f.geo); ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.strokeStyle = '#fff'; ctx.stroke(); }
  if (!real) {
    g = ctx.createRadialGradient(CX - r * 0.35, CY - r * 0.4, r * 0.3, CX, CY, r * 1.02);
    g.addColorStop(0.55, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.5)');
    ctx.fillStyle = g; ctx.beginPath(); path({ type:'Sphere' }); ctx.fill();
    ctx.strokeStyle = 'rgba(120,170,255,.22)'; ctx.lineWidth = 1; ctx.beginPath(); path({ type:'Sphere' }); ctx.stroke();
  }
  // city pins
  const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 600);
  for (const p of visiblePins()) {
    const rgb = RGB[p.st], sel = selected && selected.type === 'city' && selected.key === (p.c.key || cityKey(p.c));
    const hov = hover && hover.type === 'city' && hover.key === p.c.key;
    const gr = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, 14 + pulse * 3);
    gr.addColorStop(0, `rgba(${rgb},.6)`); gr.addColorStop(0.45, `rgba(${rgb},.18)`); gr.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(p.x, p.y, 17, 0, 7); ctx.fill();
    const rr = sel || hov ? 5 : 4;
    ctx.beginPath(); ctx.arc(p.x, p.y, rr + 2.2, 0, 7); ctx.fillStyle = 'rgba(6,8,13,.75)'; ctx.fill();
    ctx.beginPath(); ctx.arc(p.x, p.y, rr, 0, 7); ctx.fillStyle = `rgb(${rgb})`; ctx.fill();
    ctx.lineWidth = 1.3; ctx.strokeStyle = '#fff'; ctx.stroke();
    if (sel) { ctx.beginPath(); ctx.arc(p.x, p.y, 10, 0, 7); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.4; ctx.stroke(); }
  }
  if (!lo) hiCost = 0.7 * hiCost + 0.3 * (performance.now() - t0);
  positionPop();
}
// sky / UI tint follows the viewer's local time (deep space at night, a bluer hint by day)
const mixc = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
function updateSky() {
  const d = simNow(), h = d.getHours() + d.getMinutes() / 60;
  const x = Math.cos((h - 12.5) / 12 * Math.PI);            // ~sun altitude proxy, -1..1
  const day = Math.max(0, Math.min(1, (x + 0.2) / 0.6));
  const tw = Math.exp(-Math.pow(x / 0.22, 2));
  const c1 = mixc([15, 20, 34], [22, 40, 78], day), c2 = mixc([6, 8, 13], [8, 14, 32], day);
  document.body.style.background = `radial-gradient(ellipse at 50% 110%, rgba(255,140,80,${(0.13 * tw).toFixed(3)}) 0%, rgba(255,140,80,0) 45%), radial-gradient(ellipse at 50% 60%, rgb(${c1}) 0%, rgb(${c2}) 65%)`;
  starsCv.style.opacity = (1 - 0.55 * day).toFixed(2);
  document.documentElement.style.setProperty('--glass', `rgba(${mixc([16, 20, 30], [18, 28, 50], day)},.58)`);
  const icon = day > 0.5 ? '☀' : tw > 0.5 ? '◐' : '☾';
  $('#clockBtn').innerHTML = `<span class="ic">${icon}</span>${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${timeOffset ? `<em>${timeOffset > 0 ? '+' : '−'}${fmtOff(Math.abs(timeOffset))}</em>` : '<i class="live"></i>'}`;
}
const fmtOff = m => (m >= 60 ? Math.floor(m / 60) + 'h' : '') + (m % 60 ? (m % 60) + 'm' : '');
function autoSpin() { return !editing && !selected && !hover && !anim && !interacting && performance.now() - lastInteract > 6000 && !document.querySelector('.modal:not(.hidden),.lightbox:not(.hidden)'); }
let lastT = performance.now(), lastPinDraw = 0;
function frame(t) {
  const dt = Math.min(64, t - lastT); lastT = t;
  if (anim) {
    const k = Math.min(1, (t - anim.t0) / anim.dur), e = d3.easeCubicInOut(k);
    rot = anim.ir(e); zoom = anim.iz(e); dirty = true;
    if (k >= 1) { anim = null; if (animDone) { const f = animDone; animDone = null; f(); } }
  } else if (autoSpin() && !document.hidden) { rot = [rot[0] + dt * 0.004, rot[1], 0]; dirty = true; }
  if (cities.size && t - lastPinDraw > 50 && !document.hidden) { lastPinDraw = t; dirty = true; } // gentle pin pulse
  if (dirty) { dirty = false; render(); }
  requestAnimationFrame(frame);
}
function flyTo(ll, small, done) {
  const [lon, lat] = ll;
  const targetY = isPhone() ? H * 0.38 : H * 0.42;
  const z = Math.max(zoom, small ? 1.7 : 1.15);
  const s = Math.max(-0.85, Math.min(0.85, (CY - targetY) / (R0 * z)));
  const delta = Math.asin(s) * 180 / Math.PI;
  let tl = -lon; while (tl - rot[0] > 180) tl -= 360; while (tl - rot[0] < -180) tl += 360;
  const tphi = Math.max(-90, Math.min(90, -(lat - delta)));
  anim = { t0: performance.now(), dur: 1100, ir: d3.interpolate([rot[0], rot[1], 0], [tl, tphi, 0]), iz: d3.interpolate(zoom, z) };
  animDone = done || null; lastInteract = performance.now();
}

// ---------- hit testing ----------
function hitPin(x, y) {
  let best = null, bd = 10;
  for (const p of visiblePins()) { const d = Math.hypot(p.x - x, p.y - y); if (d < bd) { bd = d; best = p; } }
  return best ? (cities.get(best.c.key) ? cityPlace(cities.get(best.c.key)) : selected) : null;
}
function hitRegion(x, y) {
  const ll = proj.invert([x, y]);
  if (!ll || !onFront(ll, 0.005) || Math.hypot(x - CX, y - CY) > R()) return null;
  const inB = (b, [lon, lat]) => {
    if (lat < b[0][1] - 0.01 || lat > b[1][1] + 0.01) return false;
    if (b[0][0] <= b[1][0]) return lon >= b[0][0] - 0.01 && lon <= b[1][0] + 0.01;
    return lon >= b[0][0] || lon <= b[1][0];
  };
  for (const kind of ['state', 'country'])
    for (const f of features) if (f.kind === kind && inB(f.bbox, ll) && d3.geoContains(f.geo, ll)) return f;
  return null;
}
function hit(x, y) { const p = hitPin(x, y); if (p) return p; const f = hitRegion(x, y); return f ? regionPlace(f) : null; }

// ---------- pointer / zoom ----------
const pointers = new Map(); let downAt = null, moved = false, pinch = null;
canvas.addEventListener('pointerdown', e => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  interacting = true; anim = null; lastInteract = performance.now();
  if (pointers.size === 1) { downAt = { x: e.clientX, y: e.clientY }; moved = false; }
  if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: zoom }; moved = true; }
});
canvas.addEventListener('pointermove', e => {
  const p = pointers.get(e.pointerId);
  if (!p) { if (e.pointerType === 'mouse') onHover(e); return; }
  if (pinch && pointers.size === 2) {
    p.x = e.clientX; p.y = e.clientY;
    const [a, b] = [...pointers.values()];
    zoom = clampZ(pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d); dirty = true; return;
  }
  const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
  if (!moved && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 5) { moved = true; canvas.classList.add('dragging'); hideTip(); }
  if (moved) { const k = 180 / Math.PI / R(); rot = [rot[0] + dx * k, Math.max(-89, Math.min(89, rot[1] - dy * k)), 0]; dirty = true; }
});
function endPointer(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinch = null;
  if (pointers.size === 0) {
    interacting = false; canvas.classList.remove('dragging'); dirty = true; lastInteract = performance.now();
    if (!moved && e.type === 'pointerup') onClick(e.clientX, e.clientY);
  }
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && !pointers.size) { hover = null; hideTip(); dirty = true; } });
canvas.addEventListener('wheel', e => { e.preventDefault(); zoom = clampZ(zoom * Math.exp(-e.deltaY * 0.0015)); dirty = true; lastInteract = performance.now(); anim = null; }, { passive: false });
const clampZ = z => Math.max(0.6, Math.min(12, z));

const tip = $('#tooltip');
function onHover(e) {
  const p = hit(e.clientX, e.clientY);
  if (!sameKey(p, hover)) { hover = p; dirty = true; }
  canvas.classList.toggle('pointer', !!p);
  if (!p) return hideTip();
  const st = placeStatus(p), ph = photos.get(p.key);
  let extra = '';
  if (p.type === 'region') {
    const cs = citiesIn(p.f);
    if (cs.length) extra = `<small>${cs.length} ${cs.length === 1 ? 'city' : 'cities'}: ${esc(cs.slice(0, 6).map(c => c.name).join(', '))}${cs.length > 6 ? ' +' + (cs.length - 6) + ' more' : ''}</small>`;
  }
  if (ph) extra += `<small>${ph.length} photo${ph.length > 1 ? 's' : ''}</small>`;
  const sub = subLabel(p);
  tip.innerHTML = `${ph ? `<img class="tcov" src="${esc(ph[0].url)}" alt="">` : ''}${st ? `<i class="dot ${st[0]}"></i>` : ''}<div class="tc"><span>${esc(p.name)} <em>${sub ? esc(sub) + ' · ' : ''}${st ? cap(st) : 'Not yet'}</em></span>${extra}</div>`;
  tip.style.left = e.clientX + 'px'; tip.style.top = e.clientY + 'px';
  tip.classList.remove('hidden');
}
function hideTip() { tip.classList.add('hidden'); }
function onClick(x, y) {
  const p = hit(x, y);
  closeFloating();
  if (!p) { closePop(); return; }
  if (p.type === 'region') { p.anchor = proj.invert([x, y]); }
  openPop(p);
}

// ---------- popover ----------
const pop = $('#pop');
function openPop(p) {
  selected = p; if (!p.anchor) p.anchor = placeAnchor(p);
  dirty = true; hideTip();
  pop.classList.remove('hidden'); pop.style.animation = 'none'; void pop.offsetWidth; pop.style.animation = '';
  updatePop();
}
function updatePop() {
  if (!selected) return;
  const p = selected, st = placeStatus(p), ph = photos.get(p.key) || [];
  pop.classList.toggle('editing', editing);
  const sub = p.type === 'city' ? (p.c.region || p.c.country) : (p.f.kind === 'state' ? 'US state' : '');
  $('#popName').innerHTML = esc(p.name) + (sub ? `<em>${esc(sub)}</em>` : '') + (!editing ? `<em>· ${st ? cap(st) : 'Not yet'}</em>` : '');
  pop.querySelectorAll('[data-set]').forEach(b => b.classList.toggle('on', b.dataset.set === st));
  $('#popClear').textContent = p.type === 'city' ? 'Remove' : 'Clear';
  const pf = popRegion(p);
  $('#popCity').classList.toggle('hidden', !pf);
  $('#popCity').classList.toggle('on', addOpen);
  if (!editing && addOpen) addOpen = false;
  renderPopCities(); renderPopAdd();
  $('#popPhotos').textContent = `▣ Photos${ph.length ? ' ' + ph.length : ''}`;
  $('#popPhotos').disabled = p.type === 'city' && p.pending;
  const cov = $('#popCover');
  if (ph.length) { cov.src = ph[0].url; cov.classList.remove('hidden'); } else cov.classList.add('hidden');
  const gal = $('#popGallery');
  gal.textContent = `Photos ${ph.length} ›`; gal.classList.toggle('hidden', !ph.length);
  $('#popEdit').classList.toggle('hidden', !!ph.length);
}
function closePop() { selected = null; addOpen = false; pop.classList.add('hidden'); dirty = true; }

// ----- cities inside a state/country pill: list, per-city toggle/remove, inline multi-add -----
let addOpen = false, addAct = 0, addMatches = [], lastAdded = null;
const popRegion = p => !p ? null : p.type === 'region' ? p.f : regionOfCity(p.c);
function renderPopCities() {
  const f = popRegion(selected), box = $('#popCities');
  const cs = f ? citiesIn(f).sort((a, b) => a.name.localeCompare(b.name)) : [];
  box.classList.toggle('hidden', !cs.length);
  const keep = box.scrollTop;
  box.innerHTML = cs.map(c => {
    const n = (photos.get(c.key) || []).length, sel = selected.type === 'city' && selected.key === c.key;
    return `<div class="cchip${sel ? ' sel' : ''}${c.key === lastAdded ? ' new' : ''}" data-k="${esc(c.key)}"><i class="dot ${c.status[0]}"></i><span class="cn">${esc(c.name)}</span>`
      + `<span class="cseg ed"><button data-cs="visited" class="${c.status === 'visited' ? 'on' : ''}" title="Visited" aria-label="Mark ${esc(c.name)} visited"><i class="dot v"></i></button><button data-cs="upcoming" class="${c.status === 'upcoming' ? 'on' : ''}" title="Upcoming" aria-label="Mark ${esc(c.name)} upcoming"><i class="dot u"></i></button></span>`
      + (editing || n ? `<button class="cph" data-cph title="Photos">▣${n ? ' ' + n : ''}</button>` : '')
      + `<button class="cx ed" data-cx title="Remove ${esc(c.name)}" aria-label="Remove ${esc(c.name)}">✕</button></div>`;
  }).join('');
  box.scrollTop = keep;
  const fresh = box.querySelector('.cchip.new'); if (fresh) { fresh.scrollIntoView({ block: 'nearest' }); lastAdded = null; }
  pop.classList.toggle('tall', !!cs.length || addOpen);
}
function renderPopAdd() {
  const on = addOpen && editing && !!popRegion(selected);
  $('#popAdd').classList.toggle('hidden', !on);
  pop.classList.toggle('adding', on);
  if (on) { $('#popQ').placeholder = `Add a city in ${popRegion(selected).name}…`; renderPopResults(); }
  pop.classList.toggle('tall', on || !$('#popCities').classList.contains('hidden'));
}
function renderPopResults() {
  const f = popRegion(selected), el = $('#popRes'); if (!f) return;
  const s = norm($('#popQ').value.trim());
  addMatches = cityMatches(s, 60, f).filter(c => !cities.has(c.key)).slice(0, 30);
  addAct = Math.min(addAct, Math.max(0, addMatches.length - 1));
  if (!cityData) el.innerHTML = '<div class="empty">Loading cities…</div>';
  else if (!addMatches.length) el.innerHTML = `<div class="empty">${s ? 'No match' : 'No more cities in the list'}</div>`;
  else el.innerHTML = addMatches.map((c, i) => `<button data-i="${i}" class="${i === addAct ? 'act' : ''}"><span>${esc(c.name)}</span><em>${esc(f.kind === 'country' ? c.region : '')}</em><b>＋</b></button>`).join('');
}
function openAdd() {
  if (!editing) setEditing(true);
  addOpen = true; addAct = 0; $('#popQ').value = '';
  loadCities().then(() => { if (addOpen) renderPopResults(); });
  updatePop(); positionPop(); $('#popQ').focus({ preventScroll: true });
}
function closeAdd() { addOpen = false; updatePop(); }
function addCityAt(i) {
  const c = addMatches[i], f = popRegion(selected); if (!c || !f) return;
  lastAdded = c.key;
  setStatus(cityPlace(c), status.get(f.id) || 'visited');   // new cities follow the region's status; toggle on the chip
  $('#popQ').value = ''; addAct = 0; renderPopResults(); $('#popQ').focus({ preventScroll: true });
}
$('#popQ').addEventListener('input', () => { addAct = 0; renderPopResults(); });
$('#popQ').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!addMatches.length) return; addAct = (addAct + (e.key === 'ArrowDown' ? 1 : -1) + addMatches.length) % addMatches.length; renderPopResults(); $('#popRes .act')?.scrollIntoView({ block: 'nearest' }); }
  else if (e.key === 'Enter') { e.preventDefault(); addCityAt(addAct); }
  else if (e.key === 'Escape') { e.stopPropagation(); closeAdd(); }
});
$('#popRes').addEventListener('click', e => { const b = e.target.closest('button[data-i]'); if (b) addCityAt(+b.dataset.i); });
$('#popDone').addEventListener('click', closeAdd);
function positionPop() {
  if (!selected || !selected.anchor) return;
  const vis = onFront(selected.anchor, 0.03);
  const [x, y] = proj(selected.anchor);
  pop.style.visibility = vis ? 'visible' : 'hidden';
  const w = pop.offsetWidth || 300;
  pop.style.left = Math.max(w / 2 + 8, Math.min(W - w / 2 - 8, x)) + 'px';
  pop.style.top = Math.max(pop.offsetHeight + 26, y - (selected.type === 'city' ? 6 : 0)) + 'px';
  if (isPhone() && addOpen) { pop.style.left = W / 2 + 'px'; pop.style.top = (pop.offsetHeight + 86) + 'px'; pop.style.visibility = 'visible'; }
}
pop.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || !selected) return;
  const chip = b.closest('.cchip');
  if (chip) {
    const c = cities.get(chip.dataset.k); if (!c) return;
    if (b.dataset.cs) return setStatus(cityPlace(c), b.dataset.cs);
    if (b.hasAttribute('data-cx')) return removeCity(c.key, selected.type === 'city' && selected.key === c.key ? selected : null);
    if (b.hasAttribute('data-cph')) return editing ? openPhotos(cityPlace(c)) : openLightbox(cityPlace(c), 0);
    return;
  }
  if (b.id === 'popDone' || b.closest('#popAdd')) return;
  if (b.id === 'popEdit') return setEditing(true);
  if (b.id === 'popCity') return addOpen ? closeAdd() : openAdd();
  if (b.id === 'popPhotos') return openPhotos(selected);
  if (b.id === 'popGallery') return openLightbox(selected, 0);
  if (b.dataset.set) setStatus(selected, b.dataset.set);
});
$('#popCover').addEventListener('click', () => selected && openLightbox(selected, 0));

// ---------- UI ----------
const hint = $('#hint');
function setEditing(on) {
  editing = on; $('#editBtn').setAttribute('aria-pressed', on); setSync(syncState); $('#exportBtn').classList.toggle('hidden', !(isDirty() && !token) && !editing);
  hint.classList.toggle('edit', on);
  if (on) loadCities();
  updateHint(); updatePop(); dirty = true;
}
function updateHint() {
  const touch = matchMedia('(pointer:coarse)').matches;
  hint.textContent = editing ? 'Editing · tap a country or state (＋ City adds as many cities as you like), or search'
    : (status.size || cities.size) ? (touch ? 'Drag to spin · pinch to zoom · tap a place' : 'Drag to spin · scroll to zoom · click a place')
    : 'Turn on Edit, then tap the places you’ve been';
}
$('#editBtn').addEventListener('click', () => setEditing(!editing));
document.querySelectorAll('.legend button').forEach(b => b.addEventListener('click', () => {
  filter = b.dataset.filter;
  document.querySelectorAll('.legend button').forEach(x => x.classList.toggle('on', x === b));
  dirty = true;
}));

function refresh() {
  let vc = 0, vs = 0, up = 0, cv = 0, anyUs = false; const upList = [];
  for (const [id, st] of status) {
    const f = byId.get(id);
    if (st === 'upcoming') { up++; upList.push(regionPlace(f)); continue; }
    if (f.kind === 'country') vc++; else { anyUs = true; if (f.name !== 'District of Columbia') vs++; }
  }
  for (const c of cities.values()) { if (c.status === 'visited') cv++; else { up++; upList.push(cityPlace(c)); } }
  if (anyUs) vc++;
  const pct = vc / WORLD_COUNT * 100;
  $('#sCountries').innerHTML = `${vc}<small>/${WORLD_COUNT}</small>`;
  $('#sStates').innerHTML = `${vs}<small>/50</small>`;
  $('#sCities').textContent = cv;
  $('#sUpcoming').textContent = up;
  $('#sPct').innerHTML = `${pct > 0 && pct < 10 ? pct.toFixed(1) : Math.round(pct)}<small>%</small>`;
  const chips = $('#chips'); chips.innerHTML = '';
  if (!upList.length) chips.innerHTML = '<span class="none">No upcoming trips yet</span>';
  const maxChips = isPhone() ? 12 : 3;
  upList.slice(0, maxChips).forEach(p => { const b = document.createElement('button'); b.className = 'chip'; b.textContent = p.name; b.onclick = () => goTo(p); chips.appendChild(b); });
  if (upList.length > maxChips) { const b = document.createElement('button'); b.className = 'chip'; b.textContent = '+' + (upList.length - maxChips); b.onclick = toggleLists; chips.appendChild(b); }
  renderLists();
  $('#exportBtn').classList.toggle('hidden', !(isDirty() && !token) && !editing);
  updateHint(); dirty = true;
}
function renderLists() {
  const cityBtn = (c, withRegion) => `<button class="city" data-city="${esc(c.key)}"><i class="dot ${c.status[0]}"></i>${esc(c.name)}${withRegion ? `<em>${esc(c.region || c.country)}</em>` : ''}</button>`;
  const byName = (a, b) => a.name.localeCompare(b.name);
  const placed = new Set();
  const sec = (title, st) => {
    const regs = [...status].filter(([, s]) => s === st).map(([id]) => byId.get(id)).sort(byName);
    const block = kind => regs.filter(f => f.kind === kind).map(f => {
      // only this section's cities appear under their region; a city with the other status is listed in its own section
      const cs = citiesIn(f).filter(c => c.status === st).sort(byName); cs.forEach(c => placed.add(c.key));
      return `<button data-id="${esc(f.id)}"><i class="dot ${st[0]}"></i>${esc(f.name)}${photos.get(regionKey(f)) ? ' <em style="font-style:normal;color:var(--muted);font-size:11px">▣</em>' : ''}</button>${cs.map(c => cityBtn(c)).join('')}`;
    }).join('');
    const c1 = block('country'), c2 = block('state');
    return { st, title, n: regs.length, html: (c1 ? `<h5>Countries</h5>${c1}` : '') + (c2 ? `<h5>US states</h5>${c2}` : '') };
  };
  const secs = [sec('Visited', 'visited'), sec('Upcoming', 'upcoming')];
  $('#lists').innerHTML = secs.map(s => {
    const all = [...cities.values()].filter(c => c.status === s.st);
    const orphans = all.filter(c => !placed.has(c.key)).sort((a, b) => (a.region + a.name).localeCompare(b.region + b.name));
    const html = s.html + (orphans.length ? `<h5>${s.html ? 'Other cities' : 'Cities'}</h5>${orphans.map(c => cityBtn(c, true)).join('')}` : '');
    return `<div><h4><span>${s.title}</span><span>${s.n + all.length}</span></h4>${html || '<div class="none">Nothing yet</div>'}</div>`;
  }).join('');
}
$('#lists').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.id) goTo(regionPlace(byId.get(b.dataset.id)));
  else if (b.dataset.city) goTo(cityPlace(cities.get(b.dataset.city)));
});
function toggleLists() { const l = $('#lists'); const show = l.classList.contains('hidden'); closeFloating(); l.classList.toggle('hidden', !show); }
$('#listsBtn').addEventListener('click', e => { e.stopPropagation(); toggleLists(); });
function goTo(p) {
  closeFloating(); closePop();
  const small = p.type === 'city' || p.f.kind === 'state' || d3.geoArea(p.f.geo) < 0.002;
  const target = placeAnchor(p);
  selected = p; p.anchor = target;
  flyTo(target, small, () => openPop(p));
}

// ---------- search (regions + cities, optionally scoped to a region) ----------
const search = $('#search'), q = $('#q'), results = $('#results'); let act = 0, matches = [], scope = null;
const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function openSearch(scopeF = null) {
  closeFloating(); scope = scopeF || null;
  search.classList.remove('hidden'); q.value = '';
  let sc = search.querySelector('.scope'); if (sc) sc.remove();
  if (scope) {
    sc = document.createElement('div'); sc.className = 'scope';
    sc.innerHTML = `<span>Cities in ${esc(scope.name)}</span><button>All places ✕</button>`;
    sc.querySelector('button').onclick = () => openSearch(null);
    search.prepend(sc);
  }
  q.placeholder = scope ? `Search cities in ${scope.name}…` : 'Search a country, US state or city…';
  renderResults(); q.focus();
  loadCities().then(() => { if (!search.classList.contains('hidden')) renderResults(); });
}
function cityMatches(s, limit, scopeF = scope) {
  if (!cityData) return [];
  const out = [], d = cityData.d;
  const sc = scopeF ? (scopeF.kind === 'state' ? { c: 'United States', a: scopeF.name } : { c: scopeF.name }) : null;
  const ci = sc ? cityData.c.indexOf(sc.c) : -1;
  for (let i = 0; i < d.length; i++) {
    const r = d[i];
    if (sc && (r[2] !== ci || (sc.a && cityData.a[r[1]] !== sc.a))) continue;
    if (s && !cityData.n[i].startsWith(s) && !(s.length > 2 && cityData.n[i].includes(s))) continue;
    out.push(i);
  }
  out.sort((a, b) => (cityData.n[b].startsWith(s) - cityData.n[a].startsWith(s)) || (d[b][5] - d[a][5]));
  return out.slice(0, limit).map(i => cityFromRow(d[i]));
}
function renderResults() {
  const s = norm(q.value.trim());
  matches = [];
  if (!scope && s) matches = features.filter(f => norm(f.name).includes(s))
    .sort((a, b) => (norm(b.name).startsWith(s) - norm(a.name).startsWith(s)) || a.name.localeCompare(b.name)).slice(0, 5).map(regionPlace);
  const regionCount = matches.length;
  if (scope || s.length >= 2) {
    // already-saved cities first
    const saved = [...cities.values()].filter(c => (!s || norm(c.name).startsWith(s)) && (!scope || regionOfCity(c) === scope)).map(cityPlace);
    const ds = cityMatches(s, scope ? 10 : 6).filter(c => !cities.has(c.key)).map(cityPlace);
    matches.push(...saved.slice(0, 4), ...ds);
  }
  act = 0;
  if (!s && !scope) { results.innerHTML = '<div class="empty">Type a country, US state or city</div>'; return; }
  if (!matches.length) { results.innerHTML = `<div class="empty">${cityData || !(scope || s.length >= 2) ? 'No match' : 'Loading cities…'}</div>`; return; }
  results.innerHTML = matches.map((p, i) => {
    const st = placeStatus(p);
    const head = i === regionCount && i > 0 ? '<div class="grp">Cities</div>' : (i === 0 && regionCount ? '<div class="grp">Places</div>' : (i === 0 ? '<div class="grp">Cities</div>' : ''));
    const label = p.type === 'city' ? `${esc(p.name)}<span style="color:var(--muted)">, ${esc([p.c.region, p.c.country].filter(Boolean).join(', '))}</span>` : esc(p.name);
    return `${head}<button data-i="${i}" class="${i === act ? 'act' : ''}"><i class="dot ${st ? st[0] : 'n'}"></i><span>${label}</span><em>${p.type === 'city' ? 'City' : p.f.kind === 'state' ? 'US state' : 'Country'}</em></button>`;
  }).join('');
}
function choose(i) { const p = matches[i]; if (!p) return; search.classList.add('hidden'); setEditing(true); goTo(p); }
q.addEventListener('input', renderResults);
q.addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); act = (act + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % Math.max(1, matches.length); results.querySelectorAll('button').forEach((b, i) => b.classList.toggle('act', i === act)); }
  if (e.key === 'Enter') choose(act);
});
results.addEventListener('click', e => { const b = e.target.closest('button[data-i]'); if (b) choose(+b.dataset.i); });
$('#searchBtn').addEventListener('click', e => { e.stopPropagation(); search.classList.contains('hidden') ? openSearch() : search.classList.add('hidden'); });
function closeFloating() { search.classList.add('hidden'); $('#lists').classList.add('hidden'); }

// ---------- photos manager ----------
const phModal = $('#photosModal'); let phPlace = null;
function openPhotos(p) { phPlace = p; $('#phTitle').textContent = p.name; renderPhotos(); phModal.classList.remove('hidden'); }
function renderPhotos() {
  const arr = photos.get(phPlace.key) || [];
  $('#pgrid').innerHTML = arr.map((x, i) => `<div class="pitem" data-i="${i}"><img src="${esc(x.url)}" alt="">${i === 0 ? '<span class="badge">Cover</span>' : ''}
    <input value="${esc(x.caption)}" placeholder="Caption (optional)" maxlength="140">
    <div class="pact"><button data-a="left" ${i === 0 ? 'disabled' : ''} title="Move left">‹</button><button data-a="cover" ${i === 0 ? 'disabled' : ''} title="Make cover">★</button><button data-a="right" ${i === arr.length - 1 ? 'disabled' : ''} title="Move right">›</button><button data-a="del" title="Delete">✕</button></div></div>`).join('');
  const left = MAX_PHOTOS - arr.length;
  $('#drop').classList.toggle('full', left <= 0);
  $('#dropTxt').textContent = left <= 0 ? 'That’s 5. Remove one to add another.' : `Drop images here or click to choose · ${left} of ${MAX_PHOTOS} left`;
  $('#file').disabled = left <= 0;
}
$('#pgrid').addEventListener('click', async e => {
  const item = e.target.closest('.pitem'); if (!item) return;
  const i = +item.dataset.i, arr = photos.get(phPlace.key);
  if (e.target.tagName === 'IMG') return openLightbox(phPlace, i);
  const a = e.target.closest('button')?.dataset.a; if (!a) return;
  if (a === 'left' && i > 0) [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
  if (a === 'right' && i < arr.length - 1) [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]];
  if (a === 'cover') arr.unshift(arr.splice(i, 1)[0]);
  if (a === 'del') { const [x] = arr.splice(i, 1); if (x.id) { URL.revokeObjectURL(x.url); idb.del(x.id).catch(() => {}); } if (!arr.length) photos.delete(phPlace.key); }
  renderPhotos(); changed();
});
$('#pgrid').addEventListener('change', e => {
  if (e.target.tagName !== 'INPUT') return;
  const i = +e.target.closest('.pitem').dataset.i; photos.get(phPlace.key)[i].caption = e.target.value.trim(); changed();
});
$('#file').addEventListener('change', e => { addFiles([...e.target.files]); e.target.value = ''; });
const drop = $('#drop');
['dragenter', 'dragover'].forEach(t => phModal.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(t => phModal.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('over'); }));
phModal.addEventListener('drop', e => addFiles([...(e.dataTransfer?.files || [])]));
async function addFiles(files) {
  files = files.filter(f => f.type.startsWith('image/'));
  if (!files.length || !phPlace) return;
  const arr = photos.get(phPlace.key) || [];
  const left = MAX_PHOTOS - arr.length;
  if (left <= 0) return toast('Max 5 photos per place');
  if (files.length > left) toast(`Max 5 photos per place · added ${left}`);
  let added = 0;
  for (const file of files.slice(0, left)) {
    try {
      const blob = await compress(file);
      const id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
      await idb.put(id, blob);
      arr.push({ id, caption: '', url: URL.createObjectURL(blob) }); added++;
    } catch (err) { console.warn('photo failed', err); toast(`Couldn’t read ${file.name}`); }
  }
  if (arr.length) photos.set(phPlace.key, arr);
  // a place with photos is at least a place you've been or are going
  if (added && phPlace.type === 'region' && !status.get(phPlace.f.id)) setRegionStatus(phPlace.f, 'visited');
  renderPhotos(); changed();
}
async function compress(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); bmp.close && bmp.close();
  return await new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('encode failed')), 'image/jpeg', JPEG_Q));
}
$('#phDone').addEventListener('click', () => phModal.classList.add('hidden'));
phModal.addEventListener('click', e => { if (e.target === phModal) phModal.classList.add('hidden'); });

// ---------- lightbox ----------
const lb = $('#lb'); let lbPlace = null, lbI = 0;
function openLightbox(p, i) { lbPlace = p; lbI = i; lb.classList.remove('hidden'); showLb(); }
function showLb() {
  const arr = photos.get(lbPlace.key) || []; if (!arr.length) return closeLb();
  lbI = (lbI + arr.length) % arr.length;
  const x = arr[lbI], img = $('#lbImg');
  img.style.animation = 'none'; void img.offsetWidth; img.style.animation = '';
  img.src = x.url; $('#lbCap').textContent = x.caption || '';
  $('#lbName').textContent = lbPlace.name; $('#lbCount').textContent = `${lbI + 1} / ${arr.length}`;
  $('#lbStrip').innerHTML = arr.length > 1 ? arr.map((y, j) => `<img src="${esc(y.url)}" data-j="${j}" class="${j === lbI ? 'on' : ''}" alt="">`).join('') : '';
  $('#lbPrev').style.visibility = $('#lbNext').style.visibility = arr.length > 1 ? 'visible' : 'hidden';
}
function closeLb() { lb.classList.add('hidden'); }
$('#lbX').addEventListener('click', closeLb);
$('#lbPrev').addEventListener('click', () => { lbI--; showLb(); });
$('#lbNext').addEventListener('click', () => { lbI++; showLb(); });
$('#lbStrip').addEventListener('click', e => { if (e.target.dataset.j) { lbI = +e.target.dataset.j; showLb(); } });
lb.addEventListener('click', e => { if (e.target === lb || e.target.tagName === 'FIGURE') closeLb(); });
let swipe = null;
lb.addEventListener('pointerdown', e => { swipe = { x: e.clientX, y: e.clientY }; });
lb.addEventListener('pointerup', e => {
  if (!swipe) return; const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y; swipe = null;
  if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) { lbI += dx < 0 ? 1 : -1; showLb(); }
});

// ---------- export (.zip with places.json + photos/) ----------
const modal = $('#modal');
$('#exportBtn').addEventListener('click', () => { $('#json').value = pretty(serialize()); modal.classList.remove('hidden'); });
$('#close').addEventListener('click', () => modal.classList.add('hidden'));
modal.addEventListener('click', e => { if (e.target === modal) modal.classList.add('hidden'); });
async function buildZip() {
  const zip = new JSZip();
  zip.file('places.json', pretty(serialize()));
  for (const [k, arr] of photos) for (const x of arr) {
    const blob = x.id ? await idb.get(x.id) : await fetch(x.src).then(r => r.ok ? r.blob() : null).catch(() => null);
    if (blob) zip.file(photoSrc(k, x), blob); else console.warn('missing photo', photoSrc(k, x));
  }
  zip.file('HOW-TO-PUBLISH.txt', 'Unzip into the travel-globe repo: replace places.json and the whole photos/ folder, then\n  git add -A && git commit -m "Update places" && git push\nThe repo is public, so published photos are public.\n');
  return zip.generateAsync({ type: 'blob' });
}
$('#dl').addEventListener('click', async () => {
  const b = $('#dl'); b.disabled = true; b.textContent = 'Zipping…';
  try {
    const blob = await buildZip();
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'travel-globe-export.zip';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('Export downloaded');
  } catch (e) { console.error(e); toast('Export failed'); }
  b.disabled = false; b.textContent = 'Download .zip';
});
$('#copy').addEventListener('click', async () => {
  const txt = pretty(serialize());
  try { await navigator.clipboard.writeText(txt); } catch (e) { const t = $('#json'); t.select(); document.execCommand('copy'); }
  toast('places.json copied (photos need the .zip)');
});
$('#discard').addEventListener('click', async () => {
  if (!confirm('Discard edits and photos saved in this browser and go back to the published places.json?')) return;
  clearTimeout(syncTimer); localStorage.removeItem(STORE_KEY); pendingMeta = {}; await applyPlaces(published); gcPhotos(); modal.classList.add('hidden'); closePop(); setSync(token ? 'saved' : 'local'); toast('Back to the saved places');
});

let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hidden'), 2600); }
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const cap = s => s[0].toUpperCase() + s.slice(1);

document.addEventListener('keydown', e => {
  if (!lb.classList.contains('hidden')) {
    if (e.key === 'ArrowLeft') { lbI--; showLb(); } else if (e.key === 'ArrowRight') { lbI++; showLb(); } else if (e.key === 'Escape') closeLb();
    return;
  }
  if (e.target.matches('input,textarea')) { if (e.key === 'Escape') search.classList.add('hidden'); return; }
  if (e.key === 'Escape') { modal.classList.add('hidden'); phModal.classList.add('hidden'); closeFloating(); closePop(); }
  else if (e.key === '/') { e.preventDefault(); openSearch(); }
  else if (e.key.toLowerCase() === 'e' && !e.metaKey && !e.ctrlKey && document.querySelector('.modal:not(.hidden)') === null) setEditing(!editing);
});
document.addEventListener('pointerdown', e => { if (!e.target.closest('#search,#searchBtn,#lists,#listsBtn,.chip,#pop')) closeFloating(); if (!e.target.closest('#clock')) $('#clock').classList.remove('open'); });
addEventListener('resize', () => { resize(); refresh(); });

// ---------- time chip / scrubber ----------
$('#clockBtn').addEventListener('click', e => { e.stopPropagation(); $('#clock').classList.toggle('open'); });
$('#scrub').addEventListener('input', e => { timeOffset = +e.target.value; updateSky(); dirty = true; });
$('#nowBtn').addEventListener('click', () => { timeOffset = 0; $('#scrub').value = 0; updateSky(); dirty = true; $('#clock').classList.remove('open'); });
setInterval(() => { updateSky(); dirty = true; }, 30000);

// ---------- "changes only on this device" prompt ----------
function pendingLines() {
  const lab = (cat, k) => cat === 'regions' ? k.replace(/^(state|country):/, '') : cat === 'cs' ? k.replace(/^city:/, '') : 'Photos · ' + k.replace(/^(state|country):/, '');
  const what = (cat, e) => e.v === null ? 'removed' : cat === 'regions' ? e.v : cat === 'cs' ? e.v.status : `${e.v.length} photo${e.v.length === 1 ? '' : 's'}`;
  const p = readLocal()?.pending || {}, out = [];
  for (const c of PCATS) for (const [k, e] of Object.entries(p[c] || {})) out.push({ t: e.t, s: `${lab(c, k)} → ${what(c, e)}` });
  return out.sort((x, y) => y.t - x.t);
}
function askPending(why) {
  const lines = pendingLines(), m = $('#pendModal');
  $('#pendTitle').textContent = why === 'connect' ? 'Merge changes made before connecting?' : 'Changes only on this device';
  $('#pendText').textContent = (why === 'connect'
    ? `This device has ${lines.length} change${lines.length === 1 ? '' : 's'} that aren’t on GitHub yet. Merge them into your saved places, or discard them and use what’s on GitHub?`
    : `This device has ${lines.length} change${lines.length === 1 ? '' : 's'} that were never saved to GitHub, so they’re layered on top of your saved places. Keep them, or discard them and show exactly what’s on GitHub?`);
  $('#pendList').innerHTML = lines.slice(0, 8).map(l => `<li>${esc(l.s)} <em>${new Date(l.t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</em></li>`).join('') + (lines.length > 8 ? `<li><em>+ ${lines.length - 8} more</em></li>` : '');
  $('#pendKeep').textContent = why === 'connect' ? 'Merge' : 'Keep for now';
  $('#pendDiscard').textContent = 'Discard local changes';
  m.classList.remove('hidden');
  return new Promise(res => {
    const done = keep => { m.classList.add('hidden'); $('#pendKeep').onclick = $('#pendDiscard').onclick = null; if (why === 'load') { if (keep) localStorage.setItem(SNOOZE_KEY, String(Date.now() + 24 * 3600e3)); else discardLocal(); } res(keep); };
    $('#pendKeep').onclick = () => done(true); $('#pendDiscard').onclick = () => done(false);
  });
}
async function discardLocal() { clearTimeout(syncTimer); localStorage.removeItem(STORE_KEY); pendingMeta = {}; await applyPlaces(published); gcPhotos(); closePop(); setSync(token ? 'saved' : 'local'); refresh(); toast('Showing what’s on GitHub'); }

// ---------- connect GitHub dialog ----------
const ghModal = $('#ghModal');
function openGh() {
  ghModal.classList.remove('hidden');
  $('#ghConnected').classList.toggle('hidden', !token); $('#ghForm').classList.toggle('hidden', !!token);
  $('#ghMsg').textContent = ''; $('#ghToken').value = '';
  if (!token) setTimeout(() => $('#ghToken').focus(), 50);
}
$('#syncChip').addEventListener('click', openGh);
$('#ghOpen').addEventListener('click', () => { modal.classList.add('hidden'); openGh(); });
$('#ghClose').addEventListener('click', () => ghModal.classList.add('hidden'));
$('#ghClose2').addEventListener('click', () => ghModal.classList.add('hidden'));
ghModal.addEventListener('click', e => { if (e.target === ghModal) ghModal.classList.add('hidden'); });
const ghDiag = err => `GitHub said: ${err.status} ${err.msg || err.message}`;
$('#ghForm').addEventListener('submit', async e => {
  e.preventDefault();
  const raw = $('#ghToken').value, t = cleanToken(raw), msg = $('#ghMsg'), btn = $('#ghConnect');
  if (!t) { msg.textContent = raw.trim() ? 'I can’t find a token in that. It should start with github_pat_ — copy the whole thing from GitHub.' : 'Paste your token first.'; return; }
  btn.disabled = true; msg.textContent = 'Checking…';
  let step = 'read the repo', scheme = 'Bearer';
  try {
    // 1. can the token see the repo at all? (retry once with the legacy "token" scheme if Bearer is refused)
    try { await gh(API(''), {}, t, scheme); }
    catch (err) { if (err.status !== 401) throw err; scheme = 'token'; await gh(API(''), {}, t, scheme); }
    // 2. prove Contents: write without leaving anything behind: re-point main at the commit it is already on
    step = 'read the branch';
    const head = (await gh(API(`/git/ref/heads/${GH.branch}`), {}, t, scheme)).object.sha;
    step = 'write check (Contents: write)';
    try { await gh(API(`/git/refs/heads/${GH.branch}`), { method: 'PATCH', body: JSON.stringify({ sha: head, force: false }) }, t, scheme); }
    catch (err) { if (err.status !== 422) throw err; /* 422 = authorised, but the branch had just moved: fine */ }
    const hadLocal = countPending(readLocal()?.pending) > 0;
    token = t; authScheme = scheme;
    localStorage.setItem(TOKEN_KEY, JSON.stringify({ token: t, scheme, connectedAt: new Date().toISOString() }));
    $('#ghToken').value = ''; ghModal.classList.add('hidden'); toast('Connected · edits now save to GitHub');
    const fresh = canon(normalize((await fetchRemote()) || {}));
    const ours = canon(normalize(serialize(true), true));
    if (hadLocal && !(await askPending('connect'))) { await applyPlaces(fresh); published = fresh; save(); gcPhotos(); refresh(); }   // discarded
    else { await applyPlaces(merge3(published, ours, fresh)); published = fresh; save(); refresh(); }
    remoteOk = true;
    if (isDirty()) { setSync('pending'); scheduleSync(800); } else { savedAt = Date.now(); setSync('saved'); }
  } catch (err) {
    const why = err.offline ? 'Couldn’t reach GitHub. Check your connection.'
      : err.status === 401 ? 'GitHub rejected that token (expired, revoked, or copied incompletely).'
      : err.status === 404 ? 'This token can’t see rohinlengade/travel-globe. On the token page, set Repository access → Only select repositories → travel-globe.'
      : err.status === 403 && step.startsWith('write') ? 'The token can see the repo but can’t write to it. On the token page: Repository access must be “Only select repositories → travel-globe” (not “Public repositories”), and Repository permissions → Contents must be “Read and write”.'
      : err.status === 403 ? 'GitHub refused the token (403). Check it hasn’t expired and that its Resource owner is rohinlengade.'
      : 'Couldn’t verify the token.';
    msg.textContent = why + (err.offline ? '' : `\n[${step}] ${ghDiag(err)}`);
  } finally { btn.disabled = false; }
});
$('#ghDisconnect').addEventListener('click', () => {
  token = null; localStorage.removeItem(TOKEN_KEY); clearTimeout(syncTimer);
  ghModal.classList.add('hidden'); save(); setSync('local'); refresh(); toast('Disconnected · edits stay on this device');
});

// ---------- boot ----------
Earth.init($('#earth'));
Earth.start(innerWidth >= 860, () => { dirty = true; });
resize(); updateSky();
load().then(() => { setEditing(false); dirty = true; requestAnimationFrame(frame); window.__travelGlobeReady = true; })
  .catch(err => { console.error(err); toast('Could not load map data'); });
// test hooks (used by headless checks)
window.__tg = {
  hit: (x, y) => hit(x, y)?.name || null,
  project: name => { const f = features.find(f => f.name === name); if (f) return proj(f.anchor); const c = [...cities.values()].find(c => c.name === name); return c ? proj([c.lon, c.lat]) : null; },
  status: () => serialize(), setRot: (r, z) => { rot = r; if (z) zoom = z; dirty = true; }, buildZip, citiesLoaded: () => !!cityData, earth: () => ({ ok: Earth.ok, ready: Earth.ready }), sync: () => syncState, dirty: () => isDirty(), syncNow: () => runSync(), setTime: m => { timeOffset = m; updateSky(); dirty = true; }, sunAt: () => Earth.subsolar(simNow()),
};
})();
