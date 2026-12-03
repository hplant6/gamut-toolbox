'use strict';
// Preload for the Browser panel's page (WebContentsView). It runs before any page script.
//
// window.close() in a WebContentsView destroys the view's page for good. Sign-in callback
// pages call it as soon as they load (Notion's Google pop-up flow does), which left the
// Browser dead and the address bar doing nothing. The Browser panel isn't a pop-up, so
// close() is a no-op in the page's own world. Overriding it at dom-ready was too late.
const { contextBridge } = require('electron');
try {
  contextBridge.executeInMainWorld({
    func: () => { window.close = () => console.warn('[Gamut] window.close() ignored: this page is the Browser panel'); },
  });
} catch (_) {}
