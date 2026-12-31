// Nuxt UI defaults every form control to `color: 'primary'`, which paints an
// indigo focus ring on a design system whose form surfaces are neutral. Making
// neutral the default here means a raw `UInput` / `UTextarea` / … matches the
// `Ds*` wrappers without either one pinning props at the call site; `primary`
// on a control stays available as an explicit opt-in, which still wins.
// `variant: 'outline'` is already Nuxt UI's own default — it is restated so
// the pair that defines a control's chrome reads as one decision.
const formControlDefaults = { defaultVariants: { color: 'neutral', variant: 'outline' } }

// Nuxt UI paints a control's `outline` fill and every overlay's floating
// panel with `bg-default` — the page ground (`--ui-bg`) — so a raw control
// matches the page behind it, and a modal/popover matches the page behind
// THAT: a control sitting inside an open overlay reads as one flat colour.
// The `--ui-* ← --ds-*` bridge (tokens.css) stays one-way and untouched;
// these restate Nuxt UI's OWN `bg-muted` / `bg-elevated` bridge classes per
// component, in app config so the change reaches every consumer of this layer:
//   - controls (input, textarea, select, selectMenu, inputMenu, inputNumber)
//     land on `bg-muted` (→ `--ui-bg-muted` → `--ds-bg-surface`), the rung
//     `DsTagInput` already pins by hand.
//   - overlay panels (modal, popover, slideover, drawer, tooltip,
//     dropdownMenu, and select/selectMenu/inputMenu's own dropdown) land on
//     `bg-elevated` (→ `--ui-bg-elevated`), the rung `DsMenu` already reads
//     via `surfaceClasses('overlay')`. Their `arrow` slot (where they have
//     one) moves with it, so an anchored panel doesn't point with a
//     page-ground triangle.
// Each string below is appended after Nuxt UI's default: `tv({ extend })`
// concatenates override after base (tailwind-variants' `mergeObjects` /
// `joinObjects`) and `tailwind-merge` then drops the earlier same-group
// class, so only the changed utility needs stating, not the rest of the
// class list. `select` (and `selectMenu`, which inherits it) additionally
// bakes a `disabled:bg-default` into its `outline` variant at the library's
// own build step, so that override restates the modifier too. The installed
// theme is one bundled file, `node_modules/@nuxt/ui/dist/shared/ui.*.mjs`,
// not per-component `runtime/theme/*.js` files.
const controlFill = { variants: { variant: { outline: 'bg-muted' } } }
const selectFamilyFill = { variants: { variant: { outline: 'bg-muted disabled:bg-muted' } } }
// The theme ships only `fill-bg`, `fill-default` and `fill-inverted` — no
// `fill-elevated` utility — so the arrow takes the CSS var directly.
const overlayFill = { slots: { content: 'bg-elevated', arrow: 'fill-[var(--ui-bg-elevated)]' } }

// Moving a menu's content panel onto `bg-elevated` also swallows the item
// highlight Nuxt UI paints from that same rung: `select`/`selectMenu`/
// `inputMenu` highlight a row with `before:bg-elevated/50`, `dropdownMenu`
// with `before:bg-elevated` (active) / `before:bg-elevated/50` (hover).
// Composited over a panel that is now solid `bg-elevated`, both resolve to
// the panel's own colour and the highlight disappears. Restate it one rung
// further out, on `bg-accented` (→ `--ds-bg-hover`), the rung `DsMenu`
// already uses for its own row highlight.
const overlayFillWithItemHighlight = {
  slots: {
    ...overlayFill.slots,
    item: 'data-highlighted:not-data-disabled:before:bg-accented pointer-coarse:min-h-11 pointer-coarse:items-center',
  },
}
const dropdownMenuHighlight = {
  variants: {
    active: {
      true: { item: 'before:bg-accented' },
      false: { item: 'data-highlighted:before:bg-accented data-[state=open]:before:bg-accented' },
    },
  },
}

// Nuxt UI sizes these from padding, not `--ds-control-h-*`, so on touch (`pointer-coarse`) they
// stay around 24-28px. `min-h-9` is 36px. On a button, `touch-target` (see `assets/css/main.css`) makes
// the area that takes a tap 44px high.
const touchFloor = { slots: { base: 'pointer-coarse:min-h-9' } }
const touchFloorButton = {
  slots: { base: 'pointer-coarse:min-h-9 touch-target' },
  compoundVariants: [
    { square: true, class: 'pointer-coarse:min-w-9 pointer-coarse:justify-center' },
  ],
}

// A plain object in plain JavaScript: no `defineAppConfig`, no type syntax.
// When a consumer installs this layer under Bun's isolated store, the second
// `node_modules/` inside the path defeats Nitro's layer exemption, and Nitro
// then bundles this file untouched: no auto-import injected, no TypeScript
// stripped. A bare `defineAppConfig` throws at startup and `satisfies` fails
// to parse. `defineAppConfig` is an identity function, so nothing is lost at
// runtime; tests/appConfig.test.ts holds the compile-time shape check instead.
export default {
  ui: {
    // These color NAMES exist so Nuxt UI's variant machinery and the
    // Storybook token generator have aliases to chew on. The PAINTED values
    // come from the `--ui-* ← --ds-*` bridge at the foot of tokens.css
    // (design-system.md §12) — do not read the names as the palette.
    colors: {
      primary: 'indigo',
      secondary: 'sky',
      success: 'emerald',
      info: 'sky',
      warning: 'amber',
      error: 'rose',
      neutral: 'zinc',
    },
    button: touchFloorButton,
    // `pill` (Nuxt UI's own default) sets `grow` on every trigger, so tabs
    // stretch to fill the row's width regardless of how many there are or
    // how long their labels are. `link` sizes each trigger to its label and
    // left-aligns the row — the shape every content-level tab strip in the
    // suite actually wants. A screen that genuinely wants filled, pill-style
    // tabs still opts in with `variant="pill"` on that one `UTabs`.
    tabs: {
      defaultVariants: {
        variant: 'link',
      },
    },
    // Every Nuxt UI form control, neutral by default (see formControlDefaults)
    // and on the `bg-muted` surface rung (see controlFill / selectFamilyFill).
    input: { ...formControlDefaults, ...controlFill, ...touchFloor },
    textarea: { ...formControlDefaults, ...controlFill },
    select: {
      ...formControlDefaults,
      ...selectFamilyFill,
      ...overlayFillWithItemHighlight,
      slots: { ...overlayFillWithItemHighlight.slots, ...touchFloor.slots },
    },
    selectMenu: { ...formControlDefaults, ...selectFamilyFill, ...overlayFillWithItemHighlight },
    inputMenu: { ...formControlDefaults, ...controlFill, ...overlayFillWithItemHighlight },
    inputNumber: { ...formControlDefaults, ...controlFill },
    // Overlay panels with no form-control chrome of their own: fill only.
    modal: overlayFill,
    popover: overlayFill,
    slideover: overlayFill,
    drawer: overlayFill,
    tooltip: overlayFill,
    dropdownMenu: {
      ...overlayFill,
      ...dropdownMenuHighlight,
      slots: { ...overlayFill.slots, item: 'pointer-coarse:min-h-11 pointer-coarse:items-center' },
    },
  },
}
