---
title: The Vue layer
description: Every option of useCommandPalette and usePaletteShortcuts, what each prop getter gives, and the parts a palette still has to supply.
---

`@osdlc/command-palette/vue` gives a palette its state, ARIA attributes and key handling. The
[README](https://github.com/osdlc/osdlc/tree/main/packages/ts/command-palette#readme) has a complete
palette to start from. This page is the full list.

## `useCommandPalette` options

An option marked "ref or getter" also takes a plain value.

| Option | Type | What it does |
| --- | --- | --- |
| `groups` | groups, ref or getter | The rows, under optional headings. Required. |
| `open` | `Ref<boolean>` | Opening clears the query and activates the top hit. Escape and choosing a row set it to `false`. Required. |
| `query` | `Ref<string>` | The text in the field. Default: a ref of its own. |
| `activeKey` | `Ref<string \| null>` | The key of the active row. Default: a ref of its own. |
| `scope` | `Ref<string \| null>` | The key of the active chip. Default: a ref of its own. |
| `filter` | `'local'`, `'none'` or a ranker, or a ref | How the query narrows the rows. Default `'local'`. Not a getter, since a function here is a ranker. |
| `scopes` | chips, ref or getter | The scope chips. The palette does not filter by scope. |
| `label` | text, ref or getter | Accessible name of the list. |
| `scopesLabel` | text, ref or getter | Accessible name of the chip row. Default "Search in". |
| `loading` | boolean, ref or getter | Rows are on their way: the list is marked busy, and no count is announced. |
| `hasError` | boolean, ref or getter | An error is showing, so no count is announced. Render the message yourself, with `role="alert"`. |
| `countText` | `(count) => string` | The announced count, to translate it. |
| `onSelect` | `(item, modifiers) => void` | A row was chosen by Enter or click. `modifiers` holds the keys held down, so ⌘↵ can open a new tab. The palette closes right after. |
| `onBackspaceEmpty` | `() => void` | ⌫ was pressed, not held, in an empty field. Use it to remove a token shown before the input. |

## What it returns

State: `query`, `activeKey`, `scope`, `groups` (after filtering), `items` (the rows of `groups` in
one list), `activeItem`, and `announcement` (the text for the live region). `move(1)` and `move(-1)`
step the active row, for buttons of your own.

Bind each getter's result with `v-bind`:

| Getter | Element | What it gives |
| --- | --- | --- |
| `getInputProps()` | the input | The `combobox` role and state, and the key handling. Bind `query` separately, with `v-model`. |
| `getListProps()` | around all groups | The `listbox` role, only while there are rows or `loading` is set. An empty listbox is invalid. |
| `getGroupProps(group, index)` | around one group | The `group` role, when the group has a label. |
| `getGroupLabelProps(index)` | the group's heading | The id that names the group. |
| `getOptionProps(item)` | a row | The `option` role and state, `data-active` for styling, and the pointer handling. |
| `getStatusProps()` | the live region | A polite status. Hide it visually, not with `display: none`. |
| `getScopeGroupProps()` | around the chips | A named group. |
| `getScopeProps(scope)` | a chip, as a `<button>` | The pressed state, one tab stop for the row, and the arrow keys. |

## What the palette supplies

- **Focus.** The keys are handled on the input, so focus it when the palette opens. A dialog
  component often does this for you.
- **Mounting.** A palette that is mounted already open starts with no active row. Mount it closed,
  or set `activeKey`.
- **Debouncing.** The composable never waits. To search less often than on every key, keep the
  query you last searched for and use `filter: 'none'`. Enter then has to catch up with what was
  typed. If your search answers at once, run it in a `@keydown.capture` handler on an element around
  the input: the palette reads the new rows before it chooses. If it answers later, the palette
  would choose from the old rows. Take that Enter in the capture handler, with both
  `preventDefault()` (or a surrounding form submits) and `stopPropagation()`, but leave it alone
  while `isComposingKey(event)` is true: that Enter accepts an input-method candidate. When the answer
  arrives, find the row that `topHit(palette.items.value)` names, do what your `onSelect` does with
  it, and set `open` to `false`.
- **A starting query.** Opening clears the query, so set yours after that, in a watcher on `open`
  with `flush: 'post'`.

## `usePaletteShortcuts` options

| Option | Type | What it does |
| --- | --- | --- |
| `shortcuts` | shortcuts, ref or getter | The chords, and the scope each opens on. Required. |
| `open` | `Ref<boolean>` | Set by a shortcut. Required. |
| `scope` | `Ref<string \| null>` | Set by a shortcut that names a scope. |
| `enabled` | boolean, ref or getter | While `false`, keys pass through. Default `true`. |
| `platform` | `'mac'`, `'other'` or `'any'`, ref or getter | What `mod` means: ⌘, Ctrl, or either one. Default `'any'`. |

It listens on the document while the component is mounted.

## `createPaletteContributions`

Make one registry in a shared module. It has three functions:

| Function | What it does |
| --- | --- |
| `contribute(key, source)` | Adds `source`, a value, ref or getter, until the component unmounts or the function it returns runs. On a server it does nothing, so that one request's rows cannot reach another. |
| `useContribution(key)` | The newest contribution under `key`, as a computed ref. `null` when there is none. |
| `clear()` | Drops every contribution, such as between tests. |
