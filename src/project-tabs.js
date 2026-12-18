// project-tabs — open projects as tabs in the app bar.
//
// Only projects you have open get a tab: activating a project opens its tab, closing a
// tab pauses that project's servers and drops it from the strip (the project itself, its
// chats and its settings stay — reopen it from the add-tab menu or Mission Control).
// The add-tab button at the end of the strip opens a native menu: "Create new project"
// plus the projects without a tab. Each tab carries a status dot rolled up from its chats (session-events) and a
// mark while any of its servers is up.
//
// A project's design canvases (src/design/canvas.js) are part of its tab: with any in its designs/
// folder the tab widens to two halves, the page and the canvas, and a click on either shows it
// beside the same chat. They're found on disk, so one an agent made is simply there, with a dot
// until you've looked. Tabs you're not on show the canvas as just its icon.
//
// Owns no project data: everything goes through the api handed to init() by the project
// switcher in renderer.js, which owns the registry, activation and server control.

const { IPC } = require('./ipc-channels');
const { ipcRenderer } = require('electron');
const sessionEvents = require('./session-events');

const LS_OPEN = 'cathode-open-projects';   // ordered ids of projects with a tab
const LS_CANVASES = 'cathode-canvases';      // project id → { list: [{ id, title, print }], last, on, hidden, fresh: [ids] }
const SERVER_POLL_MS = 5000;

const STATE_LABEL = {
  needs:   'Waiting on your approval',
  error:   'A chat hit an error',
  working: 'Working',
  done:    'Finished — not seen yet',
  idle:    '',
};

const ICON_CLOSE = '<svg viewBox="0 0 18 18" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><path d="M4.5 4.5l9 9M13.5 4.5l-9 9"/></svg>';

const ICON_MORE = '<svg viewBox="0 0 18 18" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 7l4.5 4.5L13.5 7"/></svg>';
const ICON_DESIGN = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 6h5M14 6h5M14 7.2c4 .9 7 4.5 7 8.8M3 16c0-4.3 3-7.9 7-8.8"/><circle cx="3" cy="6" r="2"/><circle cx="21" cy="6" r="2"/><rect x="10" y="4" width="4" height="4"/><rect x="1" y="16" width="4" height="4"/><rect x="19" y="16" width="4" height="4"/></svg>';

function init(api) {
  const strip   = document.getElementById('project-tabs');
  // The round + beside Mission Control opens the add menu (Create new project / reopen one).
  const addBtn  = document.getElementById('btn-new-project');
  if (!strip || !addBtn) return null;

  // ── open-tab list ───────────────────────────────────────────────
  function readOpen() {
    try { const v = JSON.parse(localStorage.getItem(LS_OPEN) || 'null'); return Array.isArray(v) ? v : null; } catch (_) { return null; }
  }
  function writeOpen(ids) { try { localStorage.setItem(LS_OPEN, JSON.stringify(ids)); } catch (_) {} }
  // Ids that still name a registered project (a removed project silently loses its tab).
  function openIds() {
    const known = new Set(api.loadProjects().map(p => p.id));
    let ids = readOpen();
    if (!ids) {   // first run: start with the active project
      const a = api.getActiveId();
      ids = a && known.has(a) ? [a] : [];
      writeOpen(ids);
    }
    const kept = ids.filter(id => known.has(id));   // (canvases had tabs of their own before 1.34: those ids go too)
    if (kept.length !== ids.length) writeOpen(kept);
    return kept;
  }

  let serversUp = new Set();   // project ids with at least one server answering

  // ── canvases ────────────────────────────────────────────────────
  let design = null;            // the canvas on screen, { pid, canvas }, or null: the project's page is
  let leftAt = { pid: '', canvas: '', t: 0 };
  let renaming = false;
  const known = (() => { try { return JSON.parse(localStorage.getItem(LS_CANVASES) || '{}') || {}; } catch (_) { return {}; } })();
  const saveKnown = () => { try { localStorage.setItem(LS_CANVASES, JSON.stringify(known)); } catch (_) {} };
  const of = (pid) => known[pid] || (known[pid] = { list: null, last: '', on: false, hidden: false, fresh: [] });   // list null: never looked
  const canvasesOf = (pid) => of(pid).list || [];
  const hasCanvas = (pid) => canvasesOf(pid).length > 0 && !of(pid).hidden;
  const isShown = (pid, canvas) => !!design && design.pid === pid && design.canvas === canvas;
  // The one its half stands for: the one on screen, else one you haven't seen, else the last you had open.
  function targetOf(pid) {
    const list = canvasesOf(pid), k = of(pid);
    const id = design && design.pid === pid ? design.canvas : k.fresh.find(x => list.some(c => c.id === x)) || k.last;
    return list.find(c => c.id === id) || list[0] || null;
  }
  const dirOfProject = (pid) => (api.loadProjects().find(p => p.id === pid) || {}).rootDir || '';
  const askDesigns = async (op, args = {}) => (await ipcRenderer.invoke(IPC.DESIGN, { op, dir: dirOfProject(api.getActiveId()), ...args })) || {};

  // Read a project's canvases again, open or in the background, and note what's new in them.
  const reading = new Map();   // project id → the read under way
  function look(pid) {
    if (reading.has(pid)) { reading.get(pid).again = true; return reading.get(pid).done; }
    const job = { again: false };
    job.done = (async () => { do { job.again = false; await lookOnce(pid); } while (job.again); })().finally(() => reading.delete(pid));
    reading.set(pid, job);
    return job.done;
  }
  async function lookOnce(pid) {
    const dir = dirOfProject(pid);
    if (!dir) return;
    const r = await ipcRenderer.invoke(IPC.DESIGN, { op: 'overview', dir }).catch(() => null);
    if (!r || !r.canvases || dirOfProject(pid) !== dir) return;   // couldn't be read: keep what we had
    const k = of(pid), was = k.list, had = new Map((was || []).map(c => [c.id, c.print]));
    const changed = was ? r.canvases.filter(c => had.get(c.id) !== c.print && c.boards) : [];
    // A pile of new ones at once is a git checkout, not somebody drawing.
    const checkout = changed.filter(c => !had.has(c.id)).length > 2;
    const own = (c) => isShown(pid, c.id) || (leftAt.pid === pid && leftAt.canvas === c.id && Date.now() - leftAt.t < 4000);   // your own last edit
    const fresh = checkout ? [] : changed.filter(c => !own(c)).map(c => c.id);
    k.list = r.canvases.map(({ id, title, print }) => ({ id, title, print }));
    k.fresh = [...new Set([...k.fresh, ...fresh])].filter(id => k.list.some(c => c.id === id) && !isShown(pid, id));
    if (fresh.length) k.hidden = false;
    saveKnown(); render();
  }

  async function showCanvas(pid, canvas) {
    design = { pid, canvas };
    if (pid !== api.getActiveId()) api.activate(pid);
    const k = of(pid);
    k.last = canvas; k.on = true; k.hidden = false; k.fresh = k.fresh.filter(x => x !== canvas); saveKnown();
    addTab(pid);
    api.showDesignView();
    render();
    const title = await window.__design.open(canvas);
    if (title === undefined || !isShown(pid, canvas)) return false;
    if (title === null) { api.toast('That canvas isn’t in the project any more.'); lost(pid, canvas); return false; }
    const c = canvasesOf(pid).find(x => x.id === canvas);
    if (c) c.title = title; else k.list = [{ id: canvas, title, print: '' }, ...canvasesOf(pid)];
    saveKnown(); render();
    return true;
  }
  function showPage(pid) {
    if (pid !== api.getActiveId()) api.activate(pid);
    api.tabClicked?.();   // off the canvas, Loops or Storybook: back to the Browser
  }
  // It's gone from the folder: on to the next canvas, or the project's page.
  function lost(pid, canvas) {
    const k = of(pid), was = isShown(pid, canvas);
    k.list = canvasesOf(pid).filter(c => c.id !== canvas); k.fresh = k.fresh.filter(x => x !== canvas);
    saveKnown();
    if (was) { const next = targetOf(pid); if (next) showCanvas(pid, next.id); else showPage(pid); }
    render();
  }
  function hideCanvas(pid) {   // nothing is deleted; it's back with the next drawing, or from the design button
    of(pid).hidden = true; of(pid).fresh = []; saveKnown();
    if (design && design.pid === pid) showPage(pid);
    render();
  }
  let creating = false;
  async function newDesign() {
    if (creating) return;
    const pid = api.getActiveId();
    if (!pid) { api.toast('Open a project first: designs are saved in it.'); return; }
    creating = true;
    try {
      // One canvas per project: open it (with a first, empty section if it has none yet).
      if (!((await askDesigns('list')).canvases || []).length) {
        const r = await askDesigns('create', { title: 'Untitled section' });
        if (!r.id) { api.toast(r.error || 'That design couldn’t be made.'); return; }
      }
      if (pid !== api.getActiveId()) return;
      if (await showCanvas(pid, '_all')) document.getElementById('ds-ask')?.focus();
      look(pid);
    } finally { creating = false; }
  }
  // To a tab, on the half you were last on.
  const select = (pid) => {
    const c = of(pid).on && hasCanvas(pid) && targetOf(pid);
    if (c) { if (!isShown(pid, c.id)) showCanvas(pid, c.id); } else showPage(pid);
  };
  async function rename(pid) {
    const c = targetOf(pid);
    if (c && c.id === '_all') return;   // the project's one canvas: its sections are renamed on it
    if (!c || (!isShown(pid, c.id) && !(await showCanvas(pid, c.id)))) return;
    const tab = tabOf(pid), el = tab && tab.querySelector('.pt-canvas-name');
    if (!el || renaming) return;
    renaming = true; tab.draggable = false;
    el.textContent = c.title;
    el.contentEditable = 'plaintext-only'; el.spellcheck = false; el.focus();
    getSelection().selectAllChildren(el);
    const done = (keep) => {
      if (!renaming) return;
      renaming = false;
      const name = el.textContent.trim().slice(0, 80);
      if (keep && name && name !== c.title && isShown(pid, c.id)) { titled(pid, c.id, name); window.__design.renameCanvas(name); }
      render();
    };
    el.addEventListener('blur', () => done(true));
    el.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); done(true); } else if (e.key === 'Escape') { e.preventDefault(); done(false); } });
  }
  function titled(pid, canvas, title) {
    const c = canvasesOf(pid).find(x => x.id === canvas);
    if (c) { c.title = title; saveKnown(); render(); }
  }
  // The view on the right changed, from anywhere: off the canvas, the page's half is lit.
  function viewChanged(isDesign) {
    if (isDesign || !design) return;
    const { pid, canvas } = design;
    leftAt = { pid, canvas, t: Date.now() };
    if (pid === api.getActiveId()) { of(pid).on = false; saveKnown(); }   // you chose its page; going to another project doesn't change which half it was on
    design = null;
    setTimeout(() => look(pid), 1500);   // takes in your last edit, so it isn't news later
    render();
  }
  ipcRenderer.on(IPC.DESIGN_CHANGED, (_, { dir, removed = [] } = {}) => {
    const pid = api.getActiveId();
    if (!pid || dirOfProject(pid) !== dir) return;
    if (design && design.pid === pid && removed.includes(design.canvas)) lost(pid, design.canvas);
    look(pid);
  });
  // Only the active project's folder is watched. The others are read when a chat there stops
  // working, and now and then while it works.
  const working = new Set();
  function lookAtWorkers(tick) {
    for (const pid of openIds()) {
      const busy = api.sessionsOf(pid).some(s => s.status === 'thinking');
      if (pid !== api.getActiveId() && (busy ? tick : working.has(pid))) look(pid);
      if (busy) working.add(pid); else working.delete(pid);
    }
  }
  sessionEvents.subscribe(() => lookAtWorkers(false));
  setInterval(() => lookAtWorkers(true), 20000);

  function addTab(id) {   // new tabs land right after the one you're on, like a browser
    const ids = openIds();
    if (ids.includes(id)) return;
    const prev = ids.indexOf(lastActive);
    ids.splice(prev >= 0 ? prev + 1 : ids.length, 0, id);
    writeOpen(ids);
  }

  // ── render ──────────────────────────────────────────────────────
  function render() {
    if (renaming) return;   // not while you're typing a name
    const ids = openIds();
    const byId = new Map(api.loadProjects().map(p => [p.id, p]));
    const active = api.getActiveId();
    strip.innerHTML = '';
    ids.forEach(id => {
      const p = byId.get(id);
      if (!p) return;
      const state = sessionEvents.rollup(api.sessionsOf(id));
      const tab = document.createElement('div');
      tab.className = 'project-tab' + (id === active ? ' active' : '');
      tab.dataset.id = id;
      tab.dataset.state = state;
      tab.draggable = true;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', id === active ? 'true' : 'false');
      tab.innerHTML =
        '<span class="vt-blob"></span>' +
        '<span class="pt-page"><span class="pt-dot"></span><span class="pt-name"></span>' +
        (serversUp.has(id) ? '<span class="pt-srv" title="Servers running"></span>' : '') + '</span>' +
        '<button class="pt-close" type="button" title="Close tab (pauses its servers)">' + ICON_CLOSE + '</button>';
      tab.querySelector('.pt-name').textContent = p.name;
      const bits = [p.rootDir];
      if (p.work) bits.push('Working on: ' + p.work);
      if (STATE_LABEL[state]) bits.push(STATE_LABEL[state]);
      if (serversUp.has(id)) bits.push('Servers running');
      tab.title = bits.join('\n');
      if (hasCanvas(id)) addCanvasHalf(tab, id, p, id === active);
      tab.addEventListener('click', (e) => {
        if (renaming || e.target.closest('.pt-close')) return;
        if (e.target.closest('.pt-more')) { canvasMenu(e.target.closest('.pt-canvas')); return; }
        const c = e.target.closest('.pt-canvas') && targetOf(id);
        if (!c) showPage(id);
        else if (!isShown(id, c.id)) showCanvas(id, c.id);
      });
      tab.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); close(id); } });   // middle-click
      tab.querySelector('.pt-close').addEventListener('click', (e) => { e.stopPropagation(); close(id); });
      wireDrag(tab);
      strip.appendChild(tab);
    });
    const act = strip.querySelector('.project-tab.active');
    if (act) act.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  const tabOf = (pid) => strip.querySelector(`.project-tab[data-id="${CSS.escape(pid)}"]`);

  // The canvas half: its icon, and on the tab you're on a name (the canvas's own once there are
  // several) and a way to the others.
  function addCanvasHalf(tab, pid, p, isActive) {
    const list = canvasesOf(pid), c = targetOf(pid), k = of(pid);
    const drawing = list.some(x => window.__design?.pending(p.rootDir, x.id));
    const state = drawing ? 'working' : k.fresh.length ? 'done' : 'idle';
    const here = !!design && design.pid === pid;
    const half = document.createElement('span');
    half.className = 'pt-canvas';
    half.dataset.state = state;
    half.innerHTML = '<span class="pt-icon">' + ICON_DESIGN + '</span>'
      + (isActive ? '<span class="pt-canvas-name"></span>' : '') + '<span class="pt-dot"></span>'
      + (isActive && list.length > 1 ? '<span class="pt-more" title="All canvases">' + ICON_MORE + '</span>' : '');
    if (isActive) half.querySelector('.pt-canvas-name').textContent = list.length > 1 ? c.title : 'Canvas';
    half.title = [c.title, list.length > 1 ? `${list.length} canvases in ${p.name}` : `Canvas in ${p.name}`,
      drawing ? 'Claude is drawing' : k.fresh.length ? 'New designs — not seen yet' : ''].filter(Boolean).join('\n');
    half.addEventListener('dblclick', () => { if (!renaming && here) rename(pid); });
    tab.classList.add('has-canvas');
    tab.classList.toggle('on-canvas', here);
    tab.querySelector('.pt-page').after(half);
  }
  function canvasMenu(anchor) {   // native, for the active project: the list, a new one, rename
    const pid = api.getActiveId(), r = anchor.getBoundingClientRect(), k = of(pid);
    ipcRenderer.send(IPC.SHOW_DESIGN_ADD_MENU, { x: r.left, y: r.bottom + 2, designs: canvasesOf(pid).map(c => ({ id: c.id, title: c.title, on: isShown(pid, c.id), fresh: k.fresh.includes(c.id) })) });
  }

  // ── drag to reorder ─────────────────────────────────────────────
  let dragId = null;
  function wireDrag(tab) {
    tab.addEventListener('dragstart', (e) => {
      dragId = tab.dataset.id;
      tab.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', dragId); } catch (_) {}
    });
    tab.addEventListener('dragend', () => { dragId = null; tab.classList.remove('dragging'); render(); });
    tab.addEventListener('dragover', (e) => {
      if (!dragId || dragId === tab.dataset.id) return;
      e.preventDefault();
      const r = tab.getBoundingClientRect();
      const after = e.clientX > r.left + r.width / 2;
      const ids = openIds().filter(x => x !== dragId);
      let at = ids.indexOf(tab.dataset.id);
      if (after) at++;
      ids.splice(at, 0, dragId);
      if (ids.join() !== openIds().join()) {
        writeOpen(ids);
        const moving = strip.querySelector(`.project-tab[data-id="${CSS.escape(dragId)}"]`);
        if (moving) strip.insertBefore(moving, after ? tab.nextSibling : tab);
      }
    });
  }

  // ── open / close ────────────────────────────────────────────────
  // Called whenever a project becomes active, from anywhere (tab, menu, Mission Control).
  function opened(id) {
    if (!id) return;
    addTab(id);
    if (design && design.pid !== id) api.tabClicked?.();   // another project: off this one's canvas
    lastActive = id;
    render();
    look(id);
  }
  let lastActive = api.getActiveId();

  async function close(id) {
    const ids = openIds();
    const i = ids.indexOf(id);
    if (i < 0) return;
    ids.splice(i, 1);
    writeOpen(ids);
    if (id === api.getActiveId()) {
      const next = ids[i] || ids[i - 1];
      if (next) select(next);
      else api.openMissionControl();   // last tab closed → pick or create a project there
    }
    render();
    const projects = api.loadProjects();
    const p = projects.find(x => x.id === id);
    // Branch projects share their folder — and its servers — with the base project.
    // Leave them running while any project on that folder still has a tab.
    const root = (x) => String(x.rootDir || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
    const shared = p && ids.some(o => { const q = projects.find(x => x.id === o); return q && root(q) === root(p); });
    if (p && !shared) await api.pauseProject(p);
    pollServers();
  }

  // The project was removed from the registry: drop its tab without touching servers.
  function forget(id) {
    writeOpen(openIds().filter(x => x !== id));
    delete known[id]; saveKnown();
    render();
  }

  // ── keyboard ────────────────────────────────────────────────────
  // Ctrl/Cmd+1…8 → that tab; 9 → the last tab (browser convention). On it already: its other half.
  function goTo(n) {
    const ids = openIds();
    if (!ids.length) return;
    const id = n === 9 ? ids[ids.length - 1] : ids[n - 1];
    if (!id) return;
    if (id !== api.getActiveId()) select(id);
    else if (design) showPage(id);
    else if (hasCanvas(id)) showCanvas(id, targetOf(id).id);
  }
  function cycle(dir) {
    const ids = openIds();
    if (ids.length < 2) return;
    const i = ids.indexOf(api.getActiveId());
    select(ids[(i + dir + ids.length) % ids.length]);
  }

  // ── add-tab menu + tab context menu (native, see main.js) ───────
  addBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = new Set(openIds());
    const projects = api.loadProjects().filter(p => !open.has(p.id))
      .sort((a, b) => (b.lastActiveAt || 0) - (a.lastActiveAt || 0))
      .map(p => ({ id: p.id, name: p.name, detail: p.work || p.rootDir }));
    const r = addBtn.getBoundingClientRect();
    ipcRenderer.send(IPC.SHOW_PROJECT_ADD_MENU, { x: r.left, y: r.bottom + 2, projects });
  });
  document.getElementById('btn-new-design')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    const btn = e.currentTarget, pid = api.getActiveId();
    if (pid) await look(pid);
    if (!pid || !canvasesOf(pid).length) { newDesign(); return; }   // nothing to open: straight to a new one
    canvasMenu(btn);
  });
  strip.addEventListener('contextmenu', (e) => {
    const tab = e.target.closest('.project-tab');
    if (!tab) return;
    e.preventDefault();
    ipcRenderer.send(IPC.SHOW_PROJECT_TAB_MENU, { x: e.clientX, y: e.clientY, id: tab.dataset.id, canvas: hasCanvas(tab.dataset.id), others: openIds().length > 1 });
  });
  ipcRenderer.on(IPC.PROJECT_TAB_ACTION, (_, a = {}) => {
    if (a.type === 'create') api.newProject();
    else if (a.type === 'reopen' && a.id) api.activate(a.id);
    else if (a.type === 'design-create') newDesign();
    else if (a.type === 'design-open' && a.id) showCanvas(api.getActiveId(), a.id);
    else if (a.type === 'design-rename' && a.id) rename(a.id);
    else if (a.type === 'design-hide' && a.id) hideCanvas(a.id);
    else if (a.type === 'close' && a.id) close(a.id);
    else if (a.type === 'close-others' && a.id) {
      select(a.id);
      openIds().filter(x => x !== a.id).forEach(x => close(x));
    }
    else if (a.type === 'mission-control') api.openMissionControl();
  });

  // ── server marks ────────────────────────────────────────────────
  async function pollServers() {
    const byPort = new Map();   // port → [project ids]
    const projects = api.loadProjects();
    for (const id of openIds()) {
      const p = projects.find(x => x.id === id);
      for (const s of (p && p.servers) || []) {
        if (!s.port) continue;
        if (!byPort.has(+s.port)) byPort.set(+s.port, []);
        byPort.get(+s.port).push(id);
      }
    }
    let up = new Set();
    if (byPort.size) {
      try {
        const { running } = await ipcRenderer.invoke(IPC.SERVER_STATUS, { ports: [...byPort.keys()] });
        for (const [port, ids] of byPort) if (running && running[port]) ids.forEach(id => up.add(id));
      } catch (_) { up = serversUp; }
    }
    const changed = up.size !== serversUp.size || [...up].some(id => !serversUp.has(id));
    serversUp = up;
    if (changed) render();
  }
  setInterval(pollServers, SERVER_POLL_MS);

  // Overflowing strip: a vertical wheel scrolls it sideways (the scrollbar is hidden).
  strip.addEventListener('wheel', (e) => {
    if (strip.scrollWidth <= strip.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    strip.scrollLeft += e.deltaY;
    e.preventDefault();
  }, { passive: false });

  sessionEvents.subscribe(render);
  render();
  pollServers();
  setTimeout(() => openIds().forEach(look), 2500);   // the tabs' canvases, once starting up has settled

  return {
    opened, close, forget, goTo, cycle, render, refreshServers: pollServers, viewChanged,
    designTitled(canvas, title) { titled(api.getActiveId(), canvas, title); },
  };
}

module.exports = { init };
