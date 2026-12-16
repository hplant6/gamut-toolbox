// Elements inside an artboard, for editing by hand (src/design/canvas.js). An element is known by
// its path from <body> (child indexes), which is the same in the artboard's source and in the
// frame that shows it: no script runs there, so the two never drift apart.

const SVG_NS = 'http://www.w3.org/2000/svg';

function pathOf(el) {
  const body = el.ownerDocument.body, path = [];
  for (let n = el; n && n !== body; n = n.parentElement) { if (!n.parentElement) return null; path.unshift([...n.parentElement.children].indexOf(n)); }
  return path;
}
function atPath(doc, path, tag) {
  let el = doc.body;
  for (const i of path) { el = el && el.children[i]; }
  return el && (!tag || el.localName === tag) ? el : null;
}
// Change one element in an artboard's source. null when it isn't there any more.
function withNode(html, path, tag, change) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const el = atPath(doc, path, tag);
  if (!el) return null;
  change(el);
  return '<!doctype html>\n' + doc.documentElement.outerHTML;   // no newline after it: the parser would move that into the body, one more each save
}

const isItem = (el) => el.hasAttribute('data-gamut-item');
const isComponent = (el) => el.hasAttribute('data-gamut-component');   // from Storybook (src/design/components.js)
// What a click on `el` means: an icon is one thing, not its paths.
function pickable(el) {
  const item = el.closest('[data-gamut-item]');
  if (item) return item;
  let n = el;
  while (n.namespaceURI === SVG_NS && n.parentElement && (n.localName !== 'svg' || n.parentElement.namespaceURI === SVG_NS)) n = n.parentElement;
  return /^(br|source|wbr)$/.test(n.localName) ? n.parentElement : n;
}
const layerKids = (el) => (isItem(el) || el.namespaceURI === SVG_NS ? [] : [...el.children].filter(c => !/^(br|script|style|link|meta|template|source|wbr|title)$/.test(c.localName)));

const ownText = (el) => [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.data).join(' ').replace(/\s+/g, ' ').trim();
const INLINE = /^(a|abbr|b|br|cite|code|em|i|kbd|mark|q|s|small|span|strong|sub|sup|time|u)$/;
// Text you can type over: it holds words itself, and nothing but inline bits around them.
const hasText = (el) => el.namespaceURI !== SVG_NS && !isItem(el) && !isComponent(el) && !!ownText(el) && [...el.querySelectorAll('*')].every(c => INLINE.test(c.localName));

const TAGS = { a: 'Link', aside: 'Sidebar', article: 'Article', button: 'Button', div: 'Box', figure: 'Figure', footer: 'Footer', form: 'Form', h1: 'Heading', h2: 'Heading', h3: 'Heading', h4: 'Heading', h5: 'Heading', h6: 'Heading', header: 'Header', hr: 'Line', img: 'Image', input: 'Field', label: 'Label', li: 'Item', main: 'Main', nav: 'Navigation', ol: 'List', p: 'Text', section: 'Section', select: 'Menu', span: 'Text', svg: 'Icon', table: 'Table', td: 'Cell', textarea: 'Field', th: 'Cell', tr: 'Row', ul: 'List', video: 'Video' };
const short = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
// A layer's name: its words, else its class, else what it is.
function labelOf(el) {
  if (isItem(el)) return el.querySelector('img') && el.querySelector('img').alt || 'Icon';
  if (isComponent(el)) return short(el.getAttribute('data-gamut-component').replace(/^.*\/(?=[^/]*\/[^/]*$)/, '').trim(), 40);   // Button / Primary
  const t = hasText(el) ? el.textContent.replace(/\s+/g, ' ').trim() : '';
  if (t) return short(t, 32);
  const c = el.getAttribute('aria-label') || el.getAttribute('alt') || (el.classList[0] || '').replace(/[-_]+/g, ' ').trim() || el.id;
  return c ? short(c, 32) : TAGS[el.localName] || el.localName;
}

// How to tell the agent which element: a selector that finds only it, and its opening lines.
function describe(el) {
  const parts = [];
  for (let n = el; n && n !== n.ownerDocument.body; n = n.parentElement) {
    if (n.id) { parts.unshift('#' + CSS.escape(n.id)); break; }
    const cls = [...n.classList].slice(0, 2).map(c => '.' + CSS.escape(c)).join('');
    const same = [...n.parentElement.children].filter(c => c.localName === n.localName);
    parts.unshift(n.localName + cls + (same.length > 1 ? `:nth-of-type(${same.indexOf(n) + 1})` : ''));
  }
  return { label: labelOf(el), selector: parts.join(' > '), html: short(el.outerHTML.replace(/\s+/g, ' '), 500) };
}

// ── Where it is and how it's laid out ──
const styleOf = (el) => el.ownerDocument.defaultView.getComputedStyle(el);
const isFree = (el) => /^(absolute|fixed)$/.test(styleOf(el).position);
const num = (v) => parseFloat(v) || 0;
// left/top that keep a free element where it's drawn.
function freeAt(el) { const s = styleOf(el); return { x: num(s.left), y: num(s.top) }; }
const moveTo = (x, y) => (el) => { el.style.left = Math.round(x) + 'px'; el.style.top = Math.round(y) + 'px'; el.style.right = 'auto'; el.style.bottom = 'auto'; };

// Out of the layout, staying where it is; needs the parent to be what it's placed from.
function freeing(el) {
  const p = el.parentElement, r = el.getBoundingClientRect(), pr = p.getBoundingClientRect(), s = styleOf(el);
  const anchor = styleOf(p).position === 'static' && p !== el.ownerDocument.body;
  const body = p === el.ownerDocument.body && styleOf(p).position === 'static';
  const x = body ? r.left : r.left - pr.left - p.clientLeft + p.scrollLeft, y = body ? r.top : r.top - pr.top - p.clientTop + p.scrollTop;
  const css = { position: 'absolute', left: Math.round(x) + 'px', top: Math.round(y) + 'px', width: Math.round(r.width) + 'px', height: Math.round(r.height) + 'px', margin: '0', boxSizing: 'border-box' };
  if (s.display === 'inline') css.display = 'inline-block';
  return (n) => { if (anchor) n.parentElement.style.position = 'relative'; Object.assign(n.style, css); };
}
const settling = (n) => { for (const k of ['position', 'left', 'top', 'right', 'bottom', 'width', 'height', 'margin', 'z-index']) n.style.removeProperty(k); if (!n.getAttribute('style')) n.removeAttribute('style'); };

// width/height that come out at the size asked for, whatever the box model and the flex row say.
function sizing(el, w, h) {
  const s = styleOf(el), p = el.parentElement ? styleOf(el.parentElement) : null, css = {};
  const inner = s.boxSizing !== 'border-box';
  const padX = inner ? num(s.paddingLeft) + num(s.paddingRight) + num(s.borderLeftWidth) + num(s.borderRightWidth) : 0;
  const padY = inner ? num(s.paddingTop) + num(s.paddingBottom) + num(s.borderTopWidth) + num(s.borderBottomWidth) : 0;
  if (s.display === 'inline') css.display = 'inline-block';
  const row = p && /flex/.test(p.display) ? (/^row/.test(p.flexDirection) ? 'w' : 'h') : '';
  if (w != null) { css.width = Math.max(1, Math.round(w - padX)) + 'px'; if (num(s.maxWidth) && num(s.maxWidth) < w) css.maxWidth = 'none'; if (num(s.minWidth) > w) css.minWidth = '0'; }
  if (h != null) { css.height = Math.max(1, Math.round(h - padY)) + 'px'; if (num(s.maxHeight) && num(s.maxHeight) < h) css.maxHeight = 'none'; if (num(s.minHeight) > h) css.minHeight = '0'; }
  if ((row === 'w' && w != null) || (row === 'h' && h != null)) css.flex = 'none';
  return (n) => Object.assign(n.style, css);
}

// ── Order within the parent ──
const siblings = (el) => [...el.parentElement.children].filter(c => c === el || (!isFree(c) && c.getBoundingClientRect().width + c.getBoundingClientRect().height > 0));
// Before which child (an index among all the parent's children) something let go at x, y would go,
// with a line to show it.
function dropSlot(el, x, y) {
  const kids = siblings(el).filter(c => c !== el);
  if (!kids.length) return null;
  const rs = kids.map(c => c.getBoundingClientRect());
  // Beside each other, or one under another? Wrapped rows count as beside.
  const side = rs.length > 1 ? rs.some((r, i) => i && r.left >= rs[i - 1].right - 1 && r.top < rs[i - 1].bottom && r.bottom > rs[i - 1].top) : Math.abs(rs[0].left - el.getBoundingClientRect().left) > Math.abs(rs[0].top - el.getBoundingClientRect().top);
  const far = (r) => Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom) * (side ? 4 : 1));
  let i = 0; rs.forEach((r, n) => { if (far(r) < far(rs[i])) i = n; });
  const r = rs[i], rtl = side && styleOf(el.parentElement).direction === 'rtl';
  const after = side ? (x > (r.left + r.right) / 2) !== rtl : y > (r.top + r.bottom) / 2;
  const all = [...el.parentElement.children], at = all.indexOf(kids[i]) + (after ? 1 : 0);
  const n = rs[i + (after ? 1 : -1)], near = n && (side ? n.top < r.bottom && n.bottom > r.top : true) ? n : null;
  const right = after !== rtl;
  const edge = side ? (right ? (near ? (r.right + near.left) / 2 : r.right + 4) : (near ? (near.right + r.left) / 2 : r.left - 4)) : after ? (near ? (r.bottom + near.top) / 2 : r.bottom + 4) : (near ? (near.bottom + r.top) / 2 : r.top - 4);
  return { at, line: side ? { x: edge, y: r.top, w: 0, h: r.height } : { x: r.left, y: edge, w: r.width, h: 0 } };
}
// `at` counts the element itself where it stands now.
const reorder = (at) => (el) => { const p = el.parentElement, ref = p.children[at] || null; if (ref !== el) p.insertBefore(el, ref); };

// ── Snapping ── boxes are { x, y, w, h }; `near` is how close counts. `moving` says which edges
// move: all of them (a move), or the right and bottom (a resize).
function snap(box, others, near, edges = { x: [0, 0.5, 1], y: [0, 0.5, 1] }) {
  const out = { dx: 0, dy: 0, guides: [] };
  for (const [a, size, d] of [['x', 'w', 'dx'], ['y', 'h', 'dy']]) {
    let best = null;
    for (const f of edges[a]) for (const o of others) for (const g of [0, 0.5, 1]) {
      if ((f === 0.5) !== (g === 0.5)) continue;   // centres to centres, edges to edges
      const diff = o[a] + o[size] * g - (box[a] + box[size] * f);
      if (Math.abs(diff) <= near && (!best || Math.abs(diff) < Math.abs(best.diff))) best = { diff, at: o[a] + o[size] * g, o };
    }
    if (!best) continue;
    out[d] = best.diff;
    const b = a === 'x' ? 'y' : 'x', s = a === 'x' ? 'h' : 'w';
    const from = Math.min(box[b], best.o[b]), to = Math.max(box[b] + box[s], best.o[b] + best.o[s]);
    out.guides.push(a === 'x' ? { x: best.at, y: from, w: 0, h: to - from } : { x: from, y: best.at, w: to - from, h: 0 });
  }
  return out;
}

// ── An icon's colour ──
const painted = (v) => v && !/^(none|transparent|inherit|url\(.*)$/i.test(v.trim());
const svgOf = (el) => (el.localName === 'svg' ? el : isItem(el) ? el.querySelector('svg') : null);
function iconColour(el) {
  const svg = svgOf(el); if (!svg) return '';
  for (const n of [...svg.querySelectorAll('path, circle, rect, line, polyline, polygon, ellipse, g, text'), svg]) { const s = styleOf(n); for (const v of [s.fill, s.stroke]) if (painted(v)) return v; }
  return '';
}
const recolour = (c) => (el) => {
  const svg = svgOf(el); if (!svg) return;
  let any = false;
  for (const n of [svg, ...svg.querySelectorAll('*')]) for (const k of ['fill', 'stroke']) {
    if (painted(n.getAttribute(k))) { n.setAttribute(k, c); any = true; }
    if (painted(n.style.getPropertyValue(k))) { n.style.setProperty(k, c); any = true; }
  }
  svg.style.color = c;
  if (!any) svg.setAttribute('fill', c);
};

module.exports = {
  pathOf, atPath, withNode, pickable, layerKids, isItem, isComponent, hasText, labelOf, describe, styleOf, isFree, freeAt, moveTo, freeing, settling,
  sizing, dropSlot, reorder, siblings, snap, svgOf, iconColour, recolour, num,
};
