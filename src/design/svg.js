// SVGs and images placed on an artboard (src/design/canvas.js): made safe, sized, and wrapped so
// they can be found again and moved by hand. Renderer side (needs DOMParser).

const SVG_NS = 'http://www.w3.org/2000/svg';
const newId = () => 'i' + Math.random().toString(36).slice(2, 8);
const px = (v) => { const m = /^\s*(\d*\.?\d+)(px)?\s*$/.exec(v || ''); return m ? +m[1] : 0; };

// Nothing that runs or reaches out: artboards are shown with scripts off, but their HTML is meant
// to be copied into real pages.
function cleanSvg(text) {
  const doc = new DOMParser().parseFromString(text.trim().replace(/<!doctype[^>[]*(\[[^\]]*\])?[^>]*>/i, ''), 'image/svg+xml');
  const svg = doc.documentElement;
  if (doc.querySelector('parsererror') || svg.localName !== 'svg' || svg.namespaceURI !== SVG_NS) throw new Error('That SVG can’t be read.');
  for (const el of [svg, ...svg.querySelectorAll('*')]) {
    if (/^(script|foreignObject|iframe|handler|set|animate\w*)$/i.test(el.localName) && (!/^(set|animate)/i.test(el.localName) || /href|^on/i.test(el.getAttribute('attributeName') || ''))) { el.remove(); continue; }
    for (const a of [...el.attributes]) {
      if (/^on/i.test(a.localName)) el.removeAttributeNode(a);
      else if (a.localName === 'href' && !/^(#|data:image\/(png|jpe?g|webp|gif);)/i.test(a.value.trim())) el.removeAttributeNode(a);
      else if (a.prefix && !/^(xlink|xml|xmlns)$/.test(a.prefix)) el.removeAttributeNode(a);   // Inkscape's and Illustrator's own
    }
  }
  const box = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const hasBox = box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0;
  let w = px(svg.getAttribute('width')), h = px(svg.getAttribute('height'));
  if (hasBox) { if (w && !h) h = w * box[3] / box[2]; else if (h && !w) w = h * box[2] / box[3]; else if (!w) { w = box[2]; h = box[3]; } }
  w = w || 24; h = h || 24;
  if (!hasBox) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  return { svg, w, h };
}

// Ids (gradients, clips) are the page's once it's inline: kept apart from every other icon's.
function ownIds(svg, gid) {
  const ids = new Set([...svg.querySelectorAll('[id]')].map(e => e.id));
  if (svg.id) { ids.add(svg.id); }
  if (!ids.size) return;
  const own = (s) => s.replace(/url\(\s*(['"]?)#([^'")]+)\1\s*\)/g, (m, q, id) => (ids.has(id) ? `url(#${gid}-${id})` : m));
  for (const el of [svg, ...svg.querySelectorAll('*')]) for (const a of [...el.attributes]) {
    if (a.name === 'id') a.value = `${gid}-${a.value}`;
    else if (a.localName === 'href' && a.value[0] === '#' && ids.has(a.value.slice(1))) a.value = `#${gid}-${a.value.slice(1)}`;
    else if (a.value.includes('url(')) a.value = own(a.value);
  }
}

const wrap = (gid, inner) => (x, y, w, h) => `<div data-gamut-item="${gid}" style="position: absolute; left: ${Math.round(x)}px; top: ${Math.round(y)}px; width: ${Math.round(w)}px; height: ${Math.round(h)}px; z-index: 10">${inner}</div>`;
const imgTag = (src, alt) => `<img src="${src}" alt="${String(alt || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}" style="display: block; width: 100%; height: 100%">`;

// A dropped SVG or image → { gid, w, h, tag(x, y, w, h) → HTML }. `store(name, data)` keeps a file
// with the canvas and gives its address.
async function placeable(src, store) {
  const gid = newId();
  if (src.svg) {
    const { svg, w, h } = cleanSvg(src.svg);
    // A stylesheet inside (Illustrator's .cls-1) would reach the whole page, and other icons'
    // would reach it: those stay files. The rest go in as markup, so their colours can be edited.
    if (svg.querySelector('style')) {
      svg.setAttribute('width', w); svg.setAttribute('height', h);
      const url = await store(`${gid}.svg`, new TextEncoder().encode(new XMLSerializer().serializeToString(svg)));
      return url ? { gid, w, h, tag: wrap(gid, imgTag(url, src.name)) } : null;
    }
    ownIds(svg, gid);
    svg.setAttribute('width', '100%'); svg.setAttribute('height', '100%');
    svg.style.display = 'block';
    return { gid, w, h, tag: wrap(gid, new XMLSerializer().serializeToString(svg)) };
  }
  const ext = ((/\.(\w+)$/.exec(src.file) || [])[1] || 'png').toLowerCase();
  let bmp; try { bmp = await createImageBitmap(new Blob([src.bytes])); } catch (_) { throw new Error(`${src.file} can’t be read as an image.`); }
  const { width: w, height: h } = bmp; bmp.close();
  const url = await store(`${gid}.${ext}`, src.bytes);
  return url ? { gid, w, h, tag: wrap(gid, imgTag(url, src.name)) } : null;
}

module.exports = { placeable, cleanSvg };
