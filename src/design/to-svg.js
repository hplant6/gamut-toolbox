// An artboard, or one element of it, as an SVG that design tools open as layers: boxes as rects,
// text as text, icons as paths, each group named. It works in a copy of the artboard in a hidden
// frame, which it changes freely as it goes (transforms off to measure, pseudo-elements made real).

const { fileURLToPath } = require('url');
const fsp = require('fs').promises;
const { labelOf, atPath } = require('./node');

// Files from this project only: an artboard can be a copy of somebody's web page.
const reader = (base) => {
  const root = new URL('../../', base).href.toLowerCase();
  return async (url) => { if (!new URL(url).href.toLowerCase().startsWith(root)) throw new Error('outside the project'); return fsp.readFile(fileURLToPath(url.replace(/[?#].*$/, ''))); };
};
// Animations at their end, where a page that fades its parts in has them.
const STILL = '*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; animation-iteration-count: 1 !important; transition: none !important; caret-color: transparent !important; }';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const n = (v) => String(Math.round(v * 100) / 100);
const px = (v) => parseFloat(v) || 0;

// ── Colors: whatever CSS says (oklch, color-mix…), as a hex and an opacity ──
let pen;
const colours = new Map();
function colour(c) {
  if (!c || c === 'none' || c === 'transparent') return null;
  if (colours.has(c)) return colours.get(c);
  if (!pen) pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  let out = null;
  const m = /^rgba?\(\s*([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(c);
  const hex = (r, g, b) => '#' + [r, g, b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  if (m) out = { hex: hex(+m[1], +m[2], +m[3]), a: m[4] == null ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4] };
  else {
    pen.clearRect(0, 0, 1, 1); pen.fillStyle = '#000'; pen.fillStyle = c; pen.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
    out = { hex: hex(r, g, b), a: Math.round(a / 2.55) / 100 };
  }
  if (!out.a) out = null;
  colours.set(c, out);
  return out;
}
const paint = (attr, c) => (c ? ` ${attr}="${c.hex}"${c.a < 1 ? ` ${attr}-opacity="${n(c.a)}"` : ''}` : ` ${attr}="none"`);

// Split on commas (or spaces) that aren't inside brackets.
function split(s, by = ',') {
  const out = []; let d = 0, at = 0, q = '';
  for (let i = 0; i < s.length; i++) {
    if (q) { if (s[i] === q && s[i - 1] !== '\\') q = ''; } else if (s[i] === '"' || s[i] === "'") q = s[i];
    else if (s[i] === '(') d++; else if (s[i] === ')') d--;
    else if (!d && s[i] === by) { out.push(s.slice(at, i).trim()); at = i + 1; }
  }
  out.push(s.slice(at).trim());
  return out.filter(Boolean);
}

// ── Pictures, as data: the SVG stands alone ──
async function asData(url, readFile) {
  if (/^data:/i.test(url)) return url;
  let blob;
  if (/^file:/i.test(url)) {
    const type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon', css: 'text/css', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf' }[(/\.(\w+)(?:[?#]|$)/.exec(url) || [])[1]?.toLowerCase()] || 'application/octet-stream';
    blob = new Blob([await readFile(url)], { type });
  } else blob = await (await fetch(url, { signal: AbortSignal.timeout(10000) })).blob();
  return new Promise((yes, no) => { const r = new FileReader(); r.onload = () => yes(r.result); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
}
const svgText = (data) => { const i = data.indexOf(','), body = data.slice(i + 1); return /;base64/i.test(data.slice(0, i)) ? new TextDecoder().decode(Uint8Array.from(atob(body), c => c.charCodeAt(0))) : decodeURIComponent(body); };
async function load(data) { const im = new Image(); im.src = data; await im.decode(); return im; }
// Design tools read PNG, JPEG and GIF: anything else is drawn again as PNG.
async function picture(url, readFile) {
  const data = await asData(url, readFile);
  if (/^data:image\/svg/i.test(data)) return { svg: svgText(data) };
  const im = await load(data);
  let out = data;
  if (!/^data:image\/(png|jpe?g|gif)/i.test(data)) {
    const c = Object.assign(document.createElement('canvas'), { width: im.naturalWidth, height: im.naturalHeight });
    c.getContext('2d').drawImage(im, 0, 0); out = c.toDataURL('image/png');
  }
  return { data: out, w: im.naturalWidth, h: im.naturalHeight };
}

// ── A hidden copy of the artboard ──
async function openCopy(html, w, h) {
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', 'allow-same-origin');   // never allow-scripts: see canvas.js
  f.setAttribute('aria-hidden', 'true'); f.tabIndex = -1;
  f.style.cssText = `position:fixed;left:-30000px;top:0;width:${w}px;height:${h}px;border:0;visibility:visible;pointer-events:none`;
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const loaded = new Promise(r => f.addEventListener('load', r, { once: true }));
  f.srcdoc = html;
  document.body.appendChild(f);
  await Promise.race([loaded, wait(8000)]);
  const doc = f.contentDocument;
  if (!doc || !doc.body) { f.remove(); throw new Error('That artboard couldn’t be opened.'); }
  await Promise.race([doc.fonts.ready, wait(3000)]);
  const still = doc.createElement('style');
  still.textContent = STILL + ' [data-gx-before]::before, [data-gx-after]::after { content: none !important; display: none !important; }';
  doc.head.appendChild(still);
  await new Promise(r => setTimeout(r, 60));
  return { doc, close: () => f.remove() };
}

// Corner radii [tl, tr, br, bl] as [x, y], shrunk to fit as CSS does.
function radii(cs, w, h) {
  const r = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'].map(k => {
    const [a, b = a] = cs[`border${k}Radius`].split(' ');
    return [a.endsWith('%') ? px(a) / 100 * w : px(a), b.endsWith('%') ? px(b) / 100 * h : px(b)];
  });
  const k = Math.min(1, w / (r[0][0] + r[1][0] || 1e-9), w / (r[3][0] + r[2][0] || 1e-9), h / (r[0][1] + r[3][1] || 1e-9), h / (r[1][1] + r[2][1] || 1e-9));
  return r.map(([x, y]) => [x * k, y * k]);
}
const inset = (r, t, ri, b, l) => [[r[0][0] - l, r[0][1] - t], [r[1][0] - ri, r[1][1] - t], [r[2][0] - ri, r[2][1] - b], [r[3][0] - l, r[3][1] - b]].map(([x, y]) => (x > 0 && y > 0 ? [x, y] : [0, 0]));
// A box as a rect when its corners allow, else a path. `more`: its other attributes.
function box(x, y, w, h, r, more) {
  if (w <= 0 || h <= 0) return '';
  const same = r.every(c => Math.abs(c[0] - r[0][0]) < 0.05 && Math.abs(c[1] - r[0][1]) < 0.05);
  if (same) return `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}"${r[0][0] ? ` rx="${n(r[0][0])}"${Math.abs(r[0][0] - r[0][1]) > 0.05 ? ` ry="${n(r[0][1])}"` : ''}` : ''}${more}/>`;
  const arc = ([rx, ry], ex, ey) => (rx ? `A${n(rx)} ${n(ry)} 0 0 1 ${n(ex)} ${n(ey)}` : '');
  return `<path d="M${n(x + r[0][0])} ${n(y)}H${n(x + w - r[1][0])}${arc(r[1], x + w, y + r[1][1])}V${n(y + h - r[2][1])}${arc(r[2], x + w - r[2][0], y + h)}H${n(x + r[3][0])}${arc(r[3], x, y + h - r[3][1])}V${n(y + r[0][1])}${arc(r[0], x + r[0][0], y)}Z"${more}/>`;
}

const SVG_PROPS = ['fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'clip-rule', 'opacity', 'stop-color', 'stop-opacity'];
const SVG_FIRST = { 'fill-opacity': '1', 'fill-rule': 'nonzero', 'stroke': 'none', 'stroke-opacity': '1', 'stroke-linecap': 'butt', 'stroke-linejoin': 'miter', 'stroke-miterlimit': '4', 'stroke-dasharray': 'none', 'stroke-dashoffset': '0px', 'clip-rule': 'nonzero', 'opacity': '1', 'stop-opacity': '1' };

// → { svg, missed: what it couldn't carry over }
async function toSvg(html, { w, h, name = '', path = null, tag = '', readFile }) {
  const copy = await openCopy(html, w, h), { doc } = copy, win = doc.defaultView;
  const defs = [], missed = new Set(), pics = new Map();
  let ids = 0;
  const def = (make) => { const id = 'g' + ++ids; defs.push(make(id)); return id; };
  const style = (el, pseudo) => win.getComputedStyle(el, pseudo);
  const get = (url) => { if (!pics.has(url)) pics.set(url, picture(url, readFile).catch(() => { missed.add('a picture'); return null; })); return pics.get(url); };
  const ruler = doc.createElement('canvas').getContext('2d');   // the copy's own: it has the artboard's fonts

  function gradient(css, x, y, w, h) {
    const m = /^(repeating-)?(linear|radial|conic)-gradient\(([\s\S]*)\)$/.exec(css); if (!m) return '';
    const parts = split(m[3]), head = /^(to |-?[\d.]+(deg|rad|turn|grad)|circle|ellipse|closest|farthest|at |from |in |[\d.]+(px|%) )/.test(parts[0]) ? parts.shift() : '';
    if (m[2] === 'conic' || m[1]) { missed.add('a conic or repeating gradient'); const c = colour(split(parts[0], ' ')[0]); return c ? c.hex : ''; }
    let x1, y1, x2, y2, len, open;
    if (m[2] === 'linear') {
      let a = Math.PI;
      const t = /(-?[\d.]+)(deg|rad|turn|grad)/.exec(head);
      if (t) a = +t[1] * { deg: Math.PI / 180, rad: 1, turn: 2 * Math.PI, grad: Math.PI / 200 }[t[2]];
      else if (head.startsWith('to ')) {
        const dx = /right/.test(head) ? 1 : /left/.test(head) ? -1 : 0, dy = /bottom/.test(head) ? 1 : /top/.test(head) ? -1 : 0;
        a = dx && dy ? Math.atan2(dx * h, -dy * w) : Math.atan2(dx, -dy);
      }
      len = Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a));
      const cx = x + w / 2, cy = y + h / 2, ux = Math.sin(a) * len / 2, uy = -Math.cos(a) * len / 2;
      [x1, y1, x2, y2] = [cx - ux, cy - uy, cx + ux, cy + uy];
      open = (id) => `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}">`;
    } else {
      const at = / ?at ([^,]+)$/.exec(head), [ax = '50%', ay = '50%'] = at ? at[1].split(' ') : [];
      const to = (v, s) => (v.endsWith('%') ? px(v) / 100 * s : px(v)), cx = to(ax, w), cy = to(ay, h), shape = head.replace(/ ?at [^,]+$/, '');
      const far = [Math.max(cx, w - cx), Math.max(cy, h - cy)], near = [Math.min(cx, w - cx), Math.min(cy, h - cy)], size = (shape.match(/[\d.]+(px|%)/g) || []);
      let rx, ry;
      if (size.length) { rx = to(size[0], w); ry = to(size[1] || size[0], size[1] ? h : w); }
      else {
        const side = /closest/.test(shape) ? near : far, corner = !/side/.test(shape);
        if (/circle/.test(shape)) rx = ry = corner ? Math.hypot(...side) : (/closest/.test(shape) ? Math.min : Math.max)(...side);
        else { [rx, ry] = side; if (corner) { rx *= Math.SQRT2; ry *= Math.SQRT2; } }
      }
      len = rx;
      open = (id) => `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="translate(${n(x + cx)} ${n(y + cy)}) scale(${n(Math.max(0.01, rx))} ${n(Math.max(0.01, ry))})">`;
    }
    const stops = [];
    for (const p of parts) {
      const [c, ...at] = split(p, ' '), v = (s) => (s.endsWith('%') ? px(s) / 100 : px(s) / (len || 1));
      if (/^[\d.-]+(%|px)$/.test(c)) continue;   // a midpoint hint
      if (!at.length) stops.push([c, null]); else at.forEach(a => stops.push([c, v(a)]));
    }
    if (!stops.length) return '';
    if (stops[0][1] == null) stops[0][1] = 0;
    if (stops.at(-1)[1] == null) stops.at(-1)[1] = 1;
    for (let i = 1; i < stops.length; i++) if (stops[i][1] == null) { let j = i; while (stops[j][1] == null) j++; const a = stops[i - 1][1], b = stops[j][1]; for (let k = i; k < j; k++) stops[k][1] = a + (b - a) * (k - i + 1) / (j - i + 1); }
    // A see-through stop has its neighbour's color, or the fade goes through grey.
    const cols = stops.map(([c]) => colour(c)), near = (i) => cols[i - 1] || cols[i + 1] || cols.find(Boolean) || { hex: '#000000' };
    return `url(#${def((id) => open(id) + stops.map(([, at], i) => { const c = cols[i] || { hex: near(i).hex, a: 0 }; return `<stop offset="${n(Math.min(1, Math.max(0, at)))}" stop-color="${c.hex}"${c.a < 1 ? ` stop-opacity="${n(c.a)}"` : ''}/>`; }).join('') + (m[2] === 'linear' ? '</linearGradient>' : '</radialGradient>'))})`;
  }

  // Box shadows, written the way Figma writes its own, so they come in as effects.
  function shadows(cs) {
    const list = cs.boxShadow === 'none' ? [] : split(cs.boxShadow).map(s => {
      const c = /^((?:rgba?|color|oklch|oklab|lab|lch|hsla?)\([^)]*\)|#\w+)/.exec(s), len = (s.replace(c ? c[0] : '', '').match(/-?[\d.]+px/g) || []).map(px);
      return { c: colour(c ? c[0] : '#000'), x: len[0] || 0, y: len[1] || 0, b: len[2] || 0, s: len[3] || 0, inset: /\binset\b/.test(s) };
    }).filter(s => s.c);
    if (list.some(s => s.inset)) missed.add('an inner shadow');
    return list.filter(s => !s.inset);
  }
  function shadow(s, x, y, w, h, r) {
    const pad = s.b * 2 + Math.abs(s.s) + 2, grow = s.s;
    const id = s.b ? def((id) => `<filter id="${id}" x="${n(x + s.x - pad)}" y="${n(y + s.y - pad)}" width="${n(w + pad * 2)}" height="${n(h + pad * 2)}" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${n(s.b / 2)}"/></filter>`) : '';
    return box(x + s.x - grow, y + s.y - grow, w + grow * 2, h + grow * 2, r.map(([a, b]) => (a ? [Math.max(0, a + grow), Math.max(0, b + grow)] : [0, 0])), paint('fill', s.c) + (id ? ` filter="url(#${id})"` : ''));
  }

  // A picture in a box: cover, contain, or at a size and place.
  function image(pic, at, clip) {
    const im = `<image x="${n(at.x)}" y="${n(at.y)}" width="${n(at.w)}" height="${n(at.h)}" preserveAspectRatio="none" href="${esc(pic.data)}" xlink:href="${esc(pic.data)}"/>`;
    return clip ? `<g clip-path="url(#${def((id) => `<clipPath id="${id}">${clip}</clipPath>`)})">${im}</g>` : im;
  }
  async function place(url, at, clip) {   // the picture as vectors when it is an SVG
    const pic = await get(url); if (!pic) return '';
    if (!pic.svg) return image(pic, at, clip);
    const holder = doc.createElement('div');
    holder.innerHTML = pic.svg.slice(Math.max(0, pic.svg.search(/<svg/i)));
    const el = holder.querySelector('svg'); if (!el) return '';
    el.querySelectorAll('script, foreignObject').forEach(s => s.remove());
    if (!el.hasAttribute('viewBox')) el.setAttribute('viewBox', `0 0 ${px(el.getAttribute('width')) || at.w} ${px(el.getAttribute('height')) || at.h}`);
    el.setAttribute('style', `all: initial; position: fixed; left: ${at.x}px; top: ${at.y}px; width: ${at.w}px; height: ${at.h}px;`);
    doc.body.appendChild(el);
    const out = vector(el); el.remove();
    return clip ? `<g clip-path="url(#${def((id) => `<clipPath id="${id}">${clip}</clipPath>`)})">${out}</g>` : out;
  }
  const size = async (url) => { const p = await get(url); if (!p) return null; if (!p.svg) return [p.w, p.h]; const t = /<svg[^>]*>/i.exec(p.svg)?.[0] || '', vb = /viewBox="([^"]+)"/.exec(t)?.[1].trim().split(/[\s,]+/).map(Number); return [px(/\bwidth="([^"%]+)"/.exec(t)?.[1]) || vb?.[2] || 0, px(/\bheight="([^"%]+)"/.exec(t)?.[1]) || vb?.[3] || 0]; };

  async function background(cs, x, y, w, h, r, dx, dy) {
    let out = '';
    const col = colour(cs.backgroundColor);
    if (col) out += box(x, y, w, h, r, paint('fill', col));
    if (cs.backgroundImage === 'none') return out;
    const layers = split(cs.backgroundImage), of = (k, i) => { const a = split(cs[k]); return a[i % a.length]; };
    for (let i = layers.length - 1; i >= 0; i--) {
      const l = layers[i], u = /^url\("?([\s\S]*?)"?\)$/.exec(l);
      const [sw = 'auto', sh = 'auto'] = of('backgroundSize', i).split(' '), bx = { x: x + dx[0], y: y + dy[0], w: w - dx[0] - dx[1], h: h - dy[0] - dy[1] };
      const nat = u ? await size(u[1]) : null; if (u && !nat) continue;
      let iw, ih;
      if (/cover|contain/.test(sw)) { if (nat) { const k = (sw === 'cover' ? Math.max : Math.min)(bx.w / (nat[0] || bx.w), bx.h / (nat[1] || bx.h)); iw = (nat[0] || bx.w) * k; ih = (nat[1] || bx.h) * k; } else { iw = bx.w; ih = bx.h; } }
      else {
        const v = (s, full) => (s === 'auto' ? null : s.endsWith('%') ? px(s) / 100 * full : px(s));
        iw = v(sw, bx.w); ih = v(sh, bx.h);
        if (!nat) { iw ??= bx.w; ih ??= bx.h; } else if (iw == null && ih == null) [iw, ih] = nat; else if (iw == null) iw = ih * nat[0] / (nat[1] || 1); else if (ih == null) ih = iw * nat[1] / (nat[0] || 1);
      }
      if (!(iw > 0 && ih > 0)) continue;
      const pos = (s, free) => { const m = /^calc\((-?[\d.]+)% ([+-]) ([\d.]+)px\)$/.exec(s); return m ? +m[1] / 100 * free + (m[2] === '-' ? -1 : 1) * m[3] : s.endsWith('%') ? px(s) / 100 * free : px(s); };
      const ix = bx.x + pos(of('backgroundPositionX', i), bx.w - iw), iy = bx.y + pos(of('backgroundPositionY', i), bx.h - ih);
      const whole = Math.abs(iw - bx.w) < 1 && Math.abs(ih - bx.h) < 1;
      if (!u && whole) { const g = gradient(l, bx.x, bx.y, bx.w, bx.h); if (g) out += box(x, y, w, h, r, ` fill="${g}"`); continue; }
      // Tiles, only as many as show.
      const rep = of('backgroundRepeat', i), rx = !/no-repeat|repeat-y/.test(rep) && !whole, ry = !/no-repeat|repeat-x/.test(rep) && !whole;
      const xs = [], ys = [];
      for (let a = rx ? ix - Math.ceil((ix - x) / iw) * iw : ix; a < x + w; a += iw) { xs.push(a); if (!rx) break; }
      for (let a = ry ? iy - Math.ceil((iy - y) / ih) * ih : iy; a < y + h; a += ih) { ys.push(a); if (!ry) break; }
      if (xs.length * ys.length > 400) { missed.add('a fine background pattern'); continue; }
      const clip = box(x, y, w, h, r, ''); let tiles = '';
      for (const b of ys) for (const a of xs) {
        if (u) tiles += await place(u[1], { x: a, y: b, w: iw, h: ih }, '');
        else { const g = gradient(l, a, b, iw, ih); if (g) tiles += box(a, b, iw, ih, [[0, 0], [0, 0], [0, 0], [0, 0]], ` fill="${g}"`); }
      }
      if (tiles) out += `<g clip-path="url(#${def((id) => `<clipPath id="${id}">${clip}</clipPath>`)})">${tiles}</g>`;
    }
    return out;
  }

  function borders(cs, x, y, w, h, r) {
    const s = ['Top', 'Right', 'Bottom', 'Left'].map(k => { const st = cs[`border${k}Style`], bw = /none|hidden/.test(st) ? 0 : px(cs[`border${k}Width`]), c = bw ? colour(cs[`border${k}Color`]) : null; return { st, w: c ? bw : 0, c }; });
    if (s.every(b => !b.w)) return '';
    const dash = (b) => (b.st === 'dashed' ? ` stroke-dasharray="${n(b.w * 2.5)} ${n(b.w * 2)}"` : b.st === 'dotted' ? ` stroke-dasharray="0 ${n(b.w * 2)}" stroke-linecap="round"` : '');
    const a = s[0];
    if (a.w && s.every(b => b.w === a.w && b.st === a.st && b.c.hex === a.c.hex && b.c.a === a.c.a)) { const t = a.w / 2; return box(x + t, y + t, w - a.w, h - a.w, inset(r, t, t, t, t), ` fill="none"${paint('stroke', a.c)} stroke-width="${n(a.w)}"${dash(a)}`); }
    const at = [[x, y + s[0].w / 2, x + w, y + s[0].w / 2], [x + w - s[1].w / 2, y, x + w - s[1].w / 2, y + h], [x, y + h - s[2].w / 2, x + w, y + h - s[2].w / 2], [x + s[3].w / 2, y, x + s[3].w / 2, y + h]];
    const lines = s.map((b, i) => (b.w ? `<line x1="${n(at[i][0])}" y1="${n(at[i][1])}" x2="${n(at[i][2])}" y2="${n(at[i][3])}"${paint('stroke', b.c)} stroke-width="${n(b.w)}"${dash(b)}/>` : '')).join('');
    return r.some(c => c[0]) ? `<g clip-path="url(#${def((id) => `<clipPath id="${id}">${box(x, y, w, h, r, '')}</clipPath>`)})">${lines}</g>` : lines;
  }

  // ── Text: one text layer per run, a line of it per tspan ──
  const casing = (s, how) => (how === 'uppercase' ? s.toUpperCase() : how === 'lowercase' ? s.toLowerCase() : how === 'capitalize' ? s.replace(/(^|[\s\-–—(“"‘/])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()) : s);
  function font(cs) {
    ruler.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const fams = split(cs.fontFamily).map(f => f.replace(/^["']|["']$/g, ''));
    // The first family that's really there: a stack means nothing to a design tool.
    const real = fams.find(f => { try { return [...doc.fonts].some(x => x.family.replace(/["']/g, '') === f) || has(f); } catch (_) { return false; } }) || fams[0];
    const name = { 'system-ui': 'Segoe UI', '-apple-system': 'SF Pro', 'ui-sans-serif': 'Segoe UI', 'sans-serif': 'Arial', serif: 'Times New Roman', monospace: 'Consolas' };
    return { family: name[real] || real, m: ruler.measureText('Hg') };
  }
  const known = new Map();
  function has(f) {   // is it installed: text is a different width in it than in both fallbacks
    if (known.has(f)) return known.get(f);
    const c = doc.createElement('canvas').getContext('2d'), at = (s) => { c.font = `40px ${s}`; return c.measureText('mmmwwwiiiWQ@01').width; };
    const generic = /^(system-ui|-apple-system|ui-|sans-serif|serif|monospace)/.test(f);
    const yes = f === '-apple-system' ? process.platform === 'darwin' : generic || at(`"${f}", monospace`) !== at('monospace') || at(`"${f}", serif`) !== at('serif');
    known.set(f, yes); return yes;
  }
  function write(lines, cs, fill) {
    const f = font(cs), size = px(cs.fontSize), asc = f.m.fontBoundingBoxAscent, all = asc + f.m.fontBoundingBoxDescent || 1;
    const c = colour(cs.webkitTextFillColor || cs.color), ls = px(cs.letterSpacing);
    if (!fill && !c) return '';
    // An icon font's glyphs mean nothing without the font: those go as a picture.
    if (c && lines.every(l => /^[\ue000-\uf8ff\u{f0000}-\u{10fffd}\s]+$/u.test(l.text))) return lines.map(l => {
      const k = 4, at = ruler.measureText(l.text), pad = size / 2, cv = doc.createElement('canvas'), W = Math.ceil(at.width + pad * 2), H = Math.ceil(l.h + pad * 2);
      cv.width = W * k; cv.height = H * k;
      const x = cv.getContext('2d'); x.scale(k, k); x.font = ruler.font; x.fillStyle = c.hex; x.globalAlpha = c.a; x.fillText(l.text, pad, pad + asc / all * l.h);
      return `<image x="${n(l.x - pad)}" y="${n(l.y - pad)}" width="${W}" height="${H}" href="${cv.toDataURL()}" xlink:href="${cv.toDataURL()}"/>`;
    }).join('');
    const deco = cs.textDecorationLine && cs.textDecorationLine !== 'none' ? ` text-decoration="${esc(cs.textDecorationLine)}"` : '';
    return `<text xml:space="preserve" style="white-space: pre"${fill ? ` fill="${fill}"` : paint('fill', c)} font-family="${esc(f.family)}" font-size="${n(size)}"${cs.fontWeight !== '400' ? ` font-weight="${cs.fontWeight}"` : ''}${cs.fontStyle !== 'normal' ? ' font-style="italic"' : ''}${ls ? ` letter-spacing="${Math.round(ls / size * 1000) / 1000}em"` : ''}${deco}>` +
      lines.map(l => `<tspan x="${n(l.x)}" y="${n(l.y + asc / all * l.h)}">${esc(l.text)}</tspan>`).join('') + '</text>';
  }
  function decorated(el, cs) {   // an underline on a link's parent shows on its words
    let d = cs.textDecorationLine;
    for (let p = el.parentElement; d === 'none' && p && /inline/.test(style(p).display); p = p.parentElement) d = style(p).textDecorationLine;
    return d;
  }
  function text(t, el, cs, fill) {
    const raw = t.data; if (!raw.trim()) return '';
    const range = doc.createRange(), keep = /pre/.test(cs.whiteSpace), lines = [];
    let line = null;
    for (let i = 0; i < raw.length;) {
      const step = raw.codePointAt(i) > 0xffff ? 2 : 1;
      range.setStart(t, i); range.setEnd(t, i + step);
      const ch = raw.slice(i, i + step), rs = range.getClientRects(), r = rs[rs.length - 1]; i += step;
      if (!r || (!r.width && /\s/.test(ch))) continue;    // collapsed
      if (!line || r.top > line.y + line.h * 0.6 || r.bottom < line.y + line.h * 0.4 || r.left < line.right - Math.max(12, line.h)) lines.push(line = { x: r.left, y: r.top, h: r.height, right: r.right, text: '' });
      line.text += keep ? ch : ch.replace(/\s/, ' '); line.right = r.right;
    }
    let end = '';   // text-overflow: ellipsis, cut where the box ends
    if (cs.textOverflow === 'ellipsis' && cs.overflowX !== 'visible' && lines[0]) {
      const edge = el.getBoundingClientRect().right - px(cs.paddingRight) - px(cs.borderRightWidth);
      if (lines[0].right > edge + 1) {
        font(cs); const f = (s) => ruler.measureText(s).width + s.length * px(cs.letterSpacing); let s = casing(lines[0].text, cs.textTransform);
        while (s && lines[0].x + f(s + '…') > edge) s = s.slice(0, -1);
        lines[0].text = s; end = '…';
      }
    }
    const made = lines.map(l => ({ ...l, text: casing(l.text.replace(/ +$/, ''), cs.textTransform) + end })).filter(l => l.text.trim());
    if (!made.length) return '';
    return write(made, { ...pick(cs), textDecorationLine: decorated(el, cs) }, fill);
  }
  const pick = (cs) => ({ fontStyle: cs.fontStyle, fontWeight: cs.fontWeight, fontSize: cs.fontSize, fontFamily: cs.fontFamily, letterSpacing: cs.letterSpacing, color: cs.color, webkitTextFillColor: cs.webkitTextFillColor, textDecorationLine: cs.textDecorationLine });
  // What a form field shows isn't in the document's text.
  function field(el, cs, x, y, w, h) {
    const kind = el.localName === 'input' ? el.type : el.localName;
    if (/^(checkbox|radio)$/.test(kind)) {
      if (cs.appearance === 'none') return '';
      const c = colour(cs.accentColor === 'auto' ? '#0075ff' : cs.accentColor), r = kind === 'radio' ? w / 2 : 2.5, rr = [[r, r], [r, r], [r, r], [r, r]];
      if (!el.checked) return box(x + 0.5, y + 0.5, w - 1, h - 1, rr, ' fill="#ffffff" stroke="#767676"');
      return kind === 'radio' ? box(x + 1, y + 1, w - 2, h - 2, rr, ` fill="#ffffff"${paint('stroke', c)} stroke-width="2"`) + box(x + w / 4, y + h / 4, w / 2, h / 2, rr, paint('fill', c)) : box(x, y, w, h, rr, paint('fill', c)) + `<path d="M${n(x + w * 0.22)} ${n(y + h * 0.52)}L${n(x + w * 0.42)} ${n(y + h * 0.72)}L${n(x + w * 0.78)} ${n(y + h * 0.3)}" fill="none" stroke="#ffffff" stroke-width="${n(w / 8)}"/>`;
    }
    if (/^(range|color|file|hidden|image)$/.test(kind)) { if (kind !== 'hidden') missed.add(`a ${kind} field`); return ''; }
    const value = kind === 'select' ? (el.selectedOptions[0] || {}).text : kind === 'password' ? '•'.repeat(el.value.length) : el.value, s = value || el.placeholder || ''; if (!s) return '';
    const p = value ? cs : style(el, '::placeholder'), from = { ...pick(cs), color: p.color, webkitTextFillColor: p.webkitTextFillColor, fontStyle: p.fontStyle };
    const f = font(cs).m, lh = f.fontBoundingBoxAscent + f.fontBoundingBoxDescent, L = x + px(cs.paddingLeft) + px(cs.borderLeftWidth), R = x + w - px(cs.paddingRight) - px(cs.borderRightWidth);
    const shown = casing(s, cs.textTransform), tw = ruler.measureText(shown).width, left = /right|end/.test(cs.textAlign) ? R - tw : cs.textAlign === 'center' || /^(submit|button|reset)$/.test(kind) ? (L + R - tw) / 2 : L;
    const top = y + px(cs.paddingTop) + px(cs.borderTopWidth), bottom = y + h - px(cs.paddingBottom) - px(cs.borderBottomWidth), gap = cs.lineHeight === 'normal' ? lh : px(cs.lineHeight);
    if (kind !== 'textarea') return write([{ x: left, y: (top + bottom - lh) / 2, h: lh, text: shown }], from, '');
    const lines = [];   // wrapped as it would be
    for (const para of shown.split('\n')) { let l = ''; for (const word of para.split(/(?<= )/)) { if (l && ruler.measureText(l + word.trimEnd()).width > R - L) { lines.push(l); l = ''; } l += word; } lines.push(l); }
    return write(lines.map((t, i) => ({ x: L, y: top + i * gap + (gap - lh) / 2, h: lh, text: t })).filter(l => l.text.trim() && l.y < bottom), from, '');
  }

  // ── An <svg>: its shapes as they are, with the colors and widths CSS gave them ──
  function vector(el) {
    const m = el.getScreenCTM(); if (!m) return '';
    const made = el.cloneNode(true), pre = 'v' + ++ids + '-', from = [el, ...el.querySelectorAll('*')], to = [made, ...made.querySelectorAll('*')];
    from.forEach((a, i) => {
      const b = to[i]; if (i && !a.closest('defs, symbol, clipPath, mask, pattern') && style(a).display === 'none') { b.setAttribute('data-gone', ''); return; }
      if (i && /^(title|desc|metadata|script|style|foreignObject)$/.test(a.localName)) { b.setAttribute('data-gone', ''); return; }
      const cs = style(a), stop = a.localName === 'stop', shape = /^(path|rect|circle|ellipse|line|polyline|polygon|text|tspan|use)$/.test(a.localName);
      SVG_PROPS.forEach(k => b.removeAttribute(k));
      for (const k of SVG_PROPS) {
        if (k.startsWith('stop') !== stop && k !== 'opacity') continue;
        if (!shape && !stop && k !== 'opacity') continue;
        if (k === 'opacity' && !i) continue;   // the box's, added with it
        const v = cs.getPropertyValue(k); if (!v || SVG_FIRST[k] === v) continue;
        if (/^(fill|stroke|stop-color)$/.test(k) && !/^(none|url)/.test(v)) {
          let c = colour(v);
          if (!c && k === 'stop-color') { const m = /[\d.]+[, ]+[\d.]+[, ]+[\d.]+/.exec(v); c = { ...(colour(m && /^rgb/.test(v) ? `rgb(${m[0]})` : '#000')), a: 0 }; }   // see-through, but still a color to fade to
          b.setAttribute(k, c ? c.hex : 'none'); if (c && c.a < 1) { const o = k === 'stop-color' ? 'stop-opacity' : k + '-opacity'; b.setAttribute(o, n(c.a * (parseFloat(cs.getPropertyValue(o)) || 1))); } }
        else if (!b.hasAttribute(k)) b.setAttribute(k, k === 'stroke-width' || k === 'stroke-dashoffset' ? n(px(v)) : k === 'stroke-dasharray' ? v.replace(/px/g, '') : v.replace(/url\("?[^"#)]*#([^")]+)"?\)/g, 'url(#$1)'));
      }
      if (a.localName === 'text' || a.localName === 'tspan') { b.setAttribute('font-family', font(cs).family); b.setAttribute('font-size', n(px(cs.fontSize))); b.setAttribute('font-weight', cs.fontWeight); if (cs.textAnchor !== 'start') b.setAttribute('text-anchor', cs.textAnchor); }
      if (i) for (const { name } of [...b.attributes]) if (/^(class|style|role|tabindex|on.*|aria-.*|data-(?!gone).*|(?!xlink:href$|xml:space$).*:.*)$/.test(name)) b.removeAttribute(name);
    });
    made.querySelectorAll('[data-gone]').forEach(g => g.remove());
    // A <use> of something elsewhere in the page (a sprite) brings it along.
    made.querySelectorAll('use').forEach(u => {
      const id = (u.getAttribute('href') || u.getAttribute('xlink:href') || '').slice(1), t = id && doc.getElementById(id); if (!t) return;
      const g = doc.createElementNS('http://www.w3.org/2000/svg', 'g'); let move = `translate(${px(u.getAttribute('x'))} ${px(u.getAttribute('y'))})`;
      if (t.localName === 'symbol' && t.hasAttribute('viewBox')) { const vb = t.getAttribute('viewBox').trim().split(/[\s,]+/).map(Number), W = px(u.getAttribute('width')) || (el.viewBox.baseVal && el.viewBox.baseVal.width) || vb[2], H = px(u.getAttribute('height')) || (el.viewBox.baseVal && el.viewBox.baseVal.height) || vb[3], k = Math.min(W / vb[2], H / vb[3]); move += ` scale(${n(k)}) translate(${-vb[0]} ${-vb[1]})`; }
      for (const a of [...u.attributes]) if (!/^(x|y|width|height|href|xlink:href|id)$/.test(a.name)) g.setAttribute(a.name, a.value);
      g.setAttribute('transform', `${u.getAttribute('transform') || ''} ${move}`.trim());
      const inner = t.cloneNode(true); inner.removeAttribute('id');
      if (t.localName === 'symbol') g.append(...inner.childNodes); else g.append(inner);
      const cur = colour(style(el).color); if (cur) g.querySelectorAll('*').forEach(x => ['fill', 'stroke'].forEach(k => { if (x.getAttribute(k) === 'currentColor') x.setAttribute(k, cur.hex); }));
      u.replaceWith(g);
    });
    let s = [...made.childNodes].map(c => (c.nodeType === 1 ? new XMLSerializer().serializeToString(c) : '')).join('').replace(/ xmlns="http:\/\/www\.w3\.org\/2000\/svg"/g, '');
    s = s.replace(/\bid="([^"]+)"/g, `id="${pre}$1"`).replace(/url\((?:"|&quot;)?#([^")&]+)(?:"|&quot;)?\)/g, `url(#${pre}$1)`).replace(/href="#([^"]+)"/g, `href="#${pre}$1"`);
    return s.trim() ? `<g transform="matrix(${[m.a, m.b, m.c, m.d].map(v => Math.round(v * 1e5) / 1e5).join(' ')} ${n(m.e)} ${n(m.f)})">${s}</g>` : '';
  }

  // ── An element and what's in it ──
  const inlineText = (el) => [...el.childNodes].some(c => c.nodeType === 3 && c.data.trim());
  // counter(name, style), counted through the page up to here.
  function counter(el, own, call) {
    const [name, how = 'decimal'] = split(call.slice(8, -1)); let v = 0;
    const step = (cs) => { for (const [k, set] of [['counterReset', true], ['counterSet', true], ['counterIncrement', false]]) { const a = (cs[k] || '').split(' '), i = a.indexOf(name); if (i >= 0) v = set ? parseInt(a[i + 1], 10) || 0 : v + (parseInt(a[i + 1], 10) || 0); } };
    for (const e of doc.querySelectorAll('*')) { step(style(e)); if (e !== el) for (const q of ['::before', '::after']) { const cs = style(e, q); if (cs.content !== 'none' && cs.content !== 'normal') step(cs); } else { step(own); break; } }
    return how === 'decimal-leading-zero' ? String(v).padStart(2, '0') : /lower-(alpha|latin)/.test(how) ? String.fromCharCode(96 + v) : /upper-(alpha|latin)/.test(how) ? String.fromCharCode(64 + v) : String(v);
  }
  async function pseudo(el, which) {
    const cs = style(el, '::' + which), c = cs.content;
    if (c === 'none' || c === 'normal' || cs.display === 'none') return '';
    const s = doc.createElement('span'), words = [];
    for (const p of split(c.replace(/ \/ .*$/, ''), ' ')) { if (/^["']/.test(p)) words.push(p.slice(1, -1).replace(/\\([0-9a-f]{1,6}) ?/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/\\(.)/g, '$1')); else if (/^url\(/.test(p)) { const im = doc.createElement('img'); im.src = /^url\("?([\s\S]*?)"?\)$/.exec(p)[1]; s.append(im); await im.decode().catch(() => {}); } else if (/^counter\(/.test(p)) words.push(counter(el, cs, p)); else missed.add('generated text'); }
    if (words.length) s.append(words.join(''));
    // Its style is fixed before it's put in: rules like :first-child may stop applying to the rest.
    let css = ''; for (const k of cs) if (!/^(content|animation|transition|inline-size|block-size|perspective-origin|transform-origin)/.test(k)) css += `${k}: ${cs.getPropertyValue(k)} !important;`;
    s.setAttribute('style', css); s.setAttribute('data-gx', which);
    el.setAttribute('data-gx-' + which, '');
    which === 'before' ? el.prepend(s) : el.append(s);
    const out = await draw(s, which);
    s.remove(); el.removeAttribute('data-gx-' + which);
    return out;
  }
  function marker(el, cs) {
    if (cs.display !== 'list-item' || cs.listStyleType === 'none') return '';
    const r = doc.createRange(); r.selectNodeContents(el);
    const first = r.getClientRects()[0]; if (!first) return '';
    const size = px(cs.fontSize), mc = { ...pick(cs), color: style(el, '::marker').color, webkitTextFillColor: '' };
    if (/disc|circle|square/.test(cs.listStyleType)) { const d = size * 0.35, x = el.getBoundingClientRect().left - size * 0.85, y = first.top + first.height / 2 - d / 2 + size * 0.05, c = colour(mc.color), rr = cs.listStyleType === 'square' ? 0 : d / 2; return box(x, y, d, d, [[rr, rr], [rr, rr], [rr, rr], [rr, rr]], cs.listStyleType === 'circle' ? ` fill="none"${paint('stroke', c)}` : paint('fill', c)); }
    const at = el.hasAttribute('value') ? el.value : [...el.parentElement.children].filter(c => c.localName === 'li').indexOf(el) + (el.parentElement.start || 1), abc = String.fromCharCode(96 + ((at - 1) % 26) + 1);
    const s = (/lower-(alpha|latin)/.test(cs.listStyleType) ? abc : /upper-(alpha|latin)/.test(cs.listStyleType) ? abc.toUpperCase() : String(at)) + '. ';
    font(cs); return write([{ x: el.getBoundingClientRect().left - ruler.measureText(s).width, y: first.top, h: first.height, text: s.trim() }], mc, '');
  }
  async function draw(el, label = '') {
    if (/^(script|style|template|noscript|head|link|meta|title|br|wbr|source|track|option|optgroup|datalist)$/.test(el.localName)) return '';
    const cs = style(el); if (cs.display === 'none' || +cs.opacity === 0) return '';
    // Turned and scaled things are measured straight, then turned as a group.
    let turn = '';
    if (cs.display !== 'inline' && (cs.transform !== 'none' || cs.rotate !== 'none' || cs.scale !== 'none' || cs.translate !== 'none')) {
      const [ox, oy] = cs.transformOrigin.split(' ').map(px), b = el.offsetWidth === undefined ? [0, 0] : [el.offsetWidth, el.offsetHeight], t = (v, s) => (v && v.endsWith('%') ? px(v) / 100 * s : px(v));
      const [tx, ty] = cs.translate === 'none' ? [] : cs.translate.split(' '), [sx, sy = sx] = cs.scale === 'none' ? [1] : cs.scale.split(' ').map(Number), an = cs.rotate === 'none' ? 0 : parseFloat(cs.rotate.split(' ').pop());
      const m = new DOMMatrix().translate(t(tx, b[0]), t(ty, b[1])).rotate(an).scale(sx, sy).multiply(new DOMMatrix(cs.transform === 'none' ? '' : cs.transform));
      if (!m.is2D) missed.add('a 3D turn');
      for (const k of ['transform', 'rotate', 'scale', 'translate']) el.style.setProperty(k, 'none', 'important');
      const r0 = el.getBoundingClientRect(), X = r0.left + ox, Y = r0.top + oy, f = new DOMMatrix().translate(X, Y).multiply(m).translate(-X, -Y);
      turn = Math.abs(f.a - 1) + Math.abs(f.b) + Math.abs(f.c) + Math.abs(f.d - 1) + Math.abs(f.e) + Math.abs(f.f) < 1e-3 ? '' : `matrix(${[f.a, f.b, f.c, f.d].map(v => Math.round(v * 1e5) / 1e5).join(' ')} ${n(f.e)} ${n(f.f)})`;
    }
    const seen = cs.visibility === 'visible', rect = el.getBoundingClientRect(), x = rect.left, y = rect.top, w = rect.width, h = rect.height;
    const root = el === doc.body || el === doc.documentElement, r = radii(cs, w, h);
    let own = '', fill = '', kids = '';
    if (/blur|brightness|contrast|grayscale|hue|invert|saturate|sepia/.test(cs.filter)) missed.add('a filter');
    if (cs.backdropFilter && cs.backdropFilter !== 'none') missed.add('a blur behind glass');
    if (cs.maskImage && cs.maskImage !== 'none') missed.add('a mask');
    const isSvg = el.localName === 'svg';
    if (/\btext\b/.test(cs.backgroundClip)) { const g = split(cs.backgroundImage)[0]; fill = /gradient/.test(g) ? gradient(g, x, y, w, h) : (colour(cs.backgroundColor) || {}).hex || ''; }
    if (seen && w && h && cs.display !== 'contents') {
      // An inline box that wraps is one box per line.
      const boxes = cs.display === 'inline' ? [...el.getClientRects()] : [rect];
      const bl = px(cs.borderLeftWidth), br = px(cs.borderRightWidth), bt = px(cs.borderTopWidth), bb = px(cs.borderBottomWidth);
      for (const b of boxes) {
        const rr = boxes.length > 1 ? radii(cs, b.width, b.height) : r;
        for (const s of shadows(cs).reverse()) own += shadow(s, b.left, b.top, b.width, b.height, rr);
        if (!(root && path === null) && !/\btext\b/.test(cs.backgroundClip)) own += await background(cs, b.left, b.top, b.width, b.height, rr, [bl, br], [bt, bb]);
        own += borders(cs, b.left, b.top, b.width, b.height, rr);
      }
      if (cs.outlineStyle !== 'none' && px(cs.outlineWidth) && colour(cs.outlineColor)) { const o = px(cs.outlineOffset) + px(cs.outlineWidth) / 2; own += box(x - o, y - o, w + o * 2, h + o * 2, r.map(([a, b]) => (a ? [a + o, b + o] : [0, 0])), ` fill="none"${paint('stroke', colour(cs.outlineColor))} stroke-width="${n(px(cs.outlineWidth))}"${cs.outlineStyle === 'dashed' ? ' stroke-dasharray="5 4"' : ''}`); }
      const pl = x + bl + px(cs.paddingLeft), pt = y + bt + px(cs.paddingTop), pw = w - bl - br - px(cs.paddingLeft) - px(cs.paddingRight), ph = h - bt - bb - px(cs.paddingTop) - px(cs.paddingBottom);
      if (el.localName === 'img' && el.currentSrc) {
        const nat = await size(el.currentSrc);
        if (nat) {
          const [nw, nh] = [nat[0] || pw, nat[1] || ph], fit = cs.objectFit, k = fit === 'cover' ? Math.max(pw / nw, ph / nh) : fit === 'none' ? 1 : Math.min(pw / nw, ph / nh, fit === 'scale-down' ? 1 : Infinity);
          const iw = fit === 'fill' ? pw : nw * k, ih = fit === 'fill' ? ph : nh * k, [ox, oy] = cs.objectPosition.split(' '), off = (v, free) => (v.endsWith('%') ? px(v) / 100 * free : px(v));
          const round = r.some(c => c[0]), over = iw > pw + 0.5 || ih > ph + 0.5;
          own += await place(el.currentSrc, { x: pl + off(ox, pw - iw), y: pt + off(oy, ph - ih), w: iw, h: ih }, round || over ? box(pl, pt, pw, ph, inset(r, pt - y, x + w - pl - pw, y + h - pt - ph, pl - x), '') : '');
        }
      } else if (isSvg) kids += vector(el);
      else if (/^(input|textarea|select)$/.test(el.localName)) own += field(el, cs, x, y, w, h);
      else if (/^(video|canvas|iframe|object|embed)$/.test(el.localName)) { if (el.poster) own += await place(el.poster, { x: pl, y: pt, w: pw, h: ph }, box(pl, pt, pw, ph, r, '')); else missed.add(`a ${el.localName}`); }
      own += marker(el, cs);
    }
    if (!isSvg && !/^(input|textarea|select|img|video|canvas|iframe|object|embed)$/.test(el.localName)) {
      const parts = [], level = (c) => { const k = style(c), z = parseInt(k.zIndex, 10); return k.position === 'static' && isNaN(z) ? 0 : (isNaN(z) ? 0 : z) + 0.5; };
      const before = await pseudo(el, 'before'); if (before) parts.push([0, before]);
      for (const c of [...el.childNodes]) {
        if (c.nodeType === 3) { if (seen) { const t = text(c, el, cs, fill); if (t) parts.push([0.1, t]); } }
        else if (c.nodeType === 1) { const z = level(c), t = await draw(c); if (t) parts.push([z, t]); }
      }
      const after = await pseudo(el, 'after'); if (after) parts.push([0.2, after]);
      parts.sort((a, b) => a[0] - b[0]);
      const behind = parts.filter(p => p[0] < 0).map(p => p[1]).join('');
      kids += parts.filter(p => p[0] >= 0).map(p => p[1]).join('');
      if (behind) own += behind;
      if (kids && !root && /hidden|clip|auto|scroll/.test(cs.overflowX + cs.overflowY)) {
        const spills = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 || (r.some(c => c[0] > 1) && el.firstElementChild);
        if (spills) { const bl = px(cs.borderLeftWidth), br = px(cs.borderRightWidth), bt = px(cs.borderTopWidth), bb = px(cs.borderBottomWidth); kids = `<g clip-path="url(#${def((id) => `<clipPath id="${id}">${box(x + bl, y + bt, w - bl - br, h - bt - bb, inset(r, bt, br, bb, bl), '')}</clipPath>`)})">${kids}</g>`; }
      }
    }
    const all = own + kids; if (!all) return '';
    const attrs = (+cs.opacity < 1 ? ` opacity="${n(+cs.opacity)}"` : '') + (turn ? ` transform="${turn}"` : '') + (cs.mixBlendMode !== 'normal' ? ` style="mix-blend-mode: ${cs.mixBlendMode}"` : '');
    // One thing on its own needs no group around it.
    if (!attrs && !root && (all.match(/<(g|rect|path|text|image|line)\b/g) || []).length === 1) return /^<\w+ id=/.test(all) ? all : all.replace(/^<(\w+)/, `<$1 id="${esc(named(label || labelOf(el)))}"`);
    return `<g id="${esc(named(label || labelOf(el)))}"${attrs}>${all}</g>`;
  }
  // Layer names come from ids, which have to differ.
  const names = new Map();
  function named(s) { s = s.replace(/\s+/g, ' ').trim() || 'layer'; const c = names.get(s) || 0; names.set(s, c + 1); return c ? `${s}_${c + 1}` : s; }

  try {
    const target = path === null ? doc.body : atPath(doc, path, tag);
    if (!target) throw new Error('That element isn’t there any more.');
    let body = '', at = { left: 0, top: 0, width: w, height: h };
    if (path === null) {
      // The page's own background covers the artboard, whichever of the two it's on.
      const none = [[0, 0], [0, 0], [0, 0], [0, 0]], hs = style(doc.documentElement), has = colour(hs.backgroundColor) || hs.backgroundImage !== 'none';
      body = box(0, 0, w, h, none, ' id="background" fill="#ffffff"') + (await background(has ? hs : style(doc.body), 0, 0, w, h, none, [0, 0], [0, 0]));
    }
    const drawn = await draw(target, path === null ? 'content' : '');
    if (path !== null) at = target.getBoundingClientRect();
    if (path !== null && !drawn) throw new Error('There’s nothing to copy there.');
    const X = n(at.left), Y = n(at.top), W = n(Math.max(1, at.width)), H = n(Math.max(1, at.height));
    const svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">\n<g id="${esc(named(name || 'Artboard'))}"${+X || +Y ? ` transform="translate(${-X} ${-Y})"` : ` clip-path="url(#${def((id) => `<clipPath id="${id}"><rect width="${W}" height="${H}"/></clipPath>`)})"`}>\n${body}${drawn}\n</g>\n${defs.length ? `<defs>${defs.join('')}</defs>\n` : ''}</svg>\n`;
    return { svg, missed: [...missed] };
  } finally { copy.close(); }
}

// ── One HTML file with everything in it ──
async function oneFile(html, baseUrl, readFile) {
  const doc = new DOMParser().parseFromString(html, 'text/html'), missed = new Set(), had = new Map();
  const data = (url) => { if (!had.has(url)) had.set(url, asData(url, readFile).catch(() => { missed.add(url); return ''; })); return had.get(url); };
  const full = (u, from) => { try { return new URL(u, from).href; } catch (_) { return ''; } };
  const css = async (text, from) => {
    const re = /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?([^;]*);|url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]+))\s*\)/g; let out = '', at = 0;
    for (const m of text.matchAll(re)) {
      out += text.slice(at, m.index); at = m.index + m[0].length;
      const u = m[1] || m[3] || m[4] || m[5] || '';
      if (!u || /^(data:|#)/i.test(u)) { out += m[0]; continue; }
      const url = full(u, from), d = await data(url);
      if (!d) out += m[0];
      else if (m[1]) { const t = await css(svgText(d), url), media = m[2].trim(); out += media ? `@media ${media} {\n${t}\n}` : t; }
      else out += `url("${d}${/^data:image\/svg/i.test(d) && url.includes('#') ? url.slice(url.indexOf('#')) : ''}")`;
    }
    return out + text.slice(at);
  };
  for (const l of doc.querySelectorAll('link[rel~="stylesheet"][href]')) {
    const url = full(l.getAttribute('href'), baseUrl), d = await data(url); if (!d) continue;
    const s = doc.createElement('style'); s.textContent = (await css(svgText(d), url)).replace(/<\/style/gi, '<\\/style'); if (l.media) s.media = l.media; l.replaceWith(s);
  }
  for (const s of doc.querySelectorAll('style')) if (/url\(|@import/.test(s.textContent)) { const t = await css(s.textContent, baseUrl); if (t !== s.textContent) s.textContent = t; }
  for (const e of doc.querySelectorAll('[style*="url("]')) e.setAttribute('style', await css(e.getAttribute('style'), baseUrl));
  for (const e of doc.querySelectorAll('img[srcset], source[srcset]')) { if (e.localName === 'source') e.remove(); else e.removeAttribute('srcset'); }
  for (const [q, a] of [['img[src], input[src], video[src], audio[src]', 'src'], ['[poster]', 'poster'], ['image[href]', 'href'], ['link[rel~="icon"][href]', 'href']])
    for (const e of doc.querySelectorAll(q)) { const u = e.getAttribute(a); if (!u || /^(data:|#)/i.test(u)) continue; const d = await data(full(u, baseUrl)); if (d) e.setAttribute(a, d); }
  return { html: '<!doctype html>\n' + doc.documentElement.outerHTML + '\n', missed: [...missed] };
}

module.exports = { toSvg, oneFile, reader, STILL };
