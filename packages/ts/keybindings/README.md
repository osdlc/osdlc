# @osdlc/keybindings

Keyboard shortcuts for web applications. Comparing `event.key` with a letter works until someone
types `/` with Shift on a German keyboard, presses Ctrl+K on a Russian one, confirms a Japanese word
with Enter, or types a `?` into a text field. This package handles those cases, and it chooses
between shortcuts that share a chord.

It has two entries:

- `@osdlc/keybindings`: plain TypeScript with no framework and no dependencies.
- `@osdlc/keybindings/vue`: a Vue 3 composable that runs shortcuts while a component is mounted.

A chord is one key with its modifiers, pressed together. Do not use this package for sequences, such
as `g` and then `i`. It has none.

## Install

```sh
npm install @osdlc/keybindings
```

The `./vue` entry needs `vue` 3.5.2 or later, an optional peer dependency. The package is ESM only.
The core runs in evergreen browsers and in Node.js 22 or later.

## Quick start with Vue

```vue
<script setup lang="ts">
import { useKeybindings } from '@osdlc/keybindings/vue'
import { ref } from 'vue'

const open = ref(false)

useKeybindings(
  [
    { chord: 'mod+k', run: () => (open.value = !open.value) },
    { chord: '/', run: () => (open.value = true) },
    { chord: 'esc', when: 'dialogOpen', inTextField: true, run: () => (open.value = false) },
  ],
  { lookup: (key) => (key === 'dialogOpen' ? open.value : undefined) },
)
</script>
```

The bindings can also be a ref or a getter. `enabled` turns them off, and `platform` says what `mod`
means. When several components bind the same chord, the one mounted first takes it.

## Quick start without a framework

```ts
import { matchBinding } from '@osdlc/keybindings'

const bindings = [
  { chord: 'mod+s', run: save },
  { chord: '?', run: showHelp },
]

document.addEventListener('keydown', (event) => {
  const binding = matchBinding(event, bindings)
  if (!binding) return
  event.preventDefault()
  binding.run()
})
```

## Chords

Write a chord as `mod+shift+p`, in any order and case. The modifiers are:

| Modifier | Key |
| --- | --- |
| `mod` | ⌘ on macOS, Ctrl elsewhere |
| `ctrl` | Ctrl on every system |
| `meta` | ⌘, the Windows key or Super |
| `shift`, `alt` | Shift, and Alt or ⌥ |

The key is what `KeyboardEvent.key` reports, such as `k`, `/`, `f2` or `enter`. `left`, `right`, `up`,
`down`, `esc`, `space` and `plus` are short names. A chord that does not name exactly one key throws.

- A modifier the chord does not name must not be held. The one exception is the Shift that a layout
  needs to type a symbol, so write `?` and not `shift+?`.
- By default `mod` accepts ⌘ and Ctrl. Pass a `platform` (`mac`, `windows`, `linux` or `other`) to
  accept only the right one.
- With ⌥ or a shifted symbol, and on a layout without Latin letters, a chord matches by the physical
  key. The exception is a key that types other punctuation there: `mod+/` does not match the Russian
  slash key, which types `.`.
- On Windows, a character typed with AltGr is never a chord, although the browser reports Ctrl and Alt
  as held. Firefox on macOS reports ⌥ in the same way, so chords with `ctrl+alt` need
  `platform: 'mac'` there.

`matchChord(event, chord, platform)` checks one chord against one event. It does not look at text
fields or input methods. `parseChord` gives a chord's parts, and `chordIdentity` gives one spelling
to compare two chords by.

### Show a chord

```ts
import { chordHint } from '@osdlc/keybindings'

chordHint('mod+shift+p', 'mac') // '⌘⇧P'
chordHint('mod+shift+p', 'windows') // 'Ctrl+Shift+P'
```

### A chord per system

A browser keeps ⌘W for itself, so an application that also has a desktop version needs another chord
there:

```ts
import { resolveChord, type ChordSpec } from '@osdlc/keybindings'

const closeTab: ChordSpec = { desktop: 'mod+w', web: { default: 'alt+w', mac: 'ctrl+w' } }
resolveChord(closeTab, { runtime: 'web', os: 'mac' }) // 'ctrl+w'
```

The most specific entry wins: the runtime's system, the runtime, the system, then `default`. The
result is `undefined` when none applies. `runtime` is optional.

## Bindings

A binding is an object with a `chord` and any fields of your own. These fields say when it applies:

| Field | Meaning |
| --- | --- |
| `when` | A condition, described below |
| `inTextField` | Whether it works while a text field has focus |
| `notInside` | A selector for areas that keep the chord, such as `.cm-editor` |

Without `inTextField`, a chord works in a text field when it is a command there too, which
`isAppChord` decides. `mod+k` is one. `/`, `esc`, `mod+c`, `mod+left` and `ctrl+e` are not: they
type, edit or move there.

`matchBinding` returns the binding to run, or `null`. A binding whose `when` holds beats one without
a `when`, and among equals the last one wins. Nothing matches while an input method is composing, on
key repeat, or after another handler has called `preventDefault()`.

For other rules, find the candidates with `matchChord` and pass them to `pickBinding`. It takes no
event, so a list of shortcuts can also use it to show which one is active.

### Conditions

A `when` is a condition over values that your `lookup` function gives:

```ts
{ chord: 'delete', when: "listFocus && mode != 'readonly'", run: remove }
```

It has `!`, `&&`, `||`, parentheses, and `==` or `!=` between a key and a quoted string, `true` or
`false`. A key alone holds when its value is truthy. `inputFocus` is always known: it holds while a
text field has focus, and naming it makes the binding eligible there.

`parseWhen` parses a condition. It gives the keys it reads and an `evaluate` function, and throws
`WhenSyntaxError` for a bad one.

### Mistakes in a binding

`matchBinding` and `useKeybindings` skip a binding whose chord or condition is invalid, and report it
to the console once. To find a mistake before someone presses a key, such as in a user's settings,
call `parseChord` and `parseWhen` on each binding when you load it. Both throw.

## Checks for your own handlers

| Function | What it answers |
| --- | --- |
| `isComposingKey` | Does this key press belong to an input method? Then leave Enter and Escape alone |
| `isTextField` | Is a key press on this element text? |
| `isUnmodified` | Is no modifier held? An arrow with one belongs to the text field |
| `targetOf` | Which element did the event start on, also inside an open shadow root? |

## Alternatives

- [tinykeys](https://github.com/jamiebuilds/tinykeys) is very small and has sequences. You handle
  text fields, conditions and labels yourself.
- [TanStack Hotkeys](https://tanstack.com/hotkeys) has sequences, key-state tracking and shortcut
  recording. Choose it when you need those.
- [VueUse](https://vueuse.org/core/useMagicKeys/)'s `useMagicKeys` gives reactive key state. Choose
  it to know which keys are held.

This package exists for applications where several features bind the same chord, and a condition
decides which one runs.

## Stability

No export is marked experimental. The package is 0.x, so any minor release may break the API. The
CHANGELOG lists each breaking change.

## Licence

`MIT OR Apache-2.0`: under [MIT](./LICENSE-MIT) or [Apache-2.0](./LICENSE-APACHE), at your option.
