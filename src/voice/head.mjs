// head — voice mode's talking head: pistonTV's (~/steamtv-esde src/renderer/src/voice/head.ts and
// stage.ts; Beacon's before it), a mirrored helmet with glowing eyes and mouth that blink, glance
// about, think and talk. It slides up in the ring's place while Claude works, speaks or asks.
//
// The model isn't part of Gamut: it's a likeness of a film character, so it must never go in this
// (public) repo or a release. Main reads it from <userData>/voice/head.glb; without that file
// voice mode is just its ring and visualizer.
//
// An ES module, unlike its neighbours: three's GLTFLoader only comes as one, and it finds 'three'
// through the import map in index.html.
//
//   const h = await createHead(panel, { model: ArrayBuffer, state: () => ({ mood, up, mouth }) });
//   h.dispose();
//
// Head +Z is towards the viewer, Y up; sizes in metres (it's 0.28 tall).

import * as THREE from 'three'
import { GLTFLoader } from '../vendor/three/loaders/GLTFLoader.js'   // not from node_modules: builds leave its folder out (src/vendor/three/README.txt)

// A mood sets how it holds itself: pose = yaw, pitch (+ looks down) and roll in radians; look = where
// the eyes rest, wander = how far they stray from there; pucker = a small "hmm" of a mouth.
const CALM = { pose: [0, 0.04, 0], drift: 0.035, squint: 0, widen: 0, smile: 0, pucker: 0, look: [0, 0], wander: [0.004, 0.003], glanceEvery: [0.9, 2.8] }
const MOODS = {
  resting: CALM,
  listening: { ...CALM, pose: [0.04, 0.03, 0.1], drift: 0.05, widen: 0.6, smile: 0.25, wander: [0.0025, 0.0015], glanceEvery: [1.4, 3.5] },
  // Thinking: tipped up and aside, eyes narrowed and up in one corner, swapping sides now and then.
  working: { ...CALM, pose: [-0.16, -0.12, -0.05], drift: 0.08, squint: 0.65, pucker: 0.45, look: [0.0065, 0.006], wander: [0.0015, 0.001], glanceEvery: [1.2, 2.8] },
  speaking: { ...CALM, pose: [0.02, 0, 0], drift: 0.09, smile: 0.15, wander: [0.003, 0.002], glanceEvery: [1, 2.6] },
  // A question for you: tilted, eyes wide and on you.
  asking: { ...CALM, pose: [0.05, 0.02, 0.16], drift: 0.05, widen: 0.8, wander: [0.0015, 0.001], glanceEvery: [2, 4] }
}

const between = (a, b) => a + Math.random() * (b - a)
const clamp = (v) => Math.min(1, Math.max(0, v))

/** Follows a target smoothly without overshooting; stepped exactly, so it's steady at any frame rate. */
class Spring {
  x = 0
  v = 0
  step(to, dt, speed) {
    const d = this.x - to
    const e = Math.exp(-speed * dt)
    const j = (this.v + speed * d) * dt
    this.x = to + (d + j) * e
    this.v = (this.v - speed * j) * e
    return this.x
  }
}

/** Shut fast, opened a little slower: 0 to 1 to 0 over 0.17 s. */
function blinkAt(s) {
  if (s < 0 || s > 0.17) return 0
  return s < 0.06 ? s / 0.06 : 1 - (s - 0.06) / 0.11
}

function canvasOf(w, h) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  return canvas.getContext('2d')
}

/** What the chrome reflects: a photo studio. A bright sky, a hard dark horizon, a grey floor and white softboxes. */
function studio(renderer) {
  const w = 1024
  const h = 512
  const c = canvasOf(w, h)
  const grey = (v) => `rgb(${[v, v, v].map((x) => Math.round(x * 255)).join(' ')})`
  const sky = c.createLinearGradient(0, 0, 0, h / 2)
  sky.addColorStop(0, grey(0.92))
  sky.addColorStop(0.65, grey(0.55))
  sky.addColorStop(1, grey(0.02))
  c.fillStyle = sky
  c.fillRect(0, 0, w, h / 2)
  const floor = c.createLinearGradient(0, h / 2, 0, h)
  floor.addColorStop(0, grey(0.05))
  floor.addColorStop(1, grey(0.28))
  c.fillStyle = floor
  c.fillRect(0, h / 2, w, h / 2)
  c.globalCompositeOperation = 'lighter'
  // Across, up (both 0 to 1), width, height, brightness; insets laid over one another for a soft edge.
  for (const [u, v, bw, bh, a] of [[0.72, 0.8, 170, 70, 1], [0.22, 0.68, 60, 120, 0.8], [0.47, 0.62, 220, 18, 0.7], [0.95, 0.7, 50, 90, 0.6]]) {
    c.fillStyle = `rgb(255 255 255 / ${a / 6})`
    for (let k = 0; k < 6; k++) {
      const inset = k * Math.min(bw, bh) * 0.06
      c.fillRect(u * w - bw / 2 + inset, (1 - v) * h - bh / 2 + inset, bw - inset * 2, bh - inset * 2)
    }
  }
  // Low strips in colour, so the helmet's lower half isn't lost in the dark: warm on one side, blue on the other.
  for (const [u, rgb] of [[0.08, '255 150 50'], [0.6, '80 120 255']]) {
    c.save()
    c.translate(u * w, h * 0.66)
    c.scale(0.8, 1)
    const g = c.createRadialGradient(0, 0, 0, 0, 0, 100)
    g.addColorStop(0, `rgb(${rgb} / 0.5)`)
    g.addColorStop(0.5, `rgb(${rgb} / 0.2)`)
    g.addColorStop(1, `rgb(${rgb} / 0)`)
    c.fillStyle = g
    c.fillRect(-100, -100, 200, 200)
    c.restore()
  }
  const texture = new THREE.CanvasTexture(c.canvas)
  texture.mapping = THREE.EquirectangularReflectionMapping
  texture.colorSpace = THREE.SRGBColorSpace
  const pmrem = new THREE.PMREMGenerator(renderer)
  const target = pmrem.fromEquirectangular(texture)
  pmrem.dispose()
  texture.dispose()
  return target
}

/** A soft round spot fading to nothing: the light round each eye, and the shadow on the floor. */
function spot(colour) {
  const c = canvasOf(128, 128)
  const g = c.createRadialGradient(64, 64, 0, 64, 64, 64)
  g.addColorStop(0, `rgb(${colour} / 0.9)`)
  g.addColorStop(0.35, `rgb(${colour} / 0.25)`)
  g.addColorStop(1, `rgb(${colour} / 0)`)
  c.fillStyle = g
  c.fillRect(0, 0, 128, 128)
  const texture = new THREE.CanvasTexture(c.canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

/** An eye or the mouth: its shape, and the light round it, moved as one. */

/** Loads the head. `still`: no swaying or glancing about, just blinks and the mouth. */
async function makeHead(renderer, model, still) {
  const gltf = await new GLTFLoader().parseAsync(model, '')
  const scene = new THREE.Scene()
  const env = studio(renderer)
  scene.environment = env.texture
  // A touch to the right of it and below its eyes, looking up into the face. (The field of view is set by the stage.)
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 5)
  camera.position.set(0.13, 0.11, 0.66)
  camera.lookAt(0, 0.135, 0.02)
  const key = new THREE.DirectionalLight(0xffffff, 1.6)
  key.position.set(0.3, 0.9, 0.6)
  scene.add(key)

  const head = gltf.scene.getObjectByName('Head') ?? gltf.scene
  scene.add(gltf.scene)
  const extra = []
  const materialOf = (name) => (gltf.scene.getObjectByName(name))?.material
  const visor = materialOf('visor_LP')
  if (visor) {
    visor.color.setScalar(0.97)
    visor.metalness = 1
    visor.roughness = 0.04
  }
  // The face glass: dark, its reflections faint, so the eyes and mouth stand out.
  const glass = materialOf('monitor_LP')
  if (glass) {
    glass.roughness = 0.12
    glass.envMapIntensity = 0.35
  }

  // The lights at its ears: teal, not washed out to white.
  const ears = materialOf('ears_screw_LP')
  if (ears) ears.emissiveIntensity = 0.9

  const white = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, side: THREE.DoubleSide })
  const light = spot('210 224 255')
  extra.push(white, light)
  const feature = (name, size, alpha) => {
    const mesh = gltf.scene.getObjectByName(name)
    ;(mesh.material).dispose()
    mesh.material = white
    // Compressing the model may have given the mesh a scale and place of its own: a plain group at its middle moves it instead.
    const group = new THREE.Group()
    scene.updateMatrixWorld(true)
    const rest = head.worldToLocal(new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3()))
    group.position.copy(rest)
    group.quaternion.copy(mesh.quaternion)
    head.add(group)
    scene.updateMatrixWorld(true)
    group.attach(mesh)
    const plane = new THREE.PlaneGeometry(...size)
    const material = new THREE.MeshBasicMaterial({ map: light, transparent: true, opacity: alpha, depthWrite: false, toneMapped: false })
    extra.push(plane, material)
    const glow = new THREE.Mesh(plane, material)
    // The shapes lie in their own XZ, facing +Y: the light just behind them.
    glow.rotation.x = -Math.PI / 2
    glow.position.y = -0.0008
    group.add(glow)
    return {
      group,
      rest,
      glow,
      shape(weights) {
        for (const [shape, weight] of Object.entries(weights)) {
          const i = mesh.morphTargetDictionary?.[shape]
          if (i !== undefined && mesh.morphTargetInfluences) mesh.morphTargetInfluences[i] = weight
        }
      }
    }
  }
  const eyes = [feature('Eye_L', [0.085, 0.085], 0.75), feature('Eye_R', [0.085, 0.085], 0.75)]
  const lips = feature('Mouth', [0.075, 0.045], 0.6)

  // Its shadow on the floor, under the chin.
  const dark = spot('0 0 0')
  const shadowPlane = new THREE.PlaneGeometry(0.46, 0.34)
  const shadowMaterial = new THREE.MeshBasicMaterial({ map: dark, transparent: true, depthWrite: false, toneMapped: false })
  extra.push(dark, shadowPlane, shadowMaterial)
  const shadow = new THREE.Mesh(shadowPlane, shadowMaterial)
  shadow.rotation.x = -Math.PI / 2
  shadow.position.y = -0.012
  shadow.renderOrder = -1
  scene.add(shadow)

  const s = { yaw: new Spring(), pitch: new Spring(), roll: new Spring(), lookX: new Spring(), lookY: new Spring(), open: new Spring(), round: new Spring(), wide: new Spring(), smile: new Spring(), squint: new Spring(), happy: new Spring(), widen: new Spring() }
  let t = 0
  let nextBlink = 1.5
  let blinkStart = -10
  let doubleBlink = false
  let nextGlance = 0.8
  let glance = [0, 0]
  let word = -1
  let was = 'resting'
  let happyUntil = 0

  const look = (mood) => {
    const { look: at, wander } = MOODS[mood]
    if (mood === 'working') {
      // Up into one corner or the other; now and then back at you.
      if (Math.random() < 0.12) return [0, 0.001]
      return [(Math.random() < 0.5 ? -1 : 1) * at[0] + between(-wander[0], wander[0]), at[1] + between(-wander[1], wander[1])]
    }
    if (Math.random() < 0.4) return at
    return [at[0] + between(-wander[0], wander[0]), at[1] + between(-wander[1], wander[1])]
  }

  return {
    scene,
    camera,
    update(mood, mouth, dt) {
      t += dt
      const now = MOODS[mood]
      const talking = mood === 'speaking' || (mouth?.level ?? 0) > 0
      // About a turn a minute, wobbling: the reflections slide over the chrome.
      if (!still) scene.environmentRotation.set(0.25 * Math.sin(t * 0.31), t * 0.1, 0)
      if (mood !== was) {
        // A reply: a quick smile.
        if (mood === 'speaking') happyUntil = t + 0.9
        nextGlance = Math.min(nextGlance, t + 0.15)
        was = mood
      }
      const happy = t < happyUntil

      const open = clamp(s.open.step(mouth?.shape.open ?? 0, dt, 45))
      const round = clamp(s.round.step(talking ? (mouth?.shape.round ?? 0) : now.pucker, dt, talking ? 40 : 6))
      const wide = clamp(s.wide.step(mouth?.shape.wide ?? 0, dt, 40))
      const smile = clamp(s.smile.step(now.smile + (happy ? 0.6 : 0), dt, 8))

      if (t >= nextBlink) {
        blinkStart = t
        doubleBlink = Math.random() < 0.18
        nextBlink = t + between(2.2, 5.5)
      }
      const blink = Math.max(blinkAt(t - blinkStart), doubleBlink ? blinkAt(t - blinkStart - 0.24) : 0)
      const squint = s.squint.step(now.squint, dt, 7)
      const glad = s.happy.step(happy ? 0.85 : 0, dt, 10)
      const widen = s.widen.step(now.widen, dt, 6)
      if (t >= nextGlance) {
        glance = look(mood)
        nextGlance = t + between(...now.glanceEvery)
        // A glance often brings a blink.
        if (!still && Math.random() < 0.25) {
          blinkStart = t
          doubleBlink = false
        }
      }
      const lookX = s.lookX.step(still ? 0 : glance[0], dt, 26)
      const lookY = s.lookY.step(still ? 0 : glance[1], dt, 26)

      // A slow drift round the mood's pose, with a nod on some of the words.
      const [yaw, pitch, roll] = now.pose
      const drift = now.drift
      if (mouth && mouth.word !== word) {
        word = mouth.word
        if (!still && word >= 0) {
          if (Math.random() < 0.35) s.pitch.v += between(0.25, 0.55)
          if (Math.random() < 0.2) s.yaw.v += between(-0.35, 0.35)
        }
      }
      s.yaw.step(still ? 0 : yaw + drift * (0.6 * Math.sin(t * 0.37) + 0.4 * Math.sin(t * 0.83 + 1.3)), dt, 5)
      s.pitch.step(still ? 0 : pitch + drift * 0.7 * (0.5 * Math.sin(t * 0.29 + 0.7) + 0.5 * Math.sin(t * 0.61 + 2.1)), dt, 6)
      s.roll.step(still ? 0 : roll + drift * 0.5 * Math.sin(t * 0.23 + 0.4), dt, 4)
      head.rotation.set(s.pitch.x, s.yaw.x, -s.roll.x, 'YXZ')

      const shut = Math.min(1, blink + squint * 0.15)
      eyes.forEach((eye, i) => {
        // Across the glass they lie on (their own plane), and just clear of its curve.
        eye.group.position.set(lookX * (i ? 1.08 : 0.92), 0.0015, -lookY).applyQuaternion(eye.group.quaternion).add(eye.rest)
        eye.group.scale.setScalar(1 + 0.08 * widen)
        eye.shape({ Blink: shut, Squint: squint * (1 - shut), Happy: glad * (1 - shut) })
        eye.glow.scale.y = Math.max(0.15, 1 - 0.85 * shut) * (1 - 0.5 * glad)
      })
      lips.shape({ Open: open, Round: round, Wide: wide, Smile: smile * (1 - open) })
      lips.glow.scale.set(1 + 0.3 * wide - 0.25 * round, 1 + 1.8 * open + 1.2 * round, 1)
    },
    dispose() {
      scene.traverse((o) => {
        const m = o
        if (!m.isMesh) return
        m.geometry.dispose()
        for (const material of [m.material].flat()) {
          for (const value of Object.values(material)) if (value instanceof THREE.Texture) value.dispose()
          material.dispose()
        }
      })
      for (const x of extra) x.dispose()
      env.dispose()
    }
  }
}

// ── The canvas ──

/** The camera's distance to its face, and the part of the panel's height the head takes up. */
const HEAD_METRES = 0.279
const HEAD_DISTANCE = 0.653
const FILL = 0.79

/**
 * Draws the head into its own canvas over `panel`'s visualizer. `state()` is asked every frame:
 * { mood, up (is it showing), mouth ({ shape, level, word } or null) }.
 */
export async function createHead(panel, { model, state }) {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
  const canvas = document.createElement('canvas')
  canvas.className = 'vp-head'
  canvas.setAttribute('aria-hidden', 'true')
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' })
  renderer.setClearColor(0x000000, 0)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  let head = null, frame = 0, observer = null, stopped = false
  const dispose = () => {
    if (stopped) return
    stopped = true
    cancelAnimationFrame(frame)
    observer?.disconnect()
    head?.dispose()
    try { renderer.forceContextLoss(); renderer.dispose() } catch (_) {}
    canvas.remove()
  }
  try {
    head = await makeHead(renderer, model, calm)
    await renderer.compileAsync(head.scene, head.camera)
  } catch (e) { dispose(); throw e }

  // Over the visualizer, under the panel's text and controls.
  panel.insertBefore(canvas, panel.querySelector('.vp-viz')?.nextSibling ?? panel.firstChild)
  let width = 0, height = 0
  const fit = () => {
    width = canvas.clientWidth
    height = canvas.clientHeight
    if (!width || !height) return
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setSize(width, height, false)
  }
  fit()
  observer = new ResizeObserver(fit)
  observer.observe(canvas)

  // Where it is, 0 (below the panel) to 1 (up), on a spring with a touch of give.
  let rise = 0, riseSpeed = 0, drawn = false, last = performance.now()
  const tick = (now) => {
    frame = requestAnimationFrame(tick)
    const dt = Math.min((now - last) / 1000, 0.1)
    last = now
    if (!width || !height) return
    const { mood, up, mouth } = state()
    const to = up ? 1 : 0
    // In small steps, so a slow frame can't throw it.
    for (let left = dt; left > 0; left -= 1 / 120) {
      const step = Math.min(left, 1 / 120)
      riseSpeed += ((to - rise) * 130 - riseSpeed * 19.6) * step
      rise += riseSpeed * step
    }
    if (calm) rise = to
    // Out of sight: nothing to draw (once, to clear its last frame).
    if (!up && rise < 0.004) {
      if (drawn) { renderer.clear(); drawn = false }
      return
    }
    head.update(mood, mouth, dt)
    const { camera } = head
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(HEAD_METRES / FILL / 2 / HEAD_DISTANCE))
    camera.aspect = width / height
    camera.setViewOffset(width, height, 0, -(1 - rise) * 1.1 * height, width, height)
    renderer.render(head.scene, camera)
    drawn = true
  }
  frame = requestAnimationFrame(tick)
  return { dispose }
}
