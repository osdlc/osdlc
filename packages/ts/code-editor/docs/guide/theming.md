---
title: Theming the code editor
description: Every CSS variable the code editor reads, what it colours, and what happens without it.
---

The editor has no palette. It reads `--ds-*` CSS variables, the names of the design tokens in
[`@osdlc/ui`](https://github.com/osdlc/osdlc/tree/main/packages/ts/ui#readme). An app that uses that
layer needs no setup, in light or dark. Any other app sets the variables on the editor or on an
element around it:

```css
.my-app {
  --ds-text-primary: #1f2328;
  --ds-viz-cat-2-ink: #8250df; /* keywords */
  --ds-viz-cat-5-ink: #0a3069; /* strings */
}
```

Every colour variable has a fallback made of the current text colour or `transparent`, so an app that
sets none gets a readable editor in one colour. The font falls back to the system's monospace one,
and the radii to a few pixels.

## Text and surfaces

| Variable | What it colours |
| --- | --- |
| `--ds-text-primary` | Text, the caret and the active-line wash |
| `--ds-text-secondary` | Operators, punctuation and the active line's number |
| `--ds-text-muted` | The fold placeholder, and a diff's hunk headers and signs |
| `--ds-text-dim` | Comments and line numbers |
| `--ds-bg-surface` | The frame's background |
| `--ds-bg-elevated` | The search panel and tooltips |
| `--ds-bg-chip` | The fold placeholder and the search panel's buttons |
| `--ds-border` | The frame, panels, their fields and buttons, and tooltips |
| `--ds-border-subtle` | The line beside the gutter |
| `--ds-accent` | Links, and the wash on search and selection matches, matching brackets and a pressed button |
| `--ds-accent-wash` | The selection |
| `--ds-focus-ring-color` | The focus ring |
| `--ds-status-error`, `--ds-status-error-ink` | A bracket with no match, invalid syntax, and the marker of a hidden character |

`--ds-font-mono` is the font. `--ds-radius-surface`, `--ds-radius-sm` and `--ds-radius-xs` round the
frame, the tooltips, and the fold placeholder and hidden-character markers.

## Syntax

| Variable | What it colours |
| --- | --- |
| `--ds-viz-cat-1-ink` | Property and attribute names |
| `--ds-viz-cat-2-ink` | Keywords and headings |
| `--ds-viz-cat-3-ink` | Types, classes and namespaces |
| `--ds-viz-cat-4-ink` | Numbers, booleans and null |
| `--ds-viz-cat-5-ink` | Strings and regular expressions |
| `--ds-viz-cat-6-ink` | Annotations and processing instructions |
| `--ds-viz-cat-7-ink` | Function calls and labels |
| `--ds-viz-cat-8-ink` | Names where they are defined |

## Diffs

`--ds-diff-add-bg` and `--ds-diff-del-bg` tint added and removed lines. Without them the tints are
mixed from `--ds-status-success` and `--ds-status-error`. Keep your own values translucent: the
selection is drawn behind the lines, and an opaque tint hides it.

## Beyond the variables

The frame is the `.code-surface` element. Its border, background and font size have no specificity,
so any class you put on the component can change them. So can a reset that styles `div` or `*`: if
the border is gone, set it with a class. Tailwind CSS 4 keeps its utilities in a cascade layer,
which loses to every style outside one, so mark those as important: `border-0!`.

The frame's `display` and `overflow` are the component's own, so hide it with `v-show` or `v-if`.

To change a rule inside the editor, pass an `EditorView.theme` in `extensions`. At the same selector
it wins over the package's theme without `!important`.
