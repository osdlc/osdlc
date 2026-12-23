---
"@osdlc/node-tree-vue": patch
---

Fixes to the tree, the pane, `reveal` and the marker roll-up, and corrections to the docs.

- Absolute paths work. `entriesFromPaths(['/etc/hosts'])` gives a top folder with the address `''`, which was mixed up with the top level. Opening it overflowed the stack, and reading the `addresses` of a roll-up over such paths ran until memory was used up. The label of that folder is now `/`, where it was empty.
- `reveal` and `expandChain` wait for a re-read that is in flight, of the chain or of the item's root. Before, a host that created a node, called `invalidate` and then `reveal` could get `false`. `reveal` does not wait for that re-read when the row already shows.
- `reveal` stops at a page that fails. It used to ask for that page 100 times.
- `nextMarked`, `previousMarked`, `next` and `previous` no longer skip or repeat addresses when `compare` calls two siblings equal. The `compare` of a static source puts siblings with one label in the order `list` shows them.
- The pane leaves a key alone when a text field or a select in a slot needs it, when a slot already handled it, or when Alt, Ctrl or Meta is held. Alt+Left on a row went to the tree instead of to the browser's Back.
- A `more` row keeps keyboard focus while its page loads. It has `aria-disabled` in place of `disabled`: a host stylesheet or test that looks for `:disabled` there must look for `[aria-disabled]`.
- The "Nothing here" row of an empty branch stays on screen while the branch is re-read.
- With `immediate: false`, a run in flight when the scope changes is abandoned, as the docs say. Before, it wrote the rows of the old scope and set `settled`. A `refresh` in the tick that changes the scope now sets `settled` right.
- `byScope` works for a scope item whose id is `constructor` or `__proto__`.
- `useNodeTree` reads `options.transport` for each root read, as it did for branches, so a getter there can swap the transport.
