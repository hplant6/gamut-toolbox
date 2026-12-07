// viz3d — voice mode's visualizer: vaporTV's Wave (its now-playing visualizer, ~/steamtv
// src/renderer/src/music/Visualizer.tsx and levels.ts), a wireframe landscape of the sound
// rolling back from the front, fitted across voice mode's strip under the chat and drawn in
// the theme's graph colours (Graph 1 at the sides to Graph 2 in the middle). What it hears is
// your microphone while you talk and Claude's voice while it speaks (each an AnalyserNode),
// read the way vaporTV reads its music.
//
//   const v = createViz3d(stage, { analyser: () => ({ node: AnalyserNode, sampleRate }) | null,
//                                  active: () => boolean,
//                                  colors: () => ({ g1: [r, g, b], g2: [r, g, b] }) });   // 0..1
//   v.start(); v.stop();   (start makes its own canvas + WebGL context, stop gives them back)

const THREE = require('three');

const SPECTRUM_BANDS = 128;

// ── Fitting it into the strip ──
// Its extent (world units round its centre); the camera backs off until it fits the strip's
// height, and the landscape is stretched sideways to run past both ends of the strip, however
// wide (its edges fade out off-screen).
const FIT = { halfW: 3.6, halfH: 0.9, room: 1.0, lift: 0.35, lookY: 0.62, overhang: 1.12 };
// Lines across: enough that stretched across a wide window it still reads as a mesh.
const MESH = 170;
function fitDistance(camera, aspect, f) {
  const t = Math.tan((camera.fov * Math.PI) / 360);
  return Math.max(f.halfH / t, f.halfW / (t * aspect)) * f.room;
}

// ── Wave ──

/** Moments of the spectrum kept, front row newest. */
const WAVE_ROWS = 48
/** Rows pushed back per second. */
const WAVE_ROWS_PER_SECOND = 30
const WAVE_WIDTH = 7.6   // vaporTV: 4.2; resize() stretches it further to the strip's width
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
uniform float uEnergy;
uniform float uFade;
uniform vec3 uGraph1;
uniform vec3 uGraph2;
varying float vU;
varying float vH;
varying float vAge;
// The theme's graph ramp, Graph 2 in the middle out to Graph 1 at the sides (vaporTV's ran
// white, lime, cyan, blue, violet, magenta); the tallest peaks whiten a little, as light does.
vec3 ramp(float u, float h) {
  vec3 c = mix(uGraph2, uGraph1, smoothstep(0.04, 0.45, u));
  return mix(c, vec3(1.0), smoothstep(0.6, 1.2, h) * 0.2);
}
void main() {
  // Louder, the middle colour spreads further out; taller peaks run hotter still.
  float u = clamp(vU * (1.1 - uEnergy * 0.3) - vH * 0.06, 0.0, 1.0);
  vec3 col = ramp(u, vH);
  float bright = 0.2 + vH * 0.8 + (1.0 - vU) * (0.1 + uLevel * 0.35) + uKick * 0.45 * (1.0 - vAge);
  float alpha = bright * pow(1.0 - vAge, 1.4) * smoothstep(1.0, 0.9, vU) * 0.27 * uFade;
  gl_FragColor = vec4(col, alpha);
}
`

const GLOW_FRAGMENT = /*glsl*/ `
uniform float uLevel;
uniform float uKick;
uniform float uFade;
uniform vec3 uGraph2;
varying vec2 vUv;
void main() {
  vec2 d = (vUv - 0.5) * vec2(1.0, 2.2);
  float g = exp(-dot(d, d) * 14.0);
  gl_FragColor = vec4(mix(uGraph2, vec3(1.0), 0.3), g * (0.02 + uLevel * 0.2 + uKick * 0.25) * uFade);
}
`

function makeWave(colors) {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50)
  const history = new Uint8Array(SPECTRUM_BANDS * WAVE_ROWS)
  const texture = new THREE.DataTexture(history, SPECTRUM_BANDS, WAVE_ROWS, THREE.RedFormat, THREE.UnsignedByteType)
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearFilter
  texture.needsUpdate = true
  const uniforms = { uSpectrum: { value: texture }, uTime: { value: 0 }, uLevel: { value: 0 }, uKick: { value: 0 }, uEnergy: { value: 0 }, uFade: { value: 1 }, uGraph1: { value: new THREE.Color(1, 0.34, 0.13) }, uGraph2: { value: new THREE.Color(1, 0.88, 0.42) } }
  const geometry = new THREE.PlaneGeometry(WAVE_WIDTH, WAVE_DEPTH, MESH, WAVE_ROWS - 1)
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
  const land = new THREE.Mesh(geometry, material)
  scene.add(glow, land)

  let owed = 0
  return {
    scene,
    camera,
    update({ time, bass, mid, kick, energy, spectrum }, dt) {
      uniforms.uTime.value = time
      uniforms.uLevel.value = Math.min(1, bass * 0.7 + mid * 0.5)
      uniforms.uKick.value = kick
      uniforms.uEnergy.value = energy
      // The theme's colours (cheap to ask: the caller caches them), so a theme change shows at once.
      const c = colors && colors()
      if (c) { uniforms.uGraph1.value.setRGB(c.g1[0], c.g1[1], c.g1[2]); uniforms.uGraph2.value.setRGB(c.g2[0], c.g2[1], c.g2[2]) }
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
      const distance = fitDistance(camera, aspect, FIT)
      camera.position.set(0, distance * FIT.lift, distance)
      camera.lookAt(0, FIT.lookY, -0.3)
      camera.updateProjectionMatrix()
      // Stretched to the strip's width (at the landscape's middle), a little past each end.
      const seen = distance * Math.tan((camera.fov * Math.PI) / 360) * aspect
      land.scale.x = Math.max(1, (seen * FIT.overhang) / (WAVE_WIDTH / 2))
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

// ── The canvas ──
function createViz3d(stage, { analyser = () => null, active = () => true, colors = null } = {}) {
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
    looks = [makeWave(colors)];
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
    let last = performance.now();
    const tick = (now) => {
      frame = requestAnimationFrame(tick);
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      const playing = active();
      const levels = hear(playing, dt);
      renderer.clear();
      for (const l of looks) { l.setFade(1); l.update(levels, dt); renderer.render(l.scene, l.camera); }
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

module.exports = { createViz3d, SPECTRUM_BANDS, listener, FIT, makeWave };
