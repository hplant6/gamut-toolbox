# Design canvas

An endless canvas of artboards, each a real HTML page. A project's canvases are part of its tab in the
app bar: with any in `designs/`, the tab has two halves, the page and the canvas, and an arrow to the
others when there are several. The button next to + starts one or opens one. All four planned steps are built.

## Files

```
<project>/designs/<canvas>/canvas.json       title and artboard positions (Gamut writes it)
<project>/designs/<canvas>/<artboard>.html   one artboard (agents write these)
<project>/designs/<canvas>/assets/           images, icons and captured pages' styles
```

An artboard's name is its `<title>`; its size is `<meta name="artboard" content="width=1440,height=900">`.
`designs/` is outside `.cathode/` (which git ignores) so designs can be committed.

## Code

| File | Does |
| --- | --- |
| `src/design/store.js` | Reads and writes the files; the rules and prompts agents get (main process, no Electron) |
| `src/project-tabs.js` | The tabs, and each one's canvas half: which canvases there are, the one shown, rename, hide, the dots (drawing, new). Background projects are read (`overview`) when a chat there stops, and every 20 s while it works |
| `src/design/canvas.js` | The canvas: camera, artboards, selection, prompt bar, undo (renderer) |
| `src/design/node.js` | Elements inside an artboard: finding them, layout, order, snapping, icon colors |
| `src/design/inspector.js`, `layers.js` | The properties panel and the layers list |
| `src/design/tokens.js`, `token-list.js` | The project's design tokens: reading them, and the list to pick one from |
| `src/design/stories.js`, `components.js` | Storybook: its stories and themes; the Components panel, and putting one in an artboard |
| `src/design/svg.js` | Cleans, sizes and wraps dropped SVGs and images |
| `src/design/capture-inject.js` | "Bring in page": a still of the Browser's page; with `story`, of one Storybook component |
| `src/design/export.js`, `to-svg.js`, `export.html` | Export: what's exported, an artboard as SVG or one HTML file, and the hidden window the SVG is made in |
| `main.js`, "Design canvas" | `IPC.DESIGN` operations, the capture, the polled watcher |

## Rules to keep

- Artboard frames are `sandbox="allow-same-origin"` and must **never** get `allow-scripts`: the app window has Node, and a same-origin frame that runs scripts could reach it.
- Hand edits change the artboard's source, with the version they were made to; if the agent rewrote the file meanwhile, nothing is overwritten.
- The folder is polled (0.7 s with the tab open, 4 s otherwise): there are no change events on a WSL share.

- An element is found by its path from `<body>`, the same in the source and in the frame. That holds only because no script runs there.
- Style edits go on the element itself (`style`), never into a shared rule, so one card can't change the others.

## Editing by hand

Click picks, double-click types, Esc goes up a level, Enter goes in. Dragging a picked element reorders
it in its parent; Ctrl as you drop takes it out of the layout. Alt turns snapping off. Arrows nudge or
reorder. Ctrl+Z, Ctrl+Shift+Z, Ctrl+D, Del.

## Build this

Select artboards (or one element) and **Build this** sends them to the chat: the files, a picture of
each (`pictureOfBoard` in `main.js`, in the temp folder) and how to turn a drawing into this project's
code. An artboard brought in from the Browser remembers its page (`<meta name="gamut-source">`), so the
agent changes that page instead of adding one.

## The project's tokens

Tokens are the CSS custom properties in the project's stylesheets. Picking one writes `var(--name)`
(or `hsl(var(--name))`, as the project does) on the element. Artboards stand alone, so what the token
is worth goes with it, in `<style data-gamut-tokens>`.

## Storybook components

A story is opened in a hidden window and copied as it's drawn: its markup, and only the CSS that applies
to it. On the artboard it's a `[data-gamut-component]` with a `<style data-gamut-story>`, one per story and theme.

- That sheet is fenced with `@scope`. Inside it, `all: revert-layer` drops the artboard's own rules, and
  each `:not(#_)` stands for one of the project's cascade layers. An svg's attributes count as the artboard's
  styles, so `attrRules` says them again.
- It's a picture of the component, not the live thing: menus don't open. **Build this** names the real
  component, its story and its file, so the agent uses it.
- A Storybook with a theme switch (a toolbar global named theme, mode or scheme) gets a Theme menu. One that
  shows both at once starts on light.

## Export

**Export** (Ctrl+Shift+E) saves the selected artboards, or one element, as PNG (1× or 2×), SVG, PDF (a page
each) or one HTML file, and copies a single one as PNG or for Figma.

- **Copy for Figma** puts SVG code on the clipboard; Figma makes layers of it on paste. They're positioned
  layers, with no auto layout or components.
- `to-svg.js` measures a copy of the artboard and writes rects, text, paths and pictures, with layers named
  as in the Layers panel. Left out, and said so in the message: inner shadows, blurs, filters, masks, conic gradients.
- It's measured in `export.html` at 2×, not in the app's window, where the screen's own scale changes line widths.
- Text keeps its font's name, so Figma needs that font. Icon-font glyphs become pictures.
- Figma's MCP server has `html_to_figma`, which takes one self-contained HTML file: that's the HTML export. Not tried.
