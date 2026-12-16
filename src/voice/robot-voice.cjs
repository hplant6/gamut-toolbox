// Robot voices, made from Kokoro's (Apache 2.0) with effects of our own, so they can ship with Gamut.
// The same file as pistonTV's scripts/robot-voice.cjs: change both.
// Each takes samples (-1 to 1) and gives back as many, so the words keep their timing and the head's mouth still fits.
// Used by kokoro-worker.cjs.

/** A second-order filter (the usual "cookbook" ones): one band, or everything below `frequency`. */
function filter(type, frequency, q, rate) {
  const w = (2 * Math.PI * Math.min(frequency, rate * 0.45)) / rate
  const alpha = Math.sin(w) / (2 * q)
  const cos = Math.cos(w)
  const a0 = 1 + alpha
  const b = type === 'band' ? [alpha, 0, -alpha] : [(1 - cos) / 2, 1 - cos, (1 - cos) / 2]
  const [b0, b1, b2] = b.map((x) => x / a0)
  const a1 = (-2 * cos) / a0
  const a2 = (1 - alpha) / a0
  let x1 = 0
  let x2 = 0
  let y1 = 0
  let y2 = 0
  return (x) => {
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
    x2 = x1
    x1 = x
    y2 = y1
    y1 = y
    return y
  }
}

const BANDS = 24
/**
 * A vocoder: the voice's own pitch is thrown away and its shape put on a buzzing synth note instead, the same note
 * throughout (or a chord), as the classic film and record robots were. Hisses (s, f, t) are let through as noise.
 * `size`: how big the one speaking is (below 1 a bigger throat, above 1 a smaller). `wobble`: the note wavers by this much. `bright`: how
 * much the upper part is brought out (words are made out by it, and small speakers have little else).
 */
function vocode(samples, rate, notes, { size = 1, wobble = 0, bright = 0.9 } = {}) {
  const out = new Float32Array(samples.length)
  const carrier = new Float32Array(samples.length)
  const phases = notes.map(() => 0)
  // A fixed "random" so a sentence sounds the same each time it's said.
  let seed = 1
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 1073741824) - 1
  for (let i = 0; i < samples.length; i++) {
    let x = 0
    const bend = 1 + wobble * Math.sin((2 * Math.PI * 5.2 * i) / rate)
    for (let n = 0; n < notes.length; n++) {
      phases[n] = (phases[n] + (notes[n] * bend) / rate) % 1
      x += phases[n] * 2 - 1
    }
    carrier[i] = x / notes.length
  }
  const low = 110
  const high = Math.min(9500, rate * 0.43)
  for (let b = 0; b < BANDS; b++) {
    const f = low * (high / low) ** (b / (BANDS - 1))
    const q = 5.5
    const voice = [filter('band', f, q, rate), filter('band', f, q, rate)]
    const synth = [filter('band', f * size, q, rate), filter('band', f * size, q, rate)]
    // How loud the voice is in this band: quick to follow, so consonants stay crisp.
    const rise = 1 - Math.exp(-1 / (rate * 0.002))
    const fall = 1 - Math.exp(-1 / (rate * 0.014))
    // The synth note has little up here: noise fills it in, as breath does in a voice.
    const hiss = Math.min(1, Math.max(0, (f - 2200) / 2500))
    const lift = 1 + (f / 1500) * bright
    let level = 0
    for (let i = 0; i < samples.length; i++) {
      const v = Math.abs(voice[1](voice[0](samples[i])))
      level += (v - level) * (v > level ? rise : fall)
      out[i] += synth[1](synth[0](carrier[i] * (1 - hiss) * lift + noise() * hiss * 0.9)) * level
    }
  }
  return out
}

/** Short echoes a few milliseconds apart: the voice as if from inside a metal tube. */
function tube(samples, rate, ms, feedback, mix) {
  const out = new Float32Array(samples.length)
  const d = Math.round((rate * ms) / 1000)
  const line = new Float32Array(d)
  for (let i = 0; i < samples.length; i++) {
    const echo = line[i % d]
    line[i % d] = samples[i] + echo * feedback
    out[i] = samples[i] * (1 - mix) + echo * mix
  }
  return out
}

/** More below `frequency`, by `amount`. */
function bass(samples, rate, frequency, amount) {
  const low = filter('low', frequency, 0.7, rate)
  return samples.map((s) => s + low(s) * amount)
}

/** The robots: Kokoro's speaker each starts from, and what's done to it. */
const ROBOTS = {
  'robot-friendly': { speaker: 21, speed: 1.02, effect: (s, rate) => vocode(s, rate, [247], { size: 1.16, wobble: 0.012, bright: 2.2 }) },
  // One clean note: two a hair apart, or any overdrive, growled nicely but buried the words (Henry 2026-12-16).
  'robot-evil': { speaker: 26, speed: 0.86, effect: (s, rate) => bass(vocode(s, rate, [65], { size: 0.86, bright: 11 }), rate, 170, 0.4) },
  'robot-chorus': { speaker: 21, speed: 0.95, effect: (s, rate) => vocode(s, rate, [110, 164.8, 220]) },
  'robot-android': { speaker: 3, speed: 1, effect: (s, rate) => tube(tube(s, rate, 7.3, 0.55, 0.5), rate, 3.1, 0.4, 0.35) }
}

const LOUDNESS = 0.088
const PEAK = 0.95
/** As loud as Kokoro's own voices, on average; never past PEAK. */
function level(samples) {
  let sum = 0
  let peak = 0
  for (const s of samples) {
    sum += s * s
    peak = Math.max(peak, Math.abs(s))
  }
  const gain = peak ? Math.min(LOUDNESS / Math.sqrt(sum / samples.length), PEAK / peak) : 1
  return samples.map((s) => s * gain)
}

module.exports = { ROBOTS, level }
