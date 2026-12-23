---
title: Confirmations and refusals
---

Two components cover the two shapes a destructive or consequential action
needs: `DsConfirmDialog` for "are you sure", and `DsConflictDialog` for "this
could not happen, here is why and what to do next". They are never
interchangeable — a refusal is not a question, and `DsConflictDialog` never
grows a "hide this in the future" checkbox.

## DsConfirmDialog: ask once, then remember

`DsConfirmDialog` is a mount-once singleton, driven by `useDsConfirm()`:

```ts
const { confirm } = useDsConfirm()
const ok = await confirm({
  title: 'Delete review',
  message: 'Moves review.md to .trash — recoverable, not permanent.',
  confirmLabel: 'Delete',
  intent: 'danger',
})
```

Mount `<DsConfirmDialog />` once near the app root. Every `confirm()` call
from anywhere in the app renders through that one instance; a second call
while the first is still open settles the first as cancelled rather than
orphaning it.

### Hiding a question after the first answer

Pass `rememberKey` to group a question with a stored preference:

```ts
await confirm({
  message: 'Moves review.md to .trash — recoverable, not permanent.',
  rememberKey: 'agent-pants.delete-component',
})
```

With `rememberKey` set, the dialog additionally renders a "Hide this message
in the future" checkbox. Check it and confirm, and `useDsConfirmPreference`
hides that key: every later `confirm()` call sharing the same key resolves
`true` immediately, with no dialog. Nothing else about the call site
changes — a caller always awaits `confirm()` the same way, whether or not
the question is currently hidden.

Two keys are independent. Hiding `agent-pants.delete-component` says
nothing about `agent-pants.rename-component`; each destructive action a host
app confirms should use its own key, scoped to what the checkbox actually
means to the person checking it.

### Restoring a hidden question

`useDsConfirmPreference()` exposes the other side:

```ts
const { hiddenKeys, isHidden, show, resetAll } = useDsConfirmPreference()

isHidden('agent-pants.delete-component') // true, once hidden
show('agent-pants.delete-component')      // un-hide just this one
resetAll()                                // "Show confirmations again"
```

A settings page lists `hiddenKeys` (or just offers one "Show confirmations
again" button wired to `resetAll()`) to give hidden questions back. The set
persists as JSON in `localStorage['osdlc-ui.confirm-hidden']`, the same
`osdlc-ui.` prefix and defensive access (`useAppearance`'s
localStorage-backed store) the rest of the appearance system uses — a
missing `window`, a full quota, or malformed JSON all degrade to an empty
set rather than throwing.

## DsConflictDialog: a refusal is not a question

A write can come back `ok: false` for reasons a confirmation cannot express:
a name or path already taken, a stale CAS etag, a partial failure that
landed the first half of a two-step op and not the second. Each of these
needs the reason and a way forward shown — never silenced, never turned
into a toast, and never given a "hide this in the future" checkbox, because
there is nothing routine about a refusal to hide.

```vue
<DsConflictDialog
  v-model:open="open"
  title="Could not rename review"
  reason="A component named diff-review already exists in core."
  :details="['marketplaces/acme/plugins/core/skills/diff-review.md']"
  status="error"
>
  <template #actions>
    <DsButton intent="neutral" @click="open = false">Choose a different name</DsButton>
    <DsButton intent="primary" @click="open = false">View diff-review</DsButton>
  </template>
</DsConflictDialog>
```

Unlike `DsConfirmDialog`, each caller mounts its own `DsConflictDialog`
instance with `v-model:open` — a refusal carries content specific to what
collided, so there is no shared queue to route it through. The footer has
no built-in buttons: every refusal's way forward is different (retry with a
new name, reload from disk, keep the local copy, retry one failed step), so
callers supply their own through the `actions` slot.

`status` defaults to `'error'` and drives the icon glyph — the same
wash/ink token pair `DsToast` uses for its own status icon
(`--ds-status-*-wash` behind the circle, `--ds-status-*-ink` on the icon). `title`
falls back to the status label (`STATUS_LABELS[status]`) when the caller has
nothing more specific to say.
