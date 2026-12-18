// Getting designs out of the canvas (renderer half): what's exported, and the HTML, made here.
// main.js draws the PNG and PDF, has the SVG made (export.html), asks where they go and writes everything.

const { oneFile, reader } = require('./to-svg');

const list = (a) => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a.at(-1));

// boards: [{ id, name, w, h, html, base? }], html as the canvas shows it (base: its section's folder, if not `base`); `part`: one element of the only one.
async function run(kind, { boards, part, base, call, toast }) {
  const readFile = reader(base), missed = new Set(), [format, scale] = kind.split('@');
  const plain = boards.map(({ id, name, w, h }) => ({ id, name, w, h })), what = part ? part.label : boards[0].name;
  const svgOf = async (b) => { const r = await call('svg', { html: b.shown, base: b.base || base, opts: { w: b.w, h: b.h, name: part ? part.label : b.name, path: part ? part.path : null, tag: part ? part.tag : '' } }); if (!r) return null; r.missed.forEach(m => missed.add(m)); return r.svg; };
  const left = () => (missed.size ? ` It couldn’t carry over ${list([...missed].slice(0, 4))}.` : '');

  if (format === 'copy-svg') {
    const svg = await svgOf(boards[0]); if (!svg) return;
    const r = await call('copyOut', { text: svg }); if (!r) return;
    toast(`Copied “${what}”. Paste it in Figma (Ctrl or ⌘ V) and it comes in as layers.${left()}`);
    return;
  }
  if (format === 'copy-png') {
    const r = await call('copyOut', { board: plain[0], rect: part && part.rect, scale: 2 }); if (!r) return;
    toast(`Copied a picture of “${what}”.`);
    return;
  }
  const to = await call('exportTo', { format, names: part ? [part.label] : boards.map(b => b.name) });
  if (!to || to.canceled) return;
  let texts = null;
  if (format === 'svg') { texts = []; for (const b of boards) { const svg = await svgOf(b); if (!svg) return; texts.push(svg); } }
  if (format === 'html') { texts = []; for (const b of boards) { const r = await oneFile(b.html, b.base || base, b.base && b.base !== base ? reader(b.base) : readFile); if (r.missed.length) missed.add(r.missed.length === 1 ? 'one file it links to' : `${r.missed.length} files it links to`); texts.push(r.html); } }
  const r = await call('exportSave', { format, scale: +scale || 1, paths: to.paths, boards: plain, rect: part && part.rect, texts }); if (!r) return;
  toast(`Saved ${to.paths.length === 1 ? to.paths[0].replace(/^.*[\\/]/, '') : `${to.paths.length} files in ${to.folder}`}.${left()}`);
}

module.exports = { run };
