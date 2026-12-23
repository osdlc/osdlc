---
title: Field info — DsFieldRow
---

`DsFieldRow` is a labelled form field for an entity-editing surface: a label,
an optional info popover, the caller's control, and helper text. It exists
so a field backed by a named storage key — a frontmatter key, a database
column, whatever the consumer's data model calls it — can say what it does
and where it's kept without every consumer hand-rolling the same label row.

Promoted from Agent Pants' `ApFieldRow`. The name follows what the
component renders — a full row with a slotted control, not only the info
affordance — rather than the narrower `DFieldInfo` name an earlier design
mock used for the info button alone.

## Anatomy

Top to bottom:

1. **Label**, `text-(--ds-text-primary)`, `font-medium`, `text-[13px]`.
2. **Required marker**, `*` in `--ds-status-error-ink`, shown beside the label
   when `required` is set. Presentational only — validation stays with the
   caller.
3. **Info popover trigger**, an `i-lucide-info` icon button, shown only when
   there is something to say (`help`, `storedAs`, `note`, or `docHref` is
   passed). Opens a popover with:
   - the `help` sentence, if given;
   - "Stored as" followed by `storedAs` in a `<code>` element, if given —
     generic wording, no assumption about frontmatter or any other storage
     shape;
   - the `note` line, if given — for a field that is local configuration
     rather than shared/published data;
   - a "Learn more" link to `docHref`, if given — a plain `NuxtLink`, not
     a help-button component import (this package does not depend on an app frame). Clicking it closes the popover.
4. **The control**, full width, from the default slot.
5. **Description**, `text-(--ds-text-secondary)`, `text-xs`, always visible
   (not gated behind the popover) — the ApFieldRow field this was promoted
   from used it for short, always-relevant hints like "Required" or
   "Comma separated."

## What it does not do

- No validation. `required` is a visual marker; the caller's control and
  its own state own whether a value is actually present.
- No read-only affordance. A read-only field is a disabled control passed
  into the default slot — `DsFieldRow` never disables or dims itself.
- No storage-specific wording. `storedAs` states the key; a caller wanting
  a fuller sentence ("Stored in frontmatter as…") composes it into `help`
  or `note` instead.

## Props

| Prop | Type | Default | Purpose |
|---|---|---|---|
| `label` | `string` | — | The field's name, shown above the control. |
| `description` | `string?` | `undefined` | Always-visible helper text under the control. |
| `help` | `string?` | `undefined` | What the field does — first line of the popover. |
| `storedAs` | `string?` | `undefined` | The storage key, shown verbatim: `` Stored as `<key>` ``. |
| `note` | `string?` | `undefined` | An extra popover line for a caller-local field. |
| `required` | `boolean` | `false` | Shows a required marker beside the label. |
| `docHref` | `string?` | `undefined` | Route to a fuller reference page; renders a "Learn more" link. |

Default slot: the control. It is given two ids. `labelledBy` is the label's,
for a control that takes its name from it (`aria-labelledby`). `describedBy`
is the description's (undefined with no description), for a control that
should carry it as its own `aria-describedby`. No named slots.

## Accessibility

- The row is `role="group"` with an `aria-label` matching the label (plus
  `" (required)"` when `required` is set), so a test or a screen reader can
  address the field by name regardless of what the slotted control is.
- With a `description`, the group is `aria-describedby` it, so a screen
  reader reads it with the field and not only when the group is browsed.
- The info trigger is a real `<button>`, `aria-label="About <label>"`,
  reachable by Tab and activated by Enter/Space.
- The popover content is itself `role="group"` with the same `aria-label`,
  giving it an accessible name independent of the trigger.
- Both themes: every color routes through `--ds-*` tokens, no raw palette.
