---
title: Notifications — DsToast house style
need_human_review: true
---

`DsToast` is the suite's one transient, non-blocking notification surface.
This document is the settled design for it: what it looks like, how status
reads, and the behavioral rules `useDsToast` enforces. It exists so `DsToast`
reads as a sibling of `DsStatusDot`, `DsBadge`, and `DsConfirmDialog` — built
from the same tokens and the same intent vocabulary — rather than a
dropped-in toast library with its own conventions.

Two things a notification here is explicitly not: a colored-stripe card with
blue link actions (the generic pattern this design replaces), and a
blocking confirmation (that's `DsConfirmDialog` — see its own header comment
for the line between them).

## Anatomy

Top to bottom, left to right:

1. **Status glyph**, leading. A small icon in a tinted circle for
   `success` / `warning` / `error` / `info`; a bare `DsStatusDot` for
   `neutral` (§ Status encoding).
2. **Title**, `text-(--ds-text-primary)`, `font-medium`, `text-xs`.
3. **Description**, optional, `text-(--ds-text-secondary)`, `text-xs`,
   directly under the title.
4. **Dismiss control**, trailing, top-aligned with the title: a
   `DsIconButton` (`icon="i-lucide-x"`, `intent="ghost"`, `size="xs"`,
   `aria-label="Dismiss"`). Not a bare `×` glyph — it gets the same hover
   wash, focus ring, and hit target every other icon button gets.
5. **Actions row**, optional, under the body, right-aligned: up to two
   `DsButton`s (§ Actions).

There is no colored border, stripe, or edge treatment anywhere on the card.
The card itself is `surfaceClasses('overlay')` — `--ds-bg-elevated`,
`--ds-border`, `shadow-lg`, `--ds-radius-md` — identical to a menu or a
popover. Status is a property of the glyph and nothing else.

## Status encoding

The rest of the system encodes status on a dot or an icon, never on a
container's edge (`DsStatusDot`, `DsBadge`). `DsToast` follows the same rule:

| Status    | Glyph                                    | Ink                       | Tile background            |
|-----------|------------------------------------------|---------------------------|----------------------------|
| `success` | `i-lucide-check-circle`                  | `--ds-status-success-ink` | `--ds-status-success-wash` |
| `warning` | `i-lucide-triangle-alert`                | `--ds-status-warning-ink` | `--ds-status-warning-wash` |
| `error`   | `i-lucide-x-circle`                      | `--ds-status-error-ink`   | `--ds-status-error-wash`   |
| `info`    | `i-lucide-info`                          | `--ds-status-info-ink`    | `--ds-status-info-wash`    |
| `neutral` | `DsStatusDot` (no icon, no tile)         | `--ds-text-muted`         | —                          |

The icon statuses render as a `size-6` circle filled with the status's
`-wash` token (the same tinted-ground token a callout or banner uses,
design-system.md §2c) with the `size-3.5` icon inked in the status's
`-ink` token on top — the same ink/fill split DsConfirmDialog's danger glyph
established, generalized to all four non-neutral kinds and moved onto the
shared `-wash` token instead of a hand-rolled opacity value. `neutral` has
no wash token in the system (design-system.md §2c lists wash/edge pairs for
`success`/`warning`/`error`/`info` only), so it stays a plain muted dot —
which also reads correctly as "this one is genuinely low-key" next to the
other four.

`STATUS_LABELS[status]` supplies the title when a caller omits one.

## Density

- Card: `max-w-sm` (384px), `p-3`, `gap-2.5` between glyph / body /
  dismiss.
- Text: `text-xs` throughout, not the compact chrome's smaller sizes — a
  toast is read-content, not chrome.
- Actions: `DsButton size="xs"` — the 22px control height, so two buttons
  plus a title never push a toast past its two-line default height.
- Icon tile: `size-6`; icon glyph inside it `size-3.5`; `DsStatusDot` for
  neutral stays its own `sm` default.

**Compact row.** A toast with no `description` and at most one action (only
`action`, only `secondary`, or neither — never both) collapses to a single
row: icon, title, the sole action (if any), dismiss, all vertically centered
on one line instead of the title's block wrapping the action underneath it.
This is automatic, derived from the item's own content — not a prop, since
there is nothing about it a caller needs to state that isn't already implied
by omitting `description` and passing at most one action. A toast with a
description, or with both `action` and `secondary`, always keeps the
two-row layout: the action row has nowhere else to go once there's a second
line of text or two buttons to fit. The sole action in a compact row keeps
whichever intent its slot implies — `intent="primary"` if it came from
`action`, `intent="neutral"` if it came from `secondary`.

## Placement

Fixed to the bottom-end corner of the viewport, teleported to `body`,
`z-[60]`, above a dialog's `z-50`. This is where an app frame already puts it:
a frame mounts `<DsToast />` bare in `app.vue` with no positioning override, so `DsToast` has always owned its own
corner. New toasts stack outward from that corner with the newest closest to
the edge; each item keeps its natural document flow so the stack reflows
when one dismisses.

## Timing

- Default auto-dismiss: 4000ms, unless a caller passes `duration`.
- `duration: 0` means sticky — no auto-dismiss, dismissed only by the ×
  or Esc.
- **`error` is always sticky.** Any caller-supplied `duration` is ignored
  for `status: 'error'` — an error is not allowed to disappear on its own.
- **An item with an `action` is always sticky** until that action (or the
  secondary action, or the dismiss control) is used — an offered action
  has to stay reachable, not vanish out from under a slow reader.
- **Hover and focus pause the countdown.** Moving the pointer over a toast,
  or moving keyboard focus into it (Tab lands on an action or the dismiss
  button), stops its timer with whatever time is left; leaving resumes
  from there rather than restarting the full duration. The timer resumes
  only once both have left: the pointer passing over a focused toast does
  not restart it.
- Esc dismisses the newest (last-shown) toast, from anywhere in the page —
  it does not require focus inside the stack. An Esc the focused control
  (or anything between it and the window) already used — it called
  `preventDefault` — is left alone. A control that prevents every Esc
  therefore keeps Esc from dismissing toasts while it has focus.

## Actions

- `action` (optional): the primary affordance — `DsButton intent="primary"
  size="xs"`. Something like "Undo" or "Retry".
- `secondary` (optional): a lower-emphasis second affordance —
  `DsButton intent="neutral" size="xs"`. Something like "Show details" or
  "View log".
- At most these two. A third affordance is a sign the message wants
  `DsConfirmDialog` or a real page, not a toast.
- Selecting either action runs its handler, then dismisses the toast —
  the same "acted on" semantics a confirm dialog's buttons have.
- No inline text or link-styled actions, ever. `ActionIntent`'s `link`
  variant (blue, underlined-on-hover text) is for inline prose, not for a
  toast action — that combination is exactly the pattern this design
  replaces.

## Motion

Enter/leave uses the axis-owned fade tokens (design-system.md §2d) —
`--ds-motion-fade` in, the faster `--ds-motion-fade-out` out — paired with a
small `translateY` so a toast visibly arrives from, and leaves toward, the
corner it's stacked in, matching `DsToast.vue`'s existing transition-class
exception (design-system.md §15e item 1).

`prefers-reduced-motion: reduce` drops the transform entirely and shortens
both transitions to near-zero, leaving a plain opacity swap. There is no
suite-wide reduced-motion switch, so the query is scoped to this
component's own transition classes.

## Accessibility

- `role="status"` for `success` / `warning` / `info` / `neutral` (polite announcement);
  `role="alert"` for `error` (assertive) — the split is a per-status default,
  since `DsToast` already knows the status.
- The dismiss control and both actions are real `<button>`s (via
  `DsIconButton`/`DsButton`), so they're keyboard-reachable by Tab in DOM
  order and activate on Enter/Space with no extra wiring.
- Esc dismisses the newest toast regardless of where focus currently is,
  unless the focused control already used that Esc.
- Focus-visible ring on every interactive element, from the `UButton`
  that `DsButton` and `DsIconButton` render.
- With a dialog open the toasts stay readable to a screen reader, and a press on
  one leaves the dialog open. Tab does not reach them until the dialog closes,
  since the dialog keeps focus. A host's own `UModal` needs the second part itself:
  cancel its `content.onPointerDownOutside` when the press is inside
  `[data-ds-toast]`.
- The status glyph carries meaning redundantly with the title text — a
  screen reader announces the title/description regardless of whether it
  also exposes the icon, so no separate `aria-label` is needed on the
  glyph itself.

## What callers get

`useDsToast().show()` takes a `DsToastItem` without its `id`. The
`success`/`warning`/`error`/`info` shorthands take `title`, an optional
`description`, and an optional object of `duration`, `action` and
`secondary`:

```ts
interface DsToastItem {
  id: string
  status: StatusKind
  title?: string
  description?: string
  duration?: number
  action?: { label: string; onSelect: () => void }
  secondary?: { label: string; onSelect: () => void }
}
```
