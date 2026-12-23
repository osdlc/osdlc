---
"@osdlc/panes-vue": patch
---

Fixed:

- In a host without a `box-sizing` reset, a divider took 9px and each pane 1px more than the group reserves for them, so a full group ran past its container and its end was cut off.
- While the container holds a resizable pane below its preferred size, collapsing or expanding it no longer lays its content out at the preferred size for the length of the slide, and content no longer runs 1px under the pane's border during a slide.
- In a column group, a collapsed or peeking pane with `side: 'end'` no longer has a stray border on its left edge.
- Hiding a pane while its peek overlay is open now emits `peek` with `false`, and so does unmounting the group.
- `setPeeking(id)` does nothing for a pane that is open or hidden. It used to lift an open pane's content out of the layout.
- A divider drag follows only the pointer that started it, so a second finger no longer moves or ends it, and a divider that goes away no longer ends the drag of another one. Hiding a pane beside the dragged divider ends the drag. The next move used to give the pane that took its place the hidden pane's size. A pointer the browser cannot capture no longer leaves the group in its dragging state.
- The function `registerIndicator` returns removes only its own registration. It used to remove a newer style with the same id too, and a built-in the style had replaced did not come back. So each registration needs its own call to go away. A style id such as `constructor` is no longer taken for a registered one.
- The override menu and the `overridden` field of `indicator-menu` no longer report an override when it names a style that is not registered, since the pane follows the next layer.
- The collapse button no longer submits a form around the group.
- `mountHeadless` threw on a component with a long run of static markup. It now adds one `#static` node that holds the HTML.

The docs now give the default `minWidth` and `width`, and say how a collapsing `flex` pane differs.
