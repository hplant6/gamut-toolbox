// Runs in the browsed page: a still of it as HTML, for the design canvas (src/design/store.js).
// The page as it stands now, scripts gone, its styles gathered into one sheet, and its images and
// fonts fetched (from inside the page, so a dev server or a signed-in site gives them up).
// → { title, width, height, html, css, files: [{ name, b64 }], missed }
// With STORY, in a Storybook story's frame: just the component, with the styles it uses
// fenced off so they touch nothing else on the artboard, and nothing there touches it.

function capturePage(MAX_BYTES, STORY) {
  return (async () => {
    const abs = (u, base) => { try { return new URL(u, base || document.baseURI).href; } catch (_) { return ''; } };
    const vw = innerWidth, vh = innerHeight;
    const files = [], names = new Map();
    let bytes = 0, missed = 0;
    const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/avif': 'avif', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/x-icon': 'ico', 'font/woff2': 'woff2', 'font/woff': 'woff', 'font/ttf': 'ttf', 'font/otf': 'otf' };
    const b64 = (buf) => { let s = ''; const a = new Uint8Array(buf); for (let i = 0; i < a.length; i += 32768) s += String.fromCharCode.apply(null, a.subarray(i, i + 32768)); return btoa(s); };
    // A file's name in assets/, or its full address when it can't be had.
    const grab = (url) => {
      if (!url || /^(data|about|javascript):/i.test(url)) return Promise.resolve(url);
      const key = url.split('#')[0], hash = url.slice(key.length);
      if (!names.has(key)) names.set(key, (async () => {
        try {
          const r = await fetch(key, { signal: AbortSignal.timeout(8000) });
          if (!r.ok) throw 0;
          const type = (r.headers.get('content-type') || '').split(';')[0].trim();
          const ext = EXT[type] || (key.split('?')[0].match(/\.(png|jpe?g|webp|avif|gif|svg|ico|woff2?|ttf|otf)$/i) || [])[1];
          if (!ext) throw 0;
          const buf = await r.arrayBuffer();
          if (bytes + buf.byteLength > MAX_BYTES) throw 0;
          bytes += buf.byteLength;
          const name = `${files.length + 1}.${ext.toLowerCase()}`;
          files.push({ name, b64: b64(buf) });
          return name;
        } catch (_) { missed++; return key; }
      })());
      return names.get(key).then(n => n + hash);
    };
    const inAssets = (n) => (/^[\w-]+\.\w+(#|$)/.test(n) ? 'GAMUT-ASSETS/' + n : n);
    const replaceAsync = async (s, re, fn) => {
      const found = [...s.matchAll(re)], done = await Promise.all(found.map(fn));
      let out = '', at = 0;
      found.forEach((m, i) => { out += s.slice(at, m.index) + done[i]; at = m.index + m[0].length; });
      return out + s.slice(at);
    };
    // Viewport heights as they are now: the artboard is as tall as the page, so 100vh would be too.
    const fixVh = (css) => css.replace(/(-?\d*\.?\d+)[dsl]?vh\b/g, (_, n) => +(n * vh / 100).toFixed(2) + 'px');
    const urls = (css, base, where) => replaceAsync(css, /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"']*))\s*\)/g, async (m) => {
      const u = m[1] ?? m[2] ?? m[3] ?? '';
      if (!u || u[0] === '#' || /^data:/i.test(u)) return m[0];
      const n = await grab(abs(u, base));
      return `url("${where === 'css' ? n : inAssets(n)}")`;
    });

    if (STORY) return component();

    // Styles: every sheet the page lets us read, in order; the others stay linked.
    const links = [];
    let css = '';
    const sheetText = async (sheet, base) => {
      let out = '';
      for (const r of sheet.cssRules) {
        if (r.type === 3 && r.styleSheet) { try { out += await sheetText(r.styleSheet, r.styleSheet.href || base); } catch (_) { links.push(abs(r.href, base)); } }
        else out += r.cssText + '\n';
      }
      return urls(out, base, 'css');
    };
    for (const s of [...document.styleSheets, ...(document.adoptedStyleSheets || [])]) {
      if (s.disabled) continue;
      const media = s.media && s.media.mediaText;
      try { const t = await sheetText(s, s.href || document.baseURI); css += media && media !== 'all' ? `@media ${media} {\n${t}}\n` : t; }
      catch (_) { if (s.href) links.push(s.href); }
    }

    const live = document.documentElement, copy = await still(live);

    const height = Math.max(vh, Math.min(8000, Math.ceil(Math.max(live.scrollHeight, document.body ? document.body.scrollHeight : 0))));
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const head = copy.querySelector('head') || copy.insertBefore(document.createElement('head'), copy.firstChild);
    head.querySelectorAll('title, meta').forEach(n => n.remove());
    head.insertAdjacentHTML('afterbegin', `\n<meta charset="utf-8">\n<title>${esc(document.title || location.host)}</title>\n<meta name="artboard" content="width=${vw},height=${height}">\n<meta name="gamut-source" content="${esc(location.href.split('#')[0].slice(0, 500))}">\n`
      + [...new Set(links)].filter(Boolean).map(l => `<link rel="stylesheet" href="${esc(l)}">\n`).join('') + '<link rel="stylesheet" href="GAMUT-ASSETS/page.css">\n');
    return { title: document.title || location.host, width: vw, height, html: '<!doctype html>\n' + copy.outerHTML, css: fixVh(css), files, missed };

    // The markup, with what the live page holds outside it: canvases, typed values, scroll.
    async function still(live) {
      const copy = live.cloneNode(true), box = document.createDocumentFragment();
      box.append(copy);
      const a = [live, ...live.querySelectorAll('*')], b = [copy, ...copy.querySelectorAll('*')];
      const drop = [];
      for (let i = 0; i < a.length; i++) {
        const from = a[i], to = b[i], tag = from.localName;
        if (/^(script|noscript|template|base|iframe|object|embed|link|style)$/.test(tag) && !(tag === 'style' && from.closest('svg'))) {
          if (tag === 'iframe') { const d = document.createElement('div'); d.setAttribute('style', `width:${from.offsetWidth}px;height:${from.offsetHeight}px;background:#8883`); to.replaceWith(d); } else drop.push(to);
          continue;
        }
        if (tag === 'meta' && from.httpEquiv) { drop.push(to); continue; }
        if (/^(__cathode|cathode-|gamut-)/.test(from.id)) { drop.push(to); continue; }   // Gamut's own overlays
        for (const at of [...to.attributes]) if (/^on/i.test(at.name)) to.removeAttribute(at.name);
        if (tag === 'canvas') { try { const img = document.createElement('img'); img.src = from.toDataURL('image/webp', 0.9); for (const at of to.attributes) if (at.name !== 'width' && at.name !== 'height') img.setAttribute(at.name, at.value); img.style.width = from.offsetWidth + 'px'; img.style.height = from.offsetHeight + 'px'; to.replaceWith(img); } catch (_) {} continue; }
        if (tag === 'img') {
          to.removeAttribute('srcset'); to.removeAttribute('sizes'); to.removeAttribute('loading');
          if (from.currentSrc || from.src) to.setAttribute('src', inAssets(await grab(from.currentSrc || from.src)));
        } else if (tag === 'source') { drop.push(to); continue; }
        else if (tag === 'video') { if (from.poster) to.setAttribute('poster', inAssets(await grab(from.poster))); to.removeAttribute('src'); to.removeAttribute('autoplay'); }
        else if (tag === 'input') { if (from.type === 'password') to.removeAttribute('value'); else if (/^(checkbox|radio)$/.test(from.type)) to.toggleAttribute('checked', from.checked); else if (from.type !== 'file') to.setAttribute('value', from.value); }
        else if (tag === 'textarea') to.textContent = from.value;
        else if (tag === 'option') to.toggleAttribute('selected', from.selected);
        else if (tag === 'a' && from.getAttribute('href')) to.setAttribute('href', from.href);
        else if (tag === 'use') { const h = from.getAttribute('href') || from.getAttribute('xlink:href'); if (h && h[0] !== '#') to.setAttribute('href', inAssets(await grab(abs(h)))); }
        const st = to.getAttribute('style');
        if (st) to.setAttribute('style', fixVh(await urls(st, document.baseURI, 'html')));
      }
      drop.forEach(n => n.remove());
      return box.firstElementChild || copy;
    }

    // ── One component ──
    async function component() {
      const root = document.querySelector('#storybook-root') || document.querySelector('#root');
      const seen = (n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      let parts = root ? [...root.children].filter(n => !/^(script|style|link|template)$/.test(n.localName)) : [];
      if (!parts.some(n => seen(n) || [...n.querySelectorAll('*')].some(seen))) parts = [...document.body.children].filter(n => n !== root && !/^(script|style|link|template)$/.test(n.localName) && !/^(sb-|storybook-)/.test(n.id + n.className) && seen(n));   // a dialog, drawn outside the root
      if (!parts.length) throw new Error('That story doesn’t draw anything to place.');
      const all = parts.flatMap(p => [p, ...p.querySelectorAll('*')]);
      const inStory = (sel) => parts.some(p => p.matches(sel) || p.querySelector(sel));

      // Cascade layers become specificity: a later layer carries one more id than the one before,
      // and what's in no layer the most. So the component keeps its own order among rules that
      // aren't layered on the artboard.
      const tree = { kids: new Map() }; let anon = 0;
      const layerAt = (base, name) => String(name || ' ' + ++anon).split('.').reduce((n, k) => { if (!n.kids.has(k)) n.kids.set(k, { kids: new Map() }); return n.kids.get(k); }, base);
      const of = new Map();   // layer rule → its node
      const sheets = [...document.styleSheets, ...(document.adoptedStyleSheets || [])].filter(s => !s.disabled);
      const rulesOf = (s) => { try { return [...s.cssRules]; } catch (_) { return []; } };
      const survey = (rules, at) => { for (const r of rules) {
        if (r.nameList) r.nameList.forEach(n => layerAt(at, n));
        else if (r.type === 3) { const n = r.layerName == null ? at : layerAt(at, r.layerName); of.set(r, n); if (r.styleSheet) survey(rulesOf(r.styleSheet), n); }
        else if (window.CSSLayerBlockRule && r instanceof CSSLayerBlockRule) { const n = layerAt(at, r.name); of.set(r, n); survey(r.cssRules, n); }
        else if (r.cssRules && r.type !== 1) survey(r.cssRules, at);
      } };
      sheets.forEach(s => survey(rulesOf(s), tree));
      let level = 0; (function number(n) { n.kids.forEach(number); n.level = ++level; })(tree);

      const split = (s) => { const out = []; let d = 0, at = 0; for (let i = 0; i < s.length; i++) { if (s[i] === '\\') i++; else if (s[i] === '(' || s[i] === '[') d++; else if (s[i] === ')' || s[i] === ']') d--; else if (s[i] === ',' && !d) { out.push(s.slice(at, i)); at = i + 1; } } out.push(s.slice(at)); return out.map(x => x.trim()); };
      const STATE = /(?<!\\)::[\w-]+(\([^()]*\))?|(?<!\\):(hover|focus|focus-visible|focus-within|active|visited|link|any-link|disabled|enabled|checked|indeterminate|placeholder-shown|target|open|popover-open|valid|invalid|user-valid|user-invalid|read-only|before|after|first-line|first-letter)(?![\w-])/g;
      const applies = (sel) => {
        // A state taken off a name leaves the name; one standing alone (> :hover) leaves anything.
        const off = (m, ...rest) => (/[\w\-\])*\\]/.test(rest.at(-1)[rest.at(-2) - 1] || ' ') ? '' : '*');
        let s = sel.replace(/:not\(\s*:[\w-]+\s*\)/g, off).replace(STATE, off).trim();
        if (!s || /[>+~]$/.test(s)) s += '*';
        try { return inStory(s); } catch (_) { return false; }
      };
      const outer = new Set();   // what rules ask of the page around the component, to carry with it
      const hostClasses = [...document.documentElement.classList, ...document.body.classList, ...(root ? root.classList : [])].filter(c => !/^sb-/.test(c));
      const fence = (sel, lvl) => {
        let s = sel.replace(/(^|[\s>+~])(html|body|:root|:host|#storybook-root|#root)(?![\w-])/g, '$1:scope').replace(/:scope(?:[^\s>+~]*)(?:\s*>\s*|\s+)(?=:scope)/g, '');
        hostClasses.forEach(c => { if (s.includes('.' + CSS.escape(c))) outer.add('.' + c); });
        for (const [, k] of s.matchAll(/\[(data-[\w-]+)/g)) if (document.documentElement.hasAttribute(k) || document.body.hasAttribute(k)) outer.add(k);
        // Naming :scope lets the rest of a selector (.dark .btn) match the component's own box.
        const ids = (s.includes(':scope') ? '' : ':where(:scope *)') + ':not(#_)'.repeat(lvl), end = /(::[\w-]+(\([^()]*\))?(:[\w-]+)*|:(before|after|first-line|first-letter))$/.exec(s);
        return end ? s.slice(0, end.index) + ids + end[0] : s + ids;
      };
      const kept = [], faces = [], frames = [], props = [];
      const take = async (rules, at, base) => {
        let out = '';
        for (const r of rules) {
          if (r.type === 1) {
            const sel = split(r.selectorText).filter(applies);
            if (sel.length) out += sel.map(s => fence(s, at.level)).join(', ') + ' ' + await urls(r.cssText.slice(r.cssText.indexOf('{', r.selectorText.length)), base, 'html') + '\n';
          } else if (r.type === 3) { if (r.styleSheet) { const t = await take(rulesOf(r.styleSheet), of.get(r) || at, r.styleSheet.href || base); out += t && r.media && r.media.mediaText ? `@media ${r.media.mediaText} {\n${t}}\n` : t; } }
          else if (r.type === 5) faces.push([r, base]);
          else if (r.type === 7) frames.push(r);
          else if (window.CSSPropertyRule && r instanceof CSSPropertyRule) props.push(r);
          else if (of.has(r)) out += await take(r.cssRules, of.get(r), base);
          else if (r.cssRules) { const t = await take(r.cssRules, at, base); if (t) out += `${r.cssText.slice(0, r.cssText.indexOf('{')).trim()} {\n${t}}\n`; }
        }
        return out;
      };
      for (const s of sheets) { const t = await take(rulesOf(s), tree, s.href || document.baseURI), m = s.media && s.media.mediaText; if (t) kept.push(m && m !== 'all' ? `@media ${m} {\n${t}}\n` : t); }
      let body = kept.join('');

      const html = [];
      for (const p of parts) html.push((await still(p)).outerHTML);
      const markup = html.join('\n');
      // What it got from the page around it: inherited text styles, and the variables it uses.
      const from = getComputedStyle(parts[0].parentElement), given = [];
      for (const k of ['color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-align', 'text-transform', 'direction', '-webkit-font-smoothing']) given.push(`${k}: ${from.getPropertyValue(k)};`);
      const vars = new Set([...(body + markup).matchAll(/var\(\s*(--[\w-]+)/g)].map(m => m[1]));
      for (const v of vars) { const x = from.getPropertyValue(v).trim(); if (x) given.push(`${v}: ${x};`); }
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      if (rem !== 16) body = body.replace(/(-?\d*\.?\d+)rem\b/g, (_, n) => +(n * rem / 16).toFixed(4) + 'rem');
      const families = new Set(all.flatMap(n => getComputedStyle(n).fontFamily.split(',').map(f => f.trim().replace(/^["']|["']$/g, '').toLowerCase())));
      let top = '';
      for (const [r, base] of faces) if (families.has(r.style.getPropertyValue('font-family').replace(/^["']|["']$/g, '').toLowerCase())) top += await urls(r.cssText, base, 'html') + '\n';
      for (const r of frames) if (new RegExp(`(^|[^\\w-])${r.name.replace(/[^\w-]/g, '\\$&')}($|[^\\w-])`).test(body + markup)) top += r.cssText + '\n';
      for (const r of props) if (vars.has(r.name)) top += r.cssText + '\n';

      const rs = all.filter(seen).map(n => n.getBoundingClientRect()).filter(r => r.right > 0 && r.bottom > 0), L = Math.min(...rs.map(r => r.left)), T = Math.min(...rs.map(r => r.top));
      const w = Math.max(...rs.map(r => r.right)) - L, h = Math.max(...rs.map(r => r.bottom)) - T, room = parts[0].parentElement.getBoundingClientRect().width || vw;
      return {
        html: markup, top, given: given.join(' '), body, w: Math.ceil(w), h: Math.ceil(h), full: w > room * 0.9,
        classes: [...outer].filter(x => x[0] === '.').map(x => x.slice(1)), attrs: [...outer].filter(x => x[0] !== '.').map(k => [k, document.documentElement.getAttribute(k) ?? document.body.getAttribute(k)]), files, missed,
      };
    }
  })();
}

const getCaptureScript = ({ story = false } = {}) => `(${capturePage})(${24 * 1024 * 1024}, ${!!story})`;
module.exports = { getCaptureScript };
