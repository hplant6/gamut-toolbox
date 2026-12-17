// The properties panel of the design canvas: what's selected, as numbers and colours you can
// change. It reads the element as it's drawn and hands each change to canvas.js.

const N = require('./node');

// Which of the project's tokens suit a field (src/design/tokens.js), and the CSS it's written in.
const KIND = { color: 'color', backgroundColor: 'color', borderColor: 'color', icon: 'color', fontSize: 'text', lineHeight: 'leading', letterSpacing: 'tracking', gap: 'space', borderRadius: 'radius', paddingTop: 'space', paddingRight: 'space', paddingBottom: 'space', paddingLeft: 'space', marginTop: 'space', marginRight: 'space', marginBottom: 'space', marginLeft: 'space' };
const PROPS = { backgroundColor: ['background-color', 'background'], borderColor: ['border-color', 'border-top-color', 'border', 'border-top'], fontSize: ['font-size'], lineHeight: ['line-height'], letterSpacing: ['letter-spacing'], gap: ['gap', 'column-gap', 'row-gap'], borderRadius: ['border-radius', 'border-top-left-radius'], color: ['color'] };
for (const side of ['Top', 'Right', 'Bottom', 'Left']) for (const b of ['padding', 'margin']) PROPS[b + side] = [`${b}-${side.toLowerCase()}`, `${b}-${/Top|Bottom/.test(side) ? 'block' : 'inline'}`, b];
const tokenBtn = (k) => (KIND[k] ? `<button type="button" class="di-tk" data-tk="${k}" title="Use one of the project’s tokens" aria-label="Use a token"><i></i></button>` : '');

const FONT = [['100', 'Thin'], ['200', 'Extra light'], ['300', 'Light'], ['400', 'Regular'], ['500', 'Medium'], ['600', 'Semibold'], ['700', 'Bold'], ['800', 'Extra bold'], ['900', 'Black']];
const opts = (list) => list.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
const numField = (k, label, title) => `<label class="di-f" title="${title}"><span>${label}</span><input type="text" inputmode="decimal" data-n="${k}" aria-label="${title}">${tokenBtn(k)}</label>`;
const colourField = (k, label) => `<div class="di-row di-colour" data-row="${k}"><span class="di-l">${label}</span><button type="button" class="di-sw" data-sw="${k}" aria-label="${label}"><i></i></button><input type="text" data-c="${k}" aria-label="${label}" spellcheck="false">${tokenBtn(k)}</div>`;
const selectField = (k, label, list) => `<label class="di-row"><span class="di-l">${label}</span><select data-s="${k}">${opts(list)}</select></label>`;
const seg = (k, label, list) => `<div class="di-row"><span class="di-l">${label}</span><div class="di-seg" role="group" aria-label="${label}">${list.map(([v, l, t]) => `<button type="button" data-g="${k}" data-v="${v}" title="${t || l}">${l}</button>`).join('')}</div></div>`;
const sec = (k, title, body) => `<section data-sec="${k}"><h4>${title}</h4>${body}</section>`;

const HTML = `
<header><button type="button" class="di-up" title="Select what it's in (Esc)" aria-label="Select what it's in">↑</button><span class="di-name"></span></header>
<div class="di-body">
${sec('component', 'Component', `<label class="di-row"><span class="di-l">Variant</span><select data-variant></select></label><p class="di-note">Click it again on the canvas to change what’s inside.</p>`)}
${sec('size', 'Size', `<div class="di-grid">${numField('w', 'W', 'Width')}${numField('h', 'H', 'Height')}</div>`)}
${sec('place', 'Position', seg('free', 'Place', [['no', 'In layout', 'Moves with what’s around it'], ['yes', 'Free', 'Goes exactly where you put it']]) + `<div class="di-grid" data-free>${numField('x', 'X', 'From the left')}${numField('y', 'Y', 'From the top')}</div>`)}
${sec('text', 'Text', '<label class="di-row"><span class="di-l">Font</span><select data-font></select></label>' + `<div class="di-grid">${numField('fontSize', 'Size', 'Text size')}${numField('lineHeight', 'Line', 'Line height')}</div>`
  + selectField('fontWeight', 'Weight', FONT) + `<div class="di-grid">${numField('letterSpacing', 'Letters', 'Letter spacing')}</div>`
  + seg('textAlign', 'Align', [['left', 'Left'], ['center', 'Center'], ['right', 'Right']]) + colourField('color', 'Color'))}
${sec('icon', 'Icon', colourField('icon', 'Color'))}
${sec('arrange', 'Arrange', seg('arrange', 'Contents', [['none', 'Free', 'Each thing where you put it'], ['row', 'Across', 'Side by side, evenly spaced'], ['column', 'Down', 'One under another, evenly spaced']]))}
${sec('flow', 'Spacing', selectField('justifyContent', 'Spacing', [['flex-start', 'Start'], ['center', 'Center'], ['flex-end', 'End'], ['space-between', 'Spread out'], ['space-around', 'Spaced around'], ['space-evenly', 'Evenly']])
  + selectField('alignItems', 'Align', [['stretch', 'Stretch'], ['flex-start', 'Start'], ['center', 'Center'], ['flex-end', 'End'], ['baseline', 'Baseline']]) + `<div class="di-grid">${numField('gap', 'Gap', 'Space between its parts')}</div>`)}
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
// tokens: { list() → the tokens for this artboard, open(button, list, current, cb), fonts() → families
// the project has files for, useFont(family) → puts one on the artboard }. component: { info(el), swap(id) }.
function create(root, { edit, free, arrange, resize, up, picker, done, tokens, component }) {
  root.innerHTML = HTML;
  const $ = (s) => root.querySelector(s), $$ = (s) => [...root.querySelectorAll(s)];
  let el = null, whole = false;   // whole: the artboard, whose element is its <body>
  let shown = {};                 // what each field said when filled, so leaving one unchanged changes nothing

  // The token a field gets its value from: written on the element, or in a style rule that wins.
  const VAR = /^(?:(?:hsl|rgb)a?\(\s*)?var\(\s*(--[\w-]+)\s*\)\s*\)?$/;
  const rulesFor = (n) => {
    const out = [], walk = (rules) => { for (const r of rules) { if (r.selectorText) { try { if (n.matches(r.selectorText)) out.push(r.style); } catch (_) {} } else if (r.cssRules && (!r.media || n.ownerDocument.defaultView.matchMedia(r.media.mediaText).matches)) walk(r.cssRules); } };
    for (const s of n.ownerDocument.styleSheets) { if (s.ownerNode && s.ownerNode.hasAttribute('data-gamut-story')) continue; try { walk(s.cssRules); } catch (_) {} }
    return out;
  };
  const probe = document.createElement('i');
  const same = (k, t, now, rem) => {
    if (KIND[k] === 'color') { probe.style.color = ''; probe.style.color = t.shown; document.body.appendChild(probe); const c = getComputedStyle(probe).color; probe.remove(); return c === now; }
    const m = /^(-?[\d.]+)(px|rem)?$/.exec(t.shown); return !!m && (k === 'lineHeight' || Math.abs(m[1] * (m[2] === 'rem' ? rem : 1) - parseFloat(now)) < 0.1);
  };
  function boundTokens(list) {
    const out = {}, by = new Map(list.map(t => [t.name, t])), s = N.styleOf(el), rem = N.num(N.styleOf(el.ownerDocument.documentElement).fontSize) || 16;
    let rules = null;
    for (const k of Object.keys(KIND)) {
      if (k === 'icon') { const svg = N.svgOf(el), m = svg && VAR.exec(svg.style.color); if (m && by.has(m[1])) out[k] = by.get(m[1]); continue; }
      const own = PROPS[k].map(p => el.style.getPropertyValue(p)).find(Boolean);
      const m = VAR.exec(own || ''); if (m) { if (by.has(m[1])) out[k] = by.get(m[1]); continue; }
      if (own) continue;
      rules = rules || rulesFor(el);
      for (let i = rules.length - 1; i >= 0; i--) {
        const v = PROPS[k].map(p => rules[i].getPropertyValue(p)).find(Boolean); if (!v) continue;
        const r = VAR.exec(v), t = r && by.get(r[1]);
        if (t && same(k, t, s[k === 'borderColor' ? 'borderTopColor' : k === 'gap' ? 'columnGap' : k === 'borderRadius' ? 'borderTopLeftRadius' : k], rem)) { out[k] = t; break; }
      }
    }
    return out;
  }
  const named = (text, kind) => { const n = text.trim().toLowerCase().replace(/^--/, ''); return n && tokens.list().find(t => t.kind === kind && t.name.slice(2).toLowerCase() === n); };

  let bound = {}, fontKey = '';
  function fillFonts(s, all) {
    const now = s.fontFamily, first = now.split(',')[0].trim().replace(/^["']|["']$/g, ''), seen = new Set(), groups = [];
    const own = VAR.exec(el.style.fontFamily || ''), mine = own && all.find(t => t.name === own[1]);
    const add = (title, list) => { const l = list.filter(([, name]) => !seen.has(name) && seen.add(name)); if (l.length) groups.push([title, l]); };
    add('', [['', mine ? mine.name.slice(2) : first]]);
    add('Tokens', all.filter(t => t.kind === 'font').map(t => [t.css, t.name.slice(2)]));
    add('This project', tokens.fonts().map(f => ['font:' + f, f]));
    add('On this artboard', [...new Set([...el.ownerDocument.fonts].map(f => f.family.replace(/^["']|["']$/g, '')))].map(f => [JSON.stringify(f) + ', sans-serif', f]));
    add('Any computer', [['system-ui, sans-serif', 'System'], ['Georgia, "Times New Roman", serif', 'Serif'], ['ui-monospace, Consolas, Menlo, monospace', 'Monospace']]);
    const key = JSON.stringify(groups); if (key === fontKey) { $('[data-font]').selectedIndex = 0; return; }
    fontKey = key;
    const sel = $('[data-font]'); sel.innerHTML = '';
    for (const [title, l] of groups) { const to = title ? document.createElement('optgroup') : sel; if (title) { to.label = title; sel.appendChild(to); } for (const [v, name] of l) to.appendChild(new Option(name, v)); }
    sel.selectedIndex = 0;
  }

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
    v.arrange = /flex/.test(s.display) ? s.flexDirection.replace('-reverse', '') : /grid/.test(s.display) ? '' : 'none';
    v.justifyContent = { normal: 'flex-start', start: 'flex-start', left: 'flex-start', end: 'flex-end', right: 'flex-end' }[s.justifyContent] || s.justifyContent;
    v.alignItems = { normal: 'stretch', start: 'flex-start', end: 'flex-end' }[s.alignItems] || s.alignItems;
    return v;
  };
  function fill() {
    root.hidden = !el;
    if (!el) return;
    const s = N.styleOf(el), v = values(), icon = !!N.svgOf(el), pic = /^(rect|ellipse|line)$/.test(N.shapeOf(el)) || N.isItem(el) || /^(img|video|svg)$/.test(el.localName);
    if (whole) { v.w = tidy(whole.w); v.h = tidy(whole.h); }
    const all = tokens.list(), comp = !whole && N.isComponent(el) ? component.info(el) : null;
    bound = boundTokens(all);
    for (const k of Object.keys(bound)) if (KIND[k] === 'color') v[k + 'Text'] = bound[k].name.slice(2);
    shown = v;
    $('.di-name').textContent = whole ? whole.name : N.labelOf(el);
    $('.di-up').hidden = !!whole;
    const on = { size: true, place: !whole, text: !pic && !whole && !comp, icon: icon && !comp, arrange: !comp && (N.holds(el) || /flex/.test(s.display)), flow: /flex/.test(s.display) && !comp, space: !pic && !comp, margin: !whole && v.free === 'no', look: !comp, border: !whole && !comp, component: !!comp };
    for (const n of $$('[data-sec]')) n.hidden = !on[n.dataset.sec];
    $('[data-free]').hidden = v.free !== 'yes';
    for (const i of $$('[data-n], [data-c]')) if (i !== document.activeElement || i.dataset.was === i.value) { i.value = v[i.dataset.c + 'Text'] || v[i.dataset.n || i.dataset.c]; i.dataset.was = i.value; if (i.dataset.c) i.placeholder = 'None'; }
    for (const i of $$('[data-s]')) { i.value = v[i.dataset.s]; }
    for (const b of $$('[data-g]')) { const a = v[b.dataset.g] === b.dataset.v; b.classList.toggle('active', a); b.setAttribute('aria-pressed', a); }
    for (const b of $$('[data-tk]')) { const k = b.dataset.tk, t = bound[k]; b.hidden = !t && !all.some(x => x.kind === KIND[k]); b.classList.toggle('on', !!t); b.title = t ? `${t.name.slice(2)} (${t.shown})` : 'Use one of the project’s tokens'; }
    if (on.text) fillFonts(s, all);
    if (comp) {
      const sel = $('[data-variant]'), list = comp.variants.length ? comp.variants : [{ id: comp.id, name: comp.name }];
      sel.innerHTML = ''; list.forEach(x => sel.appendChild(new Option(x.name, x.id))); sel.value = comp.id; sel.disabled = list.length < 2;
    }
    for (const b of $$('[data-sw]')) { b.classList.toggle('none', !v[b.dataset.sw]); b.firstChild.style.background = v[b.dataset.sw] || 'none'; }
  }

  const css = (k, val) => (n) => { n.style[k] = val; };
  function setNumber(k, raw, commit) {
    const t = raw.trim(), n = parseFloat(t);
    if (k === 'lineHeight' && /^(auto|normal|)$/i.test(t)) return edit(css(k, 'normal'), { commit });
    const tk = KIND[k] && named(t, KIND[k]); if (tk) return edit(css(k, tk.css), { commit });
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
    const tk = named(c, 'color'); if (tk) c = tk.css;
    else if (/^[0-9a-f]{3,8}$/i.test(c)) c = '#' + c;
    if (c && !/var\(/.test(c) && !CSS.supports('color', c)) return fill();
    if (k === 'icon') return c ? edit(N.recolour(c), { commit }) : fill();
    if (k === 'borderColor' && c) { const none = !N.num(N.styleOf(el).borderTopWidth); return edit((x) => { x.style.borderColor = c; if (none) { x.style.borderWidth = '1px'; x.style.borderStyle = 'solid'; } }, { commit }); }
    if (k === 'backgroundColor' && c) { const over = N.styleOf(el).backgroundImage !== 'none'; return edit((x) => { if (over) x.style.backgroundImage = 'none'; x.style.backgroundColor = c; }, { commit }); }
    return edit(css(k, c || (k === 'color' ? '' : 'transparent')), { commit });
  }

  root.addEventListener('change', (e) => {
    const i = e.target; if (!el) return;
    if (i.dataset.n) { if (i.value !== shown[i.dataset.n]) setNumber(i.dataset.n, i.value, true); i.dataset.was = i.value; }
    else if (i.dataset.c) { if (i.value !== (shown[i.dataset.c + 'Text'] || shown[i.dataset.c])) setColour(i.dataset.c, i.value, true); i.dataset.was = i.value; }
    else if (i.hasAttribute('data-variant')) component.swap(i.value);
    else if (i.hasAttribute('data-font')) { if (i.value.startsWith('font:')) { const f = i.value.slice(5), forEl = el; tokens.useFont(f).then((ok) => { if (el !== forEl) return; if (ok) edit(css('fontFamily', `${JSON.stringify(f)}, sans-serif`), { commit: true }); else fill(); }); } else if (i.value) edit(css('fontFamily', i.value), { commit: true }); }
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
    if (e.detail && (b.dataset.g || b.classList.contains('di-up'))) done();   // clicked, not pressed: the canvas's keys work again
    if (b.classList.contains('di-up')) up();
    else if (b.dataset.tk) {
      e.preventDefault();
      const k = b.dataset.tk, forEl = el;
      tokens.open(b, tokens.list().filter(t => t.kind === KIND[k]), bound[k] ? bound[k].name : '', (t) => { if (el !== forEl) return; if (KIND[k] === 'color') setColour(k, t.css, true); else edit(css(k, t.css), { commit: true }); });
    }
    else if (b.dataset.g === 'free') { if (b.dataset.v !== shown.free) free(b.dataset.v === 'yes'); }
    else if (b.dataset.g === 'arrange') { if (b.dataset.v !== shown.arrange) arrange(b.dataset.v); }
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

  return { show(node, board = false) { if (el && node !== el && picker()) picker().hide?.(); if (node !== el) tokens.close(); el = node; whole = board; fill(); }, fill };
}

module.exports = { create };
