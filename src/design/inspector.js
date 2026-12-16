// The properties panel of the design canvas: what's selected, as numbers and colours you can
// change. It reads the element as it's drawn and hands each change to canvas.js.

const N = require('./node');

const FONT = [['100', 'Thin'], ['200', 'Extra light'], ['300', 'Light'], ['400', 'Regular'], ['500', 'Medium'], ['600', 'Semibold'], ['700', 'Bold'], ['800', 'Extra bold'], ['900', 'Black']];
const opts = (list) => list.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
const numField = (k, label, title) => `<label class="di-f" title="${title}"><span>${label}</span><input type="text" inputmode="decimal" data-n="${k}" aria-label="${title}"></label>`;
const colourField = (k, label) => `<div class="di-row di-colour" data-row="${k}"><span class="di-l">${label}</span><button type="button" class="di-sw" data-sw="${k}" aria-label="${label}"><i></i></button><input type="text" data-c="${k}" aria-label="${label}" spellcheck="false"></div>`;
const selectField = (k, label, list) => `<label class="di-row"><span class="di-l">${label}</span><select data-s="${k}">${opts(list)}</select></label>`;
const seg = (k, label, list) => `<div class="di-row"><span class="di-l">${label}</span><div class="di-seg" role="group" aria-label="${label}">${list.map(([v, l, t]) => `<button type="button" data-g="${k}" data-v="${v}" title="${t || l}">${l}</button>`).join('')}</div></div>`;
const sec = (k, title, body) => `<section data-sec="${k}"><h4>${title}</h4>${body}</section>`;

const HTML = `
<header><button type="button" class="di-up" title="Select what it's in (Esc)" aria-label="Select what it's in">↑</button><span class="di-name"></span></header>
<div class="di-body">
${sec('size', 'Size', `<div class="di-grid">${numField('w', 'W', 'Width')}${numField('h', 'H', 'Height')}</div>`)}
${sec('place', 'Position', seg('free', 'Place', [['no', 'In layout', 'Moves with what’s around it'], ['yes', 'Free', 'Goes exactly where you put it']]) + `<div class="di-grid" data-free>${numField('x', 'X', 'From the left')}${numField('y', 'Y', 'From the top')}</div>`)}
${sec('text', 'Text', `<div class="di-grid">${numField('fontSize', 'Size', 'Text size')}${numField('lineHeight', 'Line', 'Line height')}</div>`
  + selectField('fontWeight', 'Weight', FONT) + `<div class="di-grid">${numField('letterSpacing', 'Letters', 'Letter spacing')}</div>`
  + seg('textAlign', 'Align', [['left', 'Left'], ['center', 'Center'], ['right', 'Right']]) + colourField('color', 'Color'))}
${sec('icon', 'Icon', colourField('icon', 'Color'))}
${sec('flow', 'Layout', seg('flexDirection', 'Direction', [['row', 'Across'], ['column', 'Down']])
  + selectField('justifyContent', 'Along', [['flex-start', 'Start'], ['center', 'Center'], ['flex-end', 'End'], ['space-between', 'Spread out'], ['space-around', 'Spaced around'], ['space-evenly', 'Evenly']])
  + selectField('alignItems', 'Across', [['stretch', 'Stretch'], ['flex-start', 'Start'], ['center', 'Center'], ['flex-end', 'End'], ['baseline', 'Baseline']]) + `<div class="di-grid">${numField('gap', 'Gap', 'Space between its parts')}</div>`)}
${sec('space', 'Padding', `<div class="di-grid">${numField('paddingTop', 'T', 'Top padding')}${numField('paddingRight', 'R', 'Right padding')}${numField('paddingBottom', 'B', 'Bottom padding')}${numField('paddingLeft', 'L', 'Left padding')}</div>`)}
${sec('margin', 'Margin', `<div class="di-grid">${numField('marginTop', 'T', 'Top margin')}${numField('marginRight', 'R', 'Right margin')}${numField('marginBottom', 'B', 'Bottom margin')}${numField('marginLeft', 'L', 'Left margin')}</div>`)}
${sec('look', 'Look', colourField('backgroundColor', 'Fill') + `<div class="di-grid">${numField('borderRadius', 'Round', 'Corner radius')}${numField('opacity', 'Opacity', 'Opacity, in percent')}</div>`)}
${sec('border', 'Border', colourField('borderColor', 'Color') + `<div class="di-grid">${numField('borderWidth', 'Width', 'Border width')}</div>`)}
</div>`;

const clear = (c) => !c || c === 'transparent' || /^rgba\(0, 0, 0, 0\)$/.test(c);
function hexOf(c) {   // rgb() → #rrggbb; anything with transparency stays as it is
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(c || '');
  if (!m || (m[4] !== undefined && +m[4] < 1)) return c || '';
  return '#' + [m[1], m[2], m[3]].map(n => (+n).toString(16).padStart(2, '0')).join('');
}
const tidy = (n) => String(Math.round(n * 100) / 100);

// edit(change, { commit }) applies a change to the selected element: shown at once, saved when
// commit is true. board: { resize(w, h) } for an artboard itself. picker: Gamut's colour picker.
function create(root, { edit, free, resize, up, picker, done }) {
  root.innerHTML = HTML;
  const $ = (s) => root.querySelector(s), $$ = (s) => [...root.querySelectorAll(s)];
  let el = null, whole = false;   // whole: the artboard, whose element is its <body>
  let shown = {};                 // what each field said when filled, so leaving one unchanged changes nothing

  const values = () => {
    const s = N.styleOf(el), r = el.getBoundingClientRect(), at = N.freeAt(el);
    const lh = s.lineHeight === 'normal' ? 'auto' : tidy(N.num(s.lineHeight));
    const v = { w: tidy(r.width), h: tidy(r.height), x: tidy(at.x), y: tidy(at.y), lineHeight: lh, letterSpacing: tidy(N.num(s.letterSpacing)), gap: tidy(N.num(s.columnGap) || N.num(s.rowGap)), opacity: tidy(s.opacity * 100), borderRadius: tidy(N.num(s.borderTopLeftRadius)), borderWidth: tidy(N.num(s.borderTopWidth)) };
    for (const k of ['fontSize', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft']) v[k] = tidy(N.num(s[k]));
    for (const k of ['color', 'backgroundColor']) v[k] = clear(s[k]) ? '' : hexOf(s[k]);
    v.borderColor = N.num(s.borderTopWidth) ? hexOf(s.borderTopColor) : '';
    v.icon = hexOf(N.iconColour(el));
    v.free = N.isFree(el) ? 'yes' : 'no';
    v.fontWeight = String(Math.round(N.num(s.fontWeight) / 100) * 100 || 400);
    v.textAlign = { start: 'left', end: 'right', justify: 'left' }[s.textAlign] || s.textAlign;
    v.flexDirection = s.flexDirection.replace('-reverse', '');
    v.justifyContent = { normal: 'flex-start', start: 'flex-start', left: 'flex-start', end: 'flex-end', right: 'flex-end' }[s.justifyContent] || s.justifyContent;
    v.alignItems = { normal: 'stretch', start: 'flex-start', end: 'flex-end' }[s.alignItems] || s.alignItems;
    return v;
  };
  function fill() {
    root.hidden = !el;
    if (!el) return;
    const s = N.styleOf(el), v = values(), icon = !!N.svgOf(el), pic = N.isItem(el) || /^(img|video|svg)$/.test(el.localName);
    if (whole) { v.w = tidy(whole.w); v.h = tidy(whole.h); }
    shown = v;
    $('.di-name').textContent = whole ? whole.name : N.labelOf(el);
    $('.di-up').hidden = !!whole;
    const on = { size: true, place: !whole, text: !pic && !whole, icon, flow: /flex/.test(s.display), space: !pic, margin: !whole && v.free === 'no', look: true, border: !whole };
    for (const n of $$('[data-sec]')) n.hidden = !on[n.dataset.sec];
    $('[data-free]').hidden = v.free !== 'yes';
    for (const i of $$('[data-n], [data-c]')) if (i !== document.activeElement || i.dataset.was === i.value) { i.value = v[i.dataset.n || i.dataset.c]; i.dataset.was = i.value; if (i.dataset.c) i.placeholder = 'None'; }
    for (const i of $$('[data-s]')) { i.value = v[i.dataset.s]; }
    for (const b of $$('[data-g]')) { const a = v[b.dataset.g] === b.dataset.v; b.classList.toggle('active', a); b.setAttribute('aria-pressed', a); }
    for (const b of $$('[data-sw]')) { b.classList.toggle('none', !v[b.dataset.sw]); b.firstChild.style.background = v[b.dataset.sw] || 'none'; }
  }

  const css = (k, val) => (n) => { n.style[k] = val; };
  function setNumber(k, raw, commit) {
    const t = raw.trim(), n = parseFloat(t);
    if (k === 'lineHeight' && /^(auto|normal|)$/i.test(t)) return edit(css(k, 'normal'), { commit });
    if (!Number.isFinite(n)) return fill();
    if (k === 'w' || k === 'h') {
      if (whole) return commit ? resize(k === 'w' ? n : whole.w, k === 'h' ? n : whole.h) : undefined;
      const keep = N.isItem(el), r = el.getBoundingClientRect(), f = keep ? (k === 'w' ? n / r.width : n / r.height) : 1;
      return edit(keep ? N.sizing(el, r.width * f, r.height * f) : N.sizing(el, k === 'w' ? Math.max(1, n) : null, k === 'h' ? Math.max(1, n) : null), { commit });
    }
    if (k === 'x' || k === 'y') { const at = N.freeAt(el); return edit(N.moveTo(k === 'x' ? n : at.x, k === 'y' ? n : at.y), { commit }); }
    if (k === 'opacity') return edit(css(k, String(Math.min(100, Math.max(0, n)) / 100)), { commit });
    if (k === 'borderWidth') { const solid = N.styleOf(el).borderTopStyle === 'none'; return edit((x) => { x.style.borderWidth = Math.max(0, n) + 'px'; if (solid && n > 0) x.style.borderStyle = 'solid'; }, { commit }); }
    const floor = /^(margin|letterSpacing)/.test(k) ? -Infinity : k === 'fontSize' ? 1 : 0;
    return edit(css(k, Math.max(floor, n) + 'px'), { commit });
  }
  function setColour(k, c, commit) {
    c = c.trim();
    if (/^[0-9a-f]{3,8}$/i.test(c)) c = '#' + c;
    if (c && !/^var\(/.test(c) && !CSS.supports('color', c)) return fill();
    if (k === 'icon') return c ? edit(N.recolour(c), { commit }) : fill();
    if (k === 'borderColor' && c) { const none = !N.num(N.styleOf(el).borderTopWidth); return edit((x) => { x.style.borderColor = c; if (none) { x.style.borderWidth = '1px'; x.style.borderStyle = 'solid'; } }, { commit }); }
    if (k === 'backgroundColor' && c) { const over = N.styleOf(el).backgroundImage !== 'none'; return edit((x) => { if (over) x.style.backgroundImage = 'none'; x.style.backgroundColor = c; }, { commit }); }
    return edit(css(k, c || (k === 'color' ? '' : 'transparent')), { commit });
  }

  root.addEventListener('change', (e) => {
    const i = e.target; if (!el) return;
    if (i.dataset.n) { if (i.value !== shown[i.dataset.n]) setNumber(i.dataset.n, i.value, true); i.dataset.was = i.value; }
    else if (i.dataset.c) { if (i.value !== shown[i.dataset.c]) setColour(i.dataset.c, i.value, true); i.dataset.was = i.value; }
    else if (i.dataset.s) edit(css(i.dataset.s, i.value), { commit: true });
  });
  root.addEventListener('focusin', (e) => { if (e.target.matches('input')) e.target.select(); });
  let settle = 0;
  root.addEventListener('keydown', (e) => {
    const i = e.target, k = i.dataset && i.dataset.n;
    if (e.key === 'Escape') { e.preventDefault(); if (i.dataset.was !== undefined) i.value = i.dataset.was; done(); }
    else if (e.key === 'Enter' && i.matches('input')) { e.preventDefault(); i.dispatchEvent(new Event('change', { bubbles: true })); i.select(); }
    else if (k && /^Arrow(Up|Down)$/.test(e.key)) {   // step it; saved once you pause
      e.preventDefault();
      const step = (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
      i.value = tidy((parseFloat(i.value) || 0) + step); i.dataset.was = i.value; shown[k] = i.value;
      const v = i.value, forEl = el;
      setNumber(k, v, false);
      clearTimeout(settle); settle = setTimeout(() => { if (el === forEl) setNumber(k, v, true); }, 400);
    }
  });
  root.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || !el) return;
    if (b.classList.contains('di-up')) up();
    else if (b.dataset.g === 'free') { if (b.dataset.v !== shown.free) free(b.dataset.v === 'yes'); }
    else if (b.dataset.g) edit(css(b.dataset.g, b.dataset.v), { commit: true });
    else if (b.dataset.sw && picker()) {
      const k = b.dataset.sw, forEl = el; let t = 0;
      picker().open(b, shown[k] || '#ffffff', (c) => {   // live as you drag; saved once you pause
        if (el !== forEl) return;
        setColour(k, c, false);
        clearTimeout(t); t = setTimeout(() => { if (el === forEl) setColour(k, c, true); }, 350);
      }, { alpha: true });
    }
  });

  return { show(node, board = false) { if (el && node !== el && picker()) picker().hide?.(); el = node; whole = board; fill(); }, fill };
}

module.exports = { create };
