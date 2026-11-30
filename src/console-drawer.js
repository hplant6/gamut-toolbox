// console-drawer — the page console as a drawer under the Browser.
//
// Two layouts, switchable from the console's own toolbar:
//   drawer (default) — Console sits under the page at a height you drag; the Browser
//                      stays visible above it. Starts closed; opened from the address
//                      bar's Console button (error count badge) or Ctrl+`.
//   tab              — the old behaviour: Console is its own view tab and fills the panel.
//
// The browser is a native WebContentsView, which HTML can't overlap, so while the drawer
// shows, main is told how much of the window's bottom it takes (BROWSER_DRAWER_SPACE) and
// shrinks the view to match — the same mechanism as the address-bar suggestions push.
// The console's content (filters, send-to-chat, clear) is untouched; only where the
// #console-panel element sits changes.

const { IPC } = require('./ipc-channels');
const { ipcRenderer } = require('electron');

const LS_LAYOUT = 'cathode-console-layout';     // 'drawer' (default) | 'tab'
const LS_OPEN   = 'cathode-console-drawer';     // '1' = open
const LS_HEIGHT = 'cathode-console-drawer-h';   // px
const DEFAULT_H = 240;
const MIN_H = 120;
const MIN_PAGE_H = 160;   // never squeeze the page below this

const read  = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (_) { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, String(v)); } catch (_) {} };

function init({ panel, button, rightPanel, isBrowserActive, onLayoutChange, onOpen }) {
  if (!panel) return null;
  let layout = read(LS_LAYOUT, 'drawer') === 'tab' ? 'tab' : 'drawer';
  let open   = read(LS_OPEN, '0') === '1';
  let height = +read(LS_HEIGHT, DEFAULT_H) || DEFAULT_H;
  let shown  = false;
  let lastSent = -1;

  // ── resize grip ────────────────────────────────────────────────
  const grip = document.createElement('div');
  grip.className = 'console-grip';
  grip.title = 'Drag to resize';
  panel.insertBefore(grip, panel.firstChild);

  function maxHeight() {
    const rp = rightPanel ? rightPanel.getBoundingClientRect().height : window.innerHeight;
    return Math.max(MIN_H, rp - 46 - MIN_PAGE_H);   // 46 = the address bar row
  }
  const clamp = (h) => Math.round(Math.max(MIN_H, Math.min(maxHeight(), h)));

  // ── tell main how much of the bottom the drawer takes ──────────
  function sendSpace() {
    let h = 0;
    if (shown) {
      // Measure from the top of the drawer's margin, so the page ends where the 8px gap
      // above the drawer begins (the grip lives in that gap).
      const gap = parseFloat(getComputedStyle(panel).marginTop) || 0;
      h = Math.max(0, Math.round(window.innerHeight - panel.getBoundingClientRect().top + gap));
    }
    if (h === lastSent) return;
    lastSent = h;
    ipcRenderer.send(IPC.BROWSER_DRAWER_SPACE, { height: h });
  }

  // Re-evaluate visibility. Called after activateViewTab has set the tab-layout display,
  // so in drawer layout this has the last word on the panel.
  function sync() {
    const want = layout === 'drawer' && open && isBrowserActive();
    if (layout === 'drawer') {
      panel.style.display = want ? 'flex' : 'none';
    }
    panel.classList.toggle('as-drawer', want);
    panel.style.flex = want ? `0 0 ${clamp(height)}px` : '';
    const becameShown = want && !shown;
    shown = want;
    if (button) {
      button.classList.toggle('active', layout === 'drawer' ? want : false);
      button.setAttribute('aria-pressed', want ? 'true' : 'false');
    }
    sendSpace();
    if (becameShown && onOpen) onOpen();   // render the entries captured while it was closed
  }

  function setOpen(v) {
    open = !!v;
    write(LS_OPEN, open ? '1' : '0');
    sync();
  }
  function toggle() {
    if (layout === 'tab') { onLayoutChange && onLayoutChange('show-tab'); return; }
    // From another panel (Figma, Changes…) the drawer means "back to the page, with the console".
    if (!isBrowserActive()) { open = true; write(LS_OPEN, '1'); onLayoutChange && onLayoutChange('show-browser'); return; }
    setOpen(!open);
  }
  function setLayout(next) {
    layout = next === 'tab' ? 'tab' : 'drawer';
    write(LS_LAYOUT, layout);
    if (layout === 'drawer') { open = true; write(LS_OPEN, '1'); }
    panel.classList.remove('as-drawer');
    panel.style.flex = '';
    onLayoutChange && onLayoutChange(layout);   // renderer re-renders view tabs + activates the right one
    sync();
  }

  // ── grip drag (live: the page edge follows the pointer every frame) ──
  let drag = null, raf = 0;
  grip.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    drag = { y: e.clientY, h: clamp(height) };
    document.documentElement.classList.add('console-resizing');
  });
  document.addEventListener('mousemove', (e) => {
    if (!drag) return;
    const next = clamp(drag.h + (drag.y - e.clientY));
    if (next === height) return;
    height = next;
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; panel.style.flex = `0 0 ${height}px`; sendSpace(); });
  });
  const endDrag = () => {
    if (!drag) return;
    drag = null;
    document.documentElement.classList.remove('console-resizing');
    write(LS_HEIGHT, height);
    sendSpace();
  };
  document.addEventListener('mouseup', endDrag);
  window.addEventListener('blur', endDrag);   // released over the native view / outside the window

  // Window or split changes move the panel's top edge → resend.
  window.addEventListener('resize', () => { if (shown) { panel.style.flex = `0 0 ${clamp(height)}px`; } sendSpace(); });
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => sendSpace()).observe(panel);

  if (button) button.addEventListener('click', () => toggle());

  // Error badge on the address-bar button (errors + failed requests).
  function setCount(errors) {
    if (!button) return;
    const badge = button.querySelector('.console-badge');
    if (badge) { badge.textContent = errors > 99 ? '99+' : String(errors); badge.hidden = !errors; }
    button.classList.toggle('has-errors', errors > 0);
    button.title = (errors ? `Console — ${errors} error${errors === 1 ? '' : 's'}` : 'Console') + ' (Ctrl+`)';
  }

  return {
    sync, toggle, setOpen, setLayout, setCount,
    layout: () => layout,
    isOpen: () => open,
    isShown: () => shown,
  };
}

module.exports = { init };
