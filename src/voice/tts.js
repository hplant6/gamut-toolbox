// tts — main-process side of Gamut's voice: the Kokoro model download and the worker that
// turns a sentence into a WAV (src/voice/kokoro-worker.cjs). The renderer queues and plays
// (src/voice/speech-queue.js); this only synthesizes.
//
// • The model (~330 MB) downloads on first use into userData/voice, with progress pushed to
//   the renderer. Unpacked with the system tar (bsdtar on Windows 10+ and macOS reads .bz2).
// • The worker starts on the first sentence, answers in order, and quits after a while idle
//   so its ~400 MB of RAM isn't held all day.
// • WAVs go to a per-run temp folder and are deleted once played (or after 5 minutes).

const { app } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { createInterface } = require('readline');

const MODEL_NAME = 'kokoro-multi-lang-v1_0';
const MODEL_URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${MODEL_NAME}.tar.bz2`;
const IDLE_MS = 10 * 60 * 1000;
const STALE_WAV_MS = 5 * 60 * 1000;

let status = { state: 'unknown' };   // missing | downloading | ready | error
let onStatus = () => {};
let downloading = null;
let worker = null, workerReady = null, nextId = 1;
const pending = new Map();   // id → { resolve, reject }
let idleTimer = null;

const voiceRoot = () => path.join(app.getPath('userData'), 'voice');
const modelDir  = () => path.join(voiceRoot(), MODEL_NAME);
const outDir    = () => path.join(app.getPath('temp'), `gamut-voice-${process.pid}`);
const workerPath = () => app.isPackaged
  ? path.join(process.resourcesPath, 'app.asar.unpacked', 'src', 'voice', 'kokoro-worker.cjs')
  : path.join(__dirname, 'kokoro-worker.cjs');

function engineInstalled() {
  try { require.resolve('sherpa-onnx-node'); return true; } catch (_) { return false; }
}
function modelReady() {
  return fs.existsSync(path.join(modelDir(), 'model.onnx')) && fs.existsSync(path.join(modelDir(), 'voices.bin'));
}

function setStatus(s) { status = s; try { onStatus(s); } catch (_) {} }
function info() {
  if (status.state === 'downloading' || status.state === 'error') return { ...status, engine: engineInstalled() };
  return { state: modelReady() ? 'ready' : 'missing', engine: engineInstalled() };
}

// ── model download ────────────────────────────────────────────────
async function downloadModel() {
  if (modelReady()) { setStatus({ state: 'ready' }); return; }
  const root = voiceRoot();
  fs.mkdirSync(root, { recursive: true });
  const part = path.join(root, `${MODEL_NAME}.tar.bz2.part`);
  const unpacking = path.join(root, `${MODEL_NAME}.unpacking`);
  setStatus({ state: 'downloading', progress: 0 });
  try {
    const res = await fetch(MODEL_URL);
    if (!res.ok || !res.body) throw new Error(`download failed (HTTP ${res.status})`);
    const total = +res.headers.get('content-length') || 0;
    const out = fs.createWriteStream(part);
    let got = 0, lastPct = -1;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (!out.write(Buffer.from(value))) await new Promise(r => out.once('drain', r));
      const pct = total ? Math.floor((got / total) * 100) : 0;
      if (pct !== lastPct) { lastPct = pct; setStatus({ state: 'downloading', progress: pct, bytes: got, total }); }
    }
    await new Promise((resolve, reject) => out.end(err => err ? reject(err) : resolve()));
    setStatus({ state: 'downloading', progress: 100, unpacking: true });
    fs.rmSync(unpacking, { recursive: true, force: true });
    fs.mkdirSync(unpacking);
    await new Promise((resolve, reject) => {
      const tar = spawn('tar', ['-xjf', part, '-C', unpacking, '--strip-components=1'], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      let err = '';
      tar.stderr.on('data', d => { err += d; });
      tar.on('error', reject);
      tar.on('close', code => code === 0 ? resolve() : reject(new Error(`unpacking failed: ${err.trim() || code}`)));
    });
    fs.rmSync(modelDir(), { recursive: true, force: true });
    fs.renameSync(unpacking, modelDir());
    setStatus({ state: 'ready' });
  } catch (e) {
    setStatus({ state: 'error', error: String((e && e.message) || e) });
    throw e;
  } finally {
    fs.rmSync(part, { force: true });
    fs.rmSync(unpacking, { recursive: true, force: true });
  }
}
function prepare() {
  if (modelReady()) { setStatus({ state: 'ready' }); return Promise.resolve(); }
  downloading = downloading || downloadModel().finally(() => { downloading = null; });
  return downloading;
}

// ── worker ────────────────────────────────────────────────────────
function startWorker() {
  if (workerReady) return workerReady;
  fs.mkdirSync(outDir(), { recursive: true });
  const threads = String(Math.max(2, Math.min(8, require('os').cpus().length - 2)));
  const proc = spawn(process.execPath, [workerPath(), modelDir(), outDir(), threads], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    cwd: path.dirname(workerPath()),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  worker = proc;
  let stderr = '';
  proc.stderr.on('data', d => { stderr = (stderr + d).slice(-2000); });
  workerReady = new Promise((resolve, reject) => {
    const rl = createInterface({ input: proc.stdout });
    rl.on('line', (line) => {
      let msg; try { msg = JSON.parse(line); } catch (_) { return; }
      if (msg.ready) { resolve(); return; }
      if (msg.fatal) { reject(new Error(msg.fatal)); return; }
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.file) p.resolve(msg.file); else p.reject(new Error(msg.error || 'synthesis failed'));
    });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      const err = new Error(`voice engine exited (${code})${stderr ? ': ' + stderr.trim().split('\n').pop() : ''}`);
      reject(err);
      for (const p of pending.values()) p.reject(err);
      pending.clear();
      if (worker === proc) { worker = null; workerReady = null; }
    });
  });
  workerReady.catch(() => { if (worker === proc) { try { proc.kill(); } catch (_) {} worker = null; workerReady = null; } });
  return workerReady;
}
function stopWorker() {
  if (worker) { try { worker.kill(); } catch (_) {} }
  worker = null; workerReady = null;
}
function touchIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(stopWorker, IDLE_MS);
}

function sweepWavs() {
  try {
    const now = Date.now();
    for (const f of fs.readdirSync(outDir())) {
      const p = path.join(outDir(), f);
      try { if (now - fs.statSync(p).mtimeMs > STALE_WAV_MS) fs.unlinkSync(p); } catch (_) {}
    }
  } catch (_) {}
}

// Synthesize one sentence → absolute path of a WAV.
async function synth({ text, sid = 26, speed = 1 } = {}) {
  text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
  if (!text) throw new Error('nothing to say');
  if (!engineInstalled()) throw new Error('The voice engine is not installed in this build (sherpa-onnx-node).');
  if (!modelReady()) await prepare();
  await startWorker();
  if (!worker) throw new Error('voice engine stopped');
  touchIdle();
  sweepWavs();
  const id = nextId++;
  const file = await new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.stdin.write(JSON.stringify({ id, text, sid, speed }) + '\n');
  });
  return file;
}

// The renderer finished playing a file → delete it (only files inside our temp folder).
function release(file) {
  try {
    const f = path.resolve(String(file || ''));
    if (path.dirname(f) === path.resolve(outDir())) fs.unlinkSync(f);
  } catch (_) {}
}

function shutdown() {
  stopWorker();
  try { fs.rmSync(outDir(), { recursive: true, force: true }); } catch (_) {}
}

function init({ statusListener } = {}) {
  if (typeof statusListener === 'function') onStatus = statusListener;
  status = info();
}

module.exports = { init, info, prepare, synth, release, shutdown, MODEL_URL };
