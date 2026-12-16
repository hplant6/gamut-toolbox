// A project's design tokens, for the design canvas: the CSS custom properties in its stylesheets.
// Main reads the files (readTokens); the renderer sorts them into colours, sizes… (sorted).

const fsp = require('fs').promises;
const path = require('path');

const CSS_FILE = /\.(css|scss|less|pcss)$/i;
const SKIP_DIR = /^(node_modules|designs|dist|build|out|coverage|vendor|storybook-static|\..*)$/i;
const MAX_FILES = 40, MAX_BYTES = 1024 * 1024, MAX_WALK = 4000;

// → [{ name, value, rank, at }] from one stylesheet. rank: 0 for :root, 1 a light theme, 2 another
// theme. Dark themes and tokens that belong to one component are left out.
const ROOT = /^(:root|html|body|:host|:root,?\s*:host|@theme.*)$/i;
function rankOf(stack) {
  if (!stack.length || stack.some(s => /^@(media|container|keyframes|font-face|property)/i.test(s))) return -1;
  const own = stack.filter(s => !/^@(layer|supports)/i.test(s));
  if (own.length !== 1) return -1;
  const parts = own[0].split(',').map(s => s.trim());
  if (parts.some(p => ROOT.test(p))) return 0;
  if (parts.every(p => /dark|night/i.test(p))) return -1;
  if (parts.some(p => /^(:root|html|body)?(\.light\b|\[data-[\w-]+=["']?(light|default)["']?\])$/i.test(p))) return 1;
  if (parts.some(p => /^(:root|html|body)?(\.theme-[\w-]+|\[data-(theme|mode|color-scheme)[^\]]*\])$/i.test(p))) return 2;
  return -1;
}
function parse(css, file = '') {
  if (!/\.css$/i.test(file)) css = css.replace(/(^|[^:"'(\w])\/\/[^\n]*/g, '$1');
  const out = [], stack = [];
  let buf = '', round = 0;
  const declared = () => {
    const m = /^\s*(--[\w-]+)\s*:\s*([\s\S]+?)\s*(?:!important)?\s*$/.exec(buf); buf = '';
    const rank = m ? rankOf(stack) : -1;
    if (rank >= 0) out.push({ name: m[1], value: m[2].replace(/\s+/g, ' '), rank });
  };
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '/' && css[i + 1] === '*') { const e = css.indexOf('*/', i + 2); if (e < 0) break; i = e + 1; continue; }
    if (c === '"' || c === "'") { let j = i + 1; while (j < css.length && css[j] !== c) j += css[j] === '\\' ? 2 : 1; buf += css.slice(i, j + 1); i = j; continue; }
    if (c === '(') round++; else if (c === ')') round = Math.max(0, round - 1);
    if (round) { buf += c; continue; }
    if (c === '{') { stack.push(buf.trim().replace(/\s+/g, ' ')); buf = ''; }
    else if (c === '}') { declared(); stack.pop(); }
    else if (c === ';') declared();
    else buf += c;
  }
  return out;
}

// One value per name, with what it refers to filled in: an artboard gets `--brand: #1d3557`, not
// a reference to something it doesn't have.
function settle(found) {
  const map = new Map();
  for (const rank of [0, 1, 2]) for (const t of found) if (t.rank === rank && !map.has(t.name)) map.set(t.name, t.value);
  const fill = (v, seen) => {
    for (let n = 0; n < 40; n++) {
      const at = v.lastIndexOf('var('); if (at < 0) return v;   // the innermost first
      const end = v.indexOf(')', at); if (end < 0) return null;
      const [, name, , other] = /^\s*(--[\w-]+)\s*(,\s*([\s\S]*))?$/.exec(v.slice(at + 4, end)) || [];
      if (!name || seen.has(name)) return null;
      const got = map.has(name) ? fill(map.get(name), new Set([...seen, name])) : other;
      if (got == null || got === '') return null;
      v = v.slice(0, at) + got + v.slice(end + 1);
    }
    return null;
  };
  const out = [];
  for (const [name, value] of map) { const v = fill(value, new Set([name])); if (v && v.length < 400 && !/^(initial|inherit|unset)$/.test(v) && !/theme\(|\$\w|#\{|--(alpha|spacing)\(/.test(v)) out.push({ name, value: v }); }
  return out;
}

// The stylesheets worth reading. `git(args)` → { ok, out }: far quicker than walking a big repo.
async function stylesheets(dir, git) {
  const r = await git(['grep', '-lI', '--untracked', '-E', '(^|[{;])[[:space:]]*--[A-Za-z]|@font-face', '--', '*.css', '*.scss', '*.less', '*.pcss', ':!designs', ':!*.min.css']);
  if (!r.ok && /^fatal|not recognized|ENOENT/im.test(r.err || '')) return walk(dir);   // not a repo; nothing found is just empty
  const own = (f) => (/(^|\/)(public|static)\//.test(f) ? 1 : 0);   // sources before what the site copies out
  return r.out.split('\n').map(f => f.trim()).filter(Boolean).sort((a, b) => own(a) - own(b)).filter(f => !f.split('/').slice(0, -1).some(s => SKIP_DIR.test(s) && s !== '.storybook')).map(f => path.join(dir, f));
}
async function walk(dir) {
  const out = [], todo = [dir];
  for (let n = 0; todo.length && n < MAX_WALK; n++) {
    const d = todo.shift();
    for (const e of await fsp.readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory()) { if (!SKIP_DIR.test(e.name)) todo.push(path.join(d, e.name)); }
      else if (CSS_FILE.test(e.name) && !/\.min\.css$/i.test(e.name)) out.push(path.join(d, e.name));
    }
  }
  return out;
}

const FACE = /@font-face\s*\{([^}]*)\}/gi;
const faceOf = (body, k) => ((new RegExp(`(?:^|[;{\\s])${k}\\s*:\\s*([^;]+)`, 'i').exec(body) || [])[1] || '').trim();
// → { tokens: [{ name, value }], fonts: [{ family, faces: [{ css, file, url }] }] }
async function readTokens(dir, git) {
  const files = await stylesheets(dir, git), read = [], fonts = new Map();
  for (const f of files.slice(0, 400)) {
    try { if ((await fsp.stat(f)).size > MAX_BYTES) continue; read.push({ f, css: await fsp.readFile(f, 'utf8') }); } catch (_) {}
    if (read.length >= 150) break;
  }
  const sheets = read.map(({ f, css }) => ({ f, css, list: parse(css, f) })).sort((a, b) => b.list.length - a.list.length);   // the theme file, before a page's few
  for (const { f, css } of sheets) for (const [, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(FACE)) {
    const family = faceOf(body, 'font-family').replace(/^["']|["']$/g, '');
    const urls = [...body.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)].map(m => m[1].split(/[?#]/)[0]);
    const url = urls.find(u => /\.woff2$/i.test(u)) || urls.find(u => /\.(woff|ttf|otf)$/i.test(u));
    if (!family || !url || /^(https?:|data:|\/\/)/i.test(url)) continue;
    const css2 = ['font-weight', 'font-style', 'font-stretch', 'unicode-range'].map(k => [k, faceOf(body, k)]).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('; ');
    if (!fonts.has(family)) fonts.set(family, []);
    const faces = fonts.get(family);
    if (faces.length < 12 && !faces.some(x => x.url === url && x.css === css2)) faces.push({ css: css2, file: f, url });
  }
  return { tokens: settle(sheets.slice(0, MAX_FILES).flatMap(s => s.list)), fonts: [...fonts].map(([family, faces]) => ({ family, faces })) };
}
// A font's files: next to the stylesheet, or under a folder the site serves as its root.
async function fontFile(dir, face) {
  const inside = (p) => { const r = path.relative(dir, p); return r && !r.startsWith('..') && !path.isAbsolute(r); };
  const tries = [];
  if (face.url.startsWith('/')) for (let d = path.dirname(face.file); ; d = path.dirname(d)) { for (const s of ['public', 'static', 'assets', '']) tries.push(path.join(d, s, face.url)); if (d === dir || !inside(d)) break; }
  else tries.push(path.resolve(path.dirname(face.file), face.url.replace(/^[~@]\//, '')));
  for (const p of tries) { if (!inside(p)) continue; try { if ((await fsp.stat(p)).size <= 4 * 1024 * 1024) return await fsp.readFile(p); } catch (_) {} }
  return null;
}

// ── Sorted by what they're for ── `isColour(v)`: CSS.supports, in the renderer.
const HSL = /^-?[\d.]+(deg)?[ ,]+[\d.]+%[ ,]+[\d.]+%( ?\/ ?[\d.]+%?)?$/, RGB = /^\d{1,3}([ ,]+)\d{1,3}\1\d{1,3}( ?\/ ?[\d.]+%?)?$/;
const LENGTH = /^(0|-?[\d.]+(px|rem|em))$|^(clamp|calc|min|max)\(/;
// → { name, value, kind, css } or null. css: what to write in a style to use it.
function sort(t, isColour) {
  const n = t.name.toLowerCase(), v = t.value, use = `var(${t.name})`;
  const as = (kind, css = use, shown = v) => ({ ...t, kind, css, shown });
  if (HSL.test(v)) return as('color', `hsl(${use})`, `hsl(${v})`);
  if (RGB.test(v) && v.split('/')[0].trim().split(/[ ,]+/).every(x => +x <= 255)) return as('color', `rgb(${use})`, `rgb(${v})`);
  if (!LENGTH.test(v) && !/^[\d.]+%?$/.test(v) && isColour(v)) return as('color');
  if (/weight|breakpoint|screen|container|duration|delay|ease|z-?index|shadow|blur|aspect/.test(n)) return null;
  if (/font|family|typeface/.test(n) && !/size|feature|variation/.test(n) && /[a-z]/i.test(v) && !LENGTH.test(v)) return as('font');
  if (/leading|line-?height/.test(n)) return LENGTH.test(v) || /^[\d.]+%?$/.test(v) ? as('leading') : null;
  if (!LENGTH.test(v)) return null;
  if (/tracking|letter/.test(n)) return as('tracking');
  if (/radius|rounded|corner/.test(n)) return as('radius');
  if (/font-?size|^--(text|fs|type|heading|body)\b|text-size|size-text/.test(n)) return as('text');
  if (/spac|gap|pad|margin|gutter|inset|^--(s|sp|size)-/.test(n)) return as('space');
  return null;
}
const sorted = (list, isColour) => list.map(t => sort(t, isColour)).filter(Boolean);

module.exports = { parse, settle, readTokens, fontFile, sorted };
