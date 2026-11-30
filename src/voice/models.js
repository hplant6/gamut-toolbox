// models — the voice models Gamut downloads on first use, into userData/voice.
// Shared by the speaking voice (src/voice/tts.js) and the ears (src/voice/asr.js).
// Unpacked with the system tar (bsdtar on Windows 10+ and macOS reads .bz2).

const { app } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const MODELS = {
  // Kokoro v1.0 (Apache 2.0): 54 voices, US/GB lexicons, eSpeak data. ~330 MB.
  kokoro: {
    dir: 'kokoro-multi-lang-v1_0',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2',
    files: ['model.onnx', 'voices.bin', 'tokens.txt', 'lexicon-us-en.txt'],
    label: 'the voice',
    mb: 330,
  },
  // Moonshine base, English, int8 (MIT). ~250 MB. 20–80 ms a sentence on a desktop CPU.
  moonshine: {
    dir: 'sherpa-onnx-moonshine-base-en-int8',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-moonshine-base-en-int8.tar.bz2',
    files: ['preprocess.onnx', 'encode.int8.onnx', 'uncached_decode.int8.onnx', 'cached_decode.int8.onnx', 'tokens.txt'],
    label: 'speech recognition',
    mb: 250,
  },
};

const root = () => path.join(app.getPath('userData'), 'voice');
const dirOf = (key) => path.join(root(), MODELS[key].dir);
const isReady = (key) => MODELS[key].files.every(f => fs.existsSync(path.join(dirOf(key), f)));

const inflight = new Map();   // key → Promise

async function download(key, onProgress = () => {}) {
  const spec = MODELS[key];
  if (isReady(key)) return;
  fs.mkdirSync(root(), { recursive: true });
  const part = path.join(root(), `${spec.dir}.tar.bz2.part`);
  const unpacking = path.join(root(), `${spec.dir}.unpacking`);
  onProgress({ model: key, progress: 0 });
  try {
    const res = await fetch(spec.url);
    if (!res.ok || !res.body) throw new Error(`download of ${spec.label} failed (HTTP ${res.status})`);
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
      if (pct !== lastPct) { lastPct = pct; onProgress({ model: key, progress: pct, bytes: got, total }); }
    }
    await new Promise((resolve, reject) => out.end(err => err ? reject(err) : resolve()));
    onProgress({ model: key, progress: 100, unpacking: true });
    fs.rmSync(unpacking, { recursive: true, force: true });
    fs.mkdirSync(unpacking);
    await new Promise((resolve, reject) => {
      const tar = spawn('tar', ['-xjf', part, '-C', unpacking, '--strip-components=1'], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      let err = '';
      tar.stderr.on('data', d => { err += d; });
      tar.on('error', reject);
      tar.on('close', code => code === 0 ? resolve() : reject(new Error(`unpacking ${spec.label} failed: ${err.trim() || code}`)));
    });
    fs.rmSync(dirOf(key), { recursive: true, force: true });
    fs.renameSync(unpacking, dirOf(key));
    if (!isReady(key)) throw new Error(`${spec.label} is incomplete after unpacking`);
  } finally {
    fs.rmSync(part, { force: true });
    fs.rmSync(unpacking, { recursive: true, force: true });
  }
}

// Download once, however many callers are waiting on it.
function ensure(key, onProgress) {
  if (isReady(key)) return Promise.resolve();
  if (!inflight.has(key)) inflight.set(key, download(key, onProgress).finally(() => inflight.delete(key)));
  return inflight.get(key);
}

const downloading = (key) => inflight.has(key);

module.exports = { MODELS, dirOf, isReady, ensure, downloading };
