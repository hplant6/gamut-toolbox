# Design canvas

An endless canvas of artboards, each a real HTML page. Every canvas is a tab in the app bar, beside
the projects; the button next to + starts one or reopens one. Built in steps; steps 1 and 2 are done.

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
| `src/project-tabs.js` | The tabs: open, close, rename, the dots (working, changed) |
| `src/design/canvas.js` | The canvas: camera, artboards, selection, prompt bar, undo (renderer) |
| `src/design/node.js` | Elements inside an artboard: finding them, layout, order, snapping, icon colors |
| `src/design/inspector.js`, `layers.js` | The properties panel and the layers list |
| `src/design/svg.js` | Cleans, sizes and wraps dropped SVGs and images |
| `src/design/capture-inject.js` | "Bring in page": a still of the Browser's page |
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

## Next

3. The project's tokens in the pickers; Storybook components.
4. PNG/PDF export, copying to Figma.
