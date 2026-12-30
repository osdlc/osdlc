---
"@osdlc/system-model-views-vue": minor
---

`ModelGraph` draws a host's own kinds, told apart by shape as well as colour, and works without a mouse.

- `kindSlots` gives a kind a colour and a shape. The built-in kinds keep their looks, some of which differ by colour alone, unless they get a slot too.
- `@open` hands the host the id of an opened node in place of following its link, `canOpen` says which nodes that works for, `captions` gives the canvas a short text for a node with a long label, and `crossLabel` names an edge that crosses.
- **List**, in the corner, opens a list of the nodes, with a button or a link for each that can be opened. The drawing has a name for a screen reader.
- The legend draws each kind's shape, `library` and `tool` included, and the border takes `--ds-border` where the page sets it.
- The 12 most linked nodes are labelled at any zoom, and the nodes of a crowded graph grow with their links. A neighbourhood whose links go round in a circle is drawn around its focus, not in layers it does not have.
- The graph is framed once more when it has settled, which took longer than the last framing, and no more once a person has moved or zoomed it, unless it gets other nodes or another focus.
