// worker-proc — one sherpa-onnx worker process (Electron run as plain Node), spoken to in
// JSON lines: requests carry an id, replies echo it. Starts on first use, restarts after a
// crash on the next request, and quits after a stretch idle to give its memory back.
// Used for the speaking voice (kokoro-worker.cjs) and the ears (asr-worker.cjs).

const { app } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const { createInterface } = require('readline');

// Worker scripts are unpacked from the asar in packaged builds (package.json asarUnpack).
function scriptPath(name) {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'src', 'voice', name)
    : path.join(__dirname, name);
}

function createWorker({ script, args, idleMs = 10 * 60 * 1000 }) {
  let proc = null, ready = null, nextId = 1, idleTimer = null;
  const pending = new Map();

  function start() {
    if (ready) return ready;
    const file = scriptPath(script);
    const p = spawn(process.execPath, [file, ...args()], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      cwd: path.dirname(file),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    proc = p;
    let stderr = '';
    p.stderr.on('data', d => { stderr = (stderr + d).slice(-2000); });
    ready = new Promise((resolve, reject) => {
      createInterface({ input: p.stdout }).on('line', (line) => {
        let msg; try { msg = JSON.parse(line); } catch (_) { return; }
        if (msg.ready) { resolve(msg); return; }
        if (msg.fatal) { reject(new Error(msg.fatal)); return; }
        const w = pending.get(msg.id);
        if (!w) return;
        pending.delete(msg.id);
        if (msg.error) w.reject(new Error(msg.error)); else w.resolve(msg);
      });
      p.on('error', reject);
      p.on('exit', (code) => {
        const tail = stderr.trim().split('\n').filter(l => !/resampler|in_sample_rate|output_sample_rate/.test(l)).pop();
        const err = new Error(`${script} exited (${code})${tail ? ': ' + tail : ''}`);
        reject(err);
        for (const w of pending.values()) w.reject(err);
        pending.clear();
        if (proc === p) { proc = null; ready = null; }
      });
    });
    ready.catch(() => { if (proc === p) { try { p.kill(); } catch (_) {} proc = null; ready = null; } });
    return ready;
  }

  function stop() {
    clearTimeout(idleTimer);
    if (proc) { try { proc.kill(); } catch (_) {} }
    proc = null; ready = null;
  }

  async function request(body) {
    await start();
    if (!proc) throw new Error(`${script} stopped`);
    clearTimeout(idleTimer);
    idleTimer = setTimeout(stop, idleMs);
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      proc.stdin.write(JSON.stringify({ ...body, id }) + '\n');
    });
  }

  // Start now (if it isn't running) and hold off the idle quit, so the next request
  // doesn't pay the model load.
  function warm() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(stop, idleMs);
    return start();
  }

  return { request, start, warm, stop, running: () => !!proc };
}

module.exports = { createWorker, scriptPath };
