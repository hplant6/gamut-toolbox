// viz3d — voice mode's three.js visualizer, ported from vaporTV's now-playing visualizer
// (~/steamtv src/renderer/src/music/Visualizer.tsx, levels.ts, visualizerSwitch.ts). The looks
// and their shaders are vaporTV's, unchanged but for the camera: vaporTV frames them on a TV
// screen, here they're fitted into voice mode's strip under the chat. What they hear is your
// microphone while you talk and Claude's voice while it speaks (each an AnalyserNode), read
// the way vaporTV reads its music.
//
//   const v = createViz3d(stage, { look: 'mix'|'orb'|'wave'|'ring',
//                                  analyser: () => ({ node: AnalyserNode, sampleRate }) | null,
//                                  active: () => boolean });
//   v.start(); v.stop();   (start makes its own canvas + WebGL context, stop gives them back)

const THREE = require('three');

const SPECTRUM_BANDS = 128;

// ── Fitting a look into the strip ──
// Each look's extent (world units round its centre); the camera backs off until it fits the
// canvas both ways, with a little room.
const FIT = {
  orb:  { halfW: 1.12, halfH: 1.12, room: 1.12 },
  ring: { halfW: 2.25, halfH: 0.95, room: 1.0, tilt: 0.32, spread: 1.75, height: 0.55, lift: 0.3 },   // nearer edge-on than vaporTV's 1.0 and spread wide: an ellipse round the mic
  wave: { halfW: 3.6, halfH: 0.8, room: 1.0, lift: 0.35, lookY: 0.45 },
};
// Mesh density: vaporTV's is for a TV screen; in a strip this size its lines pile up into white.
const MESH = { orb: [72, 54], ring: [150, 9], wave: 140 };
function fitDistance(camera, aspect, f) {
  const t = Math.tan((camera.fov * Math.PI) / 360);
  return Math.max(f.halfH / t, f.halfW / (t * aspect)) * f.room;
}

/** 3D simplex noise (Ashima Arts / Stefan Gustavson, MIT). */
const NOISE = /*glsl*/ `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}
`



/** Turns a colour round the colour wheel by `a` radians, keeping its brightness. */
const HUE_SHIFT = /*glsl*/ `
vec3 hueShift(vec3 c, float a) {
  const vec3 k = vec3(0.57735);
  float ca = cos(a);
  return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
}
`

// ── Orb ──

const ORB_VERTEX = /*glsl*/ `
uniform float uTime;
uniform float uBass;
uniform float uMid;
uniform float uHigh;
uniform float uKick;
varying float vN;
varying float vFacing;
${NOISE}
void main() {
  vec3 p = position;
  float t = uTime;
  float n = snoise(p * 0.95 + vec3(0.0, t * 0.1, t * 0.06));
  n += 0.35 * snoise(p * 2.1 + vec3(t * 0.15, 0.0, -t * 0.08));
  // The bass pushes the hills out, a kick throws them further; the treble roughens the skin.
  float amp = 0.07 + uBass * 0.16 + uKick * 0.12 + uMid * 0.05;
  float d = n * amp + uHigh * 0.05 * snoise(p * 8.0 + t * 3.0);
  vN = n;
  vFacing = normalize(normalMatrix * normal).z;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p * (1.0 + d), 1.0);
}
`

const ORB_FRAGMENT = /*glsl*/ `
uniform vec3 uEdge;
uniform vec3 uCrest;
uniform vec3 uPeak;
uniform float uCut;
uniform float uAlpha;
uniform float uFade;
uniform float uHue;
uniform float uKick;
uniform float uEnergy;
uniform float uHigh;
varying float vN;
varying float vFacing;
${HUE_SHIFT}
void main() {
  if (vN < uCut) discard;
  float h = clamp((vN - uCut) / (1.1 - uCut), 0.0, 1.0);
  // Louder, the cyan climbs further down from the crests.
  vec3 col = mix(uEdge, uCrest, smoothstep(0.4 - uEnergy * 0.25, 0.8 - uEnergy * 0.2, h));
  col = mix(col, uPeak, smoothstep(0.85 - uHigh * 0.25, 1.05, h));
  col = hueShift(col, uHue + h * uEnergy * 0.5);
  // Contour bands, and a bright lip round each gap; a kick flashes the whole thing.
  float band = 0.6 + 0.4 * pow(abs(sin(vN * 16.0 - uKick * 2.0)), 6.0);
  float lip = 1.0 - smoothstep(0.0, 0.07, vN - uCut);
  float side = vFacing > 0.0 ? 1.0 : 0.28;
  float fade = smoothstep(0.0, 0.025, vN - uCut);
  float bright = (band + lip * 0.9) * (0.75 + uEnergy * 0.45 + uKick * 0.6);
  gl_FragColor = vec4(col * bright, uAlpha * side * fade * uFade);
}
`


function makeOrb(slow = false) {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 50)
  camera.position.set(0, 0, 4)
  const uniforms = {
    uTime: { value: 0 },
    uBass: { value: 0 },
    uMid: { value: 0 },
    uHigh: { value: 0 },
    uKick: { value: 0 },
    uEnergy: { value: 0 },
    uHue: { value: 0 },
    uCut: { value: 0 },
    uFade: { value: 1 },
    uEdge: { value: new THREE.Color('#ff38d2') },
    uCrest: { value: new THREE.Color('#38e4ff') },
    uPeak: { value: new THREE.Color('#effcff') }
  }
  // A slow machine: a quarter of the mesh.
  const geometry = slow ? new THREE.SphereGeometry(1, 48, 36) : new THREE.SphereGeometry(1, MESH.orb[0], MESH.orb[1])
  const material = (alpha, wireframe) =>
    new THREE.ShaderMaterial({
      uniforms: { ...uniforms, uAlpha: { value: alpha } },
      vertexShader: ORB_VERTEX,
      fragmentShader: ORB_FRAGMENT,
      wireframe,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide
    })
  // The mesh's lines, and a faint skin under them so the crests glow as surfaces.
  const wire = material(0.42, true)
  const skin = material(0.06, false)
  const group = new THREE.Group()
  group.add(new THREE.Mesh(geometry, skin), new THREE.Mesh(geometry, wire))
  group.rotation.set(0.4, 0, 0.2)
  scene.add(group)

  return {
    scene,
    camera,
    update({ time, bass, mid, high, kick, energy, hue }, dt) {
      uniforms.uTime.value = time
      uniforms.uBass.value = bass
      uniforms.uMid.value = mid
      uniforms.uHigh.value = high
      uniforms.uKick.value = kick
      uniforms.uEnergy.value = energy
      uniforms.uHue.value = hue
      // Louder closes the gaps; quiet passages break it apart.
      uniforms.uCut.value = 0.26 - energy * 0.26 - bass * 0.12 - kick * 0.14
      // Coming in, it grows to its size as it fades up.
      const settle = 0.8 + 0.2 * uniforms.uFade.value
      group.scale.setScalar((0.94 + bass * 0.04 + kick * 0.05) * settle)
      group.rotation.y += dt * (0.08 + energy * 0.35 + kick * 0.6)
      group.rotation.x = 0.4 + Math.sin(time * 0.13) * 0.25
    },
    setFade(fade) {
      uniforms.uFade.value = fade
    },
    resize(aspect, height) {
      camera.aspect = aspect
      camera.position.z = fitDistance(camera, aspect, FIT.orb)
      camera.updateProjectionMatrix()
    },
    dispose() {
      geometry.dispose()
      wire.dispose()
      skin.dispose()
    }
  }
}

// ── Wave ──

/** Moments of the spectrum kept, front row newest. */
const WAVE_ROWS = 48
/** Rows pushed back per second. */
const WAVE_ROWS_PER_SECOND = 30
const WAVE_WIDTH = 7.6   // vaporTV: 4.2 — stretched to run the length of the strip
const WAVE_DEPTH = 2.4

const WAVE_VERTEX = /*glsl*/ `
uniform sampler2D uSpectrum;
uniform float uTime;
uniform float uKick;
uniform float uFade;
varying float vU;
varying float vH;
varying float vAge;
void main() {
  float u = abs(position.x) / ${(WAVE_WIDTH / 2).toFixed(2)};
  float age = (position.y + ${(WAVE_DEPTH / 2).toFixed(2)}) / ${WAVE_DEPTH.toFixed(2)};
  // Bass in the middle; the spectrum's log scale spread out to the sides.
  float s = texture2D(uSpectrum, vec2(pow(u, 0.85) * 0.92 + 0.01, age)).r;
  float h = s * 1.15 * (1.0 - 0.45 * u);
  // A low hump and a slow swell, so it's a landscape even in a quiet passage; a kick lifts the front.
  h += 0.1 * exp(-u * u * 3.0) + 0.05 * sin(position.x * 3.0 + uTime * 0.8 + position.y * 3.0) * (1.0 - u);
  h += uKick * 0.25 * exp(-u * u * 6.0) * (1.0 - age);
  h *= smoothstep(1.0, 0.82, u);
  // Coming in, the ridge rises out of the flat as it fades up.
  h *= 0.25 + 0.75 * uFade;
  vU = u;
  vH = h;
  vAge = age;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position.x, h, -position.y, 1.0);
}
`

const WAVE_FRAGMENT = /*glsl*/ `
uniform float uLevel;
uniform float uKick;
uniform float uHue;
uniform float uEnergy;
uniform float uFade;
varying float vU;
varying float vH;
varying float vAge;
${HUE_SHIFT}
vec3 ramp(float u) {
  vec3 c = vec3(1.0, 0.98, 0.84);
  c = mix(c, vec3(0.78, 1.0, 0.45), smoothstep(0.0, 0.1, u));
  c = mix(c, vec3(0.25, 0.94, 0.88), smoothstep(0.08, 0.22, u));
  c = mix(c, vec3(0.29, 0.6, 1.0), smoothstep(0.2, 0.38, u));
  c = mix(c, vec3(0.48, 0.32, 1.0), smoothstep(0.36, 0.56, u));
  c = mix(c, vec3(0.72, 0.24, 0.94), smoothstep(0.55, 0.85, u));
  return c;
}
void main() {
  // Louder, the hot middle colours spread further out; taller peaks run hotter still.
  float u = clamp(vU * (1.1 - uEnergy * 0.3) - vH * 0.06, 0.0, 1.0);
  vec3 col = hueShift(ramp(u), uHue * (0.3 + vU));
  float bright = 0.2 + vH * 0.8 + (1.0 - vU) * (0.1 + uLevel * 0.35) + uKick * 0.45 * (1.0 - vAge);
  float alpha = bright * pow(1.0 - vAge, 1.4) * smoothstep(1.0, 0.9, vU) * 0.32 * uFade;
  gl_FragColor = vec4(col, alpha);
}
`

const GLOW_FRAGMENT = /*glsl*/ `
uniform float uLevel;
uniform float uKick;
uniform float uHue;
uniform float uFade;
varying vec2 vUv;
${HUE_SHIFT}
void main() {
  vec2 d = (vUv - 0.5) * vec2(1.0, 2.2);
  float g = exp(-dot(d, d) * 14.0);
  gl_FragColor = vec4(hueShift(vec3(0.85, 1.0, 0.7), uHue * 0.5), g * (0.02 + uLevel * 0.2 + uKick * 0.25) * uFade);
}
`

function makeWave() {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50)
  const history = new Uint8Array(SPECTRUM_BANDS * WAVE_ROWS)
  const texture = new THREE.DataTexture(history, SPECTRUM_BANDS, WAVE_ROWS, THREE.RedFormat, THREE.UnsignedByteType)
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearFilter
  texture.needsUpdate = true
  const uniforms = { uSpectrum: { value: texture }, uTime: { value: 0 }, uLevel: { value: 0 }, uKick: { value: 0 }, uHue: { value: 0 }, uEnergy: { value: 0 }, uFade: { value: 1 } }
  const geometry = new THREE.PlaneGeometry(WAVE_WIDTH, WAVE_DEPTH, MESH.wave, WAVE_ROWS - 1)
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: WAVE_VERTEX,
    fragmentShader: WAVE_FRAGMENT,
    wireframe: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  })
  const glowGeometry = new THREE.PlaneGeometry(2.6, 1.3)
  const glowMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: GLOW_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  })
  const glow = new THREE.Mesh(glowGeometry, glowMaterial)
  glow.position.set(0, 0.55, -0.1)
  scene.add(glow, new THREE.Mesh(geometry, material))

  let owed = 0
  return {
    scene,
    camera,
    update({ time, bass, mid, kick, energy, hue, spectrum }, dt) {
      uniforms.uTime.value = time
      uniforms.uLevel.value = Math.min(1, bass * 0.7 + mid * 0.5)
      uniforms.uKick.value = kick
      uniforms.uHue.value = hue
      uniforms.uEnergy.value = energy
      owed += dt * WAVE_ROWS_PER_SECOND
      if (owed < 1) return
      const rows = Math.min(Math.floor(owed), WAVE_ROWS)
      owed -= Math.floor(owed)
      // Older moments roll back; the newest goes in front (rows repeat when frames are slow).
      history.copyWithin(SPECTRUM_BANDS * rows, 0, SPECTRUM_BANDS * (WAVE_ROWS - rows))
      for (let r = 0; r < rows; r++) history.set(spectrum, r * SPECTRUM_BANDS)
      texture.needsUpdate = true
    },
    setFade(fade) {
      uniforms.uFade.value = fade
    },
    resize(aspect, height) {
      camera.aspect = aspect
      // Low and level, so the ridge reads as a skyline across the strip.
      const distance = fitDistance(camera, aspect, FIT.wave)
      camera.position.set(0, distance * FIT.wave.lift, distance)
      camera.lookAt(0, FIT.wave.lookY, -0.3)
      camera.updateProjectionMatrix()
    },
    dispose() {
      geometry.dispose()
      material.dispose()
      glowGeometry.dispose()
      glowMaterial.dispose()
      texture.dispose()
    }
  }
}

// ── Ring ──

/** Lines round the ring. */
const RING_COLUMNS = MESH.ring[0]
/** Moments of the spectrum kept: each a layer of lines, the newest innermost, older ones drifting out. */
const RING_ROWS = MESH.ring[1]
/** Layers pushed out per second. */
const RING_ROWS_PER_SECOND = 24

const RING_VERTEX = /*glsl*/ `
uniform sampler2D uSpectrum;
uniform float uTime;
uniform float uBass;
uniform float uKick;
uniform float uFade;
attribute vec3 aLine;
varying float vS;
varying float vU;
varying float vAge;
varying float vEnd;
${NOISE}
void main() {
  // aLine: where round the ring (0 to 1), which layer (0 newest), which end of the line (-1 bottom, 1 top).
  float u = aLine.x;
  float age = aLine.y;
  float end = aLine.z;
  float a = u * 6.2831853;
  // The spectrum mirrored round the ring: bass at the front and back, treble at the sides.
  float m = abs(fract(u * 2.0) * 2.0 - 1.0);
  float s = texture2D(uSpectrum, vec2(pow(m, 0.8) * 0.92 + 0.01, age)).r;
  // Out of round: slow noise round the ring, the bass pushing it out; older layers further out.
  vec3 dir = vec3(cos(a), 0.0, sin(a));
  float wobble = snoise(dir * 1.3 + vec3(0.0, uTime * 0.18, 0.0)) * 0.07;
  float r = 1.0 + wobble + uBass * 0.05 + uKick * 0.04 + age * 0.09;
  // The band's height: a little always, the music's level at that point, a kick lifting it all.
  float band = (0.1 + s * 0.36 + uKick * 0.08) * (1.0 - age * 0.45) * (0.3 + 0.7 * uFade);
  // Each line's ends jitter a touch with the treble's grain, for the jagged edge.
  float jag = snoise(vec3(u * 90.0, age * 5.0, uTime * 2.0)) * 0.02 * (0.4 + s);
  float y = end * (band + jag) + snoise(dir * 2.0 + uTime * 0.25) * 0.05;
  vS = s;
  vU = u;
  vAge = age;
  vEnd = end;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(dir * r + vec3(0.0, y, 0.0), 1.0);
}
`

const RING_FRAGMENT = /*glsl*/ `
uniform float uHue;
uniform float uEnergy;
uniform float uKick;
uniform float uFade;
varying float vS;
varying float vU;
varying float vAge;
varying float vEnd;
${HUE_SHIFT}
void main() {
  // A sunset round the ring (gold, orange, coral, crimson, twice round), the music's level
  // warming each point a step along it; only the loudest peaks go towards white.
  float k = fract(vU * 2.0 + 0.12 + vS * 0.18);
  float w = 0.5 - 0.5 * cos(k * 6.2831853);
  vec3 col = mix(vec3(1.0, 0.8, 0.22), vec3(1.0, 0.48, 0.1), smoothstep(0.0, 0.35, w));
  col = mix(col, vec3(1.0, 0.27, 0.36), smoothstep(0.35, 0.7, w));
  col = mix(col, vec3(0.86, 0.1, 0.34), smoothstep(0.7, 1.0, w));
  col = hueShift(col, uHue * 0.5);
  col = mix(col, vec3(1.0, 0.95, 0.85), clamp((vS - 0.6) * 1.4 + uKick * 0.25, 0.0, 0.6));
  // Brightest at the edges of the band, like light caught on a rim.
  float rim = 0.55 + 0.45 * abs(vEnd);
  float alpha = (0.32 + vS * 0.46 + uEnergy * 0.12 + uKick * 0.2) * rim * pow(1.0 - vAge, 1.3) * uFade;
  gl_FragColor = vec4(col, alpha);
}
`

const RING_GLOW_VERTEX = 'varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }'

const RING_GLOW_FRAGMENT = /*glsl*/ `
uniform float uLevel;
uniform float uKick;
uniform float uHue;
uniform float uFade;
varying vec2 vP;
${HUE_SHIFT}
void main() {
  // A soft halo on the ring, in its plane: strongest at radius 1, fading in and out from it.
  float d = length(vP) - 1.05;
  float g = exp(-d * d * 28.0);
  vec3 col = hueShift(vec3(1.0, 0.45, 0.2), uHue * 0.5);
  gl_FragColor = vec4(col, g * (0.1 + uLevel * 0.22 + uKick * 0.2) * uFade);
}
`

function makeRing() {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50)
  const history = new Uint8Array(SPECTRUM_BANDS * RING_ROWS)
  const texture = new THREE.DataTexture(history, SPECTRUM_BANDS, RING_ROWS, THREE.RedFormat, THREE.UnsignedByteType)
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearFilter
  texture.needsUpdate = true
  const uniforms = {
    uSpectrum: { value: texture },
    uTime: { value: 0 },
    uBass: { value: 0 },
    uLevel: { value: 0 },
    uKick: { value: 0 },
    uHue: { value: 0 },
    uEnergy: { value: 0 },
    uFade: { value: 1 }
  }
  // Every line is two points; their positions are worked out in the shader from aLine.
  const lines = new Float32Array(RING_COLUMNS * RING_ROWS * 2 * 3)
  let i = 0
  for (let row = 0; row < RING_ROWS; row++) {
    for (let c = 0; c < RING_COLUMNS; c++) {
      // Each layer's lines a little offset from the one inside it, so they don't stack exactly.
      const u = (c + (row % 2) * 0.5) / RING_COLUMNS
      const age = row / (RING_ROWS - 1)
      lines.set([u, age, -1, u, age, 1], i)
      i += 6
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('aLine', new THREE.BufferAttribute(lines, 3))
  // Nothing to place from `position` (the shader does it), but three wants one for its bounds.
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(lines.length), 3))
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2)
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: RING_VERTEX,
    fragmentShader: RING_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  })
  const ring = new THREE.LineSegments(geometry, material)
  ring.frustumCulled = false
  const glowGeometry = new THREE.PlaneGeometry(3, 3)
  const glowMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: RING_GLOW_VERTEX,
    fragmentShader: RING_GLOW_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide
  })
  const glow = new THREE.Mesh(glowGeometry, glowMaterial)
  glow.rotation.x = -Math.PI / 2
  const group = new THREE.Group()
  group.add(glow, ring)
  group.scale.set(FIT.ring.spread, FIT.ring.height, FIT.ring.spread)
  group.position.y = FIT.ring.lift   // the near side comes out bigger: lift it so the whole ellipse sits in the strip
  scene.add(group)

  let owed = 0
  return {
    scene,
    camera,
    update({ time, bass, mid, kick, energy, hue, spectrum }, dt) {
      uniforms.uTime.value = time
      uniforms.uBass.value = bass
      uniforms.uLevel.value = Math.min(1, bass * 0.7 + mid * 0.5)
      uniforms.uKick.value = kick
      uniforms.uHue.value = hue
      uniforms.uEnergy.value = energy
      // Turning slowly, faster when it's loud; tipping gently towards you and away.
      group.rotation.y += dt * (0.12 + energy * 0.3 + kick * 0.5)
      group.rotation.x = FIT.ring.tilt + Math.sin(time * 0.11) * 0.06
      group.rotation.z = Math.sin(time * 0.07) * 0.08
      owed += dt * RING_ROWS_PER_SECOND
      if (owed < 1) return
      const rows = Math.min(Math.floor(owed), RING_ROWS)
      owed -= Math.floor(owed)
      history.copyWithin(SPECTRUM_BANDS * rows, 0, SPECTRUM_BANDS * (RING_ROWS - rows))
      for (let r = 0; r < rows; r++) history.set(spectrum, r * SPECTRUM_BANDS)
      texture.needsUpdate = true
    },
    setFade(fade) {
      uniforms.uFade.value = fade
    },
    resize(aspect, height) {
      camera.aspect = aspect
      camera.position.set(0, 0, fitDistance(camera, aspect, FIT.ring))
      camera.updateProjectionMatrix()
    },
    dispose() {
      geometry.dispose()
      material.dispose()
      glowGeometry.dispose()
      glowMaterial.dispose()
      texture.dispose()
    }
  }
}


// ── Hearing it (vaporTV's levels.ts, for any sample rate) ──

/** Measures a level against the voice's own range: a quiet voice swings 0 to 1 as fully as a loud one. */
function gauge(minSpan = 0.08) {
  let low = 1, high = 0;
  return (x, dt) => {
    low = x < low ? x : low + (x - low) * Math.min(1, dt * 0.15);
    high = x > high ? x : high + (x - high) * Math.min(1, dt * 0.12);
    return Math.min(1, Math.max(0, (x - low) / Math.max(high - low, minSpan)));
  };
}

/** Reads whichever analyser is live into the looks' levels: quick to rise, slower to fall. */
function listener(getAnalyser) {
  const spectrum = new Uint8Array(SPECTRUM_BANDS);
  const smooth = new Float32Array(SPECTRUM_BANDS);
  const floor = new Float32Array(SPECTRUM_BANDS);
  const levels = { time: 0, bass: 0, mid: 0, high: 0, kick: 0, beat: false, beats: 0, energy: 0, hue: 0, spectrum };
  const bassGauge = gauge(), midGauge = gauge(), highGauge = gauge(), energyGauge = gauge(0.05);
  let bins = new Uint8Array(0), binHz = 1, mapped = null, at = [], top = 10000;
  let bassSlow = 0, sinceKick = 1, swing = 0, swingSpeed = 0, side = 1;
  // A voice, not a band: 80 Hz up to 10 kHz (or what the sample rate allows), log spaced.
  const remap = (node, sampleRate) => {
    bins = new Uint8Array(node.frequencyBinCount);
    binHz = sampleRate / node.fftSize;
    top = Math.min(10000, sampleRate * 0.45);
    at = Array.from({ length: SPECTRUM_BANDS }, (_, i) => Math.min(bins.length - 2, (80 * Math.pow(top / 80, i / (SPECTRUM_BANDS - 1))) / binHz));
    mapped = node;
  };
  const average = (fromHz, toHz) => {
    const from = Math.max(1, Math.floor(fromHz / binHz));
    const to = Math.max(from + 1, Math.min(bins.length, Math.ceil(toHz / binHz)));
    let sum = 0;
    for (let i = from; i < to; i++) sum += bins[i];
    return sum / (to - from) / 255;
  };
  const follow = (was, now, fall = 0.1) => was + (now - was) * (now > was ? 0.6 : fall);
  return (playing, dt) => {
    // Nothing to hear (it's working, or idle): a slow drift rather than stopping dead.
    levels.time += dt * (playing ? 1 : 0.25);
    const a = playing ? getAnalyser() : null;
    const node = a && a.node;
    if (node) { if (node !== mapped) remap(node, a.sampleRate || 48000); node.getByteFrequencyData(bins); }
    const bass = node ? bassGauge(average(80, 300), dt) : 0;
    levels.bass = follow(levels.bass, bass);
    levels.mid = follow(levels.mid, node ? midGauge(average(300, 2000), dt) : 0);
    levels.high = follow(levels.high, node ? highGauge(average(2000, top), dt) : 0);
    levels.energy = follow(levels.energy, node ? energyGauge(average(80, top), dt) : 0, 0.04);

    // A kick: the low end jumping well above where it's been lately (in speech, a stressed syllable).
    sinceKick += dt;
    levels.beat = false;
    if (bass - bassSlow > 0.22 && bass > 0.55 && sinceKick > 0.2) {
      levels.kick = 1; levels.beat = true; levels.beats++; sinceKick = 0;
      swingSpeed += side * (1.0 + levels.energy * 1.2); side = -side;
    }
    bassSlow += (bass - bassSlow) * Math.min(1, dt * 4);
    levels.kick *= Math.exp(-dt * 5);

    // The colours: a slow drift round, louder drifting faster, and a springy swing on each kick.
    swingSpeed += -swing * 9 * dt - swingSpeed * 3 * dt;
    swing += swingSpeed * dt;
    levels.hue = Math.sin(levels.time * (0.05 + levels.energy * 0.04)) * 0.3 + swing;

    for (let b = 0; b < SPECTRUM_BANDS; b++) {
      let level = 0;
      if (node) {
        const i = Math.floor(at[b]);
        level = (bins[i] + (bins[i + 1] - bins[i]) * (at[b] - i)) / 255;
      }
      floor[b] += (level - floor[b]) * Math.min(1, dt * 0.5);
      const base = Math.max(0, (level - 0.35) / 0.65);
      const rise = Math.max(0, level - floor[b]) * 4;
      const v = Math.min(1, (base * 0.45 + rise) * (1 + (b / SPECTRUM_BANDS) * 0.8));
      smooth[b] += (v - smooth[b]) * (v > smooth[b] ? 0.7 : 0.14);
      spectrum[b] = Math.round(smooth[b] * 255);
    }
    return levels;
  };
}

// ── Mix: the looks take turns, changing over on a beat (vaporTV's visualizerSwitch.ts) ──
const SWITCH_TIMING = { minHold: 6, maxHold: 10, giveUp: 20, fade: 0.7, drop: 0.3 };
function switcher(count, timing = SWITCH_TIMING) {
  const fades = new Float32Array(count);
  fades[0] = 1;
  let current = 0, next = -1, progress = 0, held = 0, recent = 0;
  return (beat, energy, playing, dt) => {
    const drop = energy - recent > timing.drop;
    recent += (energy - recent) * Math.min(1, dt * 0.15);
    if (next >= 0) {
      progress = Math.min(1, progress + dt / timing.fade);
      const e = progress * progress * (3 - 2 * progress);
      fades[current] = 1 - e; fades[next] = e;
      if (progress >= 1) { current = next; next = -1; held = 0; }
      return fades;
    }
    if (!playing || count < 2) return fades;
    held += dt;
    if ((beat && held >= timing.minHold && drop) || (beat && held >= timing.maxHold) || held >= timing.giveUp) {
      next = (current + 1) % count; progress = 0;
    }
    return fades;
  };
}

// ── The canvas ──
const LOOKS = { orb: () => makeOrb(), wave: () => makeWave(), ring: () => makeRing() };

function createViz3d(stage, { look = 'mix', analyser = () => null, active = () => true } = {}) {
  let canvas = null, renderer = null, looks = [], frame = 0, observer = null, stopped = true;

  function start() {
    if (!stopped) return true;
    stopped = false;
    canvas = document.createElement('canvas');
    canvas.className = 'vp-viz';
    canvas.setAttribute('aria-hidden', 'true');
    stage.insertBefore(canvas, stage.firstChild);
    try {
      renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
    } catch (e) {
      console.warn('[voice] no WebGL for the visualizer:', e.message);
      canvas.remove(); canvas = null; stopped = true;
      return false;
    }
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    // Cleared once a frame, then each look showing drawn over it (they add light, so they blend).
    renderer.autoClear = false;
    looks = look === 'mix' ? [makeOrb(), makeWave(), makeRing()] : [(LOOKS[look] || LOOKS.orb)()];
    const fit = () => {
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      for (const l of looks) l.resize(w / h, h);
    };
    fit();
    observer = new ResizeObserver(fit);
    observer.observe(canvas);
    const hear = listener(analyser);
    const turns = switcher(looks.length);
    let seenBeats = 0, last = performance.now();
    const tick = (now) => {
      frame = requestAnimationFrame(tick);
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      const playing = active();
      const levels = hear(playing, dt);
      const beat = levels.beats !== seenBeats;
      seenBeats = levels.beats;
      const fades = turns(beat, levels.energy, playing, dt);
      renderer.clear();
      looks.forEach((l, i) => {
        // Every look follows the voice, shown or not, so the next one comes in already moving.
        l.setFade(fades[i]);
        l.update(levels, dt);
        if (fades[i] > 0.001) renderer.render(l.scene, l.camera);
      });
    };
    // Shaders compiled and each look drawn once unseen before the first frame, so nothing stalls; then it fades in.
    const mine = renderer;
    Promise.all(looks.map(l => (renderer.compileAsync ? renderer.compileAsync(l.scene, l.camera) : Promise.resolve()).catch(() => {})))
      .then(() => {
        if (stopped || renderer !== mine) return;
        for (const l of looks) { l.setFade(0); renderer.render(l.scene, l.camera); }
        renderer.clear();
        last = performance.now();
        frame = requestAnimationFrame(tick);
        canvas.classList.add('ready');
      });
    return true;
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    if (observer) observer.disconnect();
    for (const l of looks) l.dispose();
    looks = [];
    try { renderer.forceContextLoss(); renderer.dispose(); } catch (_) {}
    renderer = null;
    if (canvas) canvas.remove();
    canvas = null;
  }

  return { start, stop, running: () => !stopped };
}

module.exports = { createViz3d, SPECTRUM_BANDS, listener, switcher, FIT, makeOrb, makeWave, makeRing };
