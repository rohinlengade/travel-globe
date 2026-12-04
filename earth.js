/* Realistic Earth layer: WebGL2 full-screen shader that reprojects NASA Blue Marble (day)
   and Black Marble (night) textures with d3's exact orthographic rotation, plus a live
   solar terminator, twilight band, ocean glint and atmospheric rim/halo. */
window.Earth = (() => {
  'use strict';
  const VS = `#version 300 es
  in vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }`;
  const FS = `#version 300 es
  precision highp float;
  uniform vec2 uC; uniform float uR; uniform vec2 uRot; uniform vec3 uSun;
  uniform sampler2D uDay; uniform sampler2D uNight;
  out vec4 o;
  void main(){
    vec2 p = (gl_FragCoord.xy - uC) / uR;
    float r = length(p);
    float aa = 1.5 / uR;
    vec4 halo = vec4(0.0);
    if (r > 1.0 - aa) {
      float d = max(r - 1.0, 0.0);
      float l = dot(vec3(p / max(r, 1e-4), 0.0), uSun);
      float lit = smoothstep(-0.35, 0.5, l);
      vec3 c = mix(vec3(0.10, 0.22, 0.62), vec3(0.42, 0.68, 1.0), lit);
      c = mix(c, vec3(1.0, 0.6, 0.38), exp(-pow(l / 0.18, 2.0)) * 0.3);
      float a = exp(-d * 30.0) * (0.22 + 0.78 * lit) * 0.85 + exp(-d * 6.0) * 0.10 * (0.25 + 0.75 * lit);
      halo = vec4(c * a, a);
      if (r >= 1.0) { o = halo; return; }
    }
    float z = sqrt(max(0.0, 1.0 - r * r));
    vec3 nv = vec3(p, z);
    // view -> geographic (inverse of d3.geoRotation([lambda, phi, 0]))
    vec3 v1 = vec3(z, p.x, p.y);
    float c = cos(uRot.y), s = sin(uRot.y);
    vec3 g = vec3(v1.x * c + v1.z * s, v1.y, v1.z * c - v1.x * s);
    float lon = atan(g.y, g.x) - uRot.x;
    float lat = asin(clamp(g.z, -1.0, 1.0));
    float u = lon / 6.28318531 + 0.5, v = 0.5 - lat / 3.14159265;
    float u1 = fract(u), u2 = fract(u + 0.5) - 0.5;
    vec2 dx1 = vec2(dFdx(u1), dFdx(v)), dy1 = vec2(dFdy(u1), dFdy(v));
    vec2 dx2 = vec2(dFdx(u2), dFdx(v)), dy2 = vec2(dFdy(u2), dFdy(v));
    bool one = abs(dx1.x) + abs(dy1.x) <= abs(dx2.x) + abs(dy2.x) + 1e-7;
    vec2 uv = vec2(one ? u1 : u2, v);
    vec2 dx = one ? dx1 : dx2, dy = one ? dy1 : dy2;
    vec3 day = textureGrad(uDay, uv, dx, dy).rgb;
    vec3 night = textureGrad(uNight, uv, dx, dy).rgb;
    float l = dot(nv, uSun);
    float dm = smoothstep(-0.07, 0.13, l);
    vec3 dayC = day * (0.42 + 0.78 * clamp(l * 1.25 + 0.2, 0.0, 1.0));
    float water = smoothstep(0.015, 0.10, day.b - max(day.r, day.g) * 0.92);
    vec3 h = normalize(uSun + vec3(0.0, 0.0, 1.0));
    dayC += vec3(1.0, 0.95, 0.85) * (pow(max(dot(nv, h), 0.0), 140.0) * 0.22 + pow(max(dot(nv, h), 0.0), 18.0) * 0.05) * water * dm;
    vec3 lights = pow(night, vec3(1.7)) * vec3(1.35, 1.08, 0.78) * 1.9;
    vec3 nightC = lights + day * vec3(0.03, 0.04, 0.06);
    vec3 col = mix(nightC, dayC, dm);
    col += vec3(0.95, 0.5, 0.25) * exp(-pow((l - 0.01) / 0.05, 2.0)) * 0.04;
    float fr = pow(1.0 - z, 2.4);
    float lit = smoothstep(-0.25, 0.35, l);
    col = mix(col, mix(vec3(0.10, 0.22, 0.60), vec3(0.55, 0.76, 1.0), lit), fr * (0.22 + 0.62 * lit));
    float inside = smoothstep(1.0, 1.0 - aa, r);
    o = vec4(col, 1.0) * inside + halo * (1.0 - inside);
  }`;
  let gl, prog, loc = {}, tex = {}, ready = false, ok = false, maxTex = 0, onReady = null;
  function init(canvas) {
    try { gl = canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: true, antialias: false }); } catch (e) { gl = null; }
    if (!gl) return false;
    const sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    try {
      prog = gl.createProgram();
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
      gl.linkProgram(prog); if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    } catch (e) { console.warn('Earth shader unavailable', e); gl = null; return false; }
    gl.useProgram(prog);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(prog, 'a'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    for (const n of ['uC', 'uR', 'uRot', 'uSun', 'uDay', 'uNight']) loc[n] = gl.getUniformLocation(prog, n);
    gl.uniform1i(loc.uDay, 0); gl.uniform1i(loc.uNight, 1);
    maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    ok = true; return true;
  }
  const loadImg = src => new Promise((res, rej) => { const i = new Image(); i.decoding = 'async'; i.onload = () => res(i); i.onerror = () => rej(new Error('texture ' + src)); i.src = src; });
  function upload(unit, img) {
    const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const an = gl.getExtension('EXT_texture_filter_anisotropic');
    if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    if (tex[unit]) gl.deleteTexture(tex[unit]); tex[unit] = t;
  }
  async function load(size) {
    const [d, n] = await Promise.all([loadImg(`textures/earth-day-${size}.jpg`), loadImg(`textures/earth-night-${size}.jpg`)]);
    upload(0, d); upload(1, n); ready = true; onReady && onReady(size);
  }
  function start(hiRes, cb) {
    onReady = cb;
    load('2k').then(() => { if (hiRes && maxTex >= 4096) setTimeout(() => load('4k').catch(e => console.warn(e)), 1200); })
      .catch(e => { console.warn(e); });
  }
  function render(o) { // o: {w,h (device px), cx, cy, r (device px, cy from top), rot:[deg,deg], sun:[x,y,z] view space}
    if (!ok) return;
    const c = gl.canvas;
    if (c.width !== o.w || c.height !== o.h) { c.width = o.w; c.height = o.h; }
    gl.viewport(0, 0, o.w, o.h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    if (!ready) return;
    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex[0]);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tex[1]);
    gl.uniform2f(loc.uC, o.cx, o.h - o.cy); gl.uniform1f(loc.uR, o.r);
    gl.uniform2f(loc.uRot, o.rot[0] * Math.PI / 180, o.rot[1] * Math.PI / 180);
    gl.uniform3f(loc.uSun, o.sun[0], o.sun[1], o.sun[2]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  // Subsolar point (approximate NOAA/Astronomical Almanac), accurate to ~0.1 deg
  function subsolar(date) {
    const d = date.getTime() / 86400000 + 2440587.5 - 2451545.0;
    const rad = Math.PI / 180;
    const g = (357.529 + 0.98560028 * d) * rad, q = 280.459 + 0.98564736 * d;
    const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad;
    const e = (23.439 - 0.00000036 * d) * rad;
    const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)) / rad;
    const dec = Math.asin(Math.sin(e) * Math.sin(L)) / rad;
    const gmst = (280.46061837 + 360.98564736629 * d) % 360;
    let lon = ra - gmst; lon = ((lon + 540) % 360) - 180;
    return [lon, dec];
  }
  return { init, start, render, subsolar, get ok() { return ok; }, get ready() { return ready; } };
})();
