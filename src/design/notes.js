// Notes and arrows over the artboards of the design canvas. They're yours, not the design's: kept in
// canvas.json, never in an artboard's HTML, so they aren't exported or built. canvas.js hands over the
// pointer and asks remarks() what they say about an artboard when it writes to the agent.
//
// { id, kind: 'note', board, x, y, s, text }
// { id, kind: 'arrow', board, x1, y1, x2, y2, s, from? }   from → to; `from`: the note it starts in
// Places are on `board` ('' = the canvas itself), so they move with it. `s` is how big it's drawn:
// sized to read at the zoom it was made at.

const SVG = 'http://www.w3.org/2000/svg';
const NOTE_W = 190;
const newId = () => 'n' + Math.random().toString(36).slice(2, 9);
const num = (v) => (Number.isFinite(+v) ? +v : 0);
const scaleAt = (k) => Math.min(6, Math.max(0.5, Math.round(100 / k) / 100));

// boards: id → { x, y, w, h }. boardAt(p) → the one there. save(list) writes them. changed(): the pick changed.
function create(layer, { boards, boardAt, save, pushUndo, changed }) {
  let list = [], picked = '', editing = null, drawing = null;
  const els = new Map();
  const get = (id) => list.find(n => n.id === id) || null;
  const off = (n) => (n.board ? boards.get(n.board) || null : { x: 0, y: 0 });   // null: its artboard isn't there
  const copy = () => list.map(n => ({ ...n }));

  // ── Drawing them ──
  function arrowEl() {
    const g = document.createElementNS(SVG, 'svg');
    g.setAttribute('class', 'ds-arrow');
    g.innerHTML = '<path class="hit"/><path class="halo"/><path class="ink"/><circle data-end="1"/><circle data-end="2"/>';
    return g;
  }
  function drawArrow(g, n, o) {
    const dx = n.x2 - n.x1, dy = n.y2 - n.y1, len = Math.hypot(dx, dy) || 1, s = n.s, head = Math.min(13 * s, len * 0.6), a = Math.atan2(dy, dx);
    const tip = (t) => `${dx - head * Math.cos(a + t)} ${dy - head * Math.sin(a + t)}`;
    const d = `M0 0L${dx} ${dy}M${tip(0.5)}L${dx} ${dy}L${tip(-0.5)}`;
    g.style.transform = `translate(${o.x + n.x1}px, ${o.y + n.y1}px)`;
    g.querySelectorAll('path').forEach(p => p.setAttribute('d', p.classList.contains('hit') ? `M0 0L${dx} ${dy}` : d));
    g.querySelector('.ink').style.strokeWidth = 2.5 * s; g.querySelector('.halo').style.strokeWidth = 5.5 * s; g.querySelector('.hit').style.strokeWidth = 16 * s;
    const [one, two] = g.querySelectorAll('circle'); one.setAttribute('cx', 0); one.setAttribute('cy', 0); two.setAttribute('cx', dx); two.setAttribute('cy', dy);
  }
  function noteEl() {
    const el = document.createElement('div');
    el.className = 'ds-note'; el.innerHTML = '<div class="ds-note-text"></div>';
    return el;
  }
  function paint() {
    const seen = new Set();
    for (const n of drawing ? [...list, drawing] : list) {
      const o = off(n); if (!o) continue;
      seen.add(n.id);
      let el = els.get(n.id);
      if (!el) { el = n.kind === 'arrow' ? arrowEl() : noteEl(); el.dataset.note = n.id; els.set(n.id, el); if (n.kind === 'arrow') layer.prepend(el); else layer.appendChild(el); }   // arrows start under their note
      el.classList.toggle('picked', n.id === picked);
      if (n.kind === 'arrow') { drawArrow(el, n, o); continue; }
      el.style.transform = `translate(${o.x + n.x}px, ${o.y + n.y}px) scale(${n.s})`;
      if (!editing || editing.id !== n.id) el.firstChild.textContent = n.text;
    }
    for (const [id, el] of els) if (!seen.has(id)) { els.delete(id); el.remove(); }
  }
  function set(next) {   // as read from the file
    if (editing) return;
    list = (Array.isArray(next) ? next : []).filter(n => n && n.id && /^(note|arrow)$/.test(n.kind)).map(n => ({ ...n, board: String(n.board || ''), s: num(n.s) || 1, ...(n.kind === 'note' ? { x: num(n.x), y: num(n.y), text: String(n.text || '') } : { x1: num(n.x1), y1: num(n.y1), x2: num(n.x2), y2: num(n.y2) }) }));
    if (picked && !get(picked)) pick('');
    paint();
  }
  function put(next) { list = next.map(n => ({ ...n })); if (picked && !get(picked)) pick(''); paint(); return save(copy()); }
  // Saved, with a way back to `before`.
  function commit(before) {
    const after = copy();
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    pushUndo(() => put(before), () => put(after));
    paint(); save(after);
  }
  function pick(id) { if (picked === id) return; picked = id; paint(); changed(); }

  // ── Making and changing ──
  const boxOf = (n) => { const o = off(n), el = els.get(n.id); return o && el ? { x: o.x + n.x, y: o.y + n.y, w: NOTE_W * n.s, h: el.offsetHeight * n.s } : null; };
  const noteAt = (p) => [...list].reverse().find(n => { const r = n.kind === 'note' && boxOf(n); return r && p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h; }) || null;
  const place = (n, b, x, y) => { n.board = b ? b.id : ''; n.x = Math.round(x - (b ? b.x : 0)); n.y = Math.round(y - (b ? b.y : 0)); };
  function addNote(p, k) {
    const before = copy(), n = { id: newId(), kind: 'note', s: scaleAt(k), text: '' };
    place(n, boardAt(p), p.x, p.y);
    list.push(n); paint(); pick(n.id); edit(n.id, before);
  }
  function arrow(a, p, k) {
    const b = boardAt(p) || boardAt(a), o = b || { x: 0, y: 0 }, from = noteAt(a);
    return { id: 'drawing', kind: 'arrow', board: b ? b.id : '', s: from ? from.s : scaleAt(k), x1: Math.round(a.x - o.x), y1: Math.round(a.y - o.y), x2: Math.round(p.x - o.x), y2: Math.round(p.y - o.y), ...(from ? { from: from.id } : {}) };
  }
  const preview = (a, p, k) => { drawing = a ? arrow(a, p, k) : null; paint(); };
  function addArrow(a, p, k) {
    drawing = null;
    const before = copy(), n = { ...arrow(a, p, k), id: newId() };
    list.push(n); commit(before); pick(n.id);
  }
  function edit(id, before = copy()) {
    const n = get(id), el = els.get(id); if (!n || n.kind !== 'note' || !el || editing) return;
    const t = el.firstChild;
    editing = { id };
    t.contentEditable = 'plaintext-only'; t.spellcheck = true; t.focus({ preventScroll: true });
    getSelection().selectAllChildren(t);
    const done = () => {
      if (!editing || editing.id !== id) return;
      editing = null;
      t.removeEventListener('blur', done); t.removeEventListener('keydown', key); t.removeAttribute('contenteditable');
      n.text = t.innerText.replace(/\s+$/, '').slice(0, 2000);
      if (!n.text.trim()) { list = list.filter(x => x !== n); unlink(id); if (picked === id) pick(''); }
      commit(before); paint();
    };
    const key = (e) => { e.stopPropagation(); if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); t.blur(); layer.closest('#ds-view').focus({ preventScroll: true }); } };
    t.addEventListener('blur', done); t.addEventListener('keydown', key);
  }
  const unlink = (id) => list.forEach(x => { if (x.from === id) delete x.from; });
  function remove(id = picked) { const before = copy(); list = list.filter(n => n.id !== id); unlink(id); if (picked === id) pick(''); commit(before); }
  // Dragging: start(id, end) → { move(dx, dy), end(cancelled) }. `end`: which end of an arrow, if only that.
  function start(id, end) {
    const before = copy(), was = Object.fromEntries(before.map(n => [n.id, n]));
    return {
      move(dx, dy) {
        const n = get(id), w = was[id]; if (!n || !w) return;
        if (n.kind === 'note') { n.x = w.x + dx; n.y = w.y + dy; for (const a of list) if (a.from === id && was[a.id]) { a.x1 = was[a.id].x1 + dx; a.y1 = was[a.id].y1 + dy; } }
        else { if (end !== '2') { n.x1 = w.x1 + dx; n.y1 = w.y1 + dy; } if (end !== '1') { n.x2 = w.x2 + dx; n.y2 = w.y2 + dy; } }
        paint();
      },
      end(cancelled) {
        const n = get(id); if (!n) return;
        if (cancelled) { list = before; paint(); return; }
        const o = off(n) || { x: 0, y: 0 };
        if (n.kind === 'note') { const r = boxOf(n); place(n, boardAt({ x: r.x + r.w / 2, y: r.y + r.h / 2 }) || boardAt(r), r.x, r.y); }
        else {
          const a = { x: o.x + n.x1, y: o.y + n.y1 }, p = { x: o.x + n.x2, y: o.y + n.y2 }, next = arrow(a, p, 1);
          Object.assign(n, { board: next.board, x1: next.x1, y1: next.y1, x2: next.x2, y2: next.y2 });
          if (end !== '2') { if (next.from) n.from = next.from; else delete n.from; }
        }
        for (const a of list) if (a.kind === 'arrow') for (const k of ['x1', 'y1', 'x2', 'y2']) a[k] = Math.round(a[k]);
        commit(before);
      },
    };
  }
  // An artboard is going, and what's on it. → what puts them back.
  function dropBoards(ids) {
    const before = copy(), gone = new Set(list.filter(n => ids.includes(n.board)).map(n => n.id));
    if (!gone.size) return () => {};
    list = list.filter(n => !gone.has(n.id)); gone.forEach(unlink); paint(); save(copy());
    return () => put(before);
  }

  // ── What they say ── about these artboards, in reading order. elementAt(board, points) → { label, selector }
  // for the element there. → [{ board, text, at: [{ board, x, y, label, selector }] }]; text '' is an arrow on its own.
  function remarks(ids, elementAt) {
    const on = (id) => ids.includes(id), tips = (a) => {
      const len = Math.hypot(a.x2 - a.x1, a.y2 - a.y1) || 1, ux = (a.x2 - a.x1) / len, uy = (a.y2 - a.y1) / len;   // a little past the tip too: people stop just short
      return [0, 8, 18].map(d => ({ x: a.x2 + ux * d * a.s, y: a.y2 + uy * d * a.s }));
    };
    const spot = (board, points) => ({ board, x: Math.round(points[0].x), y: Math.round(points[0].y), ...(elementAt(board, points) || {}) });
    const out = [], used = new Set();
    for (const n of list.filter(x => x.kind === 'note' && off(x))) {
      const arrows = list.filter(a => a.kind === 'arrow' && a.from === n.id && a.board && off(a));
      if (!on(n.board) && !arrows.some(a => on(a.board))) { continue; }
      arrows.forEach(a => used.add(a.id));
      const at = arrows.length ? arrows.map(a => spot(a.board, tips(a))) : n.board ? [{ ...spot(n.board, [{ x: n.x, y: n.y }]), near: true }] : [];
      out.push({ board: on(n.board) ? n.board : arrows.find(a => on(a.board)).board, text: n.text, at });
    }
    for (const a of list) if (a.kind === 'arrow' && !used.has(a.id) && on(a.board) && off(a)) out.push({ board: a.board, text: '', from: spot(a.board, [{ x: a.x1, y: a.y1 }]), at: [spot(a.board, tips(a))] });
    return out.sort((p, q) => ids.indexOf(p.board) - ids.indexOf(q.board) || (p.at[0] ? p.at[0].y : 0) - (q.at[0] ? q.at[0].y : 0));
  }
  return { set, paint, pick, edit, remove, addNote, addArrow, preview, start, dropBoards, remarks, get, picked: () => picked, editing: () => !!editing, stop: () => { if (editing) els.get(editing.id).firstChild.blur(); }, clear: () => { editing = null; drawing = null; list = []; picked = ''; paint(); } };
}

module.exports = { create };
