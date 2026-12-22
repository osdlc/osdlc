# @osdlc/ui

The shared UI component library for the determined app ecosystem, as a Nuxt
layer: `D`-prefixed, intent-driven components (`DsButton`,
`DsCommandPalette`, …) routed through the semantic `--ds-*` design tokens, so
theming is a token swap rather than a component fork.

## Theme presets

Built-in presets, picked with `appConfig.appearance.theme` (first paint) or the appearance
settings (docs/theme-authoring.md). `rsh` is the family site's look: warm greys and its blue. The
personal dashboard sets it, so its Nuxt UI classes (`text-default`, `bg-elevated`, `border-default`
and the rest) take the family site's values; fitness sets `sequoia`.

## Phone rules

Every app that extends the layer gets these from `app/assets/css/main.css` and `app/app.config.ts`:

- Safe-area utilities: `top-safe-N`, `right-safe-N`, `bottom-safe-N`, `left-safe-N` and the `pt-`,
  `pr-`, `pb-`, `pl-` forms. `top-safe-2` is `top-2` plus the notch inset. The insets are non-zero
  only where the app head sets `viewport-fit=cover`.
- On a touch screen (`@media (pointer: coarse)`; a mouse or trackpad is unchanged): field text is
  at least 16px (fields, the `DsSelect` trigger, `[contenteditable]`), `--ds-control-h-xs/sm` are 36px
  and `--ds-control-h-md` is 44px, and `DsButton`, `DsIconButton`, `DsInput` and `DsSelect` have a
  `min-h-9` floor (`app.config.ts`).
- Overscroll is opt-in. A desktop window stamps `data-ds-overscroll="none"` on `<html>`
  (`app.head.htmlAttrs` in its `nuxt.config.ts`; `@sdlc/app-frame` does it for every product) so the
  window does not rubber-band. A web app leaves it off and keeps pull-to-refresh.
- Not floored on touch: `DsTagInput` (its field text is 16px, its row height is not) and
  `DsPropertyEditor` (`--ds-pe-control-h: 22px` has no coarse override). A hand-made control needs its
  own `min-h-9`.
- `DsDialogBlur anchor="top"` is placed in `dvh`, and its panel, the `DsCommandPalette` list and the
  `DsQuickPick` results are `overscroll-contain`.
- Dialogs keep inside the notch and the home indicator: `DsDialogBlur` and `DsCommandPalette` give up
  the larger safe-area inset on each axis, the palette sheet pads its foot, and `DsToast` sits inside
  them. `DsDialogBlur` is also lifted above the iOS keyboard (`useVisualViewport`).
- Android's back button or gesture closes `DsDialogBlur`, `DsConfirmDialog` and `DsCommandPalette`
  (`useCloseWatcher`, which a menu or drawer can use too). Back closes only the newest.

## Dialogs

`DsDialogBlur` is the one dialog for a form, a viewer or a question that is not a confirm. It is
built on `UModal`: the portal, the focus trap and restore, the body scroll lock and Escape come from
there, and a dialog opened over another sits on top and takes Escape and back first.

- `v-model` is a boolean, or the item shown (open while it is set, `null` on close). Slots render
  while the dialog leaves with what they had, so `selected.name` is safe in them.
- `changes` takes a form's editable values. Once they differ from when the dialog opened, Escape, a
  scrim click and back ask "Discard your changes?" first. This asks through `useDsConfirm`, so mount
  `DsConfirmDialog` once in the app.
- `bare` and `scrim="media"` are for a photo or video viewer: no panel, a darker scrim, an
  `#outside` slot for arrows and a close button. `flush` drops the body padding for content that
  draws its own header and footer.
- `close` carries `escape`, `scrim`, `back` or `programmatic`; `update:modelValue` and `close` fire
  at once on a request to close, whether or not the host follows.
- Replace `window.confirm` with `useDsConfirm().confirm(...)`; `DsConfirmDialog` is the host.
