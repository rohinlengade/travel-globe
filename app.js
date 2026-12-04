/* Travel Globe — static, no build step. d3 orthographic globe on canvas. */
(() => {
'use strict';
const COLORS = { visited:'#5eead4', upcoming:'#f5b84b', land:'#262c3a', border:'#0a0e18', stateBorder:'rgba(10,14,24,.9)' };
const STORE_KEY = 'travelglobe.places.v1';
const WORLD_COUNT = 195;
const $ = s => document.querySelector(s);
const canvas = $('#globe'), ctx = canvas.getContext('2d');
const starsCv = $('#stars');

let W = 0, H = 0, DPR = 1, R0 = 300, CX = 0, CY = 0;
let zoom = 1, rot = [100, -24, 0];
const proj = d3.geoOrthographic().clipAngle(90).precision(0.4);
const path = d3.geoPath(proj, ctx);
const graticule = d3.geoGraticule10();

let features = [];            // selectable: {id,name,kind,geo,bbox,anchor}
let byId = new Map();
let hiLand, loLand, hiBorders, loBorders, stateBorders, usOutline;
let status = new Map();       // id -> 'visited' | 'upcoming'
let published = null;
let filter = 'all', editing = false;
let hover = null, selected = null, popAnchor = null;
let dirty = true, interacting = false, anim = null, lastInteract = 0, hiCost = 0;
const isPhone = () => W < 860;

// ---------- data ----------
async function load() {
  const [world, worldLo, us, pub] = await Promise.all([
    fetch('data/countries.json').then(r => r.json()),
    fetch('data/countries-lo.json').then(r => r.json()),
    fetch('data/us-states.json').then(r => r.json()),
    fetch('places.json', { cache: 'no-store' }).then(r => r.ok ? r.json() : {}).catch(() => ({})),
  ]);
  const countries = topojson.feature(world, world.objects.countries).features;
  hiLand = { type:'FeatureCollection', features: countries };
  loLand = topojson.feature(worldLo, worldLo.objects.countries);
  hiBorders = topojson.mesh(world, world.objects.countries, (a, b) => a !== b);
  loBorders = topojson.mesh(worldLo, worldLo.objects.countries, (a, b) => a !== b);
  stateBorders = topojson.mesh(us, us.objects.states, (a, b) => a !== b);
  const states = topojson.feature(us, us.objects.states).features;
  for (const f of countries) {
    if (f.properties.name === 'United States') { usOutline = f; continue; }
    add(f, 'country');
  }
  for (const f of states) add(f, 'state');
  published = normalize(pub);
  let local = null;
  try { local = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { local = null; }
  applyPlaces(local && local.places ? normalize(local.places) : published);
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
function normalize(p) {
  const g = (a, b) => Array.isArray(p?.[a]?.[b]) ? p[a][b].filter(x => typeof x === 'string') : [];
  return { visited: { countries: g('visited','countries'), us_states: g('visited','us_states') },
           upcoming: { countries: g('upcoming','countries'), us_states: g('upcoming','us_states') } };
}
function lookup(name, kind) {
  const n = name.trim().toLowerCase();
  return features.find(f => f.kind === kind && f.name.toLowerCase() === n);
}
function applyPlaces(p) {
  status = new Map();
  const unknown = [];
  for (const st of ['visited', 'upcoming']) {
    for (const [key, kind] of [['countries','country'], ['us_states','state']]) {
      for (const name of p[st][key]) {
        const f = lookup(name, kind);
        if (f) status.set(f.id, st); else unknown.push(name);
      }
    }
  }
  if (unknown.length) { console.warn('places.json: unknown names', unknown); toast('Unknown in places.json: ' + unknown.join(', ')); }
  refresh();
}
function serialize() {
  const out = { visited:{countries:[],us_states:[]}, upcoming:{countries:[],us_states:[]} };
  for (const [id, st] of status) { const f = byId.get(id); out[st][f.kind === 'state' ? 'us_states' : 'countries'].push(f.name); }
  for (const st of ['visited','upcoming']) for (const k of ['countries','us_states']) out[st][k].sort((a, b) => a.localeCompare(b));
  return out;
}
const pretty = o => JSON.stringify(o, null, 2) + '\n';
function isDirty() { return published && pretty(serialize()) !== pretty(sortP(published)); }
function sortP(p) { const c = JSON.parse(JSON.stringify(p)); for (const st of ['visited','upcoming']) for (const k of ['countries','us_states']) c[st][k] = [...new Set(c[st][k])].sort((a, b) => a.localeCompare(b)); return c; }
function save() {
  if (isDirty()) localStorage.setItem(STORE_KEY, JSON.stringify({ places: serialize(), savedAt: new Date().toISOString() }));
  else localStorage.removeItem(STORE_KEY);
}
function setStatus(f, st) {
  if (st === 'clear') status.delete(f.id); else { status.delete(f.id); status.set(f.id, st); }
  save(); refresh(); updatePop();
}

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
  for (let i = 0; i < n; i++) {
    c.globalAlpha = rnd() * 0.5 + 0.08; c.fillStyle = '#fff';
    c.beginPath(); c.arc(rnd() * W, rnd() * H, rnd() * 1.05 + 0.2, 0, 7); c.fill();
  }
}
const R = () => R0 * zoom;
function colorOf(id) {
  const st = status.get(id);
  if (!st || (filter !== 'all' && filter !== st)) return null;
  return COLORS[st];
}
function render() {
  const t0 = performance.now();
  const lo = (interacting || anim || autoSpin()) && hiCost > 14;
  proj.scale(R()).translate([CX, CY]).rotate(rot);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.clearRect(0, 0, W, H);
  const r = R();
  // atmosphere glow
  let g = ctx.createRadialGradient(CX, CY, r * 0.96, CX, CY, r * 1.22);
  g.addColorStop(0, 'rgba(59,130,246,.38)'); g.addColorStop(0.35, 'rgba(59,130,246,.12)'); g.addColorStop(1, 'rgba(59,130,246,0)');
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(CX, CY, r * 1.22, 0, 7); ctx.fill();
  // ocean
  g = ctx.createRadialGradient(CX - r * 0.3, CY - r * 0.35, r * 0.05, CX, CY, r);
  g.addColorStop(0, '#141d31'); g.addColorStop(1, '#0a0e18');
  ctx.fillStyle = g; ctx.beginPath(); path({ type:'Sphere' }); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,.04)'; ctx.lineWidth = 0.6; ctx.beginPath(); path(graticule); ctx.stroke();
  // land
  ctx.fillStyle = COLORS.land; ctx.beginPath(); path(lo ? loLand : hiLand); ctx.fill();
  // marked places (always hi-res so small places never vanish)
  for (const st of ['visited', 'upcoming']) {
    if (filter !== 'all' && filter !== st) continue;
    ctx.beginPath(); let any = false;
    for (const [id, s] of status) if (s === st) { path(byId.get(id).geo); any = true; }
    if (any) { ctx.fillStyle = COLORS[st]; ctx.fill(); }
  }
  if (hover) { ctx.beginPath(); path(hover.geo); ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.fill(); }
  ctx.lineWidth = 0.6; ctx.strokeStyle = COLORS.border;
  ctx.beginPath(); path(lo ? loBorders : hiBorders); ctx.stroke();
  ctx.lineWidth = 0.5; ctx.strokeStyle = 'rgba(8,11,19,.85)'; ctx.beginPath(); path(stateBorders); ctx.stroke();
  if (selected) { ctx.beginPath(); path(selected.geo); ctx.lineWidth = 1.8; ctx.lineJoin = 'round'; ctx.strokeStyle = '#fff'; ctx.stroke(); }
  // limb shading + rim
  g = ctx.createRadialGradient(CX - r * 0.35, CY - r * 0.4, r * 0.3, CX, CY, r * 1.02);
  g.addColorStop(0.55, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.5)');
  ctx.fillStyle = g; ctx.beginPath(); path({ type:'Sphere' }); ctx.fill();
  ctx.strokeStyle = 'rgba(120,170,255,.22)'; ctx.lineWidth = 1; ctx.beginPath(); path({ type:'Sphere' }); ctx.stroke();
  if (!lo) hiCost = 0.7 * hiCost + 0.3 * (performance.now() - t0);
  positionPop();
}
function autoSpin() { return !editing && !selected && !hover && !anim && !interacting && performance.now() - lastInteract > 6000; }
let lastT = performance.now();
function frame(t) {
  const dt = Math.min(64, t - lastT); lastT = t;
  if (anim) {
    const k = Math.min(1, (t - anim.t0) / anim.dur), e = d3.easeCubicInOut(k);
    rot = anim.ir(e); zoom = anim.iz(e); dirty = true;
    if (k >= 1) { anim = null; if (anim_done) { const f = anim_done; anim_done = null; f(); } }
  } else if (autoSpin() && !document.hidden) { rot = [rot[0] + dt * 0.004, rot[1], 0]; dirty = true; }
  if (dirty) { dirty = false; render(); }
  requestAnimationFrame(frame);
}
let anim_done = null;
function flyTo(f, done) {
  const [lon, lat] = f.anchor;
  const targetY = isPhone() ? H * 0.38 : H * 0.42;
  const z = Math.max(zoom, f.kind === 'state' || d3.geoArea(f.geo) < 0.002 ? 1.6 : 1.15);
  const s = Math.max(-0.85, Math.min(0.85, (CY - targetY) / (R0 * z)));
  const delta = Math.asin(s) * 180 / Math.PI;
  let tl = -lon; while (tl - rot[0] > 180) tl -= 360; while (tl - rot[0] < -180) tl += 360;
  const tphi = Math.max(-90, Math.min(90, -(lat - delta)));
  anim = { t0: performance.now(), dur: 1100, ir: d3.interpolate([rot[0], rot[1], 0], [tl, tphi, 0]), iz: d3.interpolate(zoom, z) };
  anim_done = done || null; lastInteract = performance.now();
}

// ---------- hit testing ----------
function hit(x, y) {
  const ll = proj.invert([x, y]);
  if (!ll || d3.geoDistance(ll, [-rot[0], -rot[1]]) > Math.PI / 2 - 0.005) return null;
  if (Math.hypot(x - CX, y - CY) > R()) return null;
  const inB = (b, [lon, lat]) => {
    if (lat < b[0][1] - 0.01 || lat > b[1][1] + 0.01) return false;
    if (b[0][0] <= b[1][0]) return lon >= b[0][0] - 0.01 && lon <= b[1][0] + 0.01;
    return lon >= b[0][0] || lon <= b[1][0]; // crosses antimeridian
  };
  let found = null;
  for (const f of features) {
    if (f.kind !== 'state') continue;
    if (inB(f.bbox, ll) && d3.geoContains(f.geo, ll)) return f;
  }
  for (const f of features) {
    if (f.kind !== 'country') continue;
    if (inB(f.bbox, ll) && d3.geoContains(f.geo, ll)) { found = f; break; }
  }
  return found;
}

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
  if (moved) {
    const k = 180 / Math.PI / R();
    rot = [rot[0] + dx * k, Math.max(-89, Math.min(89, rot[1] - dy * k)), 0];
    dirty = true;
  }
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
canvas.addEventListener('wheel', e => {
  e.preventDefault(); zoom = clampZ(zoom * Math.exp(-e.deltaY * 0.0015)); dirty = true; lastInteract = performance.now(); anim = null;
}, { passive: false });
const clampZ = z => Math.max(0.6, Math.min(9, z));

const tip = $('#tooltip');
function onHover(e) {
  const f = hit(e.clientX, e.clientY);
  if (f !== hover) { hover = f; dirty = true; }
  canvas.classList.toggle('pointer', !!f);
  if (!f) return hideTip();
  const st = status.get(f.id);
  tip.innerHTML = `${st ? `<i class="dot ${st[0]}"></i>` : ''}<span>${esc(f.name)}</span><em>${f.kind === 'state' ? 'US state · ' : ''}${st ? cap(st) : 'Not yet'}</em>`;
  tip.style.left = e.clientX + 'px'; tip.style.top = e.clientY + 'px';
  tip.classList.remove('hidden');
}
function hideTip() { tip.classList.add('hidden'); }
function onClick(x, y) {
  const f = hit(x, y);
  closeFloating();
  if (!f) { closePop(); return; }
  openPop(f, proj.invert([x, y]));
}

// ---------- popover ----------
const pop = $('#pop');
function openPop(f, ll) {
  selected = f; popAnchor = ll || f.anchor; dirty = true; hideTip();
  pop.classList.remove('hidden'); pop.style.animation = 'none'; void pop.offsetWidth; pop.style.animation = '';
  updatePop();
}
function updatePop() {
  if (!selected) return;
  const st = status.get(selected.id);
  pop.classList.toggle('editing', editing);
  $('#popName').innerHTML = esc(selected.name) + (selected.kind === 'state' ? '<em>US state</em>' : '') +
    (!editing ? `<em>· ${st ? cap(st) : 'Not yet'}</em>` : '');
  pop.querySelectorAll('[data-set]').forEach(b => b.classList.toggle('on', b.dataset.set === st));
}
function closePop() { selected = null; popAnchor = null; pop.classList.add('hidden'); dirty = true; }
function positionPop() {
  if (!selected || !popAnchor) return;
  const vis = d3.geoDistance(popAnchor, [-rot[0], -rot[1]]) < Math.PI / 2 - 0.03;
  const [x, y] = proj(popAnchor);
  pop.style.visibility = vis ? 'visible' : 'hidden';
  const w = pop.offsetWidth || 300;
  pop.style.left = Math.max(w / 2 + 8, Math.min(W - w / 2 - 8, x)) + 'px';
  pop.style.top = Math.max(pop.offsetHeight + 26, y) + 'px';
}
pop.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || !selected) return;
  if (b.id === 'popEdit') { setEditing(true); return; }
  setStatus(selected, b.dataset.set);
});

// ---------- UI ----------
const hint = $('#hint');
function setEditing(on) {
  editing = on; $('#editBtn').setAttribute('aria-pressed', on);
  hint.classList.toggle('edit', on);
  updateHint(); updatePop(); dirty = true;
}
function updateHint() {
  const touch = matchMedia('(pointer:coarse)').matches;
  hint.textContent = editing ? 'Editing · tap any country or state to mark it'
    : status.size ? (touch ? 'Drag to spin · pinch to zoom · tap a place' : 'Drag to spin · scroll to zoom · click a place')
    : 'Turn on Edit, then tap the places you’ve been';
}
$('#editBtn').addEventListener('click', () => setEditing(!editing));
document.querySelectorAll('.legend button').forEach(b => b.addEventListener('click', () => {
  filter = b.dataset.filter;
  document.querySelectorAll('.legend button').forEach(x => x.classList.toggle('on', x === b));
  dirty = true;
}));

function refresh() {
  let vc = 0, vs = 0, up = 0, anyUsVisited = false; const upList = [];
  const lists = { visited: { country: [], state: [] }, upcoming: { country: [], state: [] } };
  for (const [id, st] of status) {
    const f = byId.get(id); lists[st][f.kind].push(f);
    if (st === 'upcoming') { up++; upList.push(f); continue; }
    if (f.kind === 'country') vc++;
    else { anyUsVisited = true; if (f.name !== 'District of Columbia') vs++; }
  }
  if (anyUsVisited) vc++;
  const pct = vc / WORLD_COUNT * 100;
  $('#sCountries').innerHTML = `${vc}<small>/${WORLD_COUNT}</small>`;
  $('#sStates').innerHTML = `${vs}<small>/50</small>`;
  $('#sUpcoming').textContent = up;
  $('#sPct').innerHTML = `${pct > 0 && pct < 10 ? pct.toFixed(1) : Math.round(pct)}<small>%</small>`;
  const chips = $('#chips'); chips.innerHTML = '';
  if (!upList.length) chips.innerHTML = '<span class="none">No upcoming trips yet</span>';
  const maxChips = isPhone() ? 12 : 4;
  upList.slice(0, maxChips).forEach(f => { const b = document.createElement('button'); b.className = 'chip'; b.textContent = f.name; b.onclick = () => goTo(f); chips.appendChild(b); });
  if (upList.length > maxChips) { const b = document.createElement('button'); b.className = 'chip'; b.textContent = '+' + (upList.length - maxChips); b.onclick = toggleLists; chips.appendChild(b); }
  // lists panel
  const sec = (title, st) => {
    const L = lists[st], n = L.country.length + L.state.length;
    const items = arr => arr.sort((a, b) => a.name.localeCompare(b.name)).map(f => `<button data-id="${esc(f.id)}"><i class="dot ${st[0]}"></i>${esc(f.name)}</button>`).join('');
    return `<div><h4><span>${title}</span><span>${n}</span></h4>${n ? '' : '<div class="none">Nothing yet</div>'}
      ${L.country.length ? `<h5>Countries</h5>${items(L.country)}` : ''}${L.state.length ? `<h5>US states</h5>${items(L.state)}` : ''}</div>`;
  };
  $('#lists').innerHTML = sec('Visited', 'visited') + sec('Upcoming', 'upcoming');
  $('#exportBtn').classList.toggle('hidden', !isDirty());
  updateHint(); dirty = true;
}
$('#lists').addEventListener('click', e => { const b = e.target.closest('button[data-id]'); if (b) { goTo(byId.get(b.dataset.id)); } });
function toggleLists() { const l = $('#lists'); const show = l.classList.contains('hidden'); closeFloating(); l.classList.toggle('hidden', !show); }
$('#listsBtn').addEventListener('click', e => { e.stopPropagation(); toggleLists(); });
function goTo(f) { closeFloating(); closePop(); flyTo(f, () => openPop(f, f.anchor)); selected = f; popAnchor = f.anchor; }

// search
const search = $('#search'), q = $('#q'), results = $('#results'); let act = 0, matches = [];
const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function openSearch() { closeFloating(); search.classList.remove('hidden'); q.value = ''; renderResults(); q.focus(); }
function renderResults() {
  const s = norm(q.value.trim());
  matches = !s ? [] : features.filter(f => norm(f.name).includes(s))
    .sort((a, b) => (norm(b.name).startsWith(s) - norm(a.name).startsWith(s)) || a.name.localeCompare(b.name)).slice(0, 8);
  act = 0;
  results.innerHTML = !s ? '<div class="empty">Type a country or US state</div>' : matches.length ? matches.map((f, i) => {
    const st = status.get(f.id);
    return `<button data-i="${i}" class="${i === act ? 'act' : ''}"><i class="dot ${st ? st[0] : 'n'}"></i>${esc(f.name)}<em>${f.kind === 'state' ? 'US state' : 'Country'}</em></button>`;
  }).join('') : '<div class="empty">No match</div>';
}
function choose(i) { const f = matches[i]; if (!f) return; search.classList.add('hidden'); setEditing(true); goTo(f); }
q.addEventListener('input', renderResults);
q.addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); act = (act + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % Math.max(1, matches.length); results.querySelectorAll('button').forEach((b, i) => b.classList.toggle('act', i === act)); }
  if (e.key === 'Enter') choose(act);
});
results.addEventListener('click', e => { const b = e.target.closest('button'); if (b) choose(+b.dataset.i); });
$('#searchBtn').addEventListener('click', e => { e.stopPropagation(); search.classList.contains('hidden') ? openSearch() : search.classList.add('hidden'); });
function closeFloating() { search.classList.add('hidden'); $('#lists').classList.add('hidden'); }

// export modal
const modal = $('#modal');
$('#exportBtn').addEventListener('click', () => { $('#json').value = pretty(serialize()); modal.classList.remove('hidden'); });
$('#close').addEventListener('click', () => modal.classList.add('hidden'));
modal.addEventListener('click', e => { if (e.target === modal) modal.classList.add('hidden'); });
$('#dl').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([pretty(serialize())], { type: 'application/json' }));
  a.download = 'places.json'; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000); toast('places.json downloaded');
});
$('#copy').addEventListener('click', async () => {
  const txt = pretty(serialize());
  try { await navigator.clipboard.writeText(txt); } catch (e) { const t = $('#json'); t.select(); document.execCommand('copy'); }
  toast('Copied to clipboard');
});
$('#discard').addEventListener('click', () => {
  if (!confirm('Discard edits saved in this browser and go back to the published places.json?')) return;
  localStorage.removeItem(STORE_KEY); applyPlaces(published); modal.classList.add('hidden'); closePop(); toast('Back to published places');
});

let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hidden'), 2600); }
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const cap = s => s[0].toUpperCase() + s.slice(1);

document.addEventListener('keydown', e => {
  if (e.target.matches('input,textarea')) { if (e.key === 'Escape') search.classList.add('hidden'); return; }
  if (e.key === 'Escape') { modal.classList.add('hidden'); closeFloating(); closePop(); }
  else if (e.key === '/') { e.preventDefault(); openSearch(); }
  else if (e.key.toLowerCase() === 'e' && !e.metaKey && !e.ctrlKey) setEditing(!editing);
});
document.addEventListener('pointerdown', e => {
  if (!e.target.closest('#search,#searchBtn,#lists,#listsBtn,.chip')) closeFloating();
});
addEventListener('resize', () => { resize(); refresh(); });

// ---------- boot ----------
resize();
load().then(() => { setEditing(false); dirty = true; requestAnimationFrame(frame); window.__travelGlobeReady = true; })
  .catch(err => { console.error(err); toast('Could not load map data'); });
// test hooks (used by headless checks)
window.__tg = { hit: (x, y) => hit(x, y)?.name || null, project: name => { const f = features.find(f => f.name === name); return f ? proj(f.anchor) : null; }, status: () => serialize(), setRot: r => { rot = r; dirty = true; } };
})();
