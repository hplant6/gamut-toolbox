// lip-sync — the talking head's mouth (src/voice/head.mjs; pistonTV's lipSync.ts and wavLevels.ts):
// a shape for each vowel in the words being said ("a" opens, "o" and "u" round, "e" and "i" widen),
// opened as far as the voice is loud at that moment. The words are spread over the line by its
// sound, so the mouth shuts in the pauses between them. Plain logic, no DOM.
//
//   const mouth = mouthFor({ text, ...levelsOf(samples, sampleRate) });
//   mouth(seconds) → { shape: { open, round, wide }, level, word }

const LEVELS_PER_SECOND = 50
/** Quieter than this under its loudest moment counts as silence. */
const FLOOR_DB = 32

/** A line's loudness through time, 0 (silence) to 1 (its loudest). */
function levelsOf(samples, rate) {
  const step = Math.max(1, Math.round(rate / LEVELS_PER_SECOND))
  const rms = []
  for (let from = 0; from < samples.length; from += step) {
    const to = Math.min(samples.length, from + step)
    let sum = 0
    for (let i = from; i < to; i++) sum += samples[i] * samples[i]
    rms.push(Math.sqrt(sum / (to - from)))
  }
  const peak = rms.reduce((a, b) => Math.max(a, b), 0)
  return { seconds: samples.length / rate, levels: rms.map((r) => (peak && r ? Math.max(0, 1 + (20 * Math.log10(r / peak)) / FLOOR_DB) : 0)) }
}

const CLOSED = { open: 0, round: 0, wide: 0 }
/** Quieter than this is a pause. */
const PAUSE = 0.25

/** One mouth shape per vowel group in `word` (6 at most); numbers and words without vowels still move it. */
function syllables(word) {
  const w = word.toLowerCase()
  if (/\d/.test(w)) return Array.from({ length: Math.min(4, Math.max(1, Math.floor(w.length / 2))) }, () => ({ open: 0.6, round: 0, wide: 0.2 }))
  const groups = w.normalize('NFD').match(/[aeiouy]+/g) ?? []
  // A silent e at the end.
  if (groups.length > 1 && groups[groups.length - 1] === 'e' && /e[^a-z]*$/.test(w)) groups.pop()
  if (!groups.length) {
    // Other scripts (Japanese, say): about a syllable a letter, opening and rounding by turns.
    const letters = w.match(/[^\x00-ɏ\s\p{P}]/gu)?.length ?? 0
    if (letters) return Array.from({ length: letters }, (_, i) => [{ open: 0.9, round: 0, wide: 0.15 }, { open: 0.5, round: 0, wide: 0.8 }, { open: 0.45, round: 0.9, wide: 0 }][i % 3])
    return [{ open: 0.45, round: 0, wide: 0.2 }]
  }
  return groups.slice(0, 6).map((g) => (/[ou]/.test(g) ? { open: 0.45, round: 1, wide: 0 } : g.includes('a') ? { open: 1, round: 0, wide: 0.15 } : { open: 0.55, round: 0, wide: 0.9 }))
}

/** What the mouth does through one line: call it with how far in it is, in seconds. */
function mouthFor(line) {
  const shapes = []
  line.text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).forEach((w, word) => shapes.push(...syllables(w).map((shape) => ({ shape, word }))))
  // How much of the sentence has been voiced by each moment: what places the syllables.
  const voiced = [0]
  for (const l of line.levels) voiced.push(voiced[voiced.length - 1] + (l > PAUSE ? 1 : 0))
  const total = voiced[voiced.length - 1]
  const perSecond = line.levels.length / Math.max(line.seconds, 0.001)
  return (seconds) => {
    const at = seconds * perSecond
    const i = Math.floor(at)
    if (at < 0 || i >= line.levels.length || !total || !shapes.length) return { shape: CLOSED, level: 0, word: at < 0 ? -1 : (shapes[shapes.length - 1]?.word ?? -1) }
    const between = (list) => list[i] + ((list[i + 1] ?? list[i]) - list[i]) * (at - i)
    const level = between(line.levels)
    const place = Math.min(shapes.length - 0.001, (between(voiced) / total) * shapes.length)
    const { shape, word } = shapes[Math.floor(place)]
    // Closing a little between syllables, and in the pauses altogether.
    const swell = 0.4 + 0.6 * Math.sin(Math.PI * (place % 1))
    const loud = Math.min(1, Math.max(0, (level - PAUSE) / (0.85 - PAUSE)))
    const held = Math.min(1, loud * 2.5)
    return { shape: { open: shape.open * swell * loud, round: shape.round * held * (0.5 + swell * 0.5), wide: shape.wide * held * (0.5 + swell * 0.5) }, level, word }
  }
}

module.exports = { mouthFor, levelsOf, syllables }
