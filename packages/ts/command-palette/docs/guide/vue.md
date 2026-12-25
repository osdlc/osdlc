---
title: The Vue layer
description: Every option of useCommandPalette, what each prop getter gives, and the parts a palette still has to supply.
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
| `onBeforeAct` | `() => void` | Enter, an arrow key or `move` is about to act. Bring a debounced search up to date here. |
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
- **A shortcut.** Set `open` from a shortcut library. The README shows one.
- **Debouncing.** The composable never waits. To search less often than on every key, keep the
  query you last searched for and use `filter: 'none'`. Enter then has to catch up with what was
  typed, and so do the arrows. If your search answers at once, run it in `onBeforeAct`: the palette
  reads `groups` again before it acts, and starts from the new top hit, or from the row the person
  has moved to since typing if it is still there. The new rows must be in
  `groups` when `onBeforeAct` returns, so a prop that a parent updates is too late. If your search
  answers later, the palette would choose from the old rows. Take that Enter in a `@keydown.capture`
  handler on an element around the input, with both
  `preventDefault()` (or a surrounding form submits) and `stopPropagation()`, but leave it alone
  while `isComposingKey(event)` is true: that Enter accepts an input-method candidate. When the answer
  arrives, find the row that `topHit(palette.items.value)` names, do what your `onSelect` does with
  it, and set `open` to `false`.
- **A starting query.** Opening clears the query, so set yours after that, in a watcher on `open`
  with `flush: 'post'`.

## When the rows change

With `filter: 'none'` or a ranker, which row is active after `groups` changes depends on whether the
person has moved to a row, with an arrow key or the pointer, since the query or the scope last changed
or the palette opened:

- **They have not.** The top hit becomes active, since the rows are a new ranking.
- **They have.** Their row stays active wherever it now is. An arrow key's row is scrolled back into
  view if the new rows moved it. If the row is gone or disabled, the top hit becomes active.

A finger does not make a row active, since it may be scrolling the list. A tap chooses the row.
A row can move under a resting pointer, and a click chooses the row that is there. With the local
filter, the active row stays while it can be chosen.

## `createPaletteContributions`

Make one registry in a shared module. It has three functions:

| Function | What it does |
| --- | --- |
| `contribute(key, source)` | Adds `source`, a value, ref or getter, until the component unmounts or the function it returns runs. On a server it does nothing, so that one request's rows cannot reach another. |
| `useContribution(key)` | The newest contribution under `key`, as a computed ref. `null` when there is none. |
| `clear()` | Drops every contribution, such as between tests. |
