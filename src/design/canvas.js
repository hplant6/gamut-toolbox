// Design canvas — the Design tab (docs/design-canvas.md). One endless surface per project, of
// artboards grouped into sections (Figma-style boxes, one per request). Each artboard is an HTML
// file in <project>/designs/<section>/ (src/design/store.js keeps the files). The chat's agent
// draws them; the prompt bar asks it to, and they appear as they're written.
//
// An artboard's id here is "<section>/<file>" and its x, y are on the whole canvas; call() turns
// those into the section and the section's own coordinates that the files use.
//
// Artboards are shown in <iframe sandbox="allow-same-origin"> WITHOUT allow-scripts, and that has
// to stay so: this window has Node, and a same-origin frame that could run scripts could reach it.
// Same-origin is what lets us look inside (which icon is under the pointer).
//
// Edits are made to the artboard's source (parsed, changed, written back), never to a copy read
// out of the live frame; the frame is only nudged to match so nothing flashes.

const { ipcRenderer } = require('electron');
const { IPC } = require('../ipc-channels');
const { SIZES, GAP, ROW_GAP, SECTION_PAD, ALL } = require('./store');
const { placeable } = require('./svg');
const N = require('./node');
const D = require('./draw');
const noteLayer = require('./notes');
const inspector = require('./inspector');
const layersList = require('./layers');
const tokenFiles = require('./tokens');
const tokenList = require('./token-list');
const comps = require('./components');
const exporter = require('./export');

const LS = 'cathode-design';
const MIN_K = 0.04, MAX_K = 8;
const LINE_NEAR = 4;         // px on screen: how close to a drawn line counts as on it
const DRAG = 4;              // px before a press is a drag
const SNAP = 6;              // px on screen
const TINY = 10;             // px on screen: smaller than this, a click means what it's in
const DOCK = { layers: 208, props: 228 };   // as in design.css
const IMAGE_MAX = 15 * 1024 * 1024;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const load = () => { try { return JSON.parse(localStorage.getItem(LS) || '{}') || {}; } catch (_) { return {}; } };

// Each canvas is a tab in the app bar (src/project-tabs.js), which says which one to open().
// deps: getSession() → the chat on screen, send(text, display, images) → to it, toast(text), isShown() → the panel is up,
//       picker() → Gamut's colour picker, openStorybook() → its panel, onTitle(canvas, title), onPending() → what a canvas is waiting for has changed
function init({ getSession, send, toast, isShown, picker = () => null, openStorybook = () => {}, onTitle = () => {}, onPending = () => {} }) {
  const $ = (id) => document.getElementById(id);
  const panel = $('design-panel');
  if (!panel) return null;
  const view = $('ds-view'), world = $('ds-world'), ask = $('ds-ask'), sendBtn = $('ds-send');

  let dir = '', canvas = '', base = '', title = '';
  const boards = new Map();      // "section/file" → { id, sec, fid, base, name, x, y, w, h, html, stamp, el, frame, next }
  const sections = new Map();    // id (its folder) → { id, title, x, y, base, el, box }
  let secPicked = null;          // the section whose title you clicked: the prompt bar adds to it
  const waiting = new Map();     // dir|canvas → its ghosts: they outlive a look at another tab
  let ghosts = new Map();        // id → { id, x, y, w, h, el, sid }: asked for, not written yet
  const sel = new Set();
  let node = null;               // { board, path, tag, cls }: the element picked inside an artboard (src/design/node.js)
  let typing = null;             // { b, el, before, end() }: text being typed over
  let dirty = null;              // { b, el }: shown changed, not saved yet
  let cam = { x: 60, y: 60, k: 0.4 };
  let undo = [], redo = [];      // { undo, redo? }
  let prefs = load();
  let size = SIZES[prefs.size] ? prefs.size : 'desktop', count = [1, 2, 3].includes(prefs.count) ? prefs.count : 3;

  const savePrefs = (p) => { prefs = { ...prefs, ...p }; try { localStorage.setItem(LS, JSON.stringify(prefs)); } catch (_) {} };
  // Main's ops work on one section (its folder) in its own coordinates: the section comes from the
  // artboard ids given, an explicit `canvas`, or where `at` is; ids that come back get it again.
  const NEEDS_SECTION = new Set(['add', 'remove', 'save', 'rename', 'font', 'asset', 'capture', 'story', 'prompt', 'move', 'notes', 'moveSection']);
  async function call(op, args = {}) {
    args = { ...args };
    let sec = args.canvas && args.canvas !== ALL ? args.canvas : '';
    const take = (k) => { const x = splitKey(k); if (!sec) sec = x.sec; return x; };
    if (typeof args.id === 'string' && args.id.includes('/')) args.id = take(args.id).id;
    if (args.board && String(args.board.id).includes('/')) { const x = take(args.board.id); args.board = { ...args.board, id: x.id, sec: x.sec }; }
    for (const k of ['boards', 'edit']) if (Array.isArray(args[k])) args[k] = args[k].map(b => { const x = take(b.id); return { ...b, id: x.id, sec: x.sec }; });
    if (args.redraw) { const x = take(args.redraw.id); args.redraw = { ...args.redraw, id: x.id, sec: x.sec }; }
    if (!sec && NEEDS_SECTION.has(op) && !args.newSection) {
      const one = boards.get([...sel][0]);
      const s = args.at ? await sectionFor(args.at) : one ? sections.get(one.sec) : await sectionFor(middle());
      if (!s) return null;
      sec = s.id;
    }
    const s = sections.get(sec);
    if (s && args.at) args.at = { ...args.at, x: args.at.x - s.x, y: args.at.y - s.y };
    if (s && Array.isArray(args.targets) && !args.newSection) args.targets = args.targets.map(t => ({ ...t, x: t.x - s.x, y: t.y - s.y }));
    const r = await ipcRenderer.invoke(IPC.DESIGN, { op, dir, ...args, canvas: sec });
    if (r && r.error) { toast(r.error); return null; }
    if (r && sec && typeof r.id === 'string' && op !== 'create') r.id = secKey(sec, r.id);
    if (r && Array.isArray(r.targets)) r.targets = r.targets.map(t => ({ ...t, id: secKey(r.canvas || sec, t.id) }));
    return r;
  }

  // ── Sections: a titled box around each request's artboards ──
  const secKey = (sec, id) => sec + '/' + id;
  const splitKey = (k) => { k = String(k); const i = k.indexOf('/'); return i < 0 ? { sec: '', id: k } : { sec: k.slice(0, i), id: k.slice(i + 1) }; };
  const shiftNote = (n, dx, dy) => (n.kind === 'arrow' ? { ...n, x1: n.x1 + dx, y1: n.y1 + dy, x2: n.x2 + dx, y2: n.y2 + dy } : { ...n, x: n.x + dx, y: n.y + dy });
  const inSection = (s) => [...boards.values(), ...ghosts.values()].filter(b => b.sec === s.id);
  function sectionBox(s) {
    const list = inSection(s);
    if (!list.length) return { x: s.x - SECTION_PAD, y: s.y - SECTION_PAD, w: SIZES.desktop.w + SECTION_PAD * 2, h: SIZES.desktop.h + SECTION_PAD * 2 };   // as store.boxOf
    const x0 = Math.min(...list.map(b => b.x)), y0 = Math.min(...list.map(b => b.y));
    const x1 = Math.max(...list.map(b => b.x + b.w)), y1 = Math.max(...list.map(b => b.y + b.h));
    return { x: x0 - SECTION_PAD, y: y0 - SECTION_PAD, w: x1 - x0 + SECTION_PAD * 2, h: y1 - y0 + SECTION_PAD * 2 };
  }
  function makeSectionEl(s) {
    const el = document.createElement('div');
    el.className = 'ds-section';
    el.dataset.section = s.id;
    el.innerHTML = '<div class="ds-section-title" title="Drag to move this section · double-click to rename it"></div>';
    world.prepend(el);   // behind the artboards
    return el;
  }
  function addSection(info) {
    let s = sections.get(info.id);
    if (!s) { s = { id: info.id }; s.el = makeSectionEl(s); sections.set(info.id, s); }
    Object.assign(s, info);
    return s;
  }
  let secPaint = 0;
  function paintSections() {
    cancelAnimationFrame(secPaint); secPaint = 0;
    for (const s of sections.values()) {
      const r = s.box = sectionBox(s);
      s.el.style.transform = `translate(${r.x}px, ${r.y}px)`;
      s.el.style.width = r.w + 'px'; s.el.style.height = r.h + 'px';
      const t = s.el.querySelector('.ds-section-title');
      if (!t.isContentEditable) t.textContent = s.title || s.id.replace(/[-_]+/g, ' ');
      s.el.classList.toggle('selected', inSection(s).some(b => sel.has(b.id)));
      s.el.classList.toggle('picked', secPicked === s);
    }
    paintOutline();
  }
  // Pick a section: the prompt bar adds to it (and the outline shows it).
  function pickSection(sec, { focus = true } = {}) {
    select([]); secPicked = sec; paintSelection();
    if (focus) ask.focus();
  }
  // ── The outline: every section, top to bottom; a click goes there ──
  const outline = $('ds-sections');
  const secsBtn = $('ds-secs-btn');
  function paintOutline() {
    if (!outline || outline.hidden) return;
    const list = [...sections.values()].sort((a, b) => (a.box || sectionBox(a)).y - (b.box || sectionBox(b)).y || (a.box || sectionBox(a)).x - (b.box || sectionBox(b)).x);
    const sig = JSON.stringify([list.map(s => [s.id, s.title, inSection(s).length]), secPicked && secPicked.id]);
    if (outline.dataset.sig === sig) return;   // repainted with every frame of a drag: only when it changed
    outline.dataset.sig = sig;
    outline.innerHTML = '';
    if (!list.length) { outline.innerHTML = '<p class="dl-none">No sections yet. Describe something below and it gets one.</p>'; return; }
    for (const s of list) {
      const row = document.createElement('button');
      row.type = 'button'; row.className = 'ds-sec-row' + (secPicked === s ? ' on' : ''); row.setAttribute('role', 'listitem');
      row.title = 'Click to go there · double-click to rename';
      const n = inSection(s).filter(b => boards.has(b.id)).length, drawing = inSection(s).length - n;
      row.innerHTML = '<span class="ds-sec-name"></span><span class="ds-sec-count"></span>';
      row.children[0].textContent = s.title || s.id;
      row.children[1].textContent = (n ? `${n} artboard${n === 1 ? '' : 's'}` : 'Empty') + (drawing ? ` · ${drawing} being drawn` : '');
      row.addEventListener('click', () => { goToSection(s); pickSection(s, { focus: false }); });
      row.addEventListener('dblclick', () => { goToSection(s); renameSection(s); });
      outline.appendChild(row);
    }
  }
  function goToSection(s) { const r = s.box || sectionBox(s); fit([{ x: r.x, y: r.y - 60, w: r.w, h: r.h + 60 }]); }   // with its title
  const paintSectionsSoon = () => { if (!secPaint) secPaint = requestAnimationFrame(paintSections); };
  // The section a point is in, else the nearest one.
  function sectionAt(p) {
    let best = null, far = Infinity;
    for (const s of sections.values()) {
      const r = s.box || sectionBox(s);
      const d = Math.hypot(Math.max(r.x - p.x, 0, p.x - (r.x + r.w)), Math.max(r.y - p.y, 0, p.y - (r.y + r.h)));
      if (d < far) { best = s; far = d; }
    }
    return best;
  }
  // …or a new one, when the canvas has none.
  async function sectionFor(p) {
    const s = sectionAt(p); if (s) return s;
    const r = await ipcRenderer.invoke(IPC.DESIGN, { op: 'create', dir, title: 'Untitled section' });
    if (!r || r.error) { if (r) toast(r.error); return null; }
    await refresh();
    return sections.get(r.id) || null;
  }
  function moveSectionTo(s, at, { record = true } = {}) {
    const from = { x: s.x, y: s.y }, dx = at.x - s.x, dy = at.y - s.y;
    if (!dx && !dy) return;
    s.x = at.x; s.y = at.y;
    for (const b of inSection(s)) { b.x += dx; b.y += dy; placeEl(b); }
    paintSections(); notes.paint();
    if (record) pushUndo(() => moveSectionTo(s, from, { record: false }), () => moveSectionTo(s, at, { record: false }));
    return call('moveSection', { canvas: s.id, to: at });   // `to`, not `at`: call() would take `at` into the section's own coordinates
  }
  function renameSection(s) {
    const el = s.el.querySelector('.ds-section-title');
    if (el.isContentEditable) return;
    el.contentEditable = 'plaintext-only'; el.spellcheck = false; el.focus();
    getSelection().selectAllChildren(el);
    const done = (keep) => {
      if (!el.isContentEditable) return;
      el.contentEditable = 'false'; el.removeAttribute('contenteditable');
      const name = el.textContent.replace(/\s+/g, ' ').trim().slice(0, 120);
      if (keep && name && name !== s.title) { const was = s.title; s.title = name; call('rename', { canvas: s.id, title: name }); pushUndo(() => { s.title = was; paintSections(); return call('rename', { canvas: s.id, title: was }); }); }
      paintSections();
    };
    el.onblur = () => done(true);
    el.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); done(true); view.focus(); } else if (e.key === 'Escape') { e.preventDefault(); done(false); view.focus(); } };
  }

  // ── Camera ──
  let camSave = 0;
  function saveCam() { clearTimeout(camSave); camSave = 0; if (canvas) savePrefs({ cams: { ...prefs.cams, [dir + '|' + canvas]: cam } }); }
  function paintCam() {
    world.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.k})`;
    panel.style.setProperty('--ds-k', cam.k);
    view.style.backgroundPosition = `${cam.x}px ${cam.y}px`;
    const step = 24 * cam.k * Math.pow(2, Math.max(0, Math.ceil(Math.log2(0.75 / cam.k))));   // the dots keep their distance
    view.style.backgroundSize = `${step}px ${step}px`;
    $('ds-zoom').textContent = Math.round(cam.k * 100) + '%';
    clearTimeout(camSave);
    if (canvas) camSave = setTimeout(saveCam, 400);
  }
  function zoomAt(k, cx, cy) {
    k = clamp(k, MIN_K, MAX_K);
    cam = { k, x: cx - (cx - cam.x) * (k / cam.k), y: cy - (cy - cam.y) * (k / cam.k) };
    paintCam();
  }
  const zoomBy = (f) => zoomAt(cam.k * f, view.clientWidth / 2, view.clientHeight / 2);
  function fit(list = [...boards.values(), ...ghosts.values()]) {
    const left = leftDock() ? DOCK.layers : 0;
    const W = view.clientWidth - left - DOCK.props, H = view.clientHeight - 48;   // above the tools
    if (!list.length || !W || !H) { cam = { x: 60, y: 60, k: 0.4 }; paintCam(); return; }
    const x0 = Math.min(...list.map(b => b.x)), y0 = Math.min(...list.map(b => b.y));
    const x1 = Math.max(...list.map(b => b.x + b.w)), y1 = Math.max(...list.map(b => b.y + b.h));
    const pad = 48, k = clamp(Math.min((W - pad * 2) / (x1 - x0), (H - pad * 2) / (y1 - y0)), MIN_K, 1);
    cam = { k, x: left + (W - (x1 - x0) * k) / 2 - x0 * k, y: (H - (y1 - y0) * k) / 2 - y0 * k };
    paintCam();
  }
  const toWorld = (e) => { const r = view.getBoundingClientRect(); return { x: (e.clientX - r.left - cam.x) / cam.k, y: (e.clientY - r.top - cam.y) / cam.k }; };
  const boardAt = (p) => [...boards.values()].reverse().find(b => p.x >= b.x && p.y >= b.y && p.x < b.x + b.w && p.y < b.y + b.h) || null;

  // ── Artboards on screen ──
  function frameHtml(html, from = base) {
    const esc = (from || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    const extra = `<base href="${esc}"><style>::-webkit-scrollbar{display:none}</style>`;
    return html.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh[^>]*>/gi, '').replace(/^\s*(?:<!doctype[^>]*>)?/i, (m) => (m || '<!doctype html>') + extra);
  }
  // The new version loads unseen over the old one and takes its place once drawn: no white flash.
  function paintFrame(b) {
    if (b.next) b.next.remove();
    const f = document.createElement('iframe');
    f.setAttribute('sandbox', 'allow-same-origin');   // never allow-scripts: see the top of this file
    f.setAttribute('tabindex', '-1');
    f.className = 'ds-frame loading';
    b.next = f;
    let done = false;
    const show = () => {
      if (done || b.next !== f) return;
      done = true;
      if (b.frame) b.frame.remove();
      b.frame = f; b.next = null;
      f.classList.remove('loading');
      if (b.pick) { const el = b.pick(f.contentDocument); b.pick = null; const words = b.pickType; b.pickType = false; if (el) { if (words) type(b, el); else pick(b, el); return; } }   // just placed
      if (sel.has(b.id)) { if (node && node.board === b.id && !nodeEl()) node = null; paintSelection(); }
    };
    f.addEventListener('load', show);
    setTimeout(show, 3000);       // a slow font or image doesn't hold it up
    f.srcdoc = frameHtml(b.html, b.base);
    b.el.querySelector('.ds-page').appendChild(f);
  }
  function placeEl(b) {
    b.el.style.transform = `translate(${b.x}px, ${b.y}px)`;
    b.el.style.width = b.w + 'px'; b.el.style.height = b.h + 'px';
    if (boards.get(b.id) === b) notes.paint();   // they move with it
    paintSectionsSoon();                          // and its section's box with it
  }
  function makeBoardEl(b) {
    const el = document.createElement('div');
    el.className = 'ds-board';
    el.dataset.id = b.id;
    el.innerHTML = '<div class="ds-name"></div><div class="ds-page"></div><div class="ds-grip" title="Drag to resize"></div>';
    world.appendChild(el);
    return el;
  }
  function paintSelection() {
    for (const b of boards.values()) b.el.classList.toggle('selected', sel.has(b.id));
    const one = sel.size === 1 ? boards.get([...sel][0]) : null;
    const el = nodeEl();
    panel.classList.toggle('inside', !!el);
    $('ds-sel').hidden = !sel.size;
    $('ds-sel-name').textContent = el ? `${N.labelOf(el)} in ${one.name}` : one ? `${one.name} · ${one.w} × ${one.h}` : `${sel.size} artboards`;
    // The prompt bar makes new artboards, or changes the selected ones.
    panel.classList.toggle('changing', !!sel.size);
    const note = notes.get(notes.picked());
    $('ds-sel-name').hidden = !!one && !note;   // the properties panel says it
    panel.classList.toggle('noted', !!note);
    if (note) { $('ds-sel').hidden = false; $('ds-sel-name').textContent = note.kind === 'arrow' ? 'Arrow' : 'Note'; }
    $('ds-redraw').disabled = !one;
    paintSectionsSoon();
    if (secPicked && !sections.has(secPicked.id)) secPicked = null;
    const adding = !sel.size && secPicked;
    ask.placeholder = el ? `Change just “${N.labelOf(el)}”…` : one ? `Change “${one.name}”…` : sel.size ? `Change these ${sel.size} artboards…` : adding ? `Add to “${secPicked.title}”…` : 'Describe a screen or an idea: it gets a new section…';
    sendBtn.textContent = sel.size ? 'Change' : adding ? 'Add' : 'Design';
    hover(null);
    paintNode();
    paintDocks();
  }
  const docOf = (b) => { try { return (b && b.frame && b.frame.contentDocument) || null; } catch (_) { return null; } };
  function nodeEl() {
    const doc = node && docOf(boards.get(node.board)), el = doc && N.atPath(doc, node.path, node.tag);
    return el && (el.getAttribute('class') || '') === node.cls ? el : null;
  }
  // The element, or the page, that the properties panel is about.
  function target() {
    const b = sel.size === 1 ? boards.get([...sel][0]) : null, doc = docOf(b);
    if (!doc || !doc.body) return null;
    return node ? (nodeEl() ? { b, el: nodeEl() } : null) : { b, el: doc.body, whole: true };
  }
  const boxOf = (b, el) => { const r = el.getBoundingClientRect(); return { x: b.x + r.left, y: b.y + r.top, w: r.width, h: r.height }; };
  function putBox(div, r) { div.hidden = !r; if (!r) return; div.style.transform = `translate(${r.x}px, ${r.y}px)`; div.style.width = r.w + 'px'; div.style.height = r.h + 'px'; }
  function paintNode(dx = 0, dy = 0) {
    const el = nodeEl(), r = el && boxOf(boards.get(node.board), el);
    if (r) { r.x += dx; r.y += dy; }
    const line = el && N.shapeOf(el) === 'line' && r;
    $('ds-item').classList.toggle('across', !!line && line.w >= line.h); $('ds-item').classList.toggle('down', !!line && line.w < line.h);
    putBox($('ds-item'), r);
  }
  function hover(h) { $('ds-hover').classList.remove('into'); putBox($('ds-hover'), h && h.el && h.el !== nodeEl() ? boxOf(h.b, h.el) : null); }
  function guides(list, b = { x: 0, y: 0 }, cls = '') {
    $('ds-guides').innerHTML = list.map(g => `<i class="${cls}" style="left:${b.x + g.x}px;top:${b.y + g.y}px;${g.w ? `width:${g.w}px;height:calc(var(--t)/var(--ds-k))` : `height:${g.h}px;width:calc(var(--t)/var(--ds-k))`}"></i>`).join('');
  }
  const leftDock = () => (prefs.left !== undefined ? prefs.left : prefs.layers === true ? 'layers' : '');   // 'sections', 'layers', 'components' or ''
  function paintDocks() {
    const t = target(), on = leftDock() === 'layers', parts = leftDock() === 'components';
    $('ds-comps').hidden = !parts;
    const secs = leftDock() === 'sections';
    if (outline.hidden !== !secs) { outline.hidden = !secs; delete outline.dataset.sig; }
    secsBtn.classList.toggle('active', secs); secsBtn.setAttribute('aria-pressed', secs);
    paintOutline();
    compsBtn.classList.toggle('active', parts); compsBtn.setAttribute('aria-pressed', parts);
    props.show(t ? t.el : null, t && t.whole ? { name: t.b.name, w: t.b.w, h: t.b.h } : false);
    $('ds-layers').hidden = !on;
    layersBtn.classList.toggle('active', on); layersBtn.setAttribute('aria-pressed', on);
    if (on) layers.show(t ? docOf(t.b).body : null, node && t ? t.el : null);
  }
  function select(ids) {
    if (typing) typing.end();
    saveDirty();
    sel.clear(); secPicked = null;
    ids.forEach(id => boards.has(id) && sel.add(id));
    node = null; notes.pick('');
    paintSelection();
  }
  function pick(b, el) {
    if (typing) typing.end();
    if (dirty && dirty.el !== el) saveDirty();
    sel.clear(); sel.add(b.id); notes.pick('');
    node = { board: b.id, path: N.pathOf(el), tag: el.localName, cls: el.getAttribute('class') || '' };
    paintSelection();
  }
  function pickUp() {
    const el = nodeEl(), b = node && boards.get(node.board), up = el && el.parentElement;
    if (up && up !== up.ownerDocument.body) pick(b, up); else select(b ? [b.id] : []);
  }
  function paintEmpty() {
    const none = !boards.size && !ghosts.size;
    $('ds-empty').hidden = !none || !canvas;
    $('ds-empty-title').textContent = 'Nothing here yet';
    $('ds-empty-text').textContent = 'Describe what you want below and Claude draws it here. You can also bring in the page that’s open in the Browser, or draw it yourself: F for a frame, T for text.';
    ask.disabled = sendBtn.disabled = !canvas;
    panel.querySelectorAll('.ds-needs-project').forEach(b => { b.disabled = !canvas; });
  }

  // ── Loading ──
  let loading = null, again = false;
  function refresh() {   // one at a time; a change meanwhile is read right after
    if (loading) { again = true; return loading; }
    loading = (async () => {
      do { again = false; await readNow(); } while (again);
    })().finally(() => { loading = null; });
    return loading;
  }
  async function readNow() {
    if (!dir || !canvas) return;
    const at = dir + '|' + canvas, rev = notesRev;
    const r = await ipcRenderer.invoke(IPC.DESIGN, { op: 'all', dir, known: Object.fromEntries([...boards.values()].map(b => [b.id, b.stamp])) });
    if (at !== dir + '|' + canvas) return;   // moved on meanwhile
    if (!r || r.error || !r.sections) return;
    base = (r.sections[0] || {}).base || '';
    const freshNotes = rev === notesRev && !notesSaving && !drag ? [] : null;   // yours are newer
    const seen = new Set(), seenSec = new Set();
    // Every artboard on the whole canvas: its section's place plus its own place in it.
    const all = [];
    for (const sec of r.sections) {
      seenSec.add(sec.id);
      const held = drag && drag.kind === 'section' && drag.sec && drag.sec.id === sec.id;   // in your hand
      const sx = held ? drag.sec.x : sec.x, sy = held ? drag.sec.y : sec.y;
      addSection({ id: sec.id, title: sec.title, base: sec.base, x: sx, y: sy });
      for (const n of sec.boards) all.push({ ...n, id: secKey(sec.id, n.id), fid: n.id, sec: sec.id, base: sec.base, x: sx + n.x, y: sy + n.y });
      if (freshNotes) for (const n of sec.notes || []) freshNotes.push(n.board ? { ...n, board: secKey(sec.id, n.board) } : shiftNote(n, sx, sy));
    }
    for (const [id, x] of sections) if (!seenSec.has(id)) { x.el.remove(); sections.delete(id); }
    for (const n of all) {
      seen.add(n.id);
      const g = ghosts.get(n.id);
      if (g) { g.el.remove(); ghosts.delete(n.id); onPending(); }
      let b = boards.get(n.id);
      if (!b) { b = { id: n.id }; b.el = makeBoardEl(b); boards.set(n.id, b); }
      const redraw = n.html !== undefined && n.html !== b.html;
      const { html, ...meta } = n;
      if (drag && drag.moving && drag.moving.has(n.id)) { delete meta.x; delete meta.y; delete meta.w; delete meta.h; }   // in your hand
      const was = b.stamp;
      Object.assign(b, meta);
      if (typing && typing.b === b && html !== undefined) { b.stamp = was; continue; }   // your typing first: saving it finds out
      if (html !== undefined) b.html = html;
      placeEl(b);
      const nameEl = b.el.querySelector('.ds-name');
      if (!nameEl.isContentEditable) nameEl.textContent = b.name;
      if (redraw) paintFrame(b);
    }
    for (const [id, b] of boards) if (!seen.has(id)) { b.el.remove(); boards.delete(id); sel.delete(id); if (node && node.board === id) node = null; }
    if (freshNotes) { notes.set(freshNotes); notesSent = notesBySection(freshNotes); } else notes.paint();
    paintSections();
    paintSelection();
    paintEmpty();
  }
  function clearCanvas() {
    notes.clear();
    sections.forEach(x => x.el.remove()); sections.clear(); notesSent = new Map();
    boards.forEach(b => b.el.remove()); boards.clear();
    ghosts.forEach(g => g.el.remove());   // still in `waiting`
    ghosts = new Map();
    sel.clear(); node = null; typing = null; dirty = null; undo = []; redo = []; drag = null;
  }
  // Show one canvas of the project that's active. → its title, or null when it isn't there.
  let opening = 0;
  async function open(id) {
    if (typing) typing.end();
    notes.stop();
    saveDirty();
    const mine = ++opening;
    if (camSave) saveCam();
    const was = dir + '|' + canvas;
    canvas = '';              // nothing written for the one you left can land in the next
    clearCanvas(); ask.value = was.endsWith('|' + id) ? ask.value : ''; growAsk();
    paintSelection(); paintEmpty();
    const r = await ipcRenderer.invoke(IPC.DESIGN, { op: 'list' });
    if (mine !== opening) return undefined;   // you've gone to another since
    const c = r && r.canvases && r.canvases.find(x => x.id === id);
    if (!c) return null;
    dir = r.dir; canvas = id; title = c.title;
    const key = dir + '|' + canvas;
    if (!waiting.has(key)) waiting.set(key, new Map());
    ghosts = waiting.get(key);
    ghosts.forEach(g => world.appendChild(g.el));
    const at = prefs.cams && prefs.cams[key];
    if (at) { cam = at; paintCam(); }
    await refresh();
    if (mine !== opening) return undefined;
    if (!at) fit();
    paintSelection(); paintEmpty();
    loadTokens(); if (leftDock() === 'components') loadStories();
    return c.title;
  }
  // The project's canvas has no name of its own any more: its sections do (renameSection).
  async function renameCanvas() {}

  ipcRenderer.on(IPC.DESIGN_CHANGED, (_, { dir: d } = {}) => {
    if (d === dir && canvas) refresh();   // any section of this project's canvas
  });

  // ── Asking for designs ──
  const freeRow = () => {   // under everything, lined up with its left edge
    const all = [...boards.values(), ...ghosts.values()];
    return all.length ? { x: Math.min(...all.map(b => b.x)), y: Math.max(...all.map(b => b.y + b.h)) + ROW_GAP } : { x: 0, y: 0 };
  };
  function addGhost(t, sid) {
    const el = document.createElement('div');
    el.className = 'ds-board ds-ghost';
    el.innerHTML = '<div class="ds-page"><span class="ds-ghost-text">Claude is drawing</span><button type="button" class="ds-ghost-x" title="Stop waiting for this one">×</button></div>';
    const g = { sec: splitKey(t.id).sec, ...t, el, sid };
    el.querySelector('.ds-ghost-x').addEventListener('click', () => { el.remove(); ghosts.delete(t.id); paintEmpty(); onPending(); });
    placeEl(g);
    world.appendChild(el);
    ghosts.set(t.id, g);
    onPending();
  }
  let asking = false;
  // how: '' (what the prompt bar says: design or change), 'build' or 'redraw' (one press, words optional), or 'part': build just the element that's picked.
  async function submit(how = '') {
    const text = ask.value.trim();
    notes.stop();
    if ((!text && !how) || asking || !dir) return;
    const s = getSession();
    if (!s || s.type !== 'acp') { toast('Open a chat first: Claude draws the designs from there.'); return; }
    asking = true;
    if (how === 'build' || how === 'part') {
      const btn = $(how === 'part' ? 'ds-build-part' : 'ds-build'), label = btn.textContent, el = how === 'part' ? nodeEl() : null, part = el ? N.describe(el) : null, boardsToBuild = [...sel].map(id => boards.get(id)).sort((a, b) => a.y - b.y || a.x - b.x).map(({ id, name, w, h }) => ({ id, name, w, h }));
      btn.disabled = true; btn.textContent = 'Sending…';
      try {
        await settled();   // what you just changed is in the file first
        const r = await call('build', { ask: text, boards: boardsToBuild, part, remarks: notesOn(boardsToBuild.map(b => b.id)) });
        if (!r) return;
        if (getSession() !== s) { toast('You switched chats, so nothing was sent.'); return; }
        ask.value = ''; growAsk();
        send(r.text, { body: r.body, detail: r.detail, label: 'Design to build' }, r.images);
        toast('Sent to the chat to build.');
      } finally { asking = false; btn.disabled = false; btn.textContent = label; paintSelection(); paintEmpty(); }
      return;
    }
    try {
      const name = text.split(/\s+/).slice(0, 5).join(' ');
      const here = dir + '|' + canvas;
      let r;
      const el = nodeEl();
      if (how) await settled(); else if (dirty) await saveDirty();
      if (how === 'redraw') {
        const b = boards.get([...sel][0]); if (!b) return;
        const at = { ...beside(b), w: b.w, h: b.h }, root = b.name.replace(/ v\d+$/, ''), names = new Set([...boards.values()].map(x => x.name)), ids = new Set([...boards.keys(), ...ghosts.keys()]);
        let n = 2; while (names.has(`${root} v${n}`) || [...ids].some(id => id.endsWith(`-v${n}`) && b.id.startsWith(id.slice(0, -`-v${n}`.length)))) n++;
        r = await call('prompt', { ask: text, redraw: { id: b.id, name: b.name, title: `${root} v${n}` }, remarks: notesOn([b.id]), targets: [{ name: `${b.fid.replace(/-v\d+$/, '')} v${n}`, ...at }] });   // beside it, in its section
        if (r && here === dir + '|' + canvas) { r.targets.forEach(t => addGhost({ ...t, ...at }, s.id)); fit([b, ...ghosts.values()]); }
      } else if (sel.size) r = await call('prompt', { ask: text, part: el ? N.describe(el) : null, edit: [...sel].map(id => ({ id, name: boards.get(id).name })), remarks: notesOn([...sel]) });
      else if (secPicked && sections.has(secPicked.id)) {
        // Adding to a section: a new row under what's in it, and the agent sees the earlier ones.
        const sec = secPicked, { w, h } = SIZES[size], had = inSection(sec);
        const x0 = had.length ? Math.min(...had.map(b => b.x)) : sec.x, y0 = had.length ? Math.max(...had.map(b => b.y + b.h)) + ROW_GAP : sec.y;
        const spot = (i) => ({ x: x0 + i * (w + GAP), y: y0 });
        r = await call('prompt', { canvas: sec.id, addTo: true, ask: text, targets: Array.from({ length: count }, (_, i) => ({ name: count > 1 ? `${name} ${'abc'[i]}` : name, w, h, ...spot(i) })) });
        if (r && here === dir + '|' + canvas) { r.targets.forEach((t, i) => addGhost({ ...t, ...spot(i) }, s.id)); paintSections(); paintEmpty(); fit([...inSection(sec)]); }
      }
      else {
        // A new request is a new section, at the bottom of the canvas, named after what you asked
        // for. An empty "Untitled section" (from the design button) is used for it instead.
        const { w, h } = SIZES[size], local = (i) => ({ x: i * (w + GAP), y: 0 });
        const named = text.replace(/\s+/g, ' ').replace(/^(.{20,40}?)[,.:;?!] .*$/, '$1').replace(/^(.{1,40})(?: .*)?$/, '$1').replace(/[,.:;]+$/, '');
        const empty = [...sections.values()].find(x => /^Untitled section/.test(x.title || '') && !inSection(x).length);
        r = await call('prompt', { ask: text, newSection: named ? named[0].toUpperCase() + named.slice(1) : 'New section', ...(empty ? { canvas: empty.id } : {}), targets: Array.from({ length: count }, (_, i) => ({ name: count > 1 ? `${name} ${'abc'[i]}` : name, w, h, ...local(i) })) });
        if (r && r.section && here === dir + '|' + canvas) {
          const sec = addSection({ ...r.section, base: (sections.get(r.section.id) || {}).base || '' });
          r.targets.forEach((t, i) => addGhost({ ...t, x: sec.x + local(i).x, y: sec.y + local(i).y }, s.id));
          paintSections(); paintEmpty(); fit([...ghosts.values()].filter(g => g.sec === sec.id));
        }
      }
      if (!r) return;
      ask.value = ''; growAsk();
      send(r.text, { body: r.body, detail: r.detail, label: 'Design canvas' });
    } finally { asking = false; }
  }
  // The chat's turn is over: what it didn't write isn't coming.
  async function turnEnded(s) {
    const mine = [...waiting.values()].filter(m => [...m.values()].some(g => g.sid === s.id));
    if (!mine.length) return;
    await refresh();
    for (const m of mine) for (const [id, g] of m) if (g.sid === s.id) { g.el.remove(); m.delete(id); }
    paintEmpty();
    onPending();
  }
  function growAsk() { ask.style.height = 'auto'; ask.style.height = Math.min(120, ask.scrollHeight) + 'px'; }
  ask.addEventListener('input', growAsk);
  ask.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
    else if (e.key === 'Escape') { e.preventDefault(); view.focus(); }
  });
  $('ds-build').addEventListener('click', () => submit('build'));
  $('ds-build-part').addEventListener('click', () => submit('part'));
  $('ds-redraw').addEventListener('click', () => submit('redraw'));
  sendBtn.addEventListener('click', () => submit());
  function paintChoices() {
    panel.querySelectorAll('[data-ds-size]').forEach(b => { b.classList.toggle('active', b.dataset.dsSize === size); b.setAttribute('aria-pressed', b.dataset.dsSize === size); });
    panel.querySelectorAll('[data-ds-count]').forEach(b => { b.classList.toggle('active', +b.dataset.dsCount === count); b.setAttribute('aria-pressed', +b.dataset.dsCount === count); });
  }
  panel.querySelectorAll('[data-ds-size]').forEach(b => b.addEventListener('click', () => { size = b.dataset.dsSize; savePrefs({ size }); paintChoices(); }));
  panel.querySelectorAll('[data-ds-count]').forEach(b => b.addEventListener('click', () => { count = +b.dataset.dsCount; savePrefs({ count }); paintChoices(); }));

  // ── Changing artboards ──
  const pushUndo = (back, again = null) => { undo.push({ undo: back, redo: again }); redo = []; if (undo.length > 100) undo.shift(); };
  const settled = async () => { await saveDirty(); await Promise.all([...boards.values()].map(b => b.busy)); };
  async function undoLast() { await settled(); const u = undo.pop(); if (!u) return; await u.undo(); if (u.redo) redo.push(u); else redo = []; }
  async function redoLast() { await settled(); const u = redo.pop(); if (!u) return; await u.redo(); undo.push(u); }

  // Writes are one after another per artboard, each from the latest source.
  async function editSource(b, change, { live = null, record = true } = {}) {
    const here = { dir, canvas };   // you may be on another canvas by the time it's written
    const gone = () => here.dir !== dir || here.canvas !== canvas;
    const run = (b.busy || Promise.resolve()).then(async () => {
      const before = b.html, after = change(before);
      if (after == null || after === before) return false;
      b.html = after;
      if (live) live(); else paintFrame(b);
      const r = await call('save', { dir: here.dir, id: b.id, html: after, stamp: b.stamp });
      if (gone()) return false;
      if (!r || r.stale) {
        if (r) toast('Claude changed this artboard at the same moment, so that edit wasn’t saved. Try it again.');
        b.stamp = ''; b.html = '';
        await refresh();
        return false;
      }
      b.stamp = r.stamp;
      // Undo puts the whole source back, unless it has been rewritten since.
      const swap = (from, to) => async () => {
        const now = boards.get(b.id);
        if (!now || now.html !== from) { toast('That artboard has changed since, so that edit can’t be undone or redone.'); return; }
        await editSource(now, () => to, { record: false });
      };
      if (record) pushUndo(swap(after, before), swap(before, after));
      return true;
    });
    b.busy = run.catch(() => {});
    return run;
  }
  function moveBoards(moves, { record = true } = {}) {   // { id: { x, y, w?, h? } }
    const before = {};
    for (const [id, m] of Object.entries(moves)) {
      const b = boards.get(id); if (!b) continue;
      before[id] = m.from || { x: b.x, y: b.y };
      delete m.from;
      Object.assign(b, m); placeEl(b);
    }
    const after = JSON.parse(JSON.stringify(moves));
    if (record) pushUndo(() => moveBoards(before, { record: false }), () => moveBoards(after, { record: false }));
    paintSelection();
    const per = new Map();
    for (const [id, m] of Object.entries(moves)) {
      const b = boards.get(id), sec = b && sections.get(b.sec); if (!sec) continue;
      if (!per.has(sec.id)) per.set(sec.id, {});
      per.get(sec.id)[b.fid] = { ...m, x: m.x - sec.x, y: m.y - sec.y };
    }
    return Promise.all([...per].map(([id, mv]) => call('move', { canvas: id, moves: mv })));
  }
  function rename(b) {
    const el = b.el.querySelector('.ds-name');
    el.contentEditable = 'plaintext-only'; el.spellcheck = false; el.focus();
    getSelection().selectAllChildren(el);
    const done = (keep) => {
      if (!el.isContentEditable) return;
      el.contentEditable = 'false'; el.removeAttribute('contenteditable');
      const name = el.textContent.trim().slice(0, 120);
      el.textContent = keep && name ? name : b.name;
      if (!keep || !name || name === b.name) return;
      b.name = name; paintSelection();
      const t = `<title>${name.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</title>`;
      editSource(b, (h) => (/<title[^>]*>[\s\S]*?<\/title>/i.test(h) ? h.replace(/<title[^>]*>[\s\S]*?<\/title>/i, () => t) : h.replace(/<head[^>]*>|^\s*(?:<!doctype[^>]*>)?/i, (m) => m + t)), { live: () => {} });
    };
    el.onblur = () => done(true);
    el.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); done(true); view.focus(); } else if (e.key === 'Escape') { e.preventDefault(); done(false); view.focus(); } };
  }
  // A free place to its right, past whatever's there or on its way.
  function beside(b) {
    let x = b.x + b.w + GAP;
    for (let hit; (hit = [...boards.values(), ...ghosts.values()].find(o => x < o.x + o.w && x + b.w > o.x && b.y < o.y + o.h && b.y + b.h > o.y));) x = hit.x + hit.w + GAP;
    return { x, y: b.y };
  }
  async function duplicate() {
    const made = [];
    for (const id of [...sel]) {
      const b = boards.get(id);
      const r = await call('add', { canvas: b.sec, name: b.fid, html: b.html, at: { ...beside(b), w: b.w, h: b.h } });
      if (r) { made.push(r.id); await refresh(); }
    }
    if (made.length) { select(made); pushUndo(async () => { for (const id of made) await call('remove', { id }); await refresh(); }); }
  }
  async function removeBoards() {
    const gone = [...sel].map(id => { const { sec, fid, name, html, x, y, w, h } = boards.get(id); return { id, sec, fid, name, html, x, y, w, h }; });
    select([]);
    const notesBack = notes.dropBoards(gone.map(b => b.id));
    for (const b of gone) await call('remove', { id: b.id });
    await refresh();
    pushUndo(async () => { for (const b of gone) await call('add', { canvas: b.sec, name: b.fid, html: b.html, at: { x: b.x, y: b.y, w: b.w, h: b.h } }); await refresh(); notesBack(); });
    if (gone.length) toast(`Deleted ${gone.length === 1 ? `“${gone[0].name}”` : `${gone.length} artboards`}. Ctrl+Z puts ${gone.length === 1 ? 'it' : 'them'} back, or right-click the canvas → Recently deleted.`);
  }

  // ── Right-click: earlier versions of an artboard, and what was deleted ──
  const ago = (t) => {
    const d = Date.now() - t, at = new Date(t);
    if (d < 60e3) return 'just now';
    if (d < 3600e3) return `${Math.round(d / 60e3)} min ago`;
    return at.toDateString() === new Date().toDateString() ? at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : at.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  };
  const byWhom = (by) => (by === 'you' ? 'your edit' : 'Claude');
  const onBox = (p, r) => !!r && p.x >= r.x && p.y >= r.y && p.x < r.x + r.w && p.y < r.y + r.h;
  async function contextMenu(e) {
    const p = toWorld(e), under = document.elementFromPoint(e.clientX, e.clientY), here = dir + '|' + canvas;
    const titleEl = under && under.closest('.ds-section-title');
    const b = titleEl ? null : boardAt(p);
    const sec = titleEl ? sections.get(titleEl.parentElement.dataset.section) : b ? sections.get(b.sec) : [...sections.values()].find(x => onBox(p, x.box)) || null;
    const items = [];
    let versions = [];
    if (b) {
      if (!sel.has(b.id) || sel.size > 1 || node) select([b.id]);
      await settled();
      versions = ((await call('versions', { canvas: b.sec, id: b.fid })) || {}).versions || [];
      const earlier = versions.slice(1);   // the newest is what's showing
      items.push({ label: 'Earlier versions', sub: earlier.length ? earlier.map(v => ({ label: `${ago(v.at)} · ${byWhom(v.by)}`, pick: 'v:' + v.name })) : [{ label: 'None yet', enabled: false }] });
    }
    const gone = ((await call('deleted', sec ? { only: sec.id } : {})) || {}).deleted || [];
    items.push({ label: sec ? `Recently deleted in “${sec.title}”` : 'Recently deleted', sub: gone.length ? gone.slice(0, 20).map(x => ({ label: `${x.name} · ${ago(x.at)}${sec ? '' : ` · ${(sections.get(x.canvas) || {}).title || x.canvas}`}`, pick: 'd:' + x.canvas + '/' + x.id })) : [{ label: 'Nothing deleted', enabled: false }] });
    const got = await call('menu', { x: e.clientX, y: e.clientY, items });
    if (!got || !got.pick || here !== dir + '|' + canvas) return;
    if (got.pick.startsWith('v:')) {
      const v = versions.find(x => 'v:' + x.name === got.pick), r = await call('version', { canvas: b.sec, id: b.fid, name: v.name });
      if (r && r.html != null && boards.get(b.id) === b && (await editSource(b, () => r.html))) toast(`“${b.name}” is back to its version from ${ago(v.at)}. Ctrl+Z undoes that.`);
    } else {
      const k = splitKey(got.pick.slice(2)), r = await call('restore', { canvas: k.sec, id: k.id });
      if (!r) return;
      await refresh();
      const nb = boards.get(r.id);
      if (nb) { select([r.id]); fit([nb]); toast(`“${nb.name}” is back.`); pushUndo(async () => { await call('remove', { id: r.id }); await refresh(); }); }
    }
  }
  // ── Changing one element ──
  // In the source and in the frame alike, so nothing has to reload.
  function editNode(change, { el = nodeEl() } = {}) {
    const b = boards.get([...sel][0]);
    if (!b || !el) return Promise.resolve(false);
    if (dirty) saveDirty();
    return editSource(b, (h) => N.withNode(h, N.pathOf(el) || [], el.localName, change), {
      live() {
        change(el);
        if (node && el.isConnected) node.path = N.pathOf(el);
        paintNode(); paintDocks();
      },
    });
  }
  // From the properties panel: shown straight away, saved when it's settled. What's saved is the
  // look the element ended up with, so a drag through fifty colours is one edit.
  let dirtyTimer = 0;
  function change(fn, { commit }) {
    const t = target(); if (!t) return;
    fn(t.el); dirty = t;
    define(t.el);
    paintNode(); props.fill();
    clearTimeout(dirtyTimer);
    if (commit) saveDirty(); else dirtyTimer = setTimeout(saveDirty, 1500);
  }
  function saveDirty() {
    clearTimeout(dirtyTimer);
    const d = dirty; dirty = null;
    const path = d && N.pathOf(d.el); if (!path) return Promise.resolve();
    const style = d.el.getAttribute('style'), svg = N.svgOf(d.el), art = svg && { html: svg.innerHTML, fill: svg.getAttribute('fill'), stroke: svg.getAttribute('stroke'), style: svg.getAttribute('style') };
    const put = (n, k, v) => (v === null ? n.removeAttribute(k) : n.setAttribute(k, v));
    return editSource(d.b, (h) => N.withNode(h, path, d.el.localName, (n) => {
      put(n, 'style', style);
      copyTokens(d.el.ownerDocument, n.ownerDocument);
      const s = art && N.svgOf(n);
      if (s) { s.innerHTML = art.html; put(s, 'fill', art.fill); put(s, 'stroke', art.stroke); put(s, 'style', art.style); }
    }), { live: () => {} });
  }
  // ── The project's tokens ──
  // A style uses one as var(--name), so the artboard has to know its value: what it lacks is
  // added to a sheet of its own in the head.
  let project = { key: '', at: 0, list: [], fonts: [], busy: null };
  function loadTokens() {
    if (project.key === dir && (project.busy || Date.now() - project.at < 60000)) return;
    const key = dir; if (project.key !== key) project = { key, at: 0, list: [], fonts: [], busy: null };
    const run = project.busy = ipcRenderer.invoke(IPC.DESIGN, { op: 'tokens', dir, canvas }).then((r) => {
      if (project.key !== key || project.busy !== run) return;
      project = { key, at: Date.now(), list: (r && r.tokens) || [], fonts: (r && r.fonts) || [], busy: null };
      if (dir === key) paintDocks();
    });
  }
  const isColour = (v) => CSS.supports('color', v);
  let sortedFor = { project: null, html: null, list: [] };
  function tokensHere() {   // the artboard's own first: their values there are what you'd get
    const t = target(), doc = t && docOf(t.b); if (!doc) return [];
    if (sortedFor.project === project && sortedFor.html === t.b.html) return sortedFor.list;
    const css = [...doc.querySelectorAll('style:not([data-gamut-story])')].map(s => s.textContent).join('\n');
    const mine = tokenFiles.settle(tokenFiles.parse(css, 'a.css')), has = new Set(mine.map(x => x.name));
    const group = (list, name) => tokenFiles.sorted(list, isColour).map(x => ({ ...x, group: name }));
    const list = [...group(mine, project.list.length ? 'On this artboard' : ''), ...group(project.list.filter(x => !has.has(x.name)), mine.length ? 'In this project' : '')];
    sortedFor = { project, html: t.b.html, list };
    return list;
  }
  const tokenSheet = (doc) => {
    let s = doc.querySelector('style[data-gamut-tokens]');
    if (!s) { s = doc.createElement('style'); s.setAttribute('data-gamut-tokens', ''); const first = [...doc.head.children].find(n => /^(style|link)$/.test(n.localName)); doc.head.insertBefore(s, first || null); }
    return s;
  };
  function define(el) {
    const doc = el.ownerDocument, root = N.styleOf(doc.documentElement), svg = N.svgOf(el);
    for (const [, name] of ((el.getAttribute('style') || '') + (svg ? svg.outerHTML : '')).matchAll(/var\(\s*(--[\w-]+)/g)) {
      const t = !root.getPropertyValue(name).trim() && project.list.find(x => x.name === name);
      if (t) tokenSheet(doc).append(`\n:root { ${name}: ${t.value}; }`);
    }
  }
  function copyTokens(live, doc) {
    const s = live.querySelector('style[data-gamut-tokens]');
    if (s) tokenSheet(doc).textContent = s.textContent;
  }
  async function useFont(family) {
    const t = target(); if (!t) return false;
    const doc = t.el.ownerDocument;
    if (![...doc.fonts].some(f => f.family.replace(/^["']|["']$/g, '') === family)) {
      const r = await call('font', { family });
      if (!r || !doc.defaultView) return false;
      if (!r.css) { toast(`${family}’s files couldn’t be found in the project.`); return false; }
      tokenSheet(doc).append('\n' + r.css);
    }
    return true;
  }

  // ── Storybook's components ──
  let storyRun = 0, themes = null, themesOf = '', themesRun = null;   // { key, items, value }: the Storybook's theme switch
  // Which themes it has takes a look at one of its stories, once for each Storybook.
  function loadThemes(url, story) {
    const of = dir + '|' + url;
    if (of === themesOf && themesRun) return themesRun;
    themesOf = of; themes = null;
    return themesRun = ipcRenderer.invoke(IPC.DESIGN, { op: 'themes', dir, canvas, story }).then((r) => {
      const t = r && r.themes; if (of !== themesOf) return;
      if (!r || r.error) { themesRun = null; return; }
      if (!t) return;
      // One at a time: the one you chose, else light, for a Storybook that shows both at once.
      const has = (v) => t.items.some(i => i.value === v), had = (prefs.themes || {})[dir];
      const light = t.items.find(i => /light/i.test(i.value) && !/dark/i.test(i.value));
      themes = { ...t, value: has(had) ? had : /^(light|dark)$/i.test(t.value) ? t.value : light ? light.value : has(t.value) ? t.value : t.items[0].value };
      compList.themes(themes);
    });
  }
  async function loadStories() {
    const mine = ++storyRun, key = dir;
    if (!dir) return;
    compList.show({ loading: true });
    const r = await ipcRenderer.invoke(IPC.DESIGN, { op: 'stories', dir, canvas });
    if (mine !== storyRun || key !== dir) return;
    compList.show(r ? { ...r, error: r.error || r.failed } : { none: true });
    props.fill();   // the variants of what's picked
    const first = r && r.components && r.components[0]; if (!first) return;
    compList.themes(null); loadThemes(r.url, first.stories[0].id).then(() => { if (mine === storyRun && key === dir) compList.themes(themes); });
  }
  let placing = false;
  async function takeStory(id, width, theme, sec = '') {
    if (placing) return null;
    const what = compList.find(id); if (!what) return null;
    const here = dir + '|' + canvas;
    placing = true; compList.busy(id);
    try {
      if (themesRun) await themesRun;
      const value = themes && themes.key ? (themes.items.some(i => i.value === theme) ? theme : themes.value) : '';
      const shot = await call('story', { ...(sec ? { canvas: sec } : {}), story: id, width, globals: value ? { key: themes.key, value } : null });
      if (shot) shot.theme = value;
      return shot && here === dir + '|' + canvas ? { what, shot } : null;
    } finally { placing = false; compList.busy(''); }
  }
  async function placeStory(id, at) {
    if (!canvas) return;
    const b0 = boardAt(at), home = b0 ? sections.get(b0.sec) : await sectionFor(at); if (!home) return;
    const got = await takeStory(id, b0 ? b0.w : SIZES[size].w, undefined, home.id);
    if (!got) return;
    const { what, shot } = got, b = b0 && boards.get(b0.id);
    const w = shot.full ? Math.min(shot.w, b ? b.w : shot.w) : shot.w, pad = 48;
    const put = (x, y) => (body) => {
      const el = body.ownerDocument.createElement('div');
      comps.fill(el, what, shot);
      el.setAttribute('style', `position: absolute; left: ${Math.round(x)}px; top: ${Math.round(y)}px; width: ${shot.full ? w + 'px' : 'max-content'}; z-index: 5`);
      body.append(el, '\n');
      comps.putStyle(body.ownerDocument, id, shot);
    };
    const last = (doc) => [...doc.querySelectorAll('[data-gamut-component]')].filter(n => n.parentElement === doc.body).pop();
    if (b) {
      b.pick = last;
      const x = Math.max(0, Math.min(b.w - w, at.x - b.x - w / 2)), y = Math.max(0, at.y - b.y - shot.h / 2);
      if (!(await editSource(b, (h) => N.withNode(h, [], 'body', put(x, y))))) b.pick = null;
    } else {
      const W = Math.max(160, w + pad * 2), H = Math.max(160, shot.h + pad * 2), name = N.labelOf({ hasAttribute: (k) => k === 'data-gamut-component', getAttribute: () => what.component.title + ' / ' + what.story.name });
      const blank = `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title></title>\n<meta name="artboard" content="width=${W},height=${H}">\n<style>body { margin: 0; background: #fff; color: #111; }</style>\n</head>\n<body>\n</body>\n</html>`;
      const html = N.withNode(blank, [], 'body', (body) => { body.ownerDocument.title = name; put((W - w) / 2, (H - shot.h) / 2)(body); });
      const r = await call('add', { canvas: home.id, name, html, at: { x: at.x - W / 2, y: at.y - H / 2 } }); if (!r) return;
      await refresh();
      const nb = boards.get(r.id); if (nb) { if (nb.next) nb.pick = last; select([r.id]); }
      pushUndo(async () => { await call('remove', { id: r.id }); await refresh(); });
    }
  }
  async function swapStory(id) {
    const el = nodeEl(), b = node && boards.get(node.board); if (!el) return;
    const path = N.pathOf(el), tag = el.localName, got = await takeStory(id, b.w, el.getAttribute('data-gamut-theme'), b.sec);
    if (!got || !el.isConnected) { props.fill(); return; }
    b.pick = (doc) => N.atPath(doc, path, tag);
    if (!(await editSource(b, (h) => N.withNode(h, path, tag, (n) => { comps.fill(n, got.what, got.shot); comps.putStyle(n.ownerDocument, id, got.shot); })))) b.pick = null;
  }
  ipcRenderer.on(IPC.STORYBOOK_INSTANCES, () => { if (leftDock() === 'components' && canvas && isShown()) loadStories(); });

  const setFree = (on) => { const el = nodeEl(); if (el) editNode(on ? N.freeing(el) : N.settling); };
  function nudge(dx, dy) {
    const el = nodeEl(); if (!el) return;
    if (N.isFree(el)) { const at = N.freeAt(el); change(N.moveTo(at.x + dx, at.y + dy), { commit: false }); clearTimeout(dirtyTimer); dirtyTimer = setTimeout(saveDirty, 350); return; }
    const all = [...el.parentElement.children], sib = N.siblings(el), i = sib.indexOf(el), to = sib[i + (dx + dy > 0 ? 1 : -1)];
    if (to) editNode(N.reorder(all.indexOf(to) + (dx + dy > 0 ? 1 : 0)));
  }
  async function removeNode() {
    const el = nodeEl(), b = boards.get(node.board); if (!el) return;
    const up = el.parentElement;
    const done = editNode((n) => n.remove(), { el });
    node = null; await done;
    if (boards.get(b.id) !== b || node) return;
    if (up.isConnected && up !== up.ownerDocument.body) pick(b, up); else select([b.id]);
  }
  async function duplicateNode() {
    const el = nodeEl(), b = boards.get(node.board); if (!el) return;
    const gid = 'i' + Math.random().toString(36).slice(2, 8), at = N.isFree(el) ? N.freeAt(el) : null;
    const ok = await editNode((n) => {
      const c = n.cloneNode(true);
      c.removeAttribute('id');
      if (N.isItem(c)) c.setAttribute('data-gamut-item', gid);
      if (at) N.moveTo(at.x + 16, at.y + 16)(c);
      n.after(c);
    }, { el });
    if (ok && el.isConnected && el.nextElementSibling) pick(b, el.nextElementSibling);
  }
  // Typing over text where it stands. The words are kept as you leave: a click away, Esc or Ctrl+Enter.
  function type(b, el) {
    if (typing) typing.end();
    while (el.parentElement && el.parentElement !== el.ownerDocument.body && N.hasText(el.parentElement)) el = el.parentElement;   // the whole sentence, not its bold word
    pick(b, el);
    const doc = el.ownerDocument, before = el.innerHTML, path = N.pathOf(el), tag = el.localName;
    const stop = (e) => e.preventDefault();   // a link or button being typed in isn't pressed
    const key = (e) => { if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); end(); view.focus({ preventScroll: true }); } };
    const input = () => paintNode();
    const end = () => {
      if (!typing || typing.el !== el) return;
      typing = null;
      el.removeEventListener('blur', end); el.removeEventListener('input', input); doc.removeEventListener('keydown', key); doc.removeEventListener('click', stop, true);
      el.removeAttribute('contenteditable'); el.removeAttribute('spellcheck');
      doc.getSelection().removeAllRanges();
      b.el.classList.remove('typing'); panel.classList.remove('typing');
      const html = el.innerHTML.replace(/(<br>)+$/, '');
      if (html !== el.innerHTML) el.innerHTML = html;
      if (!el.textContent.trim() && N.shapeOf(el) === 'text') { if (node && node.board === b.id) node = null; editSource(b, (h) => N.withNode(h, path, tag, (n) => n.remove()), { live: () => { el.remove(); paintSelection(); } }); }   // a text box with nothing in it
      else if (html !== before) editSource(b, (h) => N.withNode(h, path, tag, (n) => { n.innerHTML = html; }), { live: () => paintSelection() });
      else refresh();   // anything that came in while you were typing
    };
    typing = { b, el, end };
    b.el.classList.add('typing'); panel.classList.add('typing');
    el.contentEditable = 'plaintext-only'; el.spellcheck = false;
    b.frame.contentWindow.focus(); el.focus({ preventScroll: true });
    doc.getSelection().selectAllChildren(el);
    el.addEventListener('blur', end); el.addEventListener('input', input); doc.addEventListener('keydown', key); doc.addEventListener('click', stop, true);
  }

  // ── Putting icons and images on the canvas ──
  // On an artboard they're placed where you let go; on empty canvas they get an artboard of their own.
  const itemIn = (gid) => (doc) => doc.querySelector(`[data-gamut-item="${gid}"]`);
  async function place(sources, at) {
    if (!sources.length) return;
    if (!canvas) return;
    const name0 = sources[0].name || 'Icon';
    const b = boardAt(at);
    const home = b ? sections.get(b.sec) : await sectionFor(at); if (!home) return;   // its files go with it
    const made = [];
    let dx = 0;
    for (const src of sources) {
      let p;
      try { p = await placeable(src, (name, data) => call('asset', { canvas: home.id, name, data }).then(r => r && r.src)); }
      catch (e) { toast(e.message); continue; }
      if (!p) continue;
      const k = Math.min(1, b ? (b.w * 0.6) / p.w : 1);
      made.push({ ...p, w: p.w * k, h: p.h * k, dx });
      dx += p.w * k + 16;
    }
    if (!made.length) return;
    if (b) {
      const first = made[0];
      const tags = made.map(m => m.tag(at.x - b.x - first.w / 2 + m.dx, at.y - b.y - m.h / 2, m.w, m.h)).join('\n');
      const ok = await editSource(b, (h) => (/<\/body\s*>(?![\s\S]*<\/body\s*>)/i.test(h) ? h.replace(/<\/body\s*>(?![\s\S]*<\/body\s*>)/i, (m) => tags + '\n' + m) : h + '\n' + tags + '\n'));
      if (ok) { if (b.frame && !b.next) { const el = b.frame.contentDocument.querySelector(`[data-gamut-item="${made[made.length - 1].gid}"]`); if (el) { pick(b, el); return; } } b.pick = itemIn(made[made.length - 1].gid); select([b.id]); }
    } else {
      const pad = 48, w = Math.ceil(Math.max(160, dx - 16 + pad * 2)), h = Math.ceil(Math.max(160, Math.max(...made.map(m => m.h)) + pad * 2));
      const x0 = (w - (dx - 16)) / 2;
      const body = made.map(m => m.tag(x0 + m.dx, (h - m.h) / 2, m.w, m.h)).join('\n');
      const html = D.page(name0, w, h, body);
      const r = await call('add', { canvas: home.id, name: name0, html, at: { x: at.x - w / 2, y: at.y - h / 2 } });
      if (!r) return;
      await refresh();
      const nb = boards.get(r.id); if (nb) nb.pick = itemIn(made[0].gid);
      select([r.id]);
      pushUndo(async () => { await call('remove', { id: r.id }); await refresh(); });
    }
  }
  const IMG = /\.(svg|png|jpe?g|webp|gif|avif)$/i;
  async function filesToSources(files) {
    const out = [];
    for (const f of files) {
      if (!IMG.test(f.name) && !/^image\//.test(f.type)) continue;
      if (f.size > IMAGE_MAX) { toast(`${f.name} is too big (15 MB at most).`); continue; }
      const name = f.name.replace(/\.\w+$/, '');
      if (/\.svg$/i.test(f.name) || f.type === 'image/svg+xml') out.push({ name, svg: await f.text() });
      else out.push({ name, file: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
    }
    return out;
  }
  const middle = () => {
    const b = sel.size === 1 ? boards.get([...sel][0]) : null;
    return b ? { x: b.x + b.w / 2, y: b.y + b.h / 2 } : { x: (view.clientWidth / 2 - cam.x) / cam.k, y: (view.clientHeight / 2 - cam.y) / cam.k };
  };
  const dropOk = (e) => e.dataTransfer && [...e.dataTransfer.types].some(t => t === comps.TYPE || t === 'Files' || t === 'text/plain' || t === 'image/svg+xml');
  view.addEventListener('dragover', (e) => {
    if (!dropOk(e)) return;
    e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy';
    const over = boardAt(toWorld(e));
    boards.forEach(b => b.el.classList.toggle('drop', b === over));
    view.classList.add('dropping');
  });
  const dropOff = () => { view.classList.remove('dropping'); boards.forEach(b => b.el.classList.remove('drop')); };
  view.addEventListener('dragleave', (e) => { if (!view.contains(e.relatedTarget)) dropOff(); });
  view.addEventListener('drop', async (e) => {
    if (!dropOk(e)) return;
    e.preventDefault(); e.stopPropagation(); dropOff();
    const story = e.dataTransfer.getData(comps.TYPE);
    if (story) { placeStory(story, toWorld(e)); view.focus(); return; }
    const at = toWorld(e), text = e.dataTransfer.getData('image/svg+xml') || e.dataTransfer.getData('text/plain');
    const files = [...e.dataTransfer.files];
    const src = files.length ? await filesToSources(files) : /^\s*(<\?xml|<!--|<!doctype svg|<svg)/i.test(text) ? [{ name: 'Icon', svg: text }] : [];
    if (!src.length) toast('Drop an SVG, or a PNG, JPG, WebP, GIF or AVIF image.');
    else await place(src, at);
    view.focus();
  });
  window.addEventListener('paste', async (e) => {
    if (!isShown() || !panel.contains(document.activeElement) || /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName) || document.activeElement.isContentEditable) return;
    const text = e.clipboardData.getData('text/plain');
    const src = /^\s*(<\?xml|<!--|<!doctype svg|<svg)/i.test(text) ? [{ name: 'Icon', svg: text }] : await filesToSources([...e.clipboardData.files]);
    if (!src.length) return;
    e.preventDefault();
    await place(src, middle());
  });
  const fileIn = $('ds-file');
  $('ds-add-svg').addEventListener('click', () => fileIn.click());
  fileIn.addEventListener('change', async () => { const s = await filesToSources([...fileIn.files]); fileIn.value = ''; await place(s, middle()); });

  // ── Drawing ── (src/design/draw.js has the tools)
  // Drawn in a container it goes inside it: in a layout it takes its turn (Ctrl: no), otherwise it
  // stays where you drew it. On empty canvas a frame is an artboard, and anything else gets one.
  let tool = 'move';
  const bar = D.createBar($('ds-tools'), $('ds-add-svg'), (t) => { setTool(t); view.focus({ preventScroll: true }); });
  function setTool(t) {
    if (typing) typing.end();
    if (t !== 'move') notes.stop();
    tool = t; bar.show(t);
    view.classList.toggle('drawing', !!D.TOOLS[t].draws); view.classList.toggle('hand', t === 'hand');
    hover(null); guides([]); $('ds-draw').hidden = true;
  }
  const inBox = (r, o, slack = 4) => o.x >= r.left - slack && o.y >= r.top - slack && o.x + o.w <= r.right + slack && o.y + o.h <= r.bottom + slack;
  // What a box (on the artboard) drawn from `p` goes in, and where in it.
  function homeOf(b, p, box, free) {
    const doc = docOf(b); if (!doc || !doc.body) return null;
    let el = doc.elementFromPoint(p.x - b.x, p.y - b.y) || doc.body;
    while (el !== doc.body && !(N.holds(el) && inBox(el.getBoundingClientRect(), box))) el = el.parentElement || doc.body;
    return { el, slot: !free && N.isLayout(el) && (el !== doc.body || inBox(el.getBoundingClientRect(), box)) ? N.slotIn(el, p.x - b.x, p.y - b.y) : null };
  }
  function showHome(b, home) {
    const whole = home && home.el === home.el.ownerDocument.body;
    putBox($('ds-hover'), !home ? null : whole ? b : boxOf(b, home.el));
    $('ds-hover').classList.add('into');
    if (home && home.slot && home.slot.line) guides([home.slot.line], b, 'slot');
  }
  // Change the inside of an artboard in one edit, then pick what `find` gives.
  function editBody(b, fn, find, then = pick) {
    const body = docOf(b).body;
    if (dirty) saveDirty();
    return editSource(b, (h) => N.withNode(h, [], 'body', fn), { live() { fn(body); const el = find(body); if (el) then(b, el); else paintSelection(); } });
  }
  const follow = (body, path) => path.reduce((n, i) => n && n.children[i], body);
  // ── Notes and arrows ──
  let notesRev = 0, notesSaving = 0, notesSent = new Map();   // section → the JSON of its notes last saved
  // Notes live in their section's canvas.json: on an artboard by its own id, or on the canvas
  // itself in the section's coordinates (the section they're in, else the nearest).
  function notesBySection(list) {
    const per = new Map([...sections.keys()].map(id => [id, []]));
    for (const n of list) {
      if (n.board) { const k = splitKey(n.board); if (per.has(k.sec)) per.get(k.sec).push({ ...n, board: k.id }); continue; }
      const x = sectionAt(n.kind === 'arrow' ? { x: n.x1, y: n.y1 } : { x: n.x, y: n.y });
      if (x) per.get(x.id).push(shiftNote(n, -x.x, -x.y));
    }
    return new Map([...per].map(([id, l]) => [id, JSON.stringify(l)]));
  }
  const notes = noteLayer.create($('ds-notes'), {
    boards, boardAt, pushUndo: (back, again) => pushUndo(back, again), changed: () => paintSelection(),
    async save(list) {
      notesRev++; notesSaving++;
      try {
        const now = notesBySection(list), jobs = [];
        for (const [id, json] of now) if (notesSent.get(id) !== json) { notesSent.set(id, json); jobs.push(call('notes', { canvas: id, notes: JSON.parse(json) })); }
        await Promise.all(jobs);
      } finally { notesSaving--; }
    },
  });
  // What the notes say about these artboards, with the element each one means: the smallest near the arrow's tip.
  const notesOn = (ids) => notes.remarks(ids, (board, points) => {
    const doc = docOf(boards.get(board)); if (!doc) return null;
    const area = (el) => { const r = el.getBoundingClientRect(); return r.width * r.height; };
    const els = points.map(p => doc.elementFromPoint(p.x, p.y)).filter(el => el && el !== doc.body && el !== doc.documentElement).map(N.pickable);
    if (!els.length) return null;
    const { label, selector } = N.describe(els.reduce((a, b) => (area(b) < area(a) ? b : a)));
    return { label, selector };
  });
  const square = (a, p) => { const r = Math.round(Math.atan2(p.y - a.y, p.x - a.x) / (Math.PI / 4)) * Math.PI / 4, l = Math.hypot(p.x - a.x, p.y - a.y); return { x: a.x + Math.cos(r) * l, y: a.y + Math.sin(r) * l }; };   // Shift: across, down or diagonal
  async function draw(kind, start, box, free) {   // box: on the canvas
    const b = boardAt(start), words = kind === 'text';
    setTool('move');
    if (!b) return drawBoard(kind, box);
    const home = homeOf(b, start, { ...box, x: box.x - b.x, y: box.y - b.y }, free);
    if (!home) { toast('That artboard is still loading. Try again in a moment.'); return; }
    const at = home.slot ? home.slot.at : home.el.children.length, path = N.pathOf(home.el), anchor = !home.slot && !N.anchors(home.el), o = N.originOf(home.el);
    const html = D.markup(kind, { ...box, x: box.x - b.x - o.x, y: box.y - b.y - o.y }, !home.slot);
    await editBody(b, (body) => {
      const p = follow(body, path), t = p.ownerDocument.createElement('template');
      t.innerHTML = html;
      if (anchor) p.style.position = 'relative';
      p.insertBefore(t.content.firstElementChild, p.children[at] || null);
    }, (body) => follow(body, [...path, at]), words ? type : pick);
  }
  async function drawBoard(kind, box) {
    const pad = 48, isFrame = kind === 'frame', tw = box.w || 240, th = kind === 'text' ? 24 : box.h;
    const w = isFrame ? box.w : Math.max(160, tw + pad * 2), h = isFrame ? box.h : Math.max(160, th + pad * 2);
    const names = new Set([...boards.values()].map(x => x.name)); let n = 1; while (names.has(`Frame ${n}`)) n++;
    const x = isFrame ? box.x : box.x - (w - tw) / 2, y = isFrame ? box.y : box.y - (h - th) / 2;
    const html = D.page(`Frame ${n}`, w, h, isFrame ? '' : D.markup(kind, { ...box, x: box.x - x, y: box.y - y }, true));
    const r = await call('add', { name: `Frame ${n}`, html, at: { x, y, w: Math.max(16, w), h: Math.max(16, h) } });
    if (!r) return;
    await refresh();
    const nb = boards.get(r.id);
    if (nb && !isFrame) { nb.pickType = kind === 'text'; nb.pick = (doc) => doc.querySelector('[data-gamut-shape]'); }
    select([r.id]);
    pushUndo(async () => { await call('remove', { id: r.id }); await refresh(); });
  }
  // Something drawn, carried over another frame, goes in that; out of its own, in what's around it.
  function carriedTo(b, el, p, free) {
    const doc = docOf(b); if (!N.shapeOf(el) || !doc) return null;
    const under = doc.elementsFromPoint(p.x - b.x, p.y - b.y).filter(n => !el.contains(n));
    if (!under.length) return null;   // off the artboard: it stays where it belongs
    const to = under.find(n => N.shapeOf(n) === 'frame' || n === el.parentElement || n === doc.body) || doc.body;
    if (to === el.parentElement) return null;
    return { el: to, slot: !free && N.isLayout(to) ? N.slotIn(to, p.x - b.x, p.y - b.y, el) : null };
  }
  function carry(b, el, home, r) {   // r: where it was let go, on the artboard
    const from = N.pathOf(el), to = N.pathOf(home.el), at = home.slot ? home.slot.at : home.el.children.length, anchor = !home.slot && !N.anchors(home.el), o = N.originOf(home.el);
    const s = N.styleOf(el), size = N.shapeOf(el) === 'text' ? null : { width: s.width, height: s.height };
    let moved = null;
    return editBody(b, (body) => {
      const n = follow(body, from), p = follow(body, to), ref = p.children[at] || null;
      if (home.slot) { for (const k of ['position', 'left', 'top', 'right', 'bottom']) n.style.removeProperty(k); n.style.flex = 'none'; }
      else { n.style.removeProperty('flex'); n.style.position = 'absolute'; N.moveTo(r.x - o.x, r.y - o.y)(n); if (anchor) p.style.position = 'relative'; }
      if (size) Object.assign(n.style, size);
      p.insertBefore(n, ref); moved = n;
    }, () => moved);
  }
  async function arrange(how) {
    const t = target(); if (!t) return;
    await editNode(N.arranging(t.el, how), { el: t.el });
  }

  // ── Pointer: pan, pick, drag, resize ──
  // A click picks the element under it; on an artboard's bare background or its name, the artboard.
  // Dragging moves what's picked, and otherwise the artboard.
  let drag = null, space = false;
  function hitAt(p) {
    const b = boardAt(p), doc = docOf(b); if (!doc) return null;
    let el = doc.elementFromPoint(p.x - b.x, p.y - b.y);
    if (!el) return null;
    const near = LINE_NEAR / cam.k, x = p.x - b.x, y = p.y - b.y;   // a thin line doesn't need a perfect aim
    if (N.shapeOf(el) !== 'line') el = [...doc.querySelectorAll('[data-gamut-shape="line"]')].find(l => { const r = l.getBoundingClientRect(); return x >= r.left - near && x <= r.right + near && y >= r.top - near && y <= r.bottom + near; }) || el;
    if (el === doc.body || el === doc.documentElement) return null;
    el = N.pickable(el);
    const comp = el.closest('[data-gamut-component]'), cur = nodeEl();   // a component is one thing until you've picked it
    if (comp && !(cur && comp.contains(cur))) return { b, el: comp };
    for (let r; el && el !== doc.body && (r = el.getBoundingClientRect(), r.width * cam.k < TINY && r.height * cam.k < TINY);) el = el.parentElement;   // too small to mean
    return el && el !== doc.body && el !== doc.documentElement ? { b, el } : null;
  }
  const inDock = (e) => !!e.target.closest('.ds-dock, #ds-tools');
  const rectOf = (r) => ({ x: r.left, y: r.top, w: r.width, h: r.height });
  const around = (el) => [...N.siblings(el).filter(s => s !== el), el.parentElement, ...[...el.parentElement.children].filter(c => c !== el && N.isFree(c))].map(s => rectOf(s.getBoundingClientRect()));

  view.addEventListener('pointerdown', (e) => {
    if (inDock(e) || e.target.closest('button, [contenteditable]')) return;
    if (typing) typing.end();
    notes.stop();
    if (e.button === 1 || (e.button === 0 && (space || tool === 'hand'))) drag = { kind: 'pan' };
    else if (e.button !== 0) return;
    else if (D.TOOLS[tool].draws) drag = { kind: 'draw', tool, start: toWorld(e) };
    else {
      const marked = e.target.closest('[data-note]'), p = toWorld(e), grip = e.target.dataset.grip, boardEl = e.target.closest('.ds-board:not(.ds-ghost)'), cur = nodeEl();
      const secEl = e.target.closest('.ds-section-title'), sec = secEl && sections.get(secEl.parentElement.dataset.section);
      if (sec) {   // a section's title: drag moves the whole section, a click picks its artboards
        const ids = inSection(sec).filter(b => boards.has(b.id)).map(b => b.id);
        drag = { kind: 'section', sec, from: { x: sec.x, y: sec.y }, moving: new Set(ids), ghostsWas: new Map(inSection(sec).filter(g => ghosts.has(g.id)).map(g => [g, { x: g.x, y: g.y }])), click: () => pickSection(sec) };
      }
      else if (marked) { const id = marked.dataset.note, end = e.target.dataset.end || ''; drag = { kind: 'note', note: notes.start(id, end), click: () => {} }; if (notes.picked() !== id) { select([]); notes.pick(id); } }
      else if (grip && cur) { drag = { kind: 'node-size', dir: grip, b: boards.get(node.board), el: cur, r: cur.getBoundingClientRect(), style: cur.getAttribute('style') }; }
      else if (e.target.classList.contains('ds-grip')) drag = { kind: 'size', b: boards.get(boardEl.dataset.id), moving: new Set([boardEl.dataset.id]) };
      else {
        const name = e.target.classList.contains('ds-name'), b = boardEl ? boards.get(boardEl.dataset.id) : boardAt(p), hit = name ? null : hitAt(p);
        if (b && e.shiftKey) {
          if (node) { const keep = [...sel]; select(keep); }
          sel.has(b.id) ? sel.delete(b.id) : sel.add(b.id); paintSelection();
          if (sel.has(b.id)) drag = { kind: 'move', moving: new Set(sel) };
        } else if (b && hit && N.shapeOf(hit.el)) {   // what you drew moves by itself, picked or not
          const el = hit.el;
          drag = { kind: N.isFree(el) ? 'node-move' : 'node-order', b, el, r: el.getBoundingClientRect(), from: N.freeAt(el), style: el.getAttribute('style'), click: () => pick(b, el) };
          if (cur !== el) drag.first = () => pick(b, el);
        } else if (b && hit && cur && cur.contains(hit.el)) {
          drag = { kind: N.isFree(cur) ? 'node-move' : 'node-order', b, el: cur, r: cur.getBoundingClientRect(), from: N.freeAt(cur), style: cur.getAttribute('style'), click: () => pick(b, hit.el) };
        } else if (b) {
          drag = { kind: 'move', moving: new Set(sel.has(b.id) ? sel : [b.id]), click: () => (hit ? pick(b, hit.el) : select([b.id])) };
        } else { if (!e.shiftKey) select([]); drag = { kind: 'pan' }; }
      }
    }
    if (!drag) return;
    if (drag.kind === 'draw') drag.free = e.ctrlKey || e.metaKey;
    hover(null); guides([]);
    drag.x = e.clientX; drag.y = e.clientY; drag.cam = { ...cam }; drag.on = drag.kind === 'pan';
    if (drag.moving) drag.was = Object.fromEntries([...drag.moving].map(id => { const b = boards.get(id); return [id, { x: b.x, y: b.y, w: b.w, h: b.h }]; }));
    view.setPointerCapture(e.pointerId);
    view.classList.toggle('panning', drag.kind === 'pan');
    view.focus({ preventScroll: true });
    e.preventDefault();
  });
  let hoverAt = 0;
  view.addEventListener('pointermove', (e) => {
    if (!drag) {
      if (typing || space || inDock(e)) { if (!inDock(e)) hover(null); return; }
      cancelAnimationFrame(hoverAt);
      if (tool === 'hand') return;
      if (D.TOOLS[tool].marks || (tool === 'move' && e.target.closest('[data-note]'))) { hover(null); return; }
      if (D.TOOLS[tool].draws) {   // what it would go in
        hoverAt = requestAnimationFrame(() => {
          if (drag || !D.TOOLS[tool].draws) return;
          const p = toWorld(e), b = boardAt(p); guides([]);
          showHome(b, b && homeOf(b, p, { x: p.x - b.x, y: p.y - b.y, w: 0, h: 0 }, e.ctrlKey || e.metaKey));
        });
        return;
      }
      const name = e.target.closest('.ds-name, .ds-grip');
      hoverAt = requestAnimationFrame(() => { if (!drag) hover(name ? null : hitAt(toWorld(e))); });
      return;
    }
    const px = e.clientX - drag.x, py = e.clientY - drag.y;
    if (!drag.on) {
      if (Math.hypot(px, py) < DRAG) return;
      drag.on = true;
      if (drag.first) drag.first();
      if (drag.kind === 'move' && ([...drag.moving].some(id => !sel.has(id)) || node)) select([...drag.moving]);
    }
    const dx = px / cam.k, dy = py / cam.k, near = e.altKey ? -1 : SNAP / cam.k;   // Alt: no snapping
    if (drag.kind === 'pan') { cam = { ...drag.cam, x: drag.cam.x + px, y: drag.cam.y + py }; paintCam(); }
    else if (drag.kind === 'note') drag.note.move(dx, dy);
    else if (drag.kind === 'draw' && D.TOOLS[drag.tool].marks) {
      drag.to = e.shiftKey ? square(drag.start, toWorld(e)) : toWorld(e);
      if (drag.tool === 'arrow') notes.preview(drag.start, drag.to, cam.k);
    }
    else if (drag.kind === 'draw') {
      const a = drag.start, p = toWorld(e), b = boardAt(a), free = e.ctrlKey || e.metaKey;
      let box = D.boxFrom(drag.tool, a, p, e.shiftKey);
      const line = drag.tool === 'line' ? (box.w >= box.h ? 'x' : 'y') : '';
      const home = b && homeOf(b, a, { ...box, x: box.x - b.x, y: box.y - b.y }, free);
      let lines = [];
      if (!(home && home.slot)) {   // lines up with what's around it
        const doc = b && docOf(b), o = b ? { x: b.x, y: b.y } : { x: 0, y: 0 };
        const others = doc && home ? [home.el === doc.body ? { x: b.x, y: b.y, w: b.w, h: b.h } : boxOf(b, home.el), ...[...home.el.children].map(c => boxOf(b, c)).filter(r => r.w && r.h)] : [...boards.values()];
        const s = N.snap(box, others, near, { x: line === 'y' ? [] : [p.x < a.x ? 0 : 1], y: line === 'x' ? [] : [p.y < a.y ? 0 : 1] });
        if (s.guides.length && !e.shiftKey) { box = D.boxFrom(drag.tool, a, { x: p.x + s.dx, y: p.y + s.dy }, false); lines = s.guides; }
      }
      guides(lines); showHome(b, home);
      drag.box = { x: Math.round(box.x), y: Math.round(box.y), w: Math.max(1, Math.round(box.x + box.w) - Math.round(box.x)), h: Math.max(1, Math.round(box.y + box.h) - Math.round(box.y)) };
      drag.free = free;
      putBox($('ds-draw'), drag.box); $('ds-draw').className = drag.tool;
      $('ds-draw').firstChild.textContent = line ? (line === 'x' ? drag.box.w : drag.box.h) : drag.tool === 'text' ? drag.box.w : `${drag.box.w} × ${drag.box.h}`;
    }
    else if (drag.kind === 'section') {
      const sec = drag.sec;
      sec.x = Math.round(drag.from.x + dx); sec.y = Math.round(drag.from.y + dy);
      for (const id of drag.moving) { const b = boards.get(id); if (!b) continue; b.x = Math.round(drag.was[id].x + dx); b.y = Math.round(drag.was[id].y + dy); placeEl(b); }
      for (const [g, w] of drag.ghostsWas) { g.x = Math.round(w.x + dx); g.y = Math.round(w.y + dy); placeEl(g); }
      paintSections();
    }
    else if (drag.kind === 'move') {
      const was = Object.values(drag.was), x = Math.min(...was.map(r => r.x)), y = Math.min(...was.map(r => r.y));
      const box = { x: x + dx, y: y + dy, w: Math.max(...was.map(r => r.x + r.w)) - x, h: Math.max(...was.map(r => r.y + r.h)) - y };
      const s = N.snap(box, [...boards.values()].filter(b => !drag.moving.has(b.id)), near);
      for (const id of drag.moving) { const b = boards.get(id); if (!b) continue; b.x = Math.round(drag.was[id].x + dx + s.dx); b.y = Math.round(drag.was[id].y + dy + s.dy); placeEl(b); }
      guides(s.guides);
    } else if (drag.kind === 'size') {
      const f = drag.was[drag.b.id], s = N.snap({ x: f.x, y: f.y, w: f.w + dx, h: f.h + dy }, [...boards.values()].filter(b => b !== drag.b), near, { x: [1], y: [1] });
      drag.b.w = clamp(Math.round(f.w + dx + s.dx), 16, 8000); drag.b.h = clamp(Math.round(f.h + dy + s.dy), 16, 8000);
      placeEl(drag.b); guides(s.guides); paintSelection();
    } else if (!drag.el.isConnected) drag = null;   // rewritten under your hand
    else if (drag.kind === 'node-move') {
      const r = rectOf(drag.r), s = N.snap({ ...r, x: r.x + dx, y: r.y + dy }, around(drag.el), near);
      N.moveTo(drag.from.x + dx + s.dx, drag.from.y + dy + s.dy)(drag.el);
      drag.into = carriedTo(drag.b, drag.el, toWorld(e), e.ctrlKey || e.metaKey);
      hover(null);
      if (drag.into) { guides([]); showHome(drag.b, drag.into); } else guides(s.guides, drag.b);
      paintNode(); props.fill();
    } else if (drag.kind === 'node-order') {
      const p = toWorld(e);
      drag.into = carriedTo(drag.b, drag.el, p, e.ctrlKey || e.metaKey);
      drag.slot = e.ctrlKey || e.metaKey ? null : N.dropSlot(drag.el, p.x - drag.b.x, p.y - drag.b.y);   // Ctrl: out of the layout, right here
      drag.by = [dx, dy];
      hover(null);
      if (drag.into) { guides([]); showHome(drag.b, drag.into); } else guides(drag.slot ? [drag.slot.line] : [], drag.b, 'slot');
      paintNode(dx, dy);
      view.classList.add('carrying');
    } else if (drag.kind === 'node-size') {
      const r = rectOf(drag.r), ex = drag.dir.includes('e'), ey = drag.dir.includes('s');
      if (N.isItem(drag.el)) { const k = Math.max(8 / r.w, 8 / r.h, ex ? (r.w + dx) / r.w : 0, ey ? (r.h + dy) / r.h : 0); N.sizing(drag.el, r.w * k, r.h * k)(drag.el); }   // keeps its shape
      else {
        const s = N.snap({ ...r, w: r.w + (ex ? dx : 0), h: r.h + (ey ? dy : 0) }, around(drag.el), near, { x: ex ? [1] : [], y: ey ? [1] : [] });
        N.sizing(drag.el, ex ? Math.max(4, r.w + dx + s.dx) : null, ey ? Math.max(4, r.h + dy + s.dy) : null)(drag.el);
        guides(s.guides, drag.b);
      }
      paintNode(); props.fill();
    }
  });
  const drop = (cancelled) => {
    const d = drag; drag = null;
    view.classList.remove('panning', 'carrying'); guides([]);
    if (!d || d.kind === 'pan') return;
    if (d.kind === 'draw') {
      hover(null); $('ds-draw').hidden = true;
      if (D.TOOLS[d.tool].marks) {
        notes.preview(null);
        if (cancelled || (d.tool === 'arrow' && !d.to)) return;   // an arrow needs a drag
        setTool('move'); select([]);
        if (d.tool === 'note') notes.addNote(d.start, cam.k); else notes.addArrow(d.start, d.to, cam.k);
        return;
      }
      if (cancelled) return;
      const c = D.CLICK[d.tool], a = d.start, big = d.tool === 'frame' && !boardAt(a) ? SIZES[size] : c;
      if (d.box) { draw(d.tool, a, d.box, d.free); return; }
      draw(d.tool, a, { x: Math.round(a.x), y: Math.round(d.tool === 'text' ? a.y - 11 : a.y), w: big.w, h: big.h }, d.free);
      return;
    }
    if (!d.on) { if (d.click && !cancelled) d.click(); return; }
    if (d.kind === 'note') { d.note.end(cancelled); return; }
    if (d.kind === 'section') {
      const to = { x: d.sec.x, y: d.sec.y };
      d.sec.x = d.from.x; d.sec.y = d.from.y;   // moveSectionTo moves it (and its artboards) from where it was
      for (const id of d.moving) { const b = boards.get(id); if (b) { b.x = d.was[id].x; b.y = d.was[id].y; } }
      for (const [g, w] of d.ghostsWas) { g.x = w.x; g.y = w.y; }
      if (cancelled) { for (const b of inSection(d.sec)) placeEl(b); paintSections(); return; }
      moveSectionTo(d.sec, to);
      return;
    }
    if (d.kind === 'move' || d.kind === 'size') {
      const moves = {};
      for (const id of d.moving) { const b = boards.get(id), f = d.was[id]; if (b) moves[id] = d.kind === 'size' ? { x: b.x, y: b.y, w: b.w, h: b.h, from: f } : { x: b.x, y: b.y, from: { x: f.x, y: f.y } }; }
      moveBoards(moves);
      return;
    }
    if (cancelled) { if (d.style === null) d.el.removeAttribute('style'); else d.el.setAttribute('style', d.style); paintNode(); return; }
    if (d.into && d.into.el.isConnected && d.el.isConnected) {
      hover(null);
      const r = d.el.getBoundingClientRect(), by = d.kind === 'node-order' ? d.by : [0, 0];
      dirty = null; carry(d.b, d.el, d.into, { x: r.left + by[0], y: r.top + by[1] });
    } else if (d.kind === 'node-order') {
      if (d.slot) editNode(N.reorder(d.slot.at), { el: d.el });
      else if (d.by) { const f = N.freeing(d.el); editNode((n) => { f(n); N.moveTo(parseFloat(n.style.left) + d.by[0], parseFloat(n.style.top) + d.by[1])(n); }, { el: d.el }); }
      paintNode();
    } else { dirty = { b: d.b, el: d.el }; saveDirty(); paintDocks(); }
  };
  view.addEventListener('pointerup', () => drop(false));
  view.addEventListener('pointercancel', () => drop(true));
  view.addEventListener('pointerleave', () => { cancelAnimationFrame(hoverAt); hover(null); });
  view.addEventListener('contextmenu', (e) => {
    if (inDock(e) || !canvas || e.target.closest('[contenteditable]')) return;
    e.preventDefault();
    if (typing) typing.end();
    contextMenu(e).catch((err) => console.warn('[design] menu', err));
  });
  view.addEventListener('dblclick', (e) => {
    if (inDock(e)) return;
    // The view holds the pointer from the press, so the double-click lands on it, not on the
    // name under it: rename what's actually there.
    const under = document.elementFromPoint(e.clientX, e.clientY);
    const secTitle = under && under.closest('.ds-section-title'), boardName = under && under.closest('.ds-board .ds-name');
    if (secTitle) { const sec = sections.get(secTitle.parentElement.dataset.section); if (sec) renameSection(sec); return; }
    if (boardName) { const b = boards.get(boardName.parentElement.dataset.id); if (b) rename(b); return; }
    if (tool !== 'move' || e.target.closest('button, .ds-name, .ds-grip')) return;
    const marked = e.target.closest('[data-note]'); if (marked) { notes.edit(marked.dataset.note); return; }
    const hit = hitAt(toWorld(e));
    if (hit && N.hasText(hit.el)) type(hit.b, hit.el);
  });
  view.addEventListener('wheel', (e) => {
    if (inDock(e)) return;
    e.preventDefault();
    const r = view.getBoundingClientRect(), unit = e.deltaMode === 1 ? 16 : 1;
    if (e.ctrlKey || e.metaKey) zoomAt(cam.k * Math.exp(-clamp(e.deltaY * unit, -60, 60) * 0.006), e.clientX - r.left, e.clientY - r.top);
    else { const side = e.shiftKey && !e.deltaX; cam.x -= (side ? e.deltaY : e.deltaX) * unit; cam.y -= side ? 0 : e.deltaY * unit; paintCam(); }
  }, { passive: false });

  // ── Keys (with the canvas in focus) ──
  view.addEventListener('keydown', (e) => {
    if (e.target !== view) return;
    const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
    const did = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.code === 'Space' && !mod) { space = true; view.classList.add('space'); did(); }
    else if (mod && ((key === 'z' && e.shiftKey) || key === 'y')) { did(); redoLast(); }
    else if (mod && key === 'z') { did(); undoLast(); }
    else if (mod && key === 'd') { did(); if (node) duplicateNode(); else if (sel.size) duplicate(); }
    else if (mod && e.shiftKey && key === 'e') { did(); exportSel(); }
    else if (mod && key === 'a') { did(); select([...boards.keys()]); }
    else if (mod || e.altKey) return;
    else if (notes.picked() && /^(delete|backspace|escape|enter)$/.test(key) && (tool === 'move' || key !== 'escape')) { did(); if (key === 'escape') notes.pick(''); else if (key === 'enter') notes.edit(notes.picked()); else notes.remove(); }
    else if ((key === 'delete' || key === 'backspace') && sel.size) { did(); if (node) removeNode(); else removeBoards(); }
    else if (key === 'escape' && tool !== 'move') { did(); if (drag && drag.kind === 'draw') drop(true); setTool('move'); }
    else if (key === 'escape' && sel.size) { did(); if (node) pickUp(); else select([]); }
    else if (key === 'enter' && node) { did(); const el = nodeEl(), b = boards.get(node.board); if (el && N.hasText(el)) type(b, el); else if (el && N.layerKids(el)[0]) pick(b, N.layerKids(el)[0]); }
    else if (/^arrow/.test(key) && sel.size) {
      did();
      const n = e.shiftKey ? 10 : 1, dx = key === 'arrowleft' ? -n : key === 'arrowright' ? n : 0, dy = key === 'arrowup' ? -n : key === 'arrowdown' ? n : 0;
      if (node) nudge(dx, dy);
      else moveBoards(Object.fromEntries([...sel].map(id => { const b = boards.get(id); return [id, { x: b.x + dx, y: b.y + dy }]; })));
    }
    else if (e.code === 'Digit1' && e.shiftKey) { did(); fit(); }
    else if (e.code === 'Digit2' && e.shiftKey && sel.size) { did(); fit([...sel].map(id => boards.get(id))); }
    else if (!e.shiftKey && D.byKey(key) && canvas) { did(); if (!e.repeat) setTool(D.byKey(key)); }
    else if (!e.shiftKey && key === D.IMAGE_KEY && canvas) { did(); fileIn.click(); }
    else if (key === '0') { did(); zoomBy(1 / cam.k); }
    else if (key === '+' || key === '=') { did(); zoomBy(1.25); }
    else if (key === '-') { did(); zoomBy(0.8); }
  });
  const spaceOff = () => { space = false; view.classList.remove('space'); };
  view.addEventListener('keyup', (e) => { if (e.code === 'Space') spaceOff(); });
  view.addEventListener('blur', spaceOff);

  // ── Toolbar ──
  $('ds-zoom-in').addEventListener('click', () => zoomBy(1.25));
  $('ds-zoom-out').addEventListener('click', () => zoomBy(0.8));
  $('ds-zoom').addEventListener('click', () => zoomBy(1 / cam.k));
  $('ds-fit').addEventListener('click', () => fit());
  $('ds-dup').addEventListener('click', () => (node ? duplicateNode() : duplicate()));
  $('ds-del').addEventListener('click', () => (notes.picked() ? notes.remove() : node ? removeNode() : removeBoards()));
  const exportBtn = $('ds-export');
  async function exportSel() {
    if (!sel.size || !canvas || exportBtn.classList.contains('busy')) return;
    const r = exportBtn.getBoundingClientRect(), here = dir + '|' + canvas, el = nodeEl();
    const got = await call('exportMenu', { x: r.left, y: r.bottom + 4, count: sel.size, part: !!el }); if (!got || !got.pick) return;
    exportBtn.classList.add('busy'); exportBtn.textContent = 'Exporting…';
    try {
      await settled();   // what you just changed is in it
      if (here !== dir + '|' + canvas) return;
      const list = [...sel].map(id => boards.get(id)).filter(Boolean).sort((a, b) => a.y - b.y || a.x - b.x).map(({ id, name, w, h, html, base: from }) => ({ id, name, w, h, html, base: from, shown: frameHtml(html, from) }));
      let part = null;
      if (el && el.isConnected) { const b = el.getBoundingClientRect(); part = { label: N.labelOf(el), path: N.pathOf(el), tag: el.localName, rect: { x: b.left, y: b.top, width: b.width, height: b.height } }; }
      if (list.length) await exporter.run(got.pick, { boards: list, part, base: list[0].base, call, toast });
    } catch (e) { console.warn('[design] export', e); toast(`That couldn’t be exported: ${e.message}`); }
    finally { exportBtn.classList.remove('busy'); exportBtn.textContent = 'Export'; }
  }
  exportBtn.addEventListener('click', exportSel);
  const layersBtn = $('ds-layers-btn');
  secsBtn.addEventListener('click', () => toggleDock('sections'));
  const compsBtn = $('ds-comps-btn');
  const toggleDock = (which) => { savePrefs({ left: leftDock() === which ? '' : which }); paintDocks(); };
  layersBtn.addEventListener('click', () => toggleDock('layers'));
  compsBtn.addEventListener('click', () => { toggleDock('components'); if (leftDock() === 'components') loadStories(); });
  const pageBtn = $('ds-add-page');
  pageBtn.addEventListener('click', async () => {
    if (pageBtn.classList.contains('busy') || !canvas) return;
    const here = dir + '|' + canvas;
    pageBtn.classList.add('busy'); pageBtn.textContent = 'Bringing it in…';
    try {
      const { w, h } = SIZES[size], at = freeRow();
      const r = await call('capture', { w, h, at });
      if (r && here === dir + '|' + canvas) {
        await refresh(); select([r.id]); fit([boards.get(r.id)].filter(Boolean));
        pushUndo(async () => { await call('remove', { id: r.id }); await refresh(); });
        if (r.missed) toast(`${r.missed} image${r.missed === 1 ? '' : 's or fonts'} couldn’t be copied, so ${r.missed === 1 ? 'it still loads' : 'they still load'} from the site.`);
      }
    } finally { pageBtn.classList.remove('busy'); pageBtn.textContent = 'Bring in page'; }
  });

  const tokenPop = tokenList.create(panel);
  const compList = comps.create($('ds-comps'), { place: (id) => placeStory(id, middle()), openStorybook, reload: () => loadStories(), setTheme: (value) => { themes = { ...themes, value }; savePrefs({ themes: { ...prefs.themes, [dir]: value } }); } });
  const props = inspector.create($('ds-props'), {
    tokens: { list: tokensHere, open: (...a) => { loadTokens(); tokenPop.open(...a); }, close: () => tokenPop.hide(false), fonts: () => project.fonts, useFont },
    component: {
      info(el) {
        const id = el.getAttribute('data-gamut-story'), at = compList.find(id);
        return { id, name: el.getAttribute('data-gamut-component').split(' / ').pop(), variants: at ? at.component.stories : [] };
      },
      swap: swapStory,
    },
    edit: change, free: setFree, arrange, up: pickUp, picker, done: () => view.focus(),
    resize(w, h) { const b = boards.get([...sel][0]); w = clamp(Math.round(w), 16, 8000); h = clamp(Math.round(h), 16, 8000); moveBoards({ [b.id]: { x: b.x, y: b.y, w, h, from: { x: b.x, y: b.y, w: b.w, h: b.h } } }); },
  });
  const layers = layersList.create($('ds-layers'), {
    pick: (el) => { pick(boards.get([...sel][0]), el); view.focus({ preventScroll: true }); },
    hover: (el) => hover(el ? { b: boards.get([...sel][0]), el } : null),
  });
  setTool('move'); paintChoices(); paintCam(); paintSelection(); paintEmpty();
  return {
    open, renameCanvas,
    pending: (d, id) => !!(waiting.get(d + '|' + id) || {}).size,
    shown() { ipcRenderer.send(IPC.DESIGN_WATCH, { on: true }); },
    hidden() { if (typing) typing.end(); notes.stop(); saveDirty(); picker()?.hide?.(); tokenPop.hide(false); ipcRenderer.send(IPC.DESIGN_WATCH, { on: false }); },
    turnEnded,
  };
}

module.exports = { init };
