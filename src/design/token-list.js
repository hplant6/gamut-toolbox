// The list of the project's tokens that opens from a field in the properties panel.

function create(host) {
  const box = document.createElement('div');
  box.id = 'ds-tokens'; box.hidden = true;
  box.innerHTML = '<input type="text" spellcheck="false" placeholder="Find a token" aria-label="Find a token"><div class="dt-list" role="listbox" aria-label="Tokens"></div>';
  host.appendChild(box);
  const find = box.firstChild, list = box.lastChild;
  let items = [], rows = [], at = 0, current = '', choose = null, anchor = null;

  function draw() {
    const q = find.value.trim().toLowerCase().split(/[\s-]+/).filter(Boolean);
    const hits = items.filter(t => q.every(w => t.name.toLowerCase().includes(w) || t.shown.toLowerCase().includes(w)));
    list.innerHTML = ''; rows = [];
    if (!hits.length) { const p = document.createElement('p'); p.textContent = items.length ? 'No token like that.' : 'None found in this project.'; list.appendChild(p); return; }
    let group = null;
    hits.slice(0, 400).forEach((t) => {
      if (t.group !== group) { group = t.group; if (group) { const h = document.createElement('h5'); h.textContent = group; list.appendChild(h); } }
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'dt-row'; b.setAttribute('role', 'option'); b.title = `${t.name}: ${t.shown}`;
      b.setAttribute('aria-selected', t.name === current);
      if (t.kind === 'color') { const i = document.createElement('i'), c = document.createElement('b'); c.style.background = t.shown; i.appendChild(c); b.appendChild(i); }
      const n = document.createElement('span'); n.className = 'dt-name'; n.textContent = t.name.slice(2); b.appendChild(n);
      if (t.kind === 'font') n.style.fontFamily = t.shown;
      else if (t.kind !== 'color') { const v = document.createElement('span'); v.className = 'dt-value'; v.textContent = t.shown; b.appendChild(v); }
      b.addEventListener('click', () => take(t));
      list.appendChild(b); rows.push({ t, b });
    });
    mark(Math.max(0, q.length ? 0 : rows.findIndex(r => r.t.name === current)));
  }
  function mark(i) { at = Math.max(0, Math.min(rows.length - 1, i)); rows.forEach((r, n) => r.b.classList.toggle('at', n === at)); if (rows[at]) rows[at].b.scrollIntoView({ block: 'nearest' }); }
  function take(t) { const f = choose; hide(); f(t); }
  function hide(back = true) {
    if (box.hidden) return;
    box.hidden = true; choose = null;
    if (back && anchor && anchor.isConnected) anchor.focus({ preventScroll: true });
  }
  find.addEventListener('input', draw);
  box.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); hide(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); mark(at + (e.key === 'ArrowDown' ? 1 : -1)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (rows[at]) take(rows[at].t); }
  });
  window.addEventListener('pointerdown', (e) => { if (!box.hidden && !box.contains(e.target) && !(anchor && anchor.contains(e.target))) hide(false); }, true);
  window.addEventListener('resize', () => hide(false));

  return {
    hide,
    open(button, tokens, name, cb) {
      if (!box.hidden && anchor === button) { hide(); return; }
      anchor = button; items = tokens; current = name; choose = cb; find.value = '';
      box.hidden = false;
      draw();
      const p = host.getBoundingClientRect(), r = button.getBoundingClientRect(), h = box.offsetHeight;
      box.style.left = Math.max(8, r.right - p.left - box.offsetWidth) + 'px';
      box.style.top = Math.max(8, Math.min(p.height - h - 8, r.bottom - p.top + 4)) + 'px';
      mark(at);
      find.focus({ preventScroll: true });
    },
  };
}

module.exports = { create };
