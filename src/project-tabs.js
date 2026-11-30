// project-tabs — open projects as tabs in the app bar.
//
// Only projects you have open get a tab: activating a project opens its tab, closing a
// tab pauses that project's servers and drops it from the strip (the project itself, its
// chats and its settings stay — reopen it from the add-tab menu or Mission Control).
// The add-tab button at the end of the strip opens a native menu: "Create new project"
// plus the projects without a tab. Each tab carries a status dot rolled up from its chats (session-events) and a
// mark while any of its servers is up.
//
// Owns no project data: everything goes through the api handed to init() by the project
// switcher in renderer.js, which owns the registry, activation and server control.

const { IPC } = require('./ipc-channels');
const { ipcRenderer } = require('electron');
const sessionEvents = require('./session-events');

const LS_OPEN = 'cathode-open-projects';   // ordered ids of projects with a tab
const SERVER_POLL_MS = 5000;

const STATE_LABEL = {
  needs:   'Waiting on your approval',
  error:   'A chat hit an error',
  working: 'Working',
  done:    'Finished — not seen yet',
  idle:    '',
};

const ICON_CLOSE = '<svg viewBox="0 0 18 18" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><path d="M4.5 4.5l9 9M13.5 4.5l-9 9"/></svg>';
const ICON_ADD   = '<svg viewBox="0 0 18 18" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M9 4v10M4 9h10"/></svg>';
const ICON_CHEV  = '<svg viewBox="0 0 18 18" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="4.5,7 9,11.5 13.5,7"/></svg>';

function init(api) {
  const strip   = document.getElementById('project-tabs');
  const addBtn  = document.getElementById('pt-add');
  if (!strip || !addBtn) return null;
  addBtn.innerHTML = ICON_ADD + '<span class="pt-add-chev">' + ICON_CHEV + '</span>';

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
    const kept = ids.filter(id => known.has(id));
    if (kept.length !== ids.length) writeOpen(kept);
    return kept;
  }

  let serversUp = new Set();   // project ids with at least one server answering

  // ── render ──────────────────────────────────────────────────────
  function render() {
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
      });
      tab.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); close(id); } });   // middle-click
      tab.querySelector('.pt-close').addEventListener('click', (e) => { e.stopPropagation(); close(id); });
      wireDrag(tab);
      strip.appendChild(tab);
    });
    const act = strip.querySelector('.project-tab.active');
    if (act) act.scrollIntoView({ block: 'nearest', inline: 'nearest' });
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
    const ids = openIds();
    if (!ids.includes(id)) {
      // New tabs land right after the one you were on, like a browser.
      const prev = ids.indexOf(lastActive);
      ids.splice(prev >= 0 ? prev + 1 : ids.length, 0, id);
      writeOpen(ids);
    }
    lastActive = id;
    render();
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
      if (next) api.activate(next);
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
    render();
  }

  // ── keyboard ────────────────────────────────────────────────────
  // Ctrl/Cmd+1…8 → that tab; 9 → the last tab (browser convention).
  function goTo(n) {
    const ids = openIds();
    if (!ids.length) return;
    const id = n === 9 ? ids[ids.length - 1] : ids[n - 1];
    if (id && id !== api.getActiveId()) api.activate(id);
  }
  function cycle(dir) {
    const ids = openIds();
    if (ids.length < 2) return;
    const i = ids.indexOf(api.getActiveId());
    api.activate(ids[(i + dir + ids.length) % ids.length]);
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
  strip.addEventListener('contextmenu', (e) => {
    const tab = e.target.closest('.project-tab');
    if (!tab) return;
    e.preventDefault();
    ipcRenderer.send(IPC.SHOW_PROJECT_TAB_MENU, { x: e.clientX, y: e.clientY, id: tab.dataset.id, others: openIds().length > 1 });
  });
  ipcRenderer.on(IPC.PROJECT_TAB_ACTION, (_, a = {}) => {
    if (a.type === 'create') api.newProject();
    else if (a.type === 'reopen' && a.id) api.activate(a.id);
    else if (a.type === 'close' && a.id) close(a.id);
    else if (a.type === 'close-others' && a.id) {
      if (a.id !== api.getActiveId()) api.activate(a.id);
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

  return { opened, close, forget, goTo, cycle, render, refreshServers: pollServers };
}

module.exports = { init };
