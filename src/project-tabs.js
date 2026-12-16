// project-tabs — open projects as tabs in the app bar.
//
// Only projects you have open get a tab: activating a project opens its tab, closing a
// tab pauses that project's servers and drops it from the strip (the project itself, its
// chats and its settings stay — reopen it from the add-tab menu or Mission Control).
// The add-tab button at the end of the strip opens a native menu: "Create new project"
// plus the projects without a tab. Each tab carries a status dot rolled up from its chats (session-events) and a
// mark while any of its servers is up.
//
// Designs get tabs here too (src/design/canvas.js): one per canvas, opened from the design
// button. A design belongs to its project, so showing one makes that project active, with the
// canvas where its page would be. Ids in the list: a project's own, or d:<project>:<canvas>.
//
// Owns no project data: everything goes through the api handed to init() by the project
// switcher in renderer.js, which owns the registry, activation and server control.

const { IPC } = require('./ipc-channels');
const { ipcRenderer } = require('electron');
const sessionEvents = require('./session-events');

const LS_OPEN = 'cathode-open-projects';   // ordered ids of projects with a tab
const LS_DESIGNS = 'cathode-design-titles';  // design tab id → its name
const SERVER_POLL_MS = 5000;

const STATE_LABEL = {
  needs:   'Waiting on your approval',
  error:   'A chat hit an error',
  working: 'Working',
  done:    'Finished — not seen yet',
  idle:    '',
};

const ICON_CLOSE = '<svg viewBox="0 0 18 18" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><path d="M4.5 4.5l9 9M13.5 4.5l-9 9"/></svg>';

const ICON_DESIGN = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 6h5M14 6h5M14 7.2c4 .9 7 4.5 7 8.8M3 16c0-4.3 3-7.9 7-8.8"/><circle cx="3" cy="6" r="2"/><circle cx="21" cy="6" r="2"/><rect x="10" y="4" width="4" height="4"/><rect x="1" y="16" width="4" height="4"/><rect x="19" y="16" width="4" height="4"/></svg>';

const designId = (pid, canvas) => `d:${pid}:${canvas}`;
function parseDesign(id) {   // → { pid, canvas }, or null for a project's tab
  const at = String(id).lastIndexOf(':');
  return String(id).startsWith('d:') && at > 2 ? { pid: id.slice(2, at), canvas: id.slice(at + 1) } : null;
}
const ownerOf = (id) => { const d = parseDesign(id); return d ? d.pid : id; };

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
    const kept = ids.filter(id => known.has(ownerOf(id)));
    if (kept.length !== ids.length) writeOpen(kept);
    return kept;
  }

  let serversUp = new Set();   // project ids with at least one server answering

  // ── designs ─────────────────────────────────────────────────────
  let design = null;            // the design on screen (its tab id), or null: the project itself is
  let leftAt = { id: '', t: 0 };
  let renaming = false;
  const unseen = new Set();     // designs changed while their tab was in the background
  const titles = (() => { try { return JSON.parse(localStorage.getItem(LS_DESIGNS) || '{}') || {}; } catch (_) { return {}; } })();
  const saveTitles = () => { const open = new Set(openIds()); for (const k of Object.keys(titles)) if (!open.has(k)) delete titles[k]; try { localStorage.setItem(LS_DESIGNS, JSON.stringify(titles)); } catch (_) {} };
  const shownId = () => design || api.getActiveId();
  const dirOfProject = (pid) => (api.loadProjects().find(p => p.id === pid) || {}).rootDir || '';
  const askDesigns = async (op, args = {}) => (await ipcRenderer.invoke(IPC.DESIGN, { op, dir: dirOfProject(api.getActiveId()), ...args })) || {};

  function addTab(id) {   // new tabs land right after the one you're on, like a browser
    const ids = openIds();
    if (ids.includes(id)) return;
    const prev = ids.indexOf(lastActive);
    ids.splice(prev >= 0 ? prev + 1 : ids.length, 0, id);
    writeOpen(ids);
  }
  async function showDesign(id) {
    const d = parseDesign(id);
    design = id; unseen.delete(id);
    if (d.pid !== api.getActiveId()) api.activate(d.pid);
    addTab(id);
    lastActive = id;
    api.showDesignView();
    render();
    const title = await window.__design.open(d.canvas);
    if (title === undefined || design !== id) return false;
    if (title === null) { api.toast('That design isn’t in the project any more.'); dropDesign(id); return false; }
    titles[id] = title; saveTitles(); render();
    return true;
  }
  function dropDesign(id) {
    const was = design === id;
    writeOpen(openIds().filter(x => x !== id));
    unseen.delete(id); saveTitles();
    if (was) { design = null; lastActive = api.getActiveId(); api.tabClicked?.(); }   // back to its project
    render();
  }
  let creating = false;
  async function newDesign() {
    if (creating) return;
    const pid = api.getActiveId();
    if (!pid) { api.toast('Open a project first: designs are saved in it.'); return; }
    creating = true;
    try {
      const n = ((await askDesigns('list')).canvases || []).filter(c => /^Untitled design/.test(c.title)).length;
      const r = await askDesigns('create', { title: n ? `Untitled design ${n + 1}` : 'Untitled design' });
      if (!r.id) { api.toast(r.error || 'That design couldn’t be made.'); return; }
      if (pid !== api.getActiveId()) return;
      if (await showDesign(designId(pid, r.id))) document.getElementById('ds-ask')?.focus();
    } finally { creating = false; }
  }
  const select = (id) => {
    if (parseDesign(id)) { if (id !== design) showDesign(id); return; }
    if (id !== api.getActiveId()) api.activate(id);
    if (design) api.tabClicked?.();
  };
  async function rename(id) {
    if (design !== id && !(await showDesign(id))) return;
    const tab = strip.querySelector(`.project-tab[data-id="${CSS.escape(id)}"]`), el = tab && tab.querySelector('.pt-name');
    if (!el || renaming) return;
    renaming = true; tab.draggable = false;
    el.contentEditable = 'plaintext-only'; el.spellcheck = false; el.focus();
    getSelection().selectAllChildren(el);
    const done = (keep) => {
      if (!renaming) return;
      renaming = false;
      const name = el.textContent.trim().slice(0, 80);
      if (keep && name && name !== titles[id] && design === id) { titles[id] = name; window.__design.renameCanvas(name); }
      render();
    };
    el.addEventListener('blur', () => done(true));
    el.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); done(true); } else if (e.key === 'Escape') { e.preventDefault(); done(false); } });
  }
  // The view on the right changed, from anywhere: off the canvas, the project's own tab is lit.
  function viewChanged(isDesign) {
    if (isDesign || !design) return;
    leftAt = { id: design, t: Date.now() };
    design = null; lastActive = api.getActiveId();
    render();
  }
  ipcRenderer.on(IPC.DESIGN_CHANGED, async (_, { dir, canvases = [], added = [], removed = [] } = {}) => {
    const pid = api.getActiveId();
    if (!pid || dirOfProject(pid) !== dir) return;
    for (const c of removed) { const id = designId(pid, c); if (openIds().includes(id)) dropDesign(id); }
    // One the agent started gets a tab of its own; a pile of them (a git checkout) doesn't.
    const fresh = added.length <= 2 ? added.filter(c => !openIds().includes(designId(pid, c))) : [];
    if (fresh.length) {
      const list = (await askDesigns('list')).canvases || [];
      if (pid !== api.getActiveId()) return;
      for (const c of fresh) { const hit = list.find(x => x.id === c); if (hit) { addTab(designId(pid, c)); titles[designId(pid, c)] = hit.title; } }
      saveTitles();
    }
    for (const c of canvases) {
      const id = designId(pid, c);
      if (id !== design && openIds().includes(id) && !(leftAt.id === id && Date.now() - leftAt.t < 3000)) unseen.add(id);   // not your own last edit
    }
    render();
  });

  // ── render ──────────────────────────────────────────────────────
  function render() {
    if (renaming) return;   // not while you're typing a name
    const ids = openIds();
    const byId = new Map(api.loadProjects().map(p => [p.id, p]));
    const active = shownId();
    strip.innerHTML = '';
    ids.forEach(id => {
      if (parseDesign(id)) { strip.appendChild(designTab(id, byId.get(ownerOf(id)), active)); return; }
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
        '<span class="pt-dot"></span>' +
        '<span class="pt-name"></span>' +
        (serversUp.has(id) ? '<span class="pt-srv" title="Servers running"></span>' : '') +
        '<button class="pt-close" type="button" title="Close tab (pauses its servers)">' + ICON_CLOSE + '</button>';
      tab.querySelector('.pt-name').textContent = p.name;
      const bits = [p.rootDir];
      if (p.work) bits.push('Working on: ' + p.work);
      if (STATE_LABEL[state]) bits.push(STATE_LABEL[state]);
      if (serversUp.has(id)) bits.push('Servers running');
      tab.title = bits.join('\n');
      tab.addEventListener('click', (e) => {
        if (e.target.closest('.pt-close')) return;
        if (id !== api.getActiveId()) api.activate(id);
        api.tabClicked?.();   // Loops / Storybook open → back to the Browser
      });
      tab.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); close(id); } });   // middle-click
      tab.querySelector('.pt-close').addEventListener('click', (e) => { e.stopPropagation(); close(id); });
      wireDrag(tab);
      strip.appendChild(tab);
    });
    const act = strip.querySelector('.project-tab.active');
    if (act) act.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function designTab(id, p, active) {
    const d = parseDesign(id), name = titles[id] || d.canvas.replace(/[-_]+/g, ' ');
    const state = window.__design?.pending(p.rootDir, d.canvas) ? 'working' : unseen.has(id) ? 'done' : 'idle';
    const tab = document.createElement('div');
    tab.className = 'project-tab design' + (id === active ? ' active' : '');
    tab.dataset.id = id; tab.dataset.state = state;
    tab.draggable = true;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', id === active ? 'true' : 'false');
    tab.innerHTML = '<span class="vt-blob"></span><span class="pt-icon">' + ICON_DESIGN + '</span><span class="pt-dot"></span><span class="pt-name"></span>'
      + '<button class="pt-close" type="button" title="Close tab (the design stays in the project)">' + ICON_CLOSE + '</button>';
    tab.querySelector('.pt-name').textContent = name;
    tab.title = [name, 'Design in ' + p.name, state === 'working' ? 'Claude is drawing' : state === 'done' ? 'Changed — not seen yet' : ''].filter(Boolean).join('\n');
    tab.addEventListener('click', (e) => { if (!renaming && !e.target.closest('.pt-close')) select(id); });
    tab.addEventListener('dblclick', (e) => { if (!renaming && !e.target.closest('.pt-close')) rename(id); });
    tab.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); close(id); } });
    tab.querySelector('.pt-close').addEventListener('click', (e) => { e.stopPropagation(); close(id); });
    wireDrag(tab);
    return tab;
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
    if (design && ownerOf(design) !== id) api.tabClicked?.();   // another project: off this one's canvas
    if (!design) lastActive = id;
    render();
  }
  let lastActive = api.getActiveId();

  async function close(id) {
    if (parseDesign(id)) { dropDesign(id); return; }
    for (const x of openIds()) if (parseDesign(x) && ownerOf(x) === id) dropDesign(x);   // its designs go with it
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
    writeOpen(openIds().filter(x => ownerOf(x) !== id));
    saveTitles();
    render();
  }

  // ── keyboard ────────────────────────────────────────────────────
  // Ctrl/Cmd+1…8 → that tab; 9 → the last tab (browser convention).
  function goTo(n) {
    const ids = openIds();
    if (!ids.length) return;
    const id = n === 9 ? ids[ids.length - 1] : ids[n - 1];
    if (id && id !== shownId()) select(id);
  }
  function cycle(dir) {
    const ids = openIds();
    if (ids.length < 2) return;
    const i = ids.indexOf(shownId());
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
    const pid = api.getActiveId(), r = e.currentTarget.getBoundingClientRect();
    const open = new Set(openIds());
    const list = pid ? ((await askDesigns('list')).canvases || []).filter(c => !open.has(designId(pid, c.id))) : [];
    if (!list.length) { newDesign(); return; }   // nothing to reopen: straight to a new one
    ipcRenderer.send(IPC.SHOW_DESIGN_ADD_MENU, { x: r.left, y: r.bottom + 2, designs: list.map(c => ({ id: c.id, title: c.title })) });
  });
  strip.addEventListener('contextmenu', (e) => {
    const tab = e.target.closest('.project-tab');
    if (!tab) return;
    e.preventDefault();
    ipcRenderer.send(IPC.SHOW_PROJECT_TAB_MENU, { x: e.clientX, y: e.clientY, id: tab.dataset.id, design: !!parseDesign(tab.dataset.id), others: openIds().length > 1 });
  });
  ipcRenderer.on(IPC.PROJECT_TAB_ACTION, (_, a = {}) => {
    if (a.type === 'create') api.newProject();
    else if (a.type === 'reopen' && a.id) api.activate(a.id);
    else if (a.type === 'design-create') newDesign();
    else if (a.type === 'design-open' && a.id) showDesign(designId(api.getActiveId(), a.id));
    else if (a.type === 'design-rename' && a.id) rename(a.id);
    else if (a.type === 'close' && a.id) close(a.id);
    else if (a.type === 'close-others' && a.id) {
      select(a.id);
      openIds().filter(x => x !== a.id && x !== ownerOf(a.id)).forEach(x => close(x));   // a design keeps its project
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

  return {
    opened, close, forget, goTo, cycle, render, refreshServers: pollServers, viewChanged,
    designTitled(canvas, title) { titles[designId(api.getActiveId(), canvas)] = title; saveTitles(); render(); },
  };
}

module.exports = { init };
