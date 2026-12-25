---
title: shell:capture — the module's half of the ⌘K surface
---

⌘K opens one surface with two modes: a capture bar and the command palette.
A module that contributes a `shell:capture` extension gets a capture bar on
that key; a module that contributes nothing gets the command palette it always
had. Both halves are mounted once in `layouts/default.vue`, beside each other.

The frame owns the dialog, the mode arbiter and the keyboard. The module owns
what the sentence meant. Nothing in the frame imports anything from an
experience, and a second experience contributing the point gets the same
surface with no change here.

The surface is a `DsCaptureBar` in a `DsDialogBlur`, both from `@osdlc/ui`, and
[its README](https://github.com/osdlc/osdlc/blob/main/packages/ts/ui/README.md#capture-bar)
documents them. A provider can draw its proposal with the same layer's
`DsMeterRow` and `DsMediaFrame`.

## Contributing a surface

One entry in the module manifest, the same `contributes.extensions` map every
other extension point uses:

```ts
contributes: {
  extensions: {
    'shell:capture': [
      { id: 'notes.capture', component: NoteCaptureProvider, order: 10 },
    ],
  },
}
```

| Field | Means |
|---|---|
| `id` | Unique within the point, conventionally `<module>.<name>` |
| `component` | The provider; wrap it in `defineAsyncComponent` to keep it lazy |
| `order` | Lowest wins — see below |

Two rules decide which provider renders:

- **The active module's, and only its.** The contribution is matched against
  the module that owns the current route (`activeModuleId`), so a surface
  follows the person from screen to screen rather than answering for routes
  its module does not own.
- **The first by `order`.** A capture surface is one field and one proposal,
  so a second contribution from the same module is a mistake the frame
  resolves rather than stacks.

## What the provider is handed

| Prop | Type | Is |
|---|---|---|
| `text` | `string` | What is in the bar right now. The provider interprets it; the bar never does |
| `seed` | `string \| null` | What the surface was opened with, so a seeded phrase can be told from a typed one |
| `context` | `unknown` | Whatever `useCapture().open({ context })` was given. Opaque to the frame |

## What the provider emits

| Event | Payload | Does |
|---|---|---|
| `status` | `{ busy?, confidence? }` | Drives the bar's spinner and its confidence readout. `confidence` is `0–1`, or `null` once a person has edited the proposal by hand |
| `alternatives` | `number` | How many readings the provider is offering. The `↑↓` hint appears only above one |
| `commit` | `{ stay?, summary? }` | Something landed. `summary` is toasted; `stay` keeps the surface open with the bar cleared, and anything else closes it |

The provider renders its own proposal, its own fields and its own alternatives.
The frame never reads the payload beyond the fields above.

## What the provider exposes

The bar's keys arrive as events on the surface, and the surface calls the
provider through `defineExpose`. Every member is optional: a provider with no
fields and no alternatives is still valid, and the shell does nothing for what
is not there.

```ts
defineExpose({
  submit: ({ stay }: { stay: boolean }) => void,
  cycle: (step: 1 | -1) => void,
  focusFields: () => void,
})
```

## The keyboard

This table is the bar's keyboard. `DsCaptureBar` binds it to its own input, so
every row below holds while the caret is in the bar. Inside the proposal's
fields only the keys the provider itself takes are live (`NoteCaptureProvider`
could take `⏎` and `⌘⏎` on its fields), plus `⎋` and `⇧⌘P`, which the
surface handles wherever focus sits (below).

| Key | Does | Who answers |
|---|---|---|
| `⏎` | Commits the proposal as shown | `submit({ stay: false })` |
| `⌘⏎` | Commits and stays open for the next entry | `submit({ stay: true })` |
| `⇥` | Moves focus into the proposal's fields | `focusFields()` |
| `⇧⇥` | Walks back out of them, the browser's own way | Nobody — the bar leaves it alone |
| `↑` / `↓` | Cycles the alternatives | `cycle(-1)` / `cycle(1)` |
| `⎋` | Clears the text, then closes on the next press | The surface |
| `>` | First character only: leaves for the commands, carrying the rest as the palette's query | The surface |
| `⇧⌘P` | Leaves for the commands with the typed text untouched | The surface |

After `⌘⏎` the surface stays up and the provider drops its proposal, which
takes the focused control with it. `ShellCapture` calls the `focus()` that
`DsCaptureBar` exposes, so the caret is back in the bar rather than on the
document body with the next entry going nowhere.

Arrows are unmodified-only and every key is behind the IME guard, both from
`DsCaptureBar`.

`⎋` is handled in exactly ONE place: `ShellCapture`'s own `onKeydown`, on the
element wrapping the whole surface. `DsCaptureBar` deliberately does NOT claim
the key — a dismissable layer dismisses only on an Escape it sees unprevented,
so claiming it in the bar would disarm Escape for any dialog the bar sits in —
and it does not stop the key propagating either. A press in the bar's input
therefore reaches the surface exactly like a press in the proposal's fields,
and the two-step holds wherever focus sits. The bar's `escape` emit is left
unwired for that reason: wiring it as well would run the handler twice for one
press, clearing the sentence and closing on the same key.

`⇥` is claimed whenever a provider is rendered, and the surface forwards it to
`focusFields()`. A provider that exposes no `focusFields` therefore swallows
the key: expose it, or the bar is a keyboard dead end. `⇧⇥` is left alone, so
it walks back out the browser's own way.

From the commands reached either of the last two ways, `⎋` returns to the bar
with the text as it was. Selecting a command closes the whole surface instead.

The two modes are two dialogs, so that return is a swap. `ShellCapture` opens
its dialog on a task boundary rather than in Vue's flush: `⎋` is one keydown
event, the browser runs a microtask checkpoint between the listeners it is
dispatched to, and a dialog mounted inside that window puts a fresh
dismissable layer on top of the stack while the same press is still on its way
up — which the layer answers by closing the surface that had just come back.
Closing stays immediate. The cost is one dialog fade before the bar takes the
caret back, so keystrokes typed inside that quarter second are lost; one
dialog holding both modes is what would close that gap.

## Opening it from a page

```ts
useCapture().open({ text: `${note.title} ` })
```

That is what an "Add to this note" button calls. The mode is the arbiter's: on a route
whose module contributes `shell:capture`, it is the bar.

`useCapture()` also carries `close()`, `toggle()` (what ⌘K does),
`switchToCommands(query?)`, `backToCapture()` and `setText()` — the last of
which is where the leading `>` is read, so the rule lives with the rest of the
arbiter rather than in the component.
