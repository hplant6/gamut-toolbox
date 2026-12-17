// The design canvas's drawing tools: the bar at the bottom, and what each one makes
// (src/design/canvas.js does the drawing). Everything drawn is plain HTML marked with
// data-gamut-shape, so the agent can read it and the properties panel can change it.

const svg = (d) => `<svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
// key → what the bar shows. `draws`: press and drag makes one. `marks`: over the design, not in it (src/design/notes.js).
const TOOLS = {
  move: { key: 'v', label: 'Move', hint: 'Pick, move and resize', icon: svg('<path d="M4 3l10.5 4.6-4.4 1.7-1.8 4.5z"/>') },
  frame: { key: 'f', label: 'Frame', hint: 'A new artboard, or a container inside one', draws: true, icon: svg('<path d="M5.5 2.5v13M12.5 2.5v13M2.5 5.5h13M2.5 12.5h13"/>') },
  text: { key: 't', label: 'Text', hint: 'Click and type, or drag a width', draws: true, icon: svg('<path d="M4 5.5V4h10v1.5M9 4v10M7.25 14h3.5"/>') },
  rect: { key: 'r', label: 'Rectangle', hint: 'Shift for a square', draws: true, icon: svg('<rect x="3" y="4" width="12" height="10" rx="1"/>') },
  ellipse: { key: 'o', label: 'Ellipse', hint: 'Shift for a circle', draws: true, icon: svg('<circle cx="9" cy="9" r="6"/>') },
  line: { key: 'l', label: 'Line', hint: 'Across or down', draws: true, icon: svg('<path d="M3.5 9h11"/>') },
  note: { key: 'n', label: 'Note', hint: 'For you and Claude: never part of the design', draws: true, marks: true, icon: svg('<path d="M3.5 3.5h11v7.5l-3.5 3.5H3.5zM14.5 11H11v3.5M6.25 6.75h5.5M6.25 9.25h3"/>') },
  arrow: { key: 'a', label: 'Arrow', hint: 'From a note to what it’s about. Shift for a straight one', draws: true, marks: true, icon: svg('<path d="M4 14L14 4M7.5 4H14v6.5"/>') },
  hand: { key: 'h', label: 'Hand', hint: 'Drag the canvas, or hold Space', icon: svg('<path d="M6 9.5V5a1 1 0 0 1 2 0v3.5M8 8V3.75a1 1 0 0 1 2 0V8M10 8V4.75a1 1 0 0 1 2 0V9M12 9V6.75a1 1 0 0 1 2 0V11c0 2.5-1.7 4.25-4.2 4.25-1.9 0-2.9-.8-3.8-2.2L3.9 10a1 1 0 0 1 1.6-1.2L6 9.5"/>') },
};
const IMAGE_KEY = 'i';
const CLICK = { frame: { w: 320, h: 200 }, rect: { w: 100, h: 100 }, ellipse: { w: 100, h: 100 }, line: { w: 100, h: 2 }, text: { w: 0, h: 0 } };   // a click instead of a drag
const LINE = 2;

const LOOK = {
  frame: 'background: #fff; color: #111; border: 1px solid #d4d4d8;',
  rect: 'background: #d4d4d8;',
  ellipse: 'background: #d4d4d8; border-radius: 50%;',
  line: 'background: #71717a;',
  text: 'font-size: 16px; line-height: 1.4;',
};
// The HTML for one. `free`: placed at x, y; otherwise it takes its turn in a layout. Text without
// a width is as wide as its words.
function markup(kind, { x, y, w, h }, free) {
  const px = (n) => Math.round(n) + 'px';
  const at = free ? `position: absolute; left: ${px(x)}; top: ${px(y)}; ` : '';
  const size = kind === 'text' ? (w ? `width: ${px(w)}; white-space: pre-wrap; ` : 'white-space: pre; ') : `width: ${px(w)}; height: ${px(h)}; ${free ? '' : 'flex: none; '}`;
  return `<div data-gamut-shape="${kind}" style="${at}${size}margin: 0; box-sizing: border-box; ${LOOK[kind]}">${kind === 'text' ? 'Text' : ''}</div>`;
}

// From where you pressed to where you are, as a box. square: Shift.
function boxFrom(kind, a, p, square) {
  let dx = p.x - a.x, dy = p.y - a.y;
  if (kind === 'line') return Math.abs(dx) >= Math.abs(dy)
    ? { x: Math.min(a.x, p.x), y: a.y - LINE / 2, w: Math.max(1, Math.abs(dx)), h: LINE }
    : { x: a.x - LINE / 2, y: Math.min(a.y, p.y), w: LINE, h: Math.max(1, Math.abs(dy)) };
  if (square && kind !== 'text') { const m = Math.max(Math.abs(dx), Math.abs(dy)); dx = dx < 0 ? -m : m; dy = dy < 0 ? -m : m; }
  return { x: Math.min(a.x, a.x + dx), y: Math.min(a.y, a.y + dy), w: Math.max(1, Math.abs(dx)), h: Math.max(1, Math.abs(dy)) };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
// A new artboard's whole file.
const page = (title, w, h, body = '') => `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>${esc(title)}</title>\n<meta name="artboard" content="width=${Math.round(w)},height=${Math.round(h)}">\n<style>html, body { height: 100%; } body { margin: 0; position: relative; background: #fff; color: #111; font-family: system-ui, sans-serif; }</style>\n</head>\n<body>\n${body}\n</body>\n</html>\n`;

// The bar. onPick(tool); returns { show(tool) }.
function createBar(root, imageBtn, onPick) {
  for (const [id, t] of Object.entries(TOOLS)) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'ds-tool ds-needs-project'; b.dataset.tool = id;
    b.title = `${t.label} (${t.key.toUpperCase()})\n${t.hint}`; b.setAttribute('aria-label', t.label);
    b.innerHTML = t.icon;
    root.insertBefore(b, imageBtn);
  }
  root.addEventListener('click', (e) => { const b = e.target.closest('[data-tool]'); if (b) onPick(b.dataset.tool); });
  return { show(id) { root.querySelectorAll('[data-tool]').forEach(b => { const on = b.dataset.tool === id; b.classList.toggle('active', on); b.setAttribute('aria-pressed', on); }); } };
}
const byKey = (k) => Object.keys(TOOLS).find(id => TOOLS[id].key === k);

module.exports = { TOOLS, CLICK, IMAGE_KEY, markup, boxFrom, page, createBar, byKey };
