// Runs in the browsed page: a still of it as HTML, for the design canvas (src/design/store.js).
// The page as it stands now, scripts gone, its styles gathered into one sheet, and its images and
// fonts fetched (from inside the page, so a dev server or a signed-in site gives them up).
// → { title, width, height, html, css, files: [{ name, b64 }], missed }

function capturePage(MAX_BYTES) {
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

    // The markup, with what the live page holds outside it: canvases, typed values, scroll.
    const live = document.documentElement, copy = live.cloneNode(true);
    const a = live.querySelectorAll('*'), b = copy.querySelectorAll('*');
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

    const height = Math.max(vh, Math.min(8000, Math.ceil(Math.max(live.scrollHeight, document.body ? document.body.scrollHeight : 0))));
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const head = copy.querySelector('head') || copy.insertBefore(document.createElement('head'), copy.firstChild);
    head.querySelectorAll('title, meta').forEach(n => n.remove());
    head.insertAdjacentHTML('afterbegin', `\n<meta charset="utf-8">\n<title>${esc(document.title || location.host)}</title>\n<meta name="artboard" content="width=${vw},height=${height}">\n<meta name="gamut-source" content="${esc(location.href.split('#')[0].slice(0, 500))}">\n`
      + [...new Set(links)].filter(Boolean).map(l => `<link rel="stylesheet" href="${esc(l)}">\n`).join('') + '<link rel="stylesheet" href="GAMUT-ASSETS/page.css">\n');
    return { title: document.title || location.host, width: vw, height, html: '<!doctype html>\n' + copy.outerHTML, css: fixVh(css), files, missed };
  })();
}

const getCaptureScript = () => `(${capturePage})(${24 * 1024 * 1024})`;
module.exports = { getCaptureScript };
