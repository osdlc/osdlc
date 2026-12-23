---
"@osdlc/json-canvas-vue": patch
---

Fixes to the board, and corrections to the README and comments.

- `change` fires only when the canvas changed. An operation that succeeded and changed nothing fired it too.
- A click on a node, or on its border, no longer moves or resizes a node whose position is not a whole number. A new text note is placed at whole numbers, as the format asks, and a drag of several nodes keeps those that are at whole numbers there.
- The board finds its nodes by their place in it. A node body that holds an element with the class `node` (a Mermaid diagram does) or with a node's id could break fitting, dragging and the edges.
- The board and `useCanvasOperations` take Vue's reactive proxies out of the canvases and operations they are given, at any depth. Their payloads and snapshots hold none, so `structuredClone` and IndexedDB accept them, and an edit no longer throws for a canvas with a proxied nested object. The board no longer follows a host that mutates such a canvas in place, which the README says not to do.
- A markdown renderer that is a class instance with private fields works. `getActiveRenderer` and `getRenderers` return the registered objects themselves.
- An uncoloured edge's arrowhead follows a theme switch, and an arrowhead shows when `--vjc-color-ui-3` is written as `rgb()` or another CSS function.
- A drag with Shift held stays on its axis when another node is near enough to snap to.
- Text typed into a field of the edit panel is kept when the next press is on a node, and that press can drag the node.
- Selecting nodes with Ctrl+A, a right-click or a marquee ends the highlight of a selected edge, and the edit panel of a selected edge follows an undo or an operation from the host.
- A click on the background no longer stops the board from fitting itself when its frame resizes.
- A drag that is refused, because the board turned read-only, puts the node back. A resize commits the pointer's size when a slow markdown render lands during it.
- Pressing in any `contenteditable` element of a node body does not drag the node. A right-click in a text field opens the browser's menu, and an Escape that ends an input-method composition no longer discards the edit.
- The custom colour field shows a `#RGB` colour, the edge being drawn has its own style, and the toolbar button takes its rules from the stylesheet.
