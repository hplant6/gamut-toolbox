// wave — voice mode's visualizer, ported from the Companion app's VoiceWave (SwiftUI Canvas)
// to a 2D canvas: thin strands that pinch to a bright core line and bulge into three lens
// lobes that swell with the voice. Warm (orange → pink) while you talk, cool (magenta →
// violet → blue) while Claude speaks, a slow breathe while it works.
//
//   const w = createWave(canvas, () => ({ source: 'mic'|'claude'|'working'|'none', level: 0…1 }))
//   w.start(); w.stop();

const STRANDS = 18;
const STEPS = 90;
const WARM = [[1.0, 0.48, 0.05], [1.0, 0.25, 0.75], [1.0, 0.45, 0.12]];
const COOL = [[0.95, 0.25, 0.85], [0.48, 0.30, 1.0], [0.25, 0.42, 1.0]];

function createWave(canvas, getState) {
  const g = canvas.getContext('2d');
  const smooth = { level: 0, mix: 0, swing: 0, lastT: 0 };
  let raf = 0;

  function gradient(w, mid, mix) {
    const c = (i, a = 1) => {
      const [r, gg, b] = WARM[i].map((v, k) => v + (COOL[i][k] - v) * mix);
      return `rgba(${Math.round(r * 255)},${Math.round(gg * 255)},${Math.round(b * 255)},${a})`;
    };
    const grad = g.createLinearGradient(0, mid, w, mid);
    grad.addColorStop(0, c(0, 0)); grad.addColorStop(0.12, c(0)); grad.addColorStop(0.5, c(1));
    grad.addColorStop(0.88, c(2)); grad.addColorStop(1, c(2, 0));
    return grad;
  }

  function frame(ms) {
    raf = requestAnimationFrame(frame);
    const dpr = window.devicePixelRatio || 1;
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    if (!cw || !ch) return;
    if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
      canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cw, ch);

    const t = ms / 1000;
    const st = getState() || {};
    let target;
    switch (st.source) {
      case 'mic': case 'claude': target = st.level || 0; break;
      case 'working': target = 0.12 + 0.06 * Math.sin(t * 1.3); break;
      default: target = 0.04;
    }
    // snappy: jumps up on a syllable, falls back quickly between words
    smooth.level += (target - smooth.level) * (target > smooth.level ? 0.6 : 0.16);
    const dt = smooth.lastT ? Math.min(0.1, t - smooth.lastT) : 0;
    smooth.lastT = t;
    smooth.swing += dt * (1.2 + 4.0 * smooth.level);
    smooth.mix += ((st.source === 'claude' ? 1 : 0) - smooth.mix) * 0.06;
    draw(cw, ch, t, smooth.level, smooth.mix, smooth.swing);
  }

  function draw(w, h, t, level, mix, swing) {
    const mid = h / 2, maxA = h * 0.42;
    const lobes = [0, 1, 2].map(k => {
      const c = (k + 0.5) / 3 + 0.04 * Math.sin(t * 0.35 + k * 1.9);
      const width = 0.10 + 0.03 * Math.sin(t * 0.5 + k) + 0.05 * level;
      const breathe = 0.75 + 0.25 * Math.sin(t * 2.1 + k * 2.3);
      const flutter = 1 + 0.35 * level * Math.sin(t * 11 + k * 1.7);
      return { c, w: width, a: (0.03 + level * 1.15 * breathe * flutter) * maxA };
    });
    const env = (x) => lobes.reduce((s, l) => s + l.a * Math.exp(-(((x - l.c) / l.w) ** 2)), 0);
    const grad = gradient(w, mid, mix);
    const envs = Array.from({ length: STEPS + 1 }, (_, i) => env(i / STEPS));

    // soft glow of the lobes
    g.save();
    g.filter = 'blur(14px)';
    g.globalAlpha = 0.45 + 0.4 * level;
    g.fillStyle = grad;
    g.beginPath();
    for (let i = 0; i <= STEPS; i++) { const x = (i / STEPS) * w, y = mid - envs[i] * 0.55; i ? g.lineTo(x, y) : g.moveTo(x, y); }
    for (let i = STEPS; i >= 0; i--) g.lineTo((i / STEPS) * w, mid + envs[i] * 0.55);
    g.closePath(); g.fill();
    g.restore();

    // strands, each swinging through the lens so they cross and re-form
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.strokeStyle = grad; g.lineWidth = 1;
    for (let s = 0; s < STRANDS; s++) {
      const k = Math.cos((s / STRANDS) * Math.PI * 2 + swing);
      g.globalAlpha = 0.25 + 0.35 * (1 - Math.abs(k));
      g.beginPath();
      for (let i = 0; i <= STEPS; i++) { const x = (i / STEPS) * w, y = mid + envs[i] * k; i ? g.lineTo(x, y) : g.moveTo(x, y); }
      g.stroke();
    }
    g.restore();

    // the bright core line with its glow
    g.save();
    g.filter = 'blur(6px)'; g.strokeStyle = grad; g.lineWidth = 6 + level * 10;
    g.beginPath(); g.moveTo(0, mid); g.lineTo(w, mid); g.stroke();
    g.restore();
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.strokeStyle = grad; g.lineWidth = 2;
    g.beginPath(); g.moveTo(0, mid); g.lineTo(w, mid); g.stroke();
    g.globalAlpha = 0.7; g.strokeStyle = '#fff'; g.lineWidth = 0.8;
    g.beginPath(); g.moveTo(0, mid); g.lineTo(w, mid); g.stroke();
    g.restore();
  }

  return {
    start() { if (!raf) raf = requestAnimationFrame(frame); },
    stop() { if (raf) cancelAnimationFrame(raf); raf = 0; g.clearRect(0, 0, canvas.width, canvas.height); smooth.lastT = 0; },
    level: () => smooth.level,
  };
}

module.exports = { createWave };
