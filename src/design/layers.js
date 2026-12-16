// The layers list of the design canvas: what an artboard is made of, as a tree.

const N = require('./node');
const MAX = 1500;

function create(root, { pick, hover }) {
  let closed = new WeakSet(), opened = new WeakSet(), body = null, sel = null, rows = [];
  const isOpen = (el, depth) => (opened.has(el) ? true : closed.has(el) ? false : depth < 2);

  function draw() {
    root.innerHTML = ''; rows = [];
    if (!body) { root.innerHTML = '<p class="dl-none">Select an artboard to see its layers.</p>'; return; }
    for (let n = sel && sel.parentElement; n && n !== body; n = n.parentElement) { opened.add(n); closed.delete(n); }   // show where you are
    const add = (el, depth) => {
      if (rows.length >= MAX) return;
      const kids = N.layerKids(el), open = isOpen(el, depth);
      const row = document.createElement('div');
      row.className = 'dl-row' + (el === sel ? ' on' : '');
      row.setAttribute('role', 'treeitem'); row.setAttribute('aria-level', depth + 1); row.setAttribute('aria-selected', el === sel);
      row.style.paddingLeft = 6 + depth * 12 + 'px';
      if (kids.length) row.setAttribute('aria-expanded', open);
      row.innerHTML = '<span class="dl-caret"></span><span class="dl-name"></span><span class="dl-tag"></span>';
      row.firstChild.textContent = kids.length ? (open ? '▾' : '▸') : '';
      row.children[1].textContent = N.labelOf(el);
      row.children[2].textContent = N.isItem(el) ? '' : el.localName;
      row.addEventListener('pointerenter', () => hover(el));
      row.addEventListener('click', (e) => {
        if (kids.length && e.target.classList.contains('dl-caret')) { (open ? closed : opened).add(el); (open ? opened : closed).delete(el); draw(); }
        else pick(el);
      });
      root.appendChild(row); rows.push({ el, row });
      if (open) kids.forEach(k => add(k, depth + 1));
    };
    N.layerKids(body).forEach(k => add(k, 0));
    const on = rows.find(r => r.el === sel);
    if (on) on.row.scrollIntoView({ block: 'nearest' });
  }
  root.addEventListener('pointerleave', () => hover(null));
  return { show(b, s) { body = b; sel = s; draw(); } };
}

module.exports = { create };
