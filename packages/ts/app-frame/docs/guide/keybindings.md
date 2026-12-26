---
title: Keyboard shortcuts
---

A command declares its keyboard shortcuts, the frame picks the one command a key press runs, and a
person can change any of them in Settings. A _chord_ is one combination of keys, written as a string
such as `'mod+shift+n'`. `mod` is ⌘ on macOS and Ctrl elsewhere.

## Declaring chords

`keybinding` on a command takes one chord, a list, or a map by runtime and OS:

```ts
{ id: 'notes.new', title: 'New note', keybinding: 'mod+n', run }

// Several chords. The first is the primary one, which menus and the palette show.
{ id: 'view.split', title: 'Split', keybinding: ['mod+d', 'mod+\\'], run }

// By OS, or by runtime (the desktop shell, or a browser tab).
{ id: 'view.split', title: 'Split', keybinding: { mac: ['mod+d', 'mod+\\'], default: 'ctrl+shift+%' }, run }
{ id: 'tab.close', title: 'Close tab', keybinding: { desktop: 'mod+w' }, run }
```

The most specific entry of a map wins, and its list replaces the wider ones: `desktop.mac`, then
`desktop`, then `mac`, then `default`. An empty list means no chord there.

A context-menu row that does the same as a command names it with `command: 'tab.close'`, so the row
shows that command's chord, the person's own included.

## Which command runs

One press runs one command:

1. A chord that names Shift exactly as it is held goes before one that matches only because the
   keyboard layout needs Shift to type its symbol.
2. A command whose `when` clause holds beats one with no clause.
3. Among equals, the later registration wins.

In a text field, a command runs only if its `when` names `inputFocus`, or its chord holds `mod` and is
not one the field uses for editing.

`pickPress` in `app/utils/keybindingRegistry.ts` is that rule. The window's key handler and the
terminal both call it with the entries of `useKeybindingRegistry()`: one entry per chord, with its
command, whether it is the primary chord, and whether the person chose it.

## Conflicts

Rule 3 means which of two commands on one chord runs can depend on load order. `findChordConflicts(entries, os)`
lists each such pair:

| Two commands on one chord                 | Result                                       |
| ----------------------------------------- | -------------------------------------------- |
| Neither has a `when`                      | `conflict`                                   |
| Both have one, and both can hold at once  | `conflict`                                   |
| One has a `when`, the other has none      | `override`: the first takes the chord on purpose |
| Both have one, and they exclude each other | Not listed                                   |

It tries every value of the context keys the two clauses name. It does not know that two keys exclude
each other, such as `panelFocus.a` and `panelFocus.b`, so say so in a clause: `a && !b`. A pair with
too many keys to try is listed as a conflict with `undecided: true`.

Chords are compared as a US keyboard types them, so `mod+?` and `mod+shift+/` are one chord. On
another layout such a pair can be two different presses. By rule 1 the one that names Shift runs, so
it is a `conflict` when a command without a `when` names Shift and hides one that has a `when`.

In development the frame logs a warning for each conflict in the window. To fail a test instead,
check the commands your app registers:

```ts
const commands = resolveWindowCommands(
  usePlatform().commands,
  { id: 'main', mode: 'workbench' },
  { runtime: 'desktop', os: 'mac' },
)
const conflicts = findChordConflicts(keybindingEntries(commands), 'mac')
expect(conflicts.filter((c) => c.kind === 'conflict')).toEqual([])
```

## A person's own shortcuts

Settings has a "Keyboard shortcuts" section, which `shell.openKeyboardShortcuts` opens from the
palette. It lists every command of the main window with its chords, where they work and any conflict. A person can
change the shortcut, add another, remove it, or reset it. `appConfig.shell.hiddenSettings` with
`shell.keybindings` leaves the section and that command out.

![The Keyboard shortcuts section, filtered to "note", with a conflict on two commands](./screenshots/keyboard-shortcuts-light.png)

The changes are saved through your settings transport (`provideTransport`), in the namespace
`keybindings`:

```json
{ "overrides": { "notes.new": ["mod+u"], "view.split": [] } }
```

An entry replaces all chords of that command, in every runtime and OS, and an empty list leaves the
command without one. A change applies at once in every window, in a focused terminal too. An entry
for a command that is not registered does nothing and is listed at the foot of the section. Without a
transport, nothing is kept.

`useKeybindingOverrides()` gives the same from code: `overrides`, `set(id, chords)`, `reset(id)` and
`error`.

Not covered: native menu accelerators, which your Tauri menu sets by itself and which keep working
after a person changes the command's chord, and chords handled by an editor's own keymap.
