# @osdlc/command-palette

The behaviour of a command palette, without its looks. A ⌘K palette is more than a filtered list:
the arrow keys wrap and skip disabled rows, Enter must not fire while an input method is composing,
a slow search must not overwrite a newer one, and a screen reader needs to hear all of it. This
package holds that behaviour, so each palette in an application shares it and draws itself its own
way.

It has two entries:

- `@osdlc/command-palette`: plain TypeScript with no framework and no dependencies.
- `@osdlc/command-palette/vue`: a headless Vue 3 layer that adds reactive state, ARIA attributes and
  key handling. It renders nothing.

Do not use it when you want a finished, styled palette, or for a short menu that needs no search.

## Install

```sh
npm install @osdlc/command-palette
```

The `./vue` entry needs `vue` 3.5.2 or later, an optional peer dependency. The examples below also
use `@tanstack/vue-hotkeys`, for the shortcut that opens the palette. The package is ESM only.
The core runs in evergreen browsers and in Node.js 22 or later.

## Quick start with Vue

`useCommandPalette` returns state, and functions that give the attributes and listeners of each
element. You write the markup:

```vue
<script setup lang="ts">
import type { PaletteItem } from '@osdlc/command-palette'
import { useCommandPalette } from '@osdlc/command-palette/vue'
import { useHotkeys } from '@tanstack/vue-hotkeys'
import { ref, useTemplateRef, watch } from 'vue'

const open = ref(false)
const groups = [
  {
    label: 'Actions',
    items: [
      { key: 'new', label: 'New note' },
      { key: 'trash', label: 'Empty trash', disabled: true },
    ],
  },
]

useHotkeys([
  {
    hotkey: 'Mod+K',
    callback: () => (open.value = !open.value),
    options: { ignoreDefaultPrevented: true, requireReset: true },
  },
])

const palette = useCommandPalette({
  groups,
  open,
  label: 'Commands',
  onSelect: (item: PaletteItem, modifiers) => run(item.key, { newTab: modifiers.meta }),
})
const { query, groups: shown, announcement } = palette

const input = useTemplateRef('input')
watch(open, (isOpen) => isOpen && input.value?.focus(), { flush: 'post' })
</script>

<template>
  <dialog v-if="open" open>
    <input ref="input" v-model="query" aria-label="Search commands" v-bind="palette.getInputProps()" />
    <div v-bind="palette.getListProps()">
      <div v-for="(group, i) in shown" :key="i" v-bind="palette.getGroupProps(group, i)">
        <div v-if="group.label" v-bind="palette.getGroupLabelProps(i)">{{ group.label }}</div>
        <div v-for="item in group.items" :key="item.key" v-bind="palette.getOptionProps(item)">
          {{ item.label }}
        </div>
      </div>
    </div>
    <p class="visually-hidden" v-bind="palette.getStatusProps()">{{ announcement }}</p>
  </dialog>
</template>
```

Style the active row through its `data-active` attribute. Rows may carry any fields of your own,
such as an icon, and come back typed in `onSelect`. Item keys must be unique across all groups.

Move focus to the input yourself when the palette opens, as above, unless your dialog component does
it: `autofocus` works only once per page. While rows are on their way, pass `loading`, or a screen
reader hears "No matches" too early.

Every option and prop getter is listed in the
[Vue guide](https://github.com/osdlc/osdlc/blob/main/packages/ts/command-palette/docs/guide/vue.md).

### Controlling it from outside

Pass your own refs as `query`, `activeKey` and `scope`. `defineModel` refs work, so a component can
offer them as `v-model`. Opening clears the query and activates the first row that can be chosen. A
palette that is mounted already open keeps the `query` and `activeKey` you gave it, and without an
`activeKey` starts on that first row.

### Opening it with a shortcut

The package matches no shortcuts of its own: a palette opens whenever `open` becomes `true`. The
examples use [TanStack Hotkeys](https://www.npmjs.com/package/@tanstack/vue-hotkeys), which you
install yourself. With [scope chips](#scope-chips), a shortcut can also pick the one to open on:

```ts
const scopes = [
  { key: 'all', label: 'All' },
  { key: 'records', label: 'Records', prefix: '/' },
]
const scope = ref<string | null>('all')
const palette = useCommandPalette({ groups, open, scope, scopes })

useHotkeys([
  {
    hotkey: 'Mod+K',
    callback: () => {
      if (!open.value) scope.value = 'all'
      open.value = !open.value
    },
    options: { ignoreDefaultPrevented: true, requireReset: true },
  },
  {
    hotkey: '/',
    callback: () => {
      scope.value = 'records'
      open.value = true
    },
  },
])
```

`ignoreDefaultPrevented` lets an editor that has its own ⌘K keep it, and `requireReset` stops a held
key from opening and closing the palette over and over. `/` stays text while a text field has focus.

### Filtering

`filter` is `'local'` by default: a case-insensitive substring match on each row's label and
`trailingText`. Use `'none'` for rows that a server has ranked, or pass your own ranking function,
which gets the groups and the query:

```ts
import { filterGroups, type PaletteGroup, type PaletteRanker } from '@osdlc/command-palette'

const groups: PaletteGroup[] = [{ items: [{ key: 'new', label: 'New note' }] }]
const startsWith: PaletteRanker = (groups, query) =>
  groups.map((group) => ({
    ...group,
    items: group.items.filter((item) => item.label.startsWith(query)),
  }))

filterGroups(groups, 'New', startsWith)
```

The local filter keeps the active row while it can still be chosen. With the other two, a new query
moves it back to the top hit, and so do new results, unless the person has moved to a row since the
query or the scope last changed. That row stays active wherever the new results put it. So results may
arrive in parts, such as a server's after your own.

### Scope chips

`scopes` is a row of chips such as All, Records and Commands. Bind `getScopeGroupProps()` to the row
and `getScopeProps(scope)` to each `<button>`. A chip with a `prefix` is also selected by typing that
character into the empty field, and ⌫ in the empty field returns to the first chip. The palette does
not filter by scope: read `scope` and supply the groups that fit.

### Rows added by a page

A page can add rows, or anything else your palette understands, while it is mounted:

```ts
import type { PaletteGroup } from '@osdlc/command-palette'
import { createPaletteContributions } from '@osdlc/command-palette/vue'

// Once, in a shared module:
export const contributions = createPaletteContributions<{ groups: PaletteGroup[] }>()

// In a page's setup. Released when the page unmounts:
contributions.contribute('main', () => ({ groups: pageGroups.value }))

// In the palette:
const contribution = contributions.useContribution('main')
```

The key names one palette, for an application with several windows. When two pages contribute under
one key, the newest shows. Nothing is added while rendering on a server.

## The core

### Async sources

A runner asks several sources at once. Starting a search aborts the one before it, and the older one
resolves to `null` whether or not its source honoured the signal. If one source fails, `failed` is
`true` and the rows of the others are still there.

```ts
import { createSourceRunner, type PaletteSource } from '@osdlc/command-palette'

const notes: PaletteSource = {
  id: 'notes',
  label: 'Notes',
  minChars: 2,
  search: async (query, { signal }) => {
    const response = await fetch(`/api/notes?q=${encodeURIComponent(query)}`, { signal })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response.json()
  },
}

const runner = createSourceRunner()
const result = await runner.run([notes], 'road')
if (result) show(result.groups, result.failed)
```

Row keys come back as `source:<source id>:<row key>`, from `sourceItemKey`, so two sources cannot
clash. A source id must not contain a `:`. Call `cancel()` when the palette closes.

To search under a scope chip, pass its key as the third argument. Leave it out for a chip such as
All: a source that lists `scopes` is asked only under those.

### Recents

`createRecents` keeps the ids a person chose last, newest first, in any storage with `getItem` and
`setItem`:

```ts
import { createRecents } from '@osdlc/command-palette'

const recents = createRecents({ storage: localStorage, storageKey: `recents:${userId}` })
recents.remember('note:42')
recents.list() // ['note:42']
recents.prune((id) => stillExists(id))
```

Only ids are stored. Look each one up before you show it, since it may have been renamed or deleted.

### Building another UI layer

The Vue layer is made of these functions, and a layer for another framework can use them too:

| Function | What it answers |
| --- | --- |
| `filterGroups` | Which rows a query shows |
| `topHit`, `stepActive`, `settleActive` | Which row is active at first, after an arrow key, and after the rows change |
| `activeScopeKey`, `scopeForPrefix`, `stepScope` | Which chip is active, and which one a typed prefix or a key selects |
| `resultCountText`, `RESULT_COUNT_DELAY_MS` | What a screen reader hears, and how long to wait before saying it |
| `isComposingKey`, `isUnmodified`, `modifiersOf` | What a key press means |
| `createClaimRegistry` | Which contribution is on top, with a `subscribe` to follow changes |

## Alternatives

- [cmdk](https://github.com/pacocoursey/cmdk) is the well-known one, for React.
- [Reka UI](https://reka-ui.com) has headless Vue listbox and combobox components. They own the
  elements, and have no scope chips, async sources or page contributions.
- [cmdk-vue](https://www.npmjs.com/package/cmdk-vue) is a port of cmdk to Vue 3, on top of Reka UI.
  Choose it for one palette whose rows you write as components in the template.
- [Nuxt UI](https://ui.nuxt.com)'s `CommandPalette` is a finished, styled component with fuzzy
  search. Choose it if its look and markup suit you.

This package exists for applications that have several palettes with different markup and want one
behaviour under them.

## Stability

No export is marked experimental. The package is 0.x, so any minor release may break the API. The
CHANGELOG lists each breaking change.

## Licence

`MIT OR Apache-2.0`: under [MIT](./LICENSE-MIT) or [Apache-2.0](./LICENSE-APACHE), at your option.
