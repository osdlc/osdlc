---
title: Panels and detached views
---

## Panels

A module contributes a tool panel with `contributes.panels` (or `ctx.registerPanel` in
`setup`): `{ id, title, icon?, location: 'left' | 'right' | 'bottom', component, order? }`. The
`location` is the panel's default region. There are three regions, each a strip of tabs with its own
toggle, size and maximize. `bottom` is the lower pane of a column `PaneGroup` nested inside `main`.
`left` and `right` are panes of their own in the layout's row group, between `secondary` and `main`
and between `main` and `aux`; they share no space with those two and never stack into them. A region
with no panel is hidden.

- **Moving.** The user can move a panel with `view.moveToLeft`, `view.moveToRight` and
  `view.moveToBottom` (palette, and rows of the tab's context menu; each is offered only while the
  panel is not already there). The move persists in `usePanelLocations.ts` apart from the
  contribution, and a detached panel keeps it, so docking returns the panel to the region it left.
- **Toggle and maximize.** `mod+j` shows or hides the bottom region and `mod+shift+j` maximizes it
  over the main area and restores it; the side regions have `shell.togglePanelsLeft`,
  `shell.maximizePanelsLeft` and the `Right` pair, without chords. Each command carries a `when`
  clause over the context keys the frame sets for its region: `panelsAvailable` (a panel is at this
  location and no page hid the regions), `panelsVisible` and `panelsMaximized`, and
  `panelsLeftAvailable`, `panelsRightVisible` and so on for the side regions. `panelFocus.<id>` is
  set at every location.
- **Size.** Dragging the divider sets the size. The size and the collapsed state persist under one
  `localStorage` key per location, under the storage prefix (`frame.panes.panel-region` for the bottom, with `-left`
  and `-right` for the sides), not per experience. A maximized size is never saved.
- **Hiding it.** A page claims `hidePanels` through `claimShellChromeOverride`; all three regions
  leave the layout and come back with the sizes they had.
- **Focus.** Each panel's body carries `data-panel-id`, so `panelFocus.<id>` is set while focus is
  inside it. Every panel stays mounted while another tab shows, so it keeps its state.

The region is `app/components/ShellPanelRegion.vue` (presentational) driven by
`app/composables/usePanelRegion.ts`. Maximize hides the region's sibling panes; the stage's pane
(`content` for the bottom region, `main` for a side one) is `keepMounted`, so the stage keeps its
DOM and state across a maximize and restore. A region's pane is `header: false`: the tab row is its
only header and carries the collapse and maximize buttons.

### Detaching a panel

A panel that sets `detachable: true` supplies `serialize(instanceKey)` (flat string state) and
`restore(params, instanceKey)`, and may set `onWindowClose: 'dock' | 'close'` (default `dock`).
Registration throws if `detachable` lacks `serialize` or `restore`. `onWindowClose` may also be a
function, read when the window closes (a setting). Optional hooks: `onWindowDiscard(instanceKey,
params)` runs in the main window when a `close` policy discards the state, and `ready(instanceKey)`
holds the detached window's `detached` report (3 s at most) until the view is really on screen.

A panel can also detach a sub-view under its own instance key (a terminal tab):
`useViewHost().detach(panelId, key)`, `canDetach(panelId, key)` and `hiddenInstances(panelId)`. A
sub-view window does not hide the panel (`isHidden` is for the default key only); the panel hides
the sub-view itself.

- **Commands.** `view.detach` ("View: Move to New Window", `when: viewDetachable`, also the
  "Move to New Window" row of a tab's context menu) opens the showing panel in its own window.
  `view.dock` ("View: Move Back to Main Window", `when: viewDetached`) runs in that window, as does
  its title bar button.
- **The window.** A `surface` window with the item `view.<contributionId>.<instanceKey>`. It boots
  at `/` with its serialized state in the query and walks to `/view/[contribution]`. On desktop it
  is a `WebviewWindow`; in a browser it is a named `window.open`, never an overlay.
- **The bus.** `FrameBus` (`useFrameBus.ts`) carries `detached`, `dock` and `closed` to the main
  window: Tauri `emitTo` on desktop, `BroadcastChannel` in a browser.
- **Ordering.** The main window drops the panel only when the new window reports `detached`
  after its first paint. A window that never acknowledges is rolled back after 10 s.
- **Moving back.** "Move Back to Main Window" returns the panel with its final state and shows it:
  the region selects its tab and opens if it was collapsed.
- **A lost window.** A browser can drop the last message of a detached window that closes. The main
  window checks the windows it opened, and within about two seconds takes the panel back with the
  state it left with, whatever `onWindowClose` says. After a reload of the main window it has no
  handle to check.
- **Closing the window.** `dock` returns the panel with its final state. `close` discards the
  state, and the panel returns to the region rendered fresh (`restore` is not called).
- **Closing the main window.** Detached windows stay open; nothing docks or closes them.

The protocol is in `app/composables/useDetachedViews.ts`.

## Keyboard shortcuts

`mod+/` (`shell.showShortcuts`, "Help: Keyboard shortcuts") opens a panel listing every chord.
"Active here" is what a press would run where focus was when the panel opened, judged with the
dispatcher's own precedence (`utils/keybindingPick.ts`). The rest are grouped by where they work:
the module an `activeModule == 'x'` clause names, the panel a `panelFocus.<id>` key names, or the
module that owns a key the clause reads.

A `keybinding` is a portable chord (`'mod+k'`) or a map that varies by runtime and OS, such as
`{ desktop: 'mod+w' }` or `{ default: 'mod+d', windows: 'ctrl+shift+5' }`. `resolveKeybinding`
(`utils/keybinding.ts`) picks the most specific entry: `<runtime>.<os>`, `<runtime>`, `<os>`, then
`default`. `useWindowCommands()` (`composables/useShellWindow.ts`) resolves every command once for
the window, and every dispatch surface reads it. When the other runtime's chord differs, the
panel shows it beside the row ("⌘W on desktop").

A chord a keymap outside the dispatcher handles (an editor's, a widget's) is not a command. A module
lists it with `ctx.registerShortcuts([{ id, title, keybinding, context, when }])`
(`useShortcuts.ts`): the panel shows it under `context`, and the palette and the dispatcher never
see it. The row is "Active here" while its `when` holds; a row with no `when` is always active, as a
command with no `when` is.

A key that follows focus, such as "focus is in this editor", is `ctx.registerFocusKey(key,
predicate)` in a module or `registerFocusKey` in a component (`useFocusedElement.ts`). Both share
the frame's one focus listener, which also sets `inputFocus` and `panelFocus.<id>`.

## Tab sources

A tab strip registers itself with `registerTabSource` (`app/composables/useTabSources.ts`) and the
frame's peer-tab commands act on it: `shell.nextTab` (`mod+shift+]`) and `shell.previousTab`
(`mod+shift+[`), which wrap; `shell.moveTabLeft` / `shell.moveTabRight` (`mod+shift+left/right`),
which do not; and `shell.closeTab` (`mod+w`) and `shell.reopenClosedTab` (`mod+shift+t`), bound on
the desktop only because the browser keeps those chords. On the desktop, `mod+w` with no tab to
close closes the window. The target is the innermost source whose `element` holds focus, else the
most recently active `main` source. While the ⌘K surface is open, the element focus was in as it
opened stands in for focus, so a palette pick acts where the person was. The frame publishes the
target as `tabSource` (its id), `tabSource.close`, `tabSource.reopen` and `tabSource.move`, which
the commands' `when` clauses read. The document tabs (one source per stage) and the panel regions
register their own. In a text control the move chords select text, so the move commands do not run
there unless the focused input sets `appChordsFocus` (`APP_CHORDS_FOCUS_KEY`), as the terminal does.
`app/utils/tabList.ts` holds the rules strips share: moving a tab, the neighbour that takes over
after a close, and the bounded reopen stack.

## Docs

- The palette contribution registry (`useCommandPaletteContribution.ts`) is a window adapter over
  `@osdlc/ui`'s `utils/paletteContribution`: the core is keyed by a string, the frame keys it
  by shell window id. The core, its types and its rules are in
  [`paletteContribution.ts`](https://github.com/osdlc/osdlc/blob/main/packages/ts/ui/app/utils/paletteContribution.ts) of `@osdlc/ui`.
- [`shell:capture`](./shell-capture.md) — the extension point a module
  contributes its ⌘K capture surface into, and the contract the frame calls it
  through.

## Narrow windows

In a window narrower than 900 pixels (`NARROW_WINDOW_WIDTH`), such as half of an iPad, the side panes
do not fit beside the page. The layout draws them folded, and each opens over the page as a drawer:
Scope, Navigation, Details and the left and right panel regions. A drawer closes on a tap outside,
on Escape and after a navigation to another path. The pane commands and the ◫ layout menu open and
close it too.

Nothing about it is saved. When the window is wide again, the panes are as the user left them.

A page or side pane can take part in it:

- `useNarrowWindow()` says whether the window is narrow now.
- `closePaneDrawer()` closes the open drawer. Call it where the user picks something in a side pane
  and no navigation follows, such as the note that is already open.
- The `#scope-collapsed` slot gets `pane.collapsed` as the pane is drawn, so a mini-rail shows in a
  narrow window as well.

The title bar leaves out the context path at these widths.

The layout is as high as the visible part of the screen, ends above an on-screen keyboard and keeps
clear of the safe areas. The layer sets `viewport-fit=cover` for this. A host that sets its own
`app.head.viewport` keeps that part.
