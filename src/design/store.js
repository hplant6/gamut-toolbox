// Design canvas — main-process side (docs/design-canvas.md).
//
// A project has ONE canvas, made of sections (Figma-style boxes, one per request). Each section
// is a folder:
//   <project>/designs/sections.json              where each section sits on the canvas — Gamut's file
//   <project>/designs/<section>/canvas.json      its title + where each artboard sits in it — Gamut's
//   <project>/designs/<section>/<artboard>.html  one artboard, a whole HTML page — written by agents
//   <project>/designs/<section>/assets/…         images, icons, styles the artboards use
//   <project>/designs/<section>/.versions/<artboard>/<time>-<hash>-<by>.html
//                                                 the versions Gamut has seen of each artboard (git-ignored)
// (Sections were separate canvases before 1.35, which is why the code calls a section `canvas`.)
//
// The split keeps agents and the app off each other's files: an agent makes an artboard by
// writing its .html and nothing else; its name is the <title>, its size the "artboard" meta tag.
// It's in designs/, not .cathode/ (which git ignores), so designs travel with the repo.
// Plain Node (no Electron), so it can be tested on its own.

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,79}$/i;
const GAP = 96;            // between artboards in a row
const ROW_GAP = 200;       // between rows: room for the names when zoomed well out
const SECTION_PAD = 120;   // inside a section's box, around its artboards
const SECTION_GAP = 360;   // between one section's box and the next one down
const ALL = '_all';        // the project's one canvas, as the app's tabs know it (not a folder: ID_RE refuses it)
const DEFAULT = { w: 1440, h: 900 };
const MAX_HTML = 8 * 1024 * 1024;
const VERSIONS = '.versions';
const KEEP_VERSIONS = 10;              // per artboard
const OWN_RUN_MS = 3 * 60 * 1000;      // your hand edits this close together are one version
const SIZES = {
  desktop: { label: 'Desktop', w: 1440, h: 900 },
  tablet: { label: 'Tablet', w: 834, h: 1112 },
  phone: { label: 'Phone', w: 390, h: 844 },
};

const rootOf = (projectDir) => path.join(projectDir, 'designs');
function dirOf(projectDir, canvas) {
  if (!projectDir) throw new Error('Open a project first');
  if (!ID_RE.test(String(canvas))) throw new Error('Bad canvas name');
  return path.join(rootOf(projectDir), canvas);
}
function boardFile(projectDir, canvas, id) {
  if (!ID_RE.test(String(id))) throw new Error('Bad artboard name');
  return path.join(dirOf(projectDir, canvas), id + '.html');
}
// A folder's name as a title, for sections nobody named: "chat-history" → "Chat history".
const titleOf = (id) => { const t = String(id).replace(/[-_]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };
const slug = (s, fallback) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '') || fallback;

// Written whole, then moved into place: a reader never sees half a file.
async function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, data);
  try { await fsp.rename(tmp, file); } catch (e) { await fsp.rm(tmp, { force: true }); throw e; }
}

const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
// An artboard's name and size, from its own HTML.
function metaOf(html, id) {
  const head = html.slice(0, 20000);
  const title = (head.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  const tag = (head.match(/<meta\b[^>]*\bname\s*=\s*["']?artboard\b[^>]*>/i) || [])[0] || '';
  const n = (k) => { const m = tag.match(new RegExp(`\\b${k}\\s*=\\s*(\\d{2,5})`, 'i')); return m ? Math.min(8000, Math.max(16, +m[1])) : 0; };
  return { name: (title && unescape(title).trim()) || id.replace(/[-_]+/g, ' '), w: n('width') || DEFAULT.w, h: n('height') || DEFAULT.h };
}

// The page a captured artboard came from, or ''.
function sourceOf(html) {
  const tag = (html.slice(0, 20000).match(/<meta\b[^>]*\bname\s*=\s*["']?gamut-source\b[^>]*>/i) || [])[0] || '';
  const url = unescape((tag.match(/\bcontent\s*=\s*"([^"]*)"/i) || [])[1] || '');
  return /^(https?|file):\/\/[^\s`"<>]+$/i.test(url) ? url : '';
}

// The Storybook components placed on an artboard: ["Button / Primary (./src/Button.tsx)"].
function componentsOf(html) {
  const out = new Set(), at = (tag, k) => unescape((new RegExp(`\\b${k}="([^"]*)"`).exec(tag) || [])[1] || '').replace(/[`\n]/g, ' ').slice(0, 200);
  for (const [tag] of html.matchAll(/<\w[^>]*\bdata-gamut-component="[^>]*>/g)) { const n = at(tag, 'data-gamut-component'), f = at(tag, 'data-gamut-file'); if (n) out.add(`"${n}"${f ? ` (\`${f}\`)` : ''}`); }
  return [...out];
}

async function readLayout(dir) {
  try {
    const raw = JSON.parse(await fsp.readFile(path.join(dir, 'canvas.json'), 'utf8'));
    return { title: String(raw.title || ''), boards: raw.boards && typeof raw.boards === 'object' ? raw.boards : {}, ...(Array.isArray(raw.notes) && raw.notes.length ? { notes: raw.notes } : {}) };
  } catch (_) { return { title: '', boards: {} }; }
}
// One writer at a time per canvas, each starting from what's on disk now.
const locks = new Map();
function editLayout(dir, change) {
  const next = (locks.get(dir) || Promise.resolve()).catch(() => {}).then(async () => {
    const l = await readLayout(dir);
    change(l);
    await writeAtomic(path.join(dir, 'canvas.json'), JSON.stringify(l, null, 2) + '\n');
    return l;
  });
  locks.set(dir, next);
  return next;
}

// ── Sections: where each sits on the project's canvas ──
const sectionsFile = (projectDir) => path.join(rootOf(projectDir), 'sections.json');
async function readSections(projectDir) {
  try { const raw = JSON.parse(await fsp.readFile(sectionsFile(projectDir), 'utf8')); return raw.sections && typeof raw.sections === 'object' ? raw.sections : {}; }
  catch (_) { return {}; }
}
function editSections(projectDir, change) {
  const file = sectionsFile(projectDir);
  const next = (locks.get(file) || Promise.resolve()).catch(() => {}).then(async () => {
    const all = await readSections(projectDir);
    change(all);
    await fsp.mkdir(rootOf(projectDir), { recursive: true });
    await writeAtomic(file, JSON.stringify({ sections: all }, null, 2) + '\n');
    return all;
  });
  locks.set(file, next);
  return next;
}
const moveSection = (projectDir, id, at) => { dirOf(projectDir, id); return editSections(projectDir, (all) => { all[id] = { x: Math.round(+at.x || 0), y: Math.round(+at.y || 0) }; }); };
// A section's box on the canvas: around its artboards (in its own coordinates, moved by `at`).
function boxOf(boards, at) {
  if (!boards.length) return { x: at.x - SECTION_PAD, y: at.y - SECTION_PAD, w: DEFAULT.w + SECTION_PAD * 2, h: DEFAULT.h + SECTION_PAD * 2 };   // as if a desktop artboard sat at its 0, 0
  const x0 = Math.min(...boards.map(b => b.x)), y0 = Math.min(...boards.map(b => b.y));
  const x1 = Math.max(...boards.map(b => b.x + b.w)), y1 = Math.max(...boards.map(b => b.y + b.h));
  return { x: at.x + x0 - SECTION_PAD, y: at.y + y0 - SECTION_PAD, w: x1 - x0 + SECTION_PAD * 2, h: y1 - y0 + SECTION_PAD * 2 };
}
// Sections with no place yet (new folders, or every canvas from before sections) go down the
// canvas below the others, oldest first, so the newest request ends up at the bottom.
function placeSections(list, at) {
  const placed = list.filter(c => at[c.id]), fresh = list.filter(c => !at[c.id]).sort((a, b) => a.born - b.born);
  if (!fresh.length) return [];
  const boxes = placed.map(c => boxOf(c.boards, at[c.id]));
  let left = boxes.length ? Math.min(...boxes.map(b => b.x)) : 0;
  let y = boxes.length ? Math.max(...boxes.map(b => b.y + b.h)) + SECTION_GAP : 0;
  for (const c of fresh) {
    const own = boxOf(c.boards, { x: 0, y: 0 });   // where its box would be at 0, 0
    at[c.id] = { x: left - own.x, y: y - own.y };
    y += own.h + SECTION_GAP;
  }
  return fresh.map(c => c.id);
}
// Every section of the project, placed. `known`: { "<section>/<artboard>": stamp } already held.
async function readAll(projectDir, known = {}) {
  const list = [];
  for (const c of await listCanvases(projectDir)) {
    const mine = {};
    for (const [k, v] of Object.entries(known)) if (k.startsWith(c.id + '/')) mine[k.slice(c.id.length + 1)] = v;
    try {
      const r = await readCanvas(projectDir, c.id, mine);
      list.push({ ...r, born: c.born });
    } catch (_) { /* gone meanwhile */ }
  }
  const at = await readSections(projectDir);
  const fresh = placeSections(list, at);
  if (fresh.length) await editSections(projectDir, (all) => { for (const id of fresh) if (!all[id]) all[id] = at[id]; });
  return list.map(({ born, ...c }) => ({ ...c, x: at[c.id].x, y: at[c.id].y }));
}
// The project's canvas, for its tab: one entry, or none when there are no sections yet.
async function overview(projectDir) {
  const list = await listCanvases(projectDir);
  if (!list.length) return [];
  const prints = [];
  for (const c of list) prints.push(c.id + '=' + await fingerprint(projectDir, c.id).catch(() => ''));
  return [{ id: ALL, title: 'Designs', boards: list.reduce((n, c) => n + c.boards, 0), mtime: Math.max(...list.map(c => c.mtime)), print: prints.sort().join('|'), sections: list.length }];
}

async function listCanvases(projectDir) {
  if (!projectDir) return [];
  let names = [];
  try { names = (await fsp.readdir(rootOf(projectDir), { withFileTypes: true })).filter(d => d.isDirectory() && ID_RE.test(d.name)).map(d => d.name); } catch (_) { return []; }
  const out = [];
  for (const id of names) {
    const dir = dirOf(projectDir, id);
    let files; try { files = await fsp.readdir(dir); } catch (_) { continue; }
    if (!files.includes('canvas.json') && !files.some(f => f.endsWith('.html'))) continue;   // someone else's folder
    let mtime = 0, born = 0; try { const st = await fsp.stat(dir); mtime = st.mtimeMs; born = st.birthtimeMs || st.ctimeMs || mtime; } catch (_) {}
    out.push({ id, title: (await readLayout(dir)).title || titleOf(id), boards: files.filter(f => f.endsWith('.html')).length, mtime, born });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

async function createCanvas(projectDir, title) {
  if (!projectDir) throw new Error('Open a project first');
  await fsp.mkdir(rootOf(projectDir), { recursive: true });
  const base = slug(title, 'canvas');
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    try { await fsp.mkdir(dirOf(projectDir, id)); } catch (e) { if (e.code === 'EEXIST') continue; throw e; }
    await editLayout(dirOf(projectDir, id), (l) => { l.title = String(title || '').trim() || 'Untitled section'; });
    await readAll(projectDir);   // gives it its place: under the others
    return id;
  }
}
// The user's notes and arrows over the artboards (src/design/notes.js).
const saveNotes = (projectDir, canvas, notes) => editLayout(dirOf(projectDir, canvas), (l) => { l.notes = (Array.isArray(notes) ? notes : []).slice(0, 500); });
const renameCanvas = (projectDir, canvas, title) => editLayout(dirOf(projectDir, canvas), (l) => { l.title = String(title || '').trim() || l.title; });

// Artboards the layout doesn't know yet (an agent just wrote them) go in a new row under the
// others, side by side: each round of ideas reads as a row.
function placeNew(boards, fresh) {
  const placed = boards.filter(b => !fresh.includes(b));
  const left = placed.length ? Math.min(...placed.map(b => b.x)) : 0;
  let x = left;
  const y = placed.length ? Math.max(...placed.map(b => b.y + b.h)) + ROW_GAP : 0;
  for (const b of fresh) { b.x = x; b.y = y; x += b.w + GAP; }
}

// What's on the canvas. `known`: { id: stamp } the caller already has, whose HTML is left out.
async function readCanvas(projectDir, canvas, known = {}) {
  const dir = dirOf(projectDir, canvas);
  const files = (await fsp.readdir(dir)).filter(f => f.endsWith('.html') && ID_RE.test(f.slice(0, -5)));
  const layout = await readLayout(dir);
  const boards = [];
  for (const f of files.sort()) {
    const id = f.slice(0, -5), file = path.join(dir, f);
    let st, html;
    try {
      st = await fsp.stat(file);
      if (st.size > MAX_HTML) continue;
      html = await fsp.readFile(file, 'utf8');
    } catch (_) { continue; }
    if (!html.trim()) continue;   // just created, not written yet: the next look has it
    const stamp = `${Math.round(st.mtimeMs)}-${st.size}`;
    const m = metaOf(html, id), at = layout.boards[id];
    const b = { id, stamp, name: m.name, w: m.w, h: m.h, x: 0, y: 0 };
    if (at) { b.x = +at.x || 0; b.y = +at.y || 0; if (at.w) b.w = at.w; if (at.h) b.h = at.h; } else b.fresh = true;
    if (known[id] !== stamp) b.html = html;
    await keepVersion(projectDir, canvas, id, html, whoWrote(file, stamp)).catch(() => {});
    boards.push(b);
  }
  const fresh = boards.filter(b => b.fresh);
  if (fresh.length) {
    placeNew(boards, fresh);
    await editLayout(dir, (l) => { for (const b of fresh) if (!l.boards[b.id]) l.boards[b.id] = { x: b.x, y: b.y }; });
  }
  return { id: canvas, title: layout.title || titleOf(canvas), dir, boards, notes: layout.notes || [] };
}

// { id: { x, y, w?, h? } } — w/h only once you've resized it by hand (they win over the HTML's).
function moveBoards(projectDir, canvas, moves) {
  return editLayout(dirOf(projectDir, canvas), (l) => {
    for (const [id, m] of Object.entries(moves || {})) {
      if (!ID_RE.test(id)) continue;
      const was = l.boards[id] || {}, next = { ...was };
      for (const k of ['x', 'y', 'w', 'h']) if (Number.isFinite(m[k])) next[k] = Math.round(m[k]);
      l.boards[id] = next;
    }
  });
}

// ── Versions: nothing on the canvas is lost ──
// Every content of an artboard that Gamut sees is kept (the last KEEP_VERSIONS), marked with who
// made it: 'you' (written by Gamut: your edits) or 'claude' (anything else: the agent). A run of
// your own edits is one version, so fiddling with a colour doesn't push Claude's out. An artboard
// whose file is gone but whose versions aren't is deleted, and can come back.
const ownWrites = new Map();    // file → the stamp Gamut wrote it with
const newestKept = new Map();   // versions folder → its newest { name, at, hash, by } (or null)
const VERSION_RE = /^(\d+)-([a-f0-9]{12})-(you|claude)\.html$/;
const parseVersion = (name) => { const m = VERSION_RE.exec(name); return m ? { name, at: +m[1], hash: m[2], by: m[3] } : null; };
const hashOf = (html) => require('crypto').createHash('sha1').update(html).digest('hex').slice(0, 12);
const versionsDir = (projectDir, canvas, id) => { boardFile(projectDir, canvas, id); return path.join(dirOf(projectDir, canvas), VERSIONS, id); };
async function versionsIn(vdir) {
  let names = [];
  try { names = await fsp.readdir(vdir); } catch (_) { return []; }
  return names.map(parseVersion).filter(Boolean).sort((a, b) => b.at - a.at);
}
async function keepVersion(projectDir, canvas, id, html, by) {
  if (!html || !html.trim()) return;
  const vdir = versionsDir(projectDir, canvas, id), hash = hashOf(html);
  if (!newestKept.has(vdir)) newestKept.set(vdir, (await versionsIn(vdir))[0] || null);
  const last = newestKept.get(vdir);
  if (last && last.hash === hash) return;
  if (!last) await ignoreVersions(projectDir);
  await fsp.mkdir(vdir, { recursive: true });
  const at = Math.max(Date.now(), last ? last.at + 1 : 0), name = `${at}-${hash}-${by}.html`;
  await writeAtomic(path.join(vdir, name), html);
  if (last && by === 'you' && last.by === 'you' && at - last.at < OWN_RUN_MS) await fsp.rm(path.join(vdir, last.name), { force: true });
  newestKept.set(vdir, parseVersion(name));
  for (const old of (await versionsIn(vdir)).slice(KEEP_VERSIONS)) await fsp.rm(path.join(vdir, old.name), { force: true });
}
// Versions are Gamut's working copies, not design: keep them out of the project's git.
async function ignoreVersions(projectDir) {
  const file = path.join(rootOf(projectDir), '.gitignore');
  let had = ''; try { had = await fsp.readFile(file, 'utf8'); } catch (_) {}
  if (!/^\.versions\/?\s*$/m.test(had)) await fsp.writeFile(file, had + (had && !had.endsWith('\n') ? '\n' : '') + '.versions/\n');
}
const whoWrote = (file, stamp) => (ownWrites.get(file) === stamp ? 'you' : 'claude');
// What's in the file now, kept before it goes (a delete).
async function keepCurrent(projectDir, canvas, id) {
  const file = boardFile(projectDir, canvas, id);
  try { const st = await fsp.stat(file); await keepVersion(projectDir, canvas, id, await fsp.readFile(file, 'utf8'), whoWrote(file, `${Math.round(st.mtimeMs)}-${st.size}`)); } catch (_) {}
}
// An artboard's versions, newest first: [{ name, at, by }].
async function listVersions(projectDir, canvas, id) {
  return (await versionsIn(versionsDir(projectDir, canvas, id))).map(({ name, at, by }) => ({ name, at, by }));
}
async function readVersion(projectDir, canvas, id, name) {
  if (!VERSION_RE.test(String(name))) throw new Error('Bad version');
  return fsp.readFile(path.join(versionsDir(projectDir, canvas, id), name), 'utf8');
}
// Artboards deleted (by you or by an agent) that can come back, newest first:
// [{ canvas, id, name, at, by, version }]. `canvas`: only that section's.
async function listDeleted(projectDir, canvas = '') {
  const out = [];
  for (const sec of canvas ? [canvas] : (await listCanvases(projectDir)).map(c => c.id)) {
    const root = path.join(dirOf(projectDir, sec), VERSIONS);
    let ids = []; try { ids = (await fsp.readdir(root)).filter(x => ID_RE.test(x)); } catch (_) { continue; }
    for (const id of ids) {
      if (fs.existsSync(boardFile(projectDir, sec, id))) continue;
      const v = (await versionsIn(path.join(root, id)))[0]; if (!v) continue;
      let html = ''; try { html = await fsp.readFile(path.join(root, id, v.name), 'utf8'); } catch (_) { continue; }
      out.push({ canvas: sec, id, name: metaOf(html, id).name, at: v.at, by: v.by, version: v.name });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}
// Put a deleted artboard back, as its newest version (or `version`), where it was. → its id.
async function restoreDeleted(projectDir, canvas, id, version = '') {
  const v = version || ((await listVersions(projectDir, canvas, id))[0] || {}).name;
  if (!v) throw new Error('There’s nothing to bring back.');
  const html = await readVersion(projectDir, canvas, id, v);
  const back = fs.existsSync(boardFile(projectDir, canvas, id)) ? await freeBoardId(projectDir, canvas, id) : id;
  if (back !== id) { const at = (await readLayout(dirOf(projectDir, canvas))).boards[id]; if (at) await moveBoards(projectDir, canvas, { [back]: at }); }
  await saveBoard(projectDir, canvas, back, html);
  return back;
}

// Save an artboard's HTML. `stamp` is the version the edit was made to: if the file has changed
// since (the agent rewrote it), nothing is written and { stale: true } comes back.
async function saveBoard(projectDir, canvas, id, html, stamp) {
  const file = boardFile(projectDir, canvas, id);
  if (stamp) {
    let st = null; try { st = await fsp.stat(file); } catch (_) {}
    if (!st || `${Math.round(st.mtimeMs)}-${st.size}` !== stamp) return { stale: true };
  }
  await writeAtomic(file, html);
  const st = await fsp.stat(file), now = `${Math.round(st.mtimeMs)}-${st.size}`;
  ownWrites.set(file, now);
  await keepVersion(projectDir, canvas, id, html, 'you').catch(() => {});
  return { stamp: now };
}

async function freeBoardId(projectDir, canvas, want) {
  const base = slug(want, 'artboard');
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!fs.existsSync(boardFile(projectDir, canvas, id))) return id;
  }
}
async function addBoard(projectDir, canvas, { name, html, at }) {
  const id = await freeBoardId(projectDir, canvas, name);
  if (at) await moveBoards(projectDir, canvas, { [id]: at });
  await saveBoard(projectDir, canvas, id, html);
  return id;
}

// Files for an artboard (a captured page's images, fonts and styles): name → bytes, in assets/<sub>/.
async function writeAssets(projectDir, canvas, sub, files) {
  if (!ID_RE.test(sub)) throw new Error('Bad folder name');
  const dir = path.join(dirOf(projectDir, canvas), 'assets', sub);
  await fsp.mkdir(dir, { recursive: true });
  for (const [name, data] of Object.entries(files)) {
    if (!/^[\w-]+\.[a-z0-9]{1,5}$/i.test(name)) continue;
    await fsp.writeFile(path.join(dir, name), data);
  }
}

// A quick fingerprint of a canvas (names, times, sizes), to poll: the project is often on a
// \\wsl.localhost share, where fs.watch hears nothing.
async function fingerprint(projectDir, canvas) {
  const dir = dirOf(projectDir, canvas);
  const out = [];
  for (const f of (await fsp.readdir(dir)).sort()) {
    if (!f.endsWith('.html')) continue;
    try { const st = await fsp.stat(path.join(dir, f)); out.push(`${f}:${Math.round(st.mtimeMs)}:${st.size}`); } catch (_) {}
  }
  return out.join('|');
}

// ── What agents are told ──
const RULES = [
  'Each artboard is one complete, self-contained HTML file: `<!doctype html>`, styles in a `<style>` in the head, no build step.',
  'Its name is its `<title>`; its size is `<meta name="artboard" content="width=1440,height=900">`. Design to exactly that size, filling it.',
  '**No JavaScript**: artboards are shown with scripts off. Draw each state as it looks (an open menu is its own artboard).',
  'Draw icons and simple graphics as inline `<svg>`. Other files go in the canvas\'s `assets/` folder, linked relatively. Don\'t link stock photos or placeholder-image services.',
  'Use this project\'s own design system when it has one (its tokens, fonts, components, spacing: look before you draw). Copy the values in as CSS custom properties in `:root`, under their real names.',
  'Use real, specific copy, never lorem ipsum, and don\'t invent facts about the product. Structure it with semantic elements and flex/grid, and give the main parts clear class names: the user edits these by hand and they may become the real code.',
  'Elements with `data-gamut-component` are the project\'s own components, placed from its Storybook; each one\'s styles are in its `<style data-gamut-story>`. You can move them and change their words. Don\'t redraw them or edit that sheet: restyle one only when asked, with inline styles.',
  'Leave elements with a `data-gamut-item` attribute where they are: the user placed them by hand.',
  'Write only the `.html` files. `canvas.json` and `sections.json` are Gamut\'s (it places new artboards and sections itself).',
  'Never delete, rename or overwrite artboards from earlier requests: they\'re the user\'s record of the work. (Gamut keeps their past versions in `.versions/`: leave that folder alone.)',
];
function agentLines(projectDir, shellPath = (p) => p) {
  const dir = rootOf(projectDir), sh = shellPath(dir);
  return [
    '',
    '### Design canvas',
    'Gamut Toolbox has a design canvas for this project, shown in its tab: artboards grouped into sections, one section per request. When the user asks for a mockup, a design, layout ideas or variations (rather than working code), put them there instead of building UI in the project: write each as a file at',
    '',
    `\`${path.join(dir, '<section>', '<artboard>.html')}\`${sh !== dir ? ` (\`${sh}/<section>/<artboard>.html\` from a shell)` : ''}`,
    '',
    'It appears as soon as the file is written. A new request gets a new section: a new folder, named for the request in a few lowercase words with dashes (it becomes the section\'s title). Asked to change a mockup that exists, edit its file in place; make a new artboard, in the same section and beside the old one, only when the change is substantial (a different layout or idea, not an adjustment). Never delete, rename or overwrite artboards from earlier requests. Make variations differ in idea, not just colour. Elements marked `data-gamut-shape` were drawn by the user by hand: keep what they say about size and place, and when asked to finish the design, turn them into the real thing. The user can pin notes and arrows over a design; they\'re in the canvas\'s `canvas.json` under `notes` (`board` is the artboard; an arrow points from x1, y1 to x2, y2). Read them when the user mentions their notes.',
    '',
    ...RULES.map(r => '- ' + r),
  ];
}

// The user's notes on the artboards, as lines for the agent (remarks() in src/design/notes.js).
function remarkLines(remarks, many) {
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').replace(/`/g, '').trim();
  const at = (p) => `${p.label ? `"${clean(p.label)}" (\`${String(p.selector).replace(/`/g, '')}\`, ` : '('}${p.x}, ${p.y} on the artboard${many ? ` \`${p.board}\`` : ''})`;
  return remarks.map((r, i) => {
    const says = r.text ? `"${r.text.trim().replace(/\s*\n\s*/g, ' / ')}"` : '';
    if (!says) return `${i + 1}. An arrow with no note, from ${at(r.from)} to ${at(r.at[0])}`;
    return `${i + 1}. ${says}${r.at.length ? (r.at[0].near ? `, placed over ${at(r.at[0])}` : `, pointing at ${r.at.map(at).join(' and ')}`) : ''}`;
  });
}

// The message behind the canvas's prompt bar. `targets`: new artboards to make ({ id, w, h });
// `edit`: artboards to change ({ id, name }); `part`: only this element of it ({ label, selector, html });
// `redraw`: the new artboard is another version of this one ({ id, name, title }); `remarks`: the user's notes on them.
function composePrompt({ dir, ask, targets = [], edit = [], part = null, redraw = null, remarks = [], section = null, agentPath = (p) => p }) {
  const list = (a) => a.map(t => `- \`${agentPath(t.file || path.join(dir, t.id + '.html'))}\`${t.w ? ` (${t.w}×${t.h})` : ` ("${t.name}")`}`).join('\n');
  const lines = [];
  if (edit.length && part) {
    lines.push(`Change only one element of this artboard on the Gamut design canvas: "${part.label}".`, list(edit),
      '', `It's the one matching \`${part.selector}\` (inside \`<body>\`), which starts:`, '', '```html', part.html.replace(/`{3,}/g, ''), '```',
      '', 'Edit the file in place. Change that element and what\'s inside it, and nothing else on the artboard: if a style rule is shared with other elements, don\'t edit it, give this one its own.');
  } else if (edit.length) {
    lines.push(`Change ${edit.length === 1 ? 'this artboard' : 'these artboards'} on the Gamut design canvas. Edit the file${edit.length === 1 ? '' : 's'} in place, and leave everything the request doesn't touch as it is:`, list(edit),
      '', 'If the request is substantial (a different layout or idea, not an adjustment), write the result as a new artboard in the same folder instead, and leave the original as it is so the two can be compared.');
  } else if (redraw) {
    lines.push('Draw a new version of this artboard on the Gamut design canvas:', list([redraw]), '', 'Write it as a new file, and leave the first one as it is so they can be compared:', list(targets), '', `Title it "${redraw.title}".`, '',
      remarks.length || ask.trim() ? 'Start from the first one. Do what\'s asked, carry it through wherever else it applies, and keep everything it doesn\'t touch. Where a note is a question or leaves room, choose, and say what you chose.'
        : 'Same purpose, same content and the same design system, but solve the layout in a clearly different and better way. Say in a line what you changed and why.');
  } else {
    lines.push(targets.length === 1 ? 'Design this on the Gamut design canvas, as one artboard:' : `Design this on the Gamut design canvas, as ${targets.length} artboards that take clearly different approaches (layout and idea, not just colour):`, list(targets),
      '', 'Write each file as soon as it\'s ready: the user is watching them appear.');
    if (section && section.boards.length) lines.push('', `They go in the section "${section.title}", with the earlier designs for the same work. Look at those first, and keep to what they settled unless the request changes it. Don't change them:`, list(section.boards));
  }
  if (remarks.length) lines.push('', `${redraw ? 'The user\'s notes on it, to follow' : 'The user has also pinned these notes over the design. Follow the ones this request is about'}:`, '', ...remarkLines(remarks, edit.length > 1), '', 'The notes aren\'t part of the design: don\'t draw them.');
  lines.push('', 'Rules for artboards:', ...RULES.map(r => '- ' + r), '', 'This is a mockup: don\'t change the project\'s own code. When you\'re done, reply in a sentence or two.');
  const body = ask.trim() || `Redraw “${redraw ? redraw.name : ''}”${remarks.length ? `, following my ${remarks.length === 1 ? 'note' : `${remarks.length} notes`}` : ''}.`;
  return { text: `${body}\n\n${lines.join('\n')}`, body, detail: lines.join('\n') };
}

// The message behind Build this: a mockup into the project's real code.
// boards: [{ name, file, w, h, image, source }]; `part`: just this element of the one board.
function composeBuild({ ask, boards, part = null, components = [], remarks = [], agentPath = (p) => p }) {
  const one = boards.length === 1, src = [...new Set(boards.map(b => b.source).filter(Boolean))];
  const it = part ? `"${part.label}"` : one ? 'this design' : 'these designs';
  const lines = [
    `Build ${it} from the Gamut design canvas in this project's real code.`,
    ...boards.map(b => `- "${b.name}", ${b.w}×${b.h}: \`${agentPath(b.file)}\`${b.image ? `, and how it looks: \`${agentPath(b.image)}\`` : ''}`),
  ];
  if (part) lines.push('', `Only the element matching \`${part.selector}\` (inside \`<body>\`), which starts:`, '', '```html', part.html.replace(/`{3,}/g, ''), '```', '', 'The rest of the artboard is there to show where it sits.');
  else if (!one) lines.push('', 'They belong to one piece of work: screens, states or sizes of the same thing. Work out how they fit together from what they show. If they turn out to be rival versions of one screen, ask which to build.');
  if (src.length) lines.push('', `${one ? 'It' : 'Some of it'} began as a copy of ${src.map(u => `\`${u}\``).join(', ')}. Find the code behind that page and change it, rather than making a new page beside it. Parts of the copy that nobody redesigned should stay as they are in the code.`);
  if (remarks.length) lines.push('', 'The user pinned these notes over the design. Where one asks for a change, build it that way instead of as drawn:', '', ...remarkLines(remarks, !one), '');
  lines.push('',
    '- Look at the picture and the HTML first, then at how this project builds its UI. Use its framework, components, tokens, icons and file layout. Where the design has a value the project has a token for, use the token.',
    '- The HTML is a drawing, not code to paste in: fixed sizes and one-off inline styles show the intent. Make it work at other widths, and keep to the design at this one.',
    '- Elements with `data-gamut-item` were dropped in by hand (icons, images): give them a proper place in the layout, and keep their files the way the project keeps its own.',
    ...(components.length ? [`- These are this project's own Storybook components (elements with \`data-gamut-component\`): ${components.join(', ')}. Use the real components, with the props that story uses. Don't rebuild them from the HTML. Where one was changed by hand (its \`style\`, its words), do that the way the component allows.`] : []),
    '- Give it the behavior it implies (links, hover and focus, menus, form checks) with the project\'s real data where it exists. Don\'t invent features or data: say what\'s missing.',
    '- If it isn\'t clear where this belongs in the project, ask before building.',
    '- Leave the `designs/` folder alone.',
    '- When it runs, look at it at the design\'s size if you can, compare it with the picture, and fix what\'s off. Then say briefly what you built, where, and anything that differs from the design.');
  const body = ask.trim() || `Build ${it}.`;
  return { text: `${body}\n\n${lines.join('\n')}`, body, detail: lines.join('\n') };
}

module.exports = {
  ALL, SECTION_PAD, SECTION_GAP, keepCurrent, listVersions, readVersion, listDeleted, restoreDeleted, readSections, moveSection, readAll, overview, boxOf, placeSections,
  composeBuild, saveNotes, sourceOf, componentsOf,
  SIZES, GAP, ROW_GAP, ID_RE, slug, rootOf, dirOf, boardFile, metaOf, listCanvases, createCanvas, renameCanvas, readCanvas,
  moveBoards, saveBoard, addBoard, freeBoardId, writeAssets, fingerprint, agentLines, composePrompt,
};
