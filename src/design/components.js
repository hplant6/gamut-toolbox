// The components dock of the design canvas: what's in the project's Storybook, to place on an
// artboard. And placing one: src/design/capture-inject.js made it, this puts it in the document.

const TYPE = 'application/x-gamut-story';

function create(root, { place, openStorybook, reload, setTheme }) {
  root.innerHTML = '<input type="search" spellcheck="false" placeholder="Find a component" aria-label="Find a component"><label class="dc-theme" hidden><span>Theme</span><select></select></label><div class="dc-list"></div>';
  const find = root.firstChild, list = root.lastChild, themeRow = root.children[1], theme = themeRow.querySelector('select');
  theme.addEventListener('change', () => setTheme(theme.value));
  const open = new Set();
  let state = { loading: true }, busy = '';
  const note = (text, button, act) => {
    const p = document.createElement('p'); p.className = 'dl-none'; p.textContent = text; list.appendChild(p);
    if (button) { const b = document.createElement('button'); b.type = 'button'; b.className = 'ds-btn dc-act'; b.textContent = button; b.addEventListener('click', act); list.appendChild(b); }
  };
  function row(cls, name, tag, s, title) {
    const r = document.createElement('button');
    r.type = 'button'; r.className = 'dl-row ' + cls;
    r.innerHTML = '<span class="dl-caret"></span><span class="dl-name"></span><span class="dl-tag"></span>';
    r.children[1].textContent = name; r.children[2].textContent = s && busy === s.id ? 'placing…' : tag;
    r.title = title;
    if (s) {
      r.draggable = true;
      r.addEventListener('dragstart', (e) => { e.dataTransfer.setData(TYPE, s.id); e.dataTransfer.effectAllowed = 'copy'; });
      r.addEventListener('click', () => place(s.id));
    }
    list.appendChild(r);
    return r;
  }
  function draw() {
    list.innerHTML = '';
    const { loading, error, none, from, components = [] } = state;
    find.hidden = !components.length;
    if (!components.length) themeRow.hidden = true;
    if (loading) return note('Looking in Storybook…');
    if (none) return note('Start this project’s Storybook to place its components here.', 'Open Storybook', openStorybook);
    if (error) return note(error, 'Try again', reload);
    if (!components.length) return note('This Storybook has no stories yet.', 'Look again', reload);
    if (from) note(`These are from ${from}: this project’s own Storybook isn’t running.`);
    const q = find.value.trim().toLowerCase();
    let group = '', any = false;
    for (const c of components) {
      const hit = !q || c.title.toLowerCase().includes(q), stories = hit ? c.stories : c.stories.filter(s => s.name.toLowerCase().includes(q));
      if (!stories.length) continue;
      any = true;
      if (c.group !== group) { group = c.group; if (group) { const h = document.createElement('h5'); h.textContent = group; list.appendChild(h); } }
      if (c.stories.length === 1) { row('', c.name, '', c.stories[0], `Place ${c.name}, or drag it onto an artboard`); continue; }
      const on = open.has(c.title) || (q && !hit), r = row('', c.name, String(c.stories.length), null, on ? 'Hide its variants' : 'Show its variants');
      r.firstChild.textContent = on ? '▾' : '▸'; r.setAttribute('aria-expanded', !!on);
      r.addEventListener('click', () => { open.has(c.title) ? open.delete(c.title) : open.add(c.title); draw(); });
      if (on) stories.forEach(s => row('dc-story', s.name, '', s, `Place ${c.name} / ${s.name}, or drag it onto an artboard`));
    }
    if (!any) note('No component like that.');
  }
  find.addEventListener('input', draw);
  find.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); if (find.value) { find.value = ''; draw(); } else find.blur(); } });
  return {
    show(s) { state = s; draw(); },
    themes(t) { themeRow.hidden = !t; if (!t) return; theme.innerHTML = ''; t.items.forEach(i => theme.appendChild(new Option(i.title, i.value))); theme.value = t.value; },
    busy(id) { busy = id; draw(); },
    find: (id) => { for (const c of state.components || []) { const s = c.stories.find(x => x.id === id); if (s) return { component: c, story: s }; } return null; },
  };
}

// ── In the document ──
const isComponent = (el) => el.hasAttribute('data-gamut-component');
const classOf = (id) => 'gc-' + id.toLowerCase().replace(/[^a-z0-9-]/g, '-');
const TAKEN = ['class', 'data-gamut-component', 'data-gamut-story', 'data-gamut-theme', 'data-gamut-file'];
// Its styles' name: the same story in another theme has a sheet of its own.
const keyOf = (id, theme) => id + (theme ? '@' + theme : '');
// What an svg or picture says in attributes (width="24", fill="none") counts as the artboard's
// style, so the line that drops those would drop it too: said again, weaker than the component's own.
const ATTRS = ['width', 'height', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-opacity', 'fill-opacity', 'fill-rule', 'clip-rule', 'color', 'opacity', 'overflow'];
function attrRules(doc, html) {
  const t = doc.createElement('template'), rules = new Set();
  t.innerHTML = html;
  for (const el of t.content.querySelectorAll('svg:not(svg *), img, video, canvas, td, th, table, col')) {
    const tag = el.localName;
    for (const a of tag === 'svg' ? ATTRS : ['width', 'height']) {
      const v = (el.getAttribute(a) || '').trim();
      if (!v || /[{};<>"\\]/.test(v)) continue;
      rules.add(`:where(:scope ${tag}[${a}="${v}"]):not(#_) { ${a}: ${/^(width|height)$/.test(a) && /^[\d.]+$/.test(v) ? v + 'px' : v}; }\n`);
    }
  }
  return [...rules].join('');
}
// The component's styles, one sheet per story and theme however many times it's placed.
function putStyle(doc, id, shot) {
  const key = keyOf(id, shot.theme), used = new Set([...doc.querySelectorAll('[data-gamut-component]')].map(n => keyOf(n.getAttribute('data-gamut-story'), n.getAttribute('data-gamut-theme'))));
  doc.querySelectorAll('style[data-gamut-story]').forEach(s => { const of = s.getAttribute('data-gamut-story'); if (of === key || !used.has(of)) s.remove(); });
  const s = doc.createElement('style');
  s.setAttribute('data-gamut-story', key);
  const fence = (inner) => `@scope (.${classOf(key)}) {\n${inner}}\n`;
  // First, the artboard's own rules stop inside it (its box still follows them, for layout): revert-layer
  // drops them, for whatever the component leaves unset.
  const each = ':where(:scope *:not(svg *)):not(#_)';
  const bare = `:scope:not(#_) { ${shot.given} }\n${each}, ${each}::before, ${each}::after { all: revert-layer; }\n${attrRules(doc, shot.html)}`;
  s.textContent = `\n${shot.top}${fence(bare + shot.body)}`.replace(/<\/style/gi, '<\\/style');
  doc.head.appendChild(s);
}
// Make `el` this story (a new one, or another variant in its place).
function fill(el, { component, story }, shot) {
  for (const a of [...el.attributes]) if (TAKEN.includes(a.name) || (el.dataset.gamutAttrs || '').split(' ').includes(a.name)) el.removeAttribute(a.name);
  el.removeAttribute('data-gamut-attrs');
  el.className = [classOf(keyOf(story.id, shot.theme)), ...shot.classes].join(' ');
  el.setAttribute('data-gamut-component', component.title + ' / ' + story.name);
  el.setAttribute('data-gamut-story', story.id);
  if (shot.theme) el.setAttribute('data-gamut-theme', shot.theme);
  if (component.file) el.setAttribute('data-gamut-file', component.file);
  if (shot.attrs.length) { el.setAttribute('data-gamut-attrs', shot.attrs.map(a => a[0]).join(' ')); shot.attrs.forEach(([k, v]) => el.setAttribute(k, v || '')); }
  el.innerHTML = '\n' + shot.html + '\n';
}

module.exports = { create, isComponent, putStyle, fill, TYPE };
