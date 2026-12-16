// A running Storybook's components, for the design canvas (main process).

const http = require('http');
const https = require('https');

function getJson(url, ms = 8000) {
  return new Promise((resolve, reject) => {
    const req = (url.startsWith('https:') ? https : http).get(url, (r) => {
      if (r.statusCode !== 200) { r.resume(); reject(new Error('HTTP ' + r.statusCode)); return; }
      let s = ''; r.setEncoding('utf8');
      r.on('data', (d) => { s += d; if (s.length > 20e6) req.destroy(new Error('Too big')); });
      r.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(e); } });
    });
    req.setTimeout(ms, () => req.destroy(new Error('No answer')));
    req.on('error', reject);
  });
}

// → [{ title, name, group, file, stories: [{ id, name }] }]
function fromIndex(j) {
  const by = new Map();
  for (const e of Object.values((j && (j.entries || j.stories)) || {})) {
    if (!e || !e.id || !/^[\w-]+$/.test(e.id) || (e.type && e.type !== 'story') || (e.parameters && e.parameters.docsOnly)) continue;
    const title = String(e.title || e.kind || ''), path = title.split('/').map(s => s.trim()).filter(Boolean);
    if (!by.has(title)) by.set(title, { title, name: path[path.length - 1] || title, group: path.slice(0, -1).join(' / '), file: String(e.componentPath || e.importPath || ''), stories: [] });
    by.get(title).stories.push({ id: e.id, name: String(e.name || e.story || e.id) });
  }
  return [...by.values()];
}
async function readStories(url) {
  const root = url.replace(/\/$/, '');
  try { return fromIndex(await getJson(root + '/index.json')); }
  catch (_) { return fromIndex(await getJson(root + '/stories.json')); }   // before Storybook 7
}

// In the story's frame: wait until it's drawn and has stopped moving.
const READY = `(async () => {
  const wait = (ms) => new Promise(r => setTimeout(r, ms)), has = (c) => document.body && document.body.classList.contains(c), end = Date.now() + 25000;
  for (;;) {
    if (has('sb-show-errordisplay')) throw new Error('That story has an error in Storybook: ' + ((document.querySelector('#error-message') || {}).textContent || '').trim().slice(0, 160));
    if (has('sb-show-main') && !has('sb-show-preparing-story')) break;
    if (Date.now() > end) throw new Error(has('sb-show-nopreview') ? 'Storybook doesn\\u2019t have that story any more.' : 'That story took too long to load.');
    await wait(100);
  }
  await wait(300);
  await Promise.race([document.fonts.ready, wait(4000)]);
  await Promise.race([Promise.all([...document.images].map(i => i.complete || new Promise(r => { i.onload = i.onerror = r; }))), wait(4000)]);
  for (const a of document.getAnimations()) { try { a.effect && a.effect.getComputedTiming().iterations !== Infinity ? a.finish() : a.cancel(); } catch (_) {} }
  await wait(60);
})()`;

// Its theme switch (a toolbar global named theme, mode…), when it has one: { key, items, value }.
const THEMES = `(() => {
  try {
    const p = window.__STORYBOOK_PREVIEW__, a = p && ((p.storyStoreValue || p.storyStore || {}).projectAnnotations), g = (a && a.globalTypes) || {}, now = { ...((a && a.globals) || {}), ...((a && a.initialGlobals) || {}) };
    for (const key of Object.keys(g)) {
      if (!/theme|mode|scheme/i.test(key)) continue;
      const items = ((g[key].toolbar && g[key].toolbar.items) || []).map(i => (typeof i === 'string' ? { value: i, title: i } : { value: String(i.value ?? ''), title: String(i.title || i.value) })).filter(i => /^[\\w -]+$/.test(i.value));
      if (items.length > 1) return { key, items, value: String(now[key] ?? g[key].defaultValue ?? '') };
    }
  } catch (_) {}
  return null;
})()`;

module.exports = { readStories, fromIndex, READY, THEMES };
