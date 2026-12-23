---
"@osdlc/markdown-editor": patch
---

Fixed:

- The "Add column" bar on a table with no closing pipes adds the column. It did nothing.
- A transclusion pill opens the heading or block its link names now. After an edit to the fragment it opened the old one.
- `outline` from `useMarkdownEditor` lists every heading of a long note. It stopped where CodeMirror's background parse does, about 100,000 characters past the viewport. `getOutline` returns the same list.
- `cursorLine`, `commandStates`, `modeForced` and `anchors` are right after a `flush: 'sync'` watcher changes or closes the editor.
- An edit that a host's own update listener makes stays. The `doc` sync undid it.
- Completing a heading that holds a link, a `[`, a `]` or a `|` links it by its words, without those characters, so the wikilink works.
- `heading.clear`, and a heading command that turns a heading back to text, take the closing `##` and all the space after the opening marks.
- The list commands put the marker inside a quote or callout (`> - text`), not before its `>`.
- `block.code` and `block.details` leave out the next line when the selection ends at its start, and `block.code` uses a longer fence around text that holds one.
- `block.callout` run again after a whole-line selection takes the callout off. It added a second one.
- A heading, list or block command and `insert.hr` act once on a line that holds several cursors.
- `insertAttachments`, `setLinkAt` and `removeLinkAt` do nothing in a read-only editor.
- `anchorContext` reports the last cell, not one past it, for a cursor past the spaces after a table row's closing pipe.
- `toCodeMirrorKey` reads a chord on the plus key, such as `mod++`. It threw.
- A callout named `constructor` gets the default accent.
- A code fence's language label is drawn once when a very long line splits the viewport.
- In a note with more than 500 `<details>` blocks, one the user opened stays open.

The docs now say that callout and code-fence line styling is for live mode only, and that a CSV paste fills cells too.
