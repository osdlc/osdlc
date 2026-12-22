---
need_human_review: true
---

# @osdlc/ui Design System

Canonical spec for the shared UI layer. Every component in this package MUST
conform to this document. When a component and this document disagree, the
component is wrong. When this document and `app/assets/css/tokens.css`
disagree, that is a defect: the two are maintained together, and **adding or
changing a token requires editing this spec in the same change**.

This package is the reference implementation of the **Determined design
language** — the suite-wide language defined in
[D-DLNG](../../../../docs/planning/decisions/D-DLNG-design-language.md).
The division of authority: this spec owns the token *vocabulary* (names,
tiers, meaning); `tokens.css` owns the *values*; the design-language decision
owns the laws that bind consumers outside this package.

Provenance: semantic-intent discipline from `solutions/determined/apps/pumice`; token-layer shape
from `apps/agentpants`; status vocabulary from `apps/zoo`.

## 1. Principles

1. **Sophisticated, elegant, minimal, mac-first.** The default feel is a
   native macOS pro tool: quiet chrome, hairline borders, restrained color,
   generous typography at small sizes. Windows styling is a token-level skin
   (§3), never a component fork.
2. **Semantic-first styling.** Components express *meaning*; the system
   decides appearance. Call sites pass `intent="danger"` or
   `status="warning"` — never `color="red"`, never a Nuxt UI `variant`, never
   a raw Tailwind palette class (`gray-500`, `blue-600`, …) inside a
   D-component. Every visual decision routes through the `--ds-*` tokens (§2)
   or the `dsSemantics` helpers (§6). One edit retunes the whole system.
3. **Surface-tier discipline.** Content sits on flat sections. At most ONE
   distinguished "headline" surface per screen frames the hero content.
   Shadows are reserved for floating overlays (menus, dialogs, toasts).
   *If every card is a headline, none are.* Rooted surfaces separate with
   borders and background steps, not shadows.
4. **Compact pro-tool density.** Default control height is 28px, base text
   13.5px, status bars 28px. Whitespace is spent on grouping, not padding.
5. **Dumb components.** D-components are prop-only renderers: no fetching, no
   stores, no global state. Behavior lives in the consuming app.

## 2. Token Vocabulary

All app-facing tokens are CSS custom properties with the `--ds-` prefix,
defined in `app/assets/css/tokens.css`. `--ds-*` is the **single source of
appearance**: color tokens are bound to literal palette stops per theme per
mode, and Nuxt UI's own `--ui-*` variables are re-pointed AT them by the
bridge (§12) — the derivation runs one way only, `--ui-* ← --ds-*`.
Components consume `--ds-*` exclusively — never `--ui-*` directly and never
palette hexes.

The token names divide into two tiers plus an axis-owned group, enumerated below:

**TIER 1 · SEEDS** — the literal values a theme preset states, per color
mode. Every theme covers the 26 colour seeds listed in theme-authoring.md §1,
stating or inheriting each. A theme is a short, readable block of seeds (§10).

**TIER 2 · DERIVED** — component-state slots computed FROM the seeds with
`color-mix()`, declared once on the selector list `:root, .dark,
[data-theme]` and inherited by every theme in both modes. Set the accent
seed and every wash, ring, tab fill, primary-button gradient and menu
selection follows. A theme overrides a derived token only where it genuinely
breaks the relationship (Flat has no gradients; Mono's dock tile is
mode-invariant) — each such case is a short, commented exception. A Tier-2
token read back with `getComputedStyle` returns its `color-mix(…)` text, not
a hex; assign it to a real property to measure the resolved color.

**AXIS-OWNED** — mode- and theme-invariant values (motion, chrome
dimensions, icon scale, chrome radius, shadows) owned by the appearance axes
(§11), not by themes.

### 2a. The contract tokens (25)

The subset `@sdlc/app-frame` + the `D*` components require of any host
(§13). A design-system layer that supplies these renders the frame.

| Group | Tokens |
|---|---|
| Backgrounds | `--ds-bg-base` `--ds-bg-surface` `--ds-bg-elevated` `--ds-bg-hover` |
| Text | `--ds-text-primary` `--ds-text-secondary` `--ds-text-muted` |
| Borders | `--ds-border` `--ds-border-subtle` |
| Accent | `--ds-accent` `--ds-accent-hover` |
| Status | `--ds-status-success` `--ds-status-warning` `--ds-status-error` `--ds-status-info` (fills, dots, borders); text and icons read the matching `-ink` |
| Radius | `--ds-radius-xs` (4px) `--ds-radius-sm` (6px) `--ds-radius-md` (10px) `--ds-radius-lg` (14px) |
| Control heights | `--ds-control-h-xs` (22px) `--ds-control-h-sm` (28px, default) `--ds-control-h-md` (34px) |
| Fonts | `--ds-font-sans` `--ds-font-mono` |
| Focus | `--ds-focus-ring-color` |

`--ds-focus-ring-width` is outside the contract, but `@sdlc/app-frame`'s focus
outlines read it with no fallback, so a host that omits it loses them. The
font stacks are system-first and webfont-free:
sans `-apple-system, BlinkMacSystemFont, system-ui, 'Segoe UI', sans-serif`;
mono `ui-monospace, 'SF Mono', 'Cascadia Code', Menlo, monospace`.

### 2b. The appearance vocabulary (workbench chrome seeds)

Tier-1 seeds beyond the contract, consumed by the multi-vault workbench
chrome. A host that ships only the 25 still satisfies the frame.

| Group | Tokens | Meaning |
|---|---|---|
| Surfaces | `--ds-bg-rail` `--ds-bg-panel` `--ds-bg-stage` `--ds-bg-control` `--ds-bg-control-hover` `--ds-bg-chip` | vault rail · browse/context panel · center stage · controls · control hover · chips/pills |
| Text | `--ds-text-label` `--ds-text-dim` | column headings/field labels · lowest-emphasis metadata |
| Borders | `--ds-border-strong` `--ds-border-control` | hard structural separations · control outlines |
| Identity hue | `--ds-hue` `--ds-hue-chroma` `--ds-hue-lightness` `--ds-hue-color` `--ds-hue-fg` | the hue a surface is tinted BY: unitless OKLCH hue-angle seed, fixed chroma/lightness, resolved color, mode-invariant ink-on-hue. A product declares `--ds-hue` (§2g); a focused vault sets its own |
| Vault hue | `--ds-vault-hue` `--ds-vault-chroma` `--ds-vault-lightness` `--ds-vault-color` `--ds-vault-fg` | the vault/scope-item view of the identity family — aliases of the five above, not a second mechanism |
| Scope-item availability | `--ds-vault-offline` | flat grey for an unavailable scope item; an availability stop, off the hue ramp entirely |
| Wallpaper | `--ds-wallpaper` | desktop ground behind windows; per-theme art, not derivable |
| Materials | `--ds-material-sidebar` `--ds-material-titlebar` `--ds-material-popover` `--ds-material-blur` | the translucent ground a chrome region paints when the host turns materials on — sidebar · titlebar · popover — and the blur radius the three share |
| Scrim | `--ds-scrim-bg` `--ds-scrim-media-bg` `--ds-scrim-blur` | the ground and the blur behind a centred dialog; the darker ground behind a viewer |
| Focus | `--ds-pane-focus-ring-color` | the pane package's ring colour (`--pane-focus-ring`): the divider's `:focus-visible` outline. The shell draws no focused-pane overlay (every layout pane is `focusRing: false`). Subdued relative to `--ds-focus-ring-color`, which stays full accent strength for every native focus-visible ring. `@sdlc/app-frame`'s pane bridge falls back to `--ds-focus-ring-color` when absent, so a 25-token host still renders |

The vault tokens are aliases, and they still belong in Tier 1: `--ds-vault-chroma`
is restated per theme (Flat-lo desaturates the ramp), so a theme writes it as a
seed.

**Materials are a theme's opinion about translucency.** A macOS-style chrome
paints its sidebar, titlebar and popovers as a veil over whatever is behind the
window; a flat theme paints an opaque ground. Both are colour, so both are the
theme's to state, and a component that wants a translucent ground reads one of
these tokens rather than writing a `backdrop-filter` of its own. The defaults
are opaque aliases of the existing surfaces (§2c), so a theme that states
none of them stays opaque.

`--ds-material-blur` and `--ds-scrim-blur` are the only two tokens
`backdrop-filter` may read. Both default to `0px`, the value that turns the
effect off, so blur is opt-in per theme and there is one number to tune instead
of a literal repeated at every blurred surface.

### 2c. Tier 2 — derived slots

| Group | Tokens |
|---|---|
| Weights (percentages — the Tier-2 configuration surface) | `--ds-wash-soft` `--ds-wash-firm` `--ds-wash-edge` `--ds-accent-lift` `--ds-accent-sink` `--ds-tile-lift` `--ds-tile-sink` `--ds-vault-wash-strength` `--ds-vault-wash-strength-soft` `--ds-vault-edge-strength` `--ds-rail-wash-strength` |
| Surface states | `--ds-bg-press` `--ds-bg-control-press` `--ds-bg-inverted` `--ds-text-inverted` |
| Accent shapes | `--ds-accent-raised` `--ds-accent-sunken` `--ds-accent-fg` `--ds-accent-text` |
| Status grounds | `--ds-status-success-wash` `--ds-status-warning-wash` `--ds-status-error-wash` `--ds-status-info-wash` `--ds-status-success-edge` `--ds-status-warning-edge` `--ds-status-error-edge` `--ds-status-info-edge` `--ds-status-error-fg` `--ds-status-success-hover` `--ds-status-warning-hover` `--ds-status-error-hover` `--ds-status-info-hover` |
| Component states | `--ds-accent-wash` `--ds-row-current-bg` `--ds-row-pinned-bg` `--ds-chip-on-bg` `--ds-chip-on-border` `--ds-rail-active-bg` `--ds-rail-active-ring` `--ds-tab-on-bg` `--ds-tab-on-fg` `--ds-menu-selected-bg` `--ds-menu-selected-fg` `--ds-button-primary-bg` `--ds-button-primary-border` `--ds-icon-tile-bg` `--ds-hairline` |
| Scope rail | `--ds-scope-bg` `--ds-scope-ink` `--ds-scope-ink-secondary` `--ds-scope-ink-muted` `--ds-scope-ink-label` `--ds-scope-ink-dim` `--ds-scope-border` `--ds-scope-hover` |
| Stage seam | `--ds-main-bg` |
| Materials and scrim | `--ds-material-sidebar` `--ds-material-titlebar` `--ds-material-popover` `--ds-material-blur` `--ds-scrim-bg` `--ds-scrim-blur` |

The **scope-rail group** is what the scope pane's subtree renders — the
leftmost scope/vault column, DOM hook `[data-pane='scope']`. Its defaults
alias exactly the tokens the pane consumed before the group existed
(`--ds-bg-rail`, the `--ds-text-*` tiers, `--ds-border`, `--ds-bg-hover`), so the
un-attributed rail is pixel-identical to the pre-axis rendering. The `rail`
axis (§11) re-points this group and only this group: `--ds-bg-rail` itself
never moves, because it also grounds the browse tree and the collapsed-pane
indicators. The frame re-declares its pane contract on `[data-pane='scope']`
and re-points that subtree's window tokens onto this group; scope cards keep
the window's own card grounds and ink whatever the rail wears (the
white-cards-on-dark-chassis idiom — see the layout's pane bridge in
`@sdlc/app-frame`).

The **stage seam** (`--ds-main-bg`) is the MAIN pane's ground — the center
work area, DOM hook `[data-pane='main']`. Its default aliases
`--ds-bg-surface`, exactly what the frame always painted there, so every
theme that leaves it alone is pixel-unchanged. A theme that sinks its work
area re-points it in its `.dark` block at its own `--ds-bg-stage` seed — the
Obsidian-style sunken stage the three machined themes wear in dark (§10).
Cards, popovers and the side panes keep their own tokens, which is what
makes them read as furniture lifted off the sunk stage. The frame consumes
the token for `[data-pane='main']` with a `--ds-bg-surface` fallback, so a
25-token host renders unchanged.

**Materials and the scrim** (§2b) are declared here because their defaults are
derived: each material aliases the surface that region already painted —
`--ds-material-sidebar` is `--ds-bg-rail`, `--ds-material-titlebar` is
`--ds-bg-panel`, `--ds-material-popover` is `--ds-bg-elevated` — and both blur
radii are `0px`. A theme that states none of them therefore renders exactly as
it did before the group existed. `--ds-scrim-bg` is the ink mixed at 24% over
`transparent`, so a dialog dims its ground by the same amount in both modes
without a per-mode literal. A theme with a translucent thesis re-points the
group in its own preset block, the way the machined family re-points the stage
seam: mix its own grounds down over `transparent` and give the pair a blur
radius.

**Surface states** fill the two gaps the surface hierarchy (`--ds-bg-base` <
`--ds-bg-surface` < `--ds-bg-elevated`; hover is a wash) had no token for:

- **`--ds-bg-press`** / **`--ds-bg-control-press`** are the `:active` sibling
  `--ds-bg-hover` / `--ds-bg-control-hover` never had. Built ON hover
  (`color-mix(in srgb, var(--ds-text-primary) 8%, var(--ds-bg-hover))`, and the
  control equivalent) rather than as an independent wash over the surface, so
  press reads strictly stronger than hover and the direction — darker in
  light, lighter in dark — cannot invert in any theme, including the ones
  that state hover as a literal seed rather than a relationship. A
  mechanical `active:bg-(--ds-bg-control-hover)` conversion would have
  inverted it in at least one built-in theme.
- **`--ds-bg-inverted`** / **`--ds-text-inverted`** are a ground/ink pair for a
  surface that inverts AGAINST the page — badges, toasts, tooltips — rather
  than sitting on it. `--ds-accent-fg`'s construction again: `--ds-bg-inverted`
  aliases `--ds-text-primary`, `--ds-text-inverted` aliases `--ds-bg-elevated`,
  so the pair inverts with the theme automatically and never needs a
  restatement. The Nuxt UI bridge (§12) painted this exact pair by hand
  before these tokens existed (`--ui-bg-inverted` / `--ui-text-inverted`); it
  now reads them instead, so there is one inversion, not two.

Two further **accent shape** tokens carry rules of their own:

- **`--ds-accent-text`** is the accent as *ink* rather than as fill — pushed
  28% toward black (light) / white (dark) until every theme clears AA.
  Anything that paints the accent as small text reads this token;
  `--ds-accent` stays the fill.
- **`--ds-accent-fg`** is the label on any solid accent fill: the extreme end
  of the ground scale (`--ds-bg-elevated`), so it inverts with the theme.

The **status grounds** apply the same ink/fill split to the four status
seeds. `--ds-status-*` is the ink; `--ds-status-*-wash` is the tinted ground
behind it and `--ds-status-*-edge` that ground's border, mixed at
`--ds-wash-firm` / `--ds-wash-edge` exactly as the accent washes are. A
callout, a banner or an inline error strip paints the pair and follows every
theme and both color modes. Painting a fixed pale hex instead is what
stranded adopting apps in light mode. Two more tokens round out the group:

- **`--ds-status-error-fg`** is the label on a solid `--ds-status-error` fill
  (pumice admin's entity delete button), built as `--ds-accent-fg` is.
  Clears 4.5:1 in every theme and mode; the binding case is Carbide light at
  4.98:1. It is the only status `-fg` token: the warning button's fill,
  `--ds-warning-fill`, takes `--ds-bg-base` as its label (§6).
- **`--ds-status-{success,warning,error,info}-hover`** are hover states for a
  status-coloured surface — `--ds-accent-hover`'s job for the status seeds,
  built the way `--ds-accent-text` is: a fixed push toward black in light,
  white in dark, so a hover can never invert into a lighter-reads-as-darker
  state. 12% is `--ds-accent-hover`'s own median shift across the built-in
  themes' literal seeds.

All four groups are measured, not eyeballed —
`packages/ts/ui/scripts/token-contrast-check.ts` loads the real `tokens.css`
in headless Chromium, stamps each theme × mode combination on `<html>`, and
reads `getComputedStyle` (rasterized through a 1×1 canvas, which forces the
browser's own sRGB gamut mapping) to compute WCAG ratios and luminance
deltas. Two things it does with those readings are easy to miss:

- **Alpha is composited, not dropped.** A token declared with alpha —
  `color-mix(in srgb, #000 67%, transparent)` — is painted onto the colour
  below it before any luminance is taken, and the bottom of that stack is
  `--ds-bg-base` resolved for the same theme *and* mode. So a ratio is the one
  on screen, and a dark-mode row is never measured over a light ground.
- **An undeclared token is reported, never measured.** `var(--typo)` is
  invalid at computed-value time, so the probe falls back to
  `rgba(0, 0, 0, 0)` — indistinguishable, once rasterized, from opaque black,
  which passes every threshold there is. The gate reads the token's own
  computed value to tell the two apart: `contrast`, `surface` and `status-ink`
  print UNDECLARED and exit non-zero (for the ground token too), while `dump` prints
  it and stays report-only, since asking whether a token exists is what `dump`
  is for.

`color-mix(in srgb, …)` over two already-in-gamut sRGB colors — every
construction above — cannot leave the gamut; it is a linear interpolation of
channel values already inside range.

### 2d. Axis-owned tokens

| Group | Tokens | Axis |
|---|---|---|
| Motion | `--ds-motion-panel` (.32s cubic-bezier) `--ds-motion-fast` (.15s) `--ds-motion-label` (.18s) `--ds-motion-fade` (.16s) `--ds-motion-fade-out` (.1s) | none — invariant |
| Chrome dimensions | `--ds-titlebar-h` `--ds-statusbar-h` `--ds-density-sp` `--ds-density-font` `--ds-density-caption` `--ds-density-micro` (+ the control heights) | `data-density` |
| Icon scale | `--ds-icon-sm` (13px) `--ds-icon-md` (16px) `--ds-icon-lg` (22px) | none — invariant |
| Chrome radius | `--ds-radius-window` `--ds-radius-surface` `--ds-radius-control` `--ds-radius-group` `--ds-radius-tile` `--ds-radius-pill` | `data-radius` |
| Shadows | `--ds-shadow-control` `--ds-shadow-card` `--ds-shadow-window` `--ds-shadow-popover` | `data-shadow` (themes state intent; an explicit choice wins) |
| Contrast | re-points `--ds-text-muted` `--ds-text-label` `--ds-text-dim` and `--ds-status-{success,warning,error,info}-ink` | `data-contrast` |
| Rail | re-points the Tier-2 scope-rail group (§2c) | `data-rail` |

### 2e. The cascade seam

Everything lives in the named cascade layer `@layer osdlc-ui-tokens`.
Two consequences, both deliberate:

1. **Consumer CSS outside the layer always wins** — an app can override a
   token on purpose instead of by byte-order luck.
2. **The supported extension point is a theme preset, not a `:root`
   shadow.** An app contributes appearance by registering a preset keyed on
   `data-theme` (§10). A `:root` shadow composes with nothing and silently
   freezes the palette in one color mode. The one sanctioned exception is
   `--ds-hue` (§2g), which is a single mode-invariant number and is the
   product's to declare.

Every axis is subtree-scopable: no axis block is written against `:root`, so
the same attribute that themes `<html>` also themes a `<div>` — settings
live-previews and the /lab matrix are wrappers, not iframes. Outside the
layer on purpose: `os.css` (§3), `explorations.css` (§8), and the Nuxt UI
bridge (§12). The full ordering argument is documented at the top of
`tokens.css`.

### 2f. Rules

- Adding a token requires editing this spec in the same change.
- Components reference tokens as Tailwind arbitrary values —
  `bg-(--ds-bg-surface)`, `text-(--ds-text-muted)`, `border-(--ds-border)`,
  `rounded-(--ds-radius-md)` — or via the `dsSemantics` helpers (§6). §15 states
  which mechanism each layer uses.
- Every color token has a literal value in both modes: the light block
  states it, the `.dark` block restates it (§4). Relationships (`var()`,
  `color-mix(…)`) are stated once and re-resolve per mode.

### 2g. Product identity

`--ds-hue` is the one token a **product** declares for itself. It is a
unitless OKLCH hue angle; `--ds-hue-chroma` and `--ds-hue-lightness` are the
theme's fixed stops, so a product picks a hue and nothing else. Everything
else follows: `--ds-hue-color`, the vault aliases, the tinted titlebar, the
focus band.

The declaration is plain CSS, unlayered, so it beats
`@layer osdlc-ui-tokens` by construction:

```css
:root { --ds-hue: 28; }
```

**It must land on `:root` / `<html>`.** A `--ds-hue` on `body`, `#__nuxt` or a
layout wrapper reaches no derived token and silently does nothing, because
everything derived is declared at `:root` and substitutes there.

A root declaration needs no restatement of anything derived. `--ds-hue-color`
and the vault aliases are declared on `:root` / `.dark`, both of which match
`<html>`, so they substitute against whatever hue won the cascade there. The
restate-beside convention applies only to a **subtree** that moves the hue —
a per-vault dot, a /lab cell — because a `var()`-composed custom property
resolves where it is declared.

**Default by absence.** A product that declares nothing keeps the seed in
`tokens.css` and renders exactly as a product with no identity of its own.

Declaring a hue does not by itself paint chrome. What paints is
`@sdlc/app-frame`'s chrome-tint seam, and a tint published with no hue
takes whatever identity hue is in scope — so a product wears its own with
`useChromeTint().value = { reach: 'window' }`. Same channel a focused vault
uses; only the owner of the hue differs.

**Vault hue is this family, scoped.** `--ds-vault-hue` / `-chroma` / `-lightness` /
`-fg` alias the five above, and `--ds-vault-color` keeps its own `oklch()` so a
per-element hue still re-derives. Per-vault code is unchanged: it sets
`--ds-vault-hue` on an element and restates `--ds-vault-color` beside it.
`--ds-vault-offline` stays outside the family — unavailability is a
scope-item state, not an identity.

No component reads `--ds-hue-color` or `--ds-hue-fg` directly. The vault
aliases carry the names components actually read.

**There is no appearance axis for this.** The axes (§11) are user choices,
persisted per user. A product hue is a property of the product, so it is a
constant in the product's own CSS, not state in `useAppearance`.

### 2g.1 The one thing a product may say about appearance

`appConfig.appearance` declares where a product's axes START:

```ts
appConfig: {
  appearance: { theme: 'sequoia', density: 'trim', radius: 'crisp' },
}
```

Five axes are declarable — `theme`, `density`, `radius`, `shadow`, `rail`.
Contrast is an accessibility choice; `path`, `icons` and `panels` are chrome
preferences. None of those is a product's to pre-decide.

This is not the hue's mechanism read a second way, and it is not an axis of its
own. `--ds-hue` is a constant: a product's identity, unreachable from a settings
pane. A declared default is a STARTING VALUE for a choice that stays the
person's. The order is package constant < product default < what the person
saved, so a product changes what the app looks like on first launch and nothing
else. `reset()` comes back here rather than to the package constants, which is
what makes "Default" in a settings pane true for both the product and the
package.

The frame reads it once and hands it to `setAppearanceDefaults()` (§11) from
`app-frame/app/plugins/appearance.client.ts`. A declared default is still
STAMPED — absence means the bare `:root` block and nothing else, so a product on
`density: 'trim'` carries `data-density='trim'` on `<html>`.

**Default by absence, again.** A product that declares nothing renders exactly
as it did before this seam existed.

## 3. OS Adaptation

The host app stamps `html[data-os="windows"]` via `useDsOs`; mac is the
`:root` default (also what `data-os="linux"` and an absent attribute render
with; linux differs from mac only in `mod` meaning Control in chords). **OS
switching changes tokens only.** Components MUST NOT branch on OS — no
`data-os` reads in script or template. The windows skin lives in
`app/assets/css/os.css` and overrides: the sans stack (`'Segoe UI',
system-ui, sans-serif`), the component radius scale (2/4/6/8px), two control
heights (30/36px), and scrollbars (thin styled `::-webkit-scrollbar`; mac
keeps native overlay scrollbars). Nothing else may vary.

Recorded cost: `os.css` sits outside the token layer, so on windows the four
component radii and two control heights stop tracking the `data-radius` /
`data-density` axes. Known, left as-is.

## 4. Dark / Light

- Class-based: `.dark` on `<html>`, toggled by `@nuxtjs/color-mode`
  (`classSuffix: ''`), surfaced through `useDsTheme`
  (light / dark / system). Light is the no-class default; "system" follows
  `prefers-color-scheme` but always lands as the presence/absence of
  `.dark`. No `@media` queries for color in components — the class is the
  only switch.
- **Every color token is a literal stop in both modes.** The `:root` block
  states light; the `.dark` block restates every color. Nothing rides a
  bridge into dark — the bridge (§12) points the other way.
- **Mode is not a theme.** Never `data-theme="dark"`. Which-theme and
  which-mode are orthogonal axes that multiply: `.dark[data-theme='mono']`
  needs both on one element. A theme's light block outranks the plain
  `.dark` block by source order, so any color a theme's light block states
  must also be stated in that theme's `.dark` block — relationships are the
  exception, stated once (§10).
- Components never write `dark:` palette utilities; consuming a `--ds-*`
  token IS the dark-mode support.

## 5. Component API Conventions

- **Naming:** `D` prefix, PascalCase, flat in `app/components/`
  (`DsButton.vue`, `DsSurface.vue`). Auto-imported by Nuxt convention;
  stories import explicitly.
- **Dumb, prop-only, intent-driven.** Props express meaning through the
  shared unions exported from `app/utils/dsSemantics.ts`:

```ts
export type ActionIntent =
  | 'primary'      // main affirmative action (one per view)
  | 'neutral'      // bland utility action
  | 'warning'      // overwrites something recoverable (amber, not red)
  | 'danger'       // performs or opens confirm for a destructive op
  | 'ghost'        // low-emphasis dismiss/back-out
  | 'link'         // inline text affordance

export type StatusKind = 'success' | 'warning' | 'error' | 'info' | 'neutral'

export type SurfaceTier =
  | 'flat'      // default section: border + surface bg, no shadow
  | 'raised'    // grouped panel: elevated bg step, still no shadow
  | 'headline'  // ONE per screen: gradient-framed hero surface
  | 'overlay'   // floating: elevated bg + shadow (menus, dialogs, toasts)

export type DsSize = 'xs' | 'sm' | 'md'   // 'sm' is the default everywhere
```

- **Sizes:** `xs | sm | md` only. No `lg`/`xl` — this is a compact pro tool.
- **Slots:** default slot for primary content; named slots use
  `leading` / `trailing` for edge adornments, `description` for secondary
  prose that needs markup. No renderless prop-function slots.
- **Doc-comment header (required):** every `D*.vue` opens with a comment
  stating (a) the component's intent, (b) when NOT to use it, (c) which
  tokens/helpers it consumes — including anti-proliferation notes ("if
  every card is a headline, none are").
- **Focus & keyboard:** every interactive element applies `focusRing` (§6)
  — or `focusRingCompact` in dense chrome — and is reachable/operable by
  keyboard (Enter/Space activate; Escape closes overlays). Never
  `outline: none` without a `focus-visible` replacement.
- **Forbidden inside components:** raw Tailwind palette utilities
  (`*-gray-*`, `*-indigo-*`, …), `dark:` color variants, Nuxt UI
  `color`/`variant` literals, OS branching, fetching/stores, and
  `<style scoped>` outside the §15e exception list.
- **Forbidden at call sites:** Nuxt UI `color`/`variant` literals on
  `UButton`. Buttons go through `DsButton` (or `DsIconButton` for icon-only
  actions), which resolves visuals from `intent` via `actionButtonProps`.
  Three rules settle the cases that come up:
  - `variant="ghost"` is a violation. `intent="ghost"` resolves to
    `{ color: 'neutral', variant: 'ghost' }` — the same rendered output, no
    new API.
  - `variant="soft"` with a neutral color takes `intent="neutral"`, which
    resolves to `{ color: 'neutral', variant: 'subtle' }`. `subtle` is not
    pixel-identical to `soft`. The small tone shift is accepted.
  - **The one allowance:** a status-colored action at reduced emphasis.
    `color` naming one of the four non-neutral `StatusKind` values
    (`success`, `warning`, `error`, `info`) *combined with* `variant="soft"`
    or `variant="ghost"` may be written on `UButton` directly. Both props
    must be present; either one alone is a violation, and a neutral color
    is not covered — the two rules above claim it.

  The allowance exists because `dsSemantics` has no way to say *quiet ×
  status color*: `warning` and `danger` are solid-only, and there is no
  success, info or quiet-primary action intent. It is recorded debt, not a
  pattern. The gap is two-dimensional, so a longer `ActionIntent` list does
  not close it; an emphasis axis on `DsButton`, orthogonal to `intent`, does.
  When that lands, the allowance is withdrawn and these call sites move onto
  it.

Exemplar component API:

```vue
<script setup lang="ts">
// `DsButton` — the only general-purpose action button. Callers state what
// the action MEANS via `intent`; visuals resolve in `dsSemantics`. Do NOT
// use for icon-only actions (`DsIconButton`), selection chips, or menu rows.
// Consumes: actionButtonProps.
//
// All other `UButton` props (`icon`, `loading`, `block`, `to`, …) fall
// through via attribute inheritance — pass them directly.
import { computed } from 'vue'
import { actionButtonProps, type ActionIntent, type DsSize } from '../utils/dsSemantics'

const props = withDefaults(
  defineProps<{ intent?: ActionIntent; size?: DsSize; disabled?: boolean }>(),
  { intent: 'neutral', size: 'sm', disabled: false },
)
const mapped = computed(() => actionButtonProps(props.intent, props.size))
</script>

<template>
  <UButton v-bind="mapped" :disabled="disabled">
    <template v-if="$slots.leading" #leading><slot name="leading" /></template>
    <slot />
    <template v-if="$slots.trailing" #trailing><slot name="trailing" /></template>
  </UButton>
</template>
```

## 6. dsSemantics Contract

`app/utils/dsSemantics.ts` is the single mapping from meaning to appearance.
Exact exported names (components and apps may import ONLY these; additions
require a spec edit):

```ts
// Types
export type ActionIntent   // §5
export type StatusKind     // §5
export type SurfaceTier    // §5
export type DsSize          // §5

// Buttons — Nuxt UI props for an intent. Call sites pass intent, not
// color/variant; §5 names the single allowed exception (a non-neutral
// StatusKind color combined with variant soft/ghost).
export function actionButtonProps(
  intent: ActionIntent, size?: DsSize,
): Partial<ButtonProps>
// primary → { color:'primary', variant:'solid' }
// neutral → { color:'neutral', variant:'subtle' }
// warning → { color:'warning', variant:'solid' } + a class: --ds-warning-fill ground, --ds-bg-base text
// danger  → { color:'error',   variant:'solid' }
// ghost   → { color:'neutral', variant:'ghost' }
// link    → { color:'primary', variant:'link' }
// size defaults to 'sm'; maps 1:1 onto UButton size

// Status — badge/dot/label maps keyed by StatusKind
export const STATUS_COLORS: Record<StatusKind, /* Nuxt UI color */ string>
// success→'success' warning→'warning' error→'error' info→'info' neutral→'neutral'
export const STATUS_LABELS: Record<StatusKind, string>
// 'Success' / 'Warning' / 'Error' / 'Info' / 'Neutral' — apps with domain
// statuses (e.g. zoo VmStatus) map domain→StatusKind in the app, not here.
export const STATUS_INK: Record<StatusKind, /* --ds-status-*-ink token, text-safe; neutral is --ds-text-muted */ string>
export const STATUS_FILL: Record<StatusKind, /* raw --ds-status-* token, fills and dots */ string>
export const STATUS_WASH: Partial<Record<StatusKind, /* --ds-status-*-wash token */ string>>
export function statusInkVar(status: StatusKind): string  // `var(${STATUS_INK[status]})`
export function statusFillVar(status: StatusKind): string  // `var(${STATUS_FILL[status]})`

// Surfaces — canonical class string per tier (token-based, no palette)
export function surfaceClasses(tier: SurfaceTier): string
// flat     → 'rounded-(--ds-radius-md) border border-(--ds-border) bg-(--ds-bg-surface)'
// raised   → same shape on bg-(--ds-bg-elevated)
// headline → 'rounded-(--ds-radius-lg)' + accent gradient frame (ONE per screen)
// overlay  → elevated bg + border + shadow-lg (the only shadowed tier)

// Focus
export const focusRing: string          // 2px ring, --ds-focus-ring-color
export const focusRingCompact: string   // 1px variant for dense chrome
```

Data-viz colors are not part of this contract. They are their own
projection (§14), exposed as `--ds-viz-*` tokens and read at runtime by
`useVizPalette()` — canvas and SVG surfaces cannot consume a CSS class, so
they take resolved color strings instead.

### 6a. The public import surface

Most consumers never import from this package by name: they `extends` it as
a Nuxt layer and get the components, composables and utils by auto-import.
Code outside that boundary — a Storybook `preview.ts`, a Vitest file, an app
util barrel — needs a real specifier, and the `exports` map in
`package.json` names what that may be:

| Specifier | Resolves to |
|---|---|
| `@osdlc/ui` | `nuxt.config.ts` — the layer itself, what `extends` resolves |
| `@osdlc/ui/nuxt.config` (and `…/nuxt.config.ts`) | the same file, by name |
| `@osdlc/ui/app.config` | `app/app.config.ts` |
| `@osdlc/ui/semantics` | `app/utils/dsSemantics.ts` — the contract above |
| `@osdlc/ui/headless` | `src/index.ts` — the framework-free `app/utils/` modules, importable without Nuxt |
| `@osdlc/ui/components/*` | `app/components/*` (e.g. `…/components/DsCard.vue`) |
| `@osdlc/ui/composables/*` | `app/composables/*.ts` (e.g. `…/composables/useVizPalette`) |
| `@osdlc/ui/utils/<name>` | `app/utils/<name>.ts`, for the names the map lists (e.g. `…/utils/chords`): the files other packages import. `schemaForm`, `schemaForm/internal` and `jsonDraft` are not among them: a host reaches the form's surface through `…/headless` |
| `@osdlc/ui/css/*` | `app/assets/css/*` (e.g. `…/css/main.css`) |
| `@osdlc/ui/app/components/*`, `…/app/composables/*`, `…/app/utils/<name>` | the same three directories, by source path; `…/app/utils/<name>` for the same names as `…/utils/<name>` |
| `@osdlc/ui/storybook/factory`, `…/main`, `…/preview`, `…/app-decorator` | `src/storybook/*.ts` |
| `@osdlc/ui/package.json` | `package.json` |

Import through the named subpaths. They are the stable surface: the source
path behind each one may move. The `app/*` entries mirror the source tree;
they are a compatibility path rather than part of the contract, and code
that relies on them can break on an internal file move. A path the map does
not name does not resolve.

An `exports` target gets no extension substitution, so the `composables/*`
and `utils/<name>` targets (and their `app/` twins) carry the `.ts` extension
themselves; the specifier omits it. A file of `app/utils/` another package
starts to import is added to both lists by name.

The layer's own CSS reaches a consuming app without any of this. The
`css:` entry in `nuxt.config.ts` is an absolute filesystem path, and Node's
exports resolution applies only to bare specifiers.

`app/utils/format.ts`, `app/utils/keys.ts` and `app/utils/chords.ts` reach the
layer's own components by auto-import. Code outside the layer imports them
through `@osdlc/ui/utils/<name>` (`@osdlc/ui/utils/chords`), or through
`@osdlc/ui/headless` where there is no Nuxt.

## 7. Story Conventions

- CSF3 TypeScript, co-located as `<Component>.stories.ts`, with
  `tags: ['autodocs']`.
- **Explicit imports** of the component under test AND every Nuxt UI
  component used, from its package path
  (`import UButton from '@nuxt/ui/components/Button.vue'`; `#components` is a
  Nuxt build alias Storybook does not have) — auto-import does not reach a
  story's template.
- Every component ships at minimum: one story per intent/status/tier value,
  and a matrix story rendering intents × sizes in a single grid.
- Dark/light via the toolbar global named `theme` (toggles `.dark` on the
  canvas html); OS via the toolbar global named `os` (stamps
  `data-os="mac" | "windows"`). Stories never hardcode either — the
  decorators in `.storybook/preview.ts` own both.
- Title hierarchy: `Components/<DName>` for canonical components;
  explorations under `Explorations/` (§8).

## 8. Explorations

Non-canonical visual experiments (alternate palettes, density studies) live
behind `html[data-exploration="…"]` attribute scopes in
`app/assets/css/explorations.css`, overriding tokens only. Their stories sit
under the `Explorations/` title namespace. Exploration themes are NOT for
production use, carry no compatibility guarantees, and may be deleted
without notice. Components never reference `data-exploration`. A candidate
that graduates becomes a registered theme preset (§10), never a component
fork.

## 9. Page Layout

Three pure-layout components carry the standard experience-page shape. All
three are dumb wrappers per §5; none fetches, none branches on OS.

- **`DsPage`** — page container. Prop `{ width?: 'default' | 'full' }`.
  Renders `<div class="mx-auto flex w-full max-w-5xl flex-col gap-4 px-6 py-6">`
  around the default slot; `width="full"` swaps `max-w-5xl` for
  `max-w-none` so dense tool views (split panes, wide tables) span the
  stage. Not for full-bleed bespoke canvases (graph, flows).
- **`DsPageHeader`** — page-title header. Props
  `{ icon?: string; title: string; subtitle?: string; mono?: boolean }`
  plus `#title`, `#actions` (right-aligned on the title row) and `#subtitle`
  slots. `icon` is a literal `i-lucide-*` name rendered via `<UIcon :name>`;
  `title` is the page `<h1>` (`text-(--ds-text-primary)`,
  ~`text-xl font-semibold`); `subtitle` is secondary text
  (`text-(--ds-text-secondary)`, `text-sm`). The `#title` and `#subtitle`
  slots render in place of the `title` and `subtitle` props, which stay the
  fallbacks.
  `mono` renders the `<h1>` in the mono face for machine-identifier titles.
  Exactly one per page.
- **`DsStatGrid`** — stat-tile grid. No props. Renders
  `<div class="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">`
  around the default slot; compose `DsStatTile`s inside.

`DsRowList` (`<ul>`) + `DsListRow` (`<li>`) carry flat scannable lists.
`DsListRow` props:
`{ title?, subtitle?, status?, meta?, interactive?, to?, selected?, disabled? }`
plus `#leading` / `#subtitle` / `#meta` / `#trailing` slots. `to?: string |
object` makes the whole row a real anchor (`<NuxtLink>`): the SSR HTML
carries an `<a href>` so cmd/middle-click open a new tab natively, and the
`<li>` stays the direct child of the `<ul>`. Setting `to` implies
`interactive` styling and stands the manual tabindex/role/keydown
affordances down. Prefer `to` over an `interactive` +
`@click="navigateTo(…)"` row whenever the click is pure navigation. A
`disabled` link row renders the plain `<li>` instead of the anchor: an anchor
has no `disabled` attribute, so one left in the DOM would still navigate.
`DsRowList divided` is the flush form, for a list that fills a panel's body:
no gap, a `--ds-border-subtle` rule between rows, and its `DsListRow`s (which
read `divided` by inject) drop their border, radius and surface and take the
panel's `px-4` inset.

**Panel sections are a token recipe, not a component:**

```html
<section class="mt-7 flex flex-col gap-2.5">
  <h2 class="m-0 text-[15px] font-medium text-(--ds-text-primary)">…</h2>
  …
</section>
```

Do **NOT** wrap panels in `DsSurfaceSection` — surface-tier discipline (§1.3):
page content sits on flat sections, not stacked cards.

## 10. Theme Presets

The built-in themes ship, keyed on `data-theme`. **The default is absence**:
`<html>` never carries `data-theme="platinum-ii"`; the bare `:root` / `.dark`
blocks are Platinum II. Every preset, the default included, also keeps an
explicit `[data-theme='<id>']` block, which cannot match at the root and
exists so a subtree (settings theme card, /lab matrix cell) can opt into that
theme. The mechanism and the failure it prevents are in
[theme-authoring.md](./theme-authoring.md) §5.

One Tier-2 exception rides with the default: in dark, Platinum II sinks the
MAIN pane (`--ds-main-bg: var(--ds-bg-stage)`), so a `.dark:not([data-theme])`
rule carries it at the root. It is scoped to the default rather than to
`.dark` because the sunken stage belongs to this theme, not to dark mode —
Platinum, Graphite, Mono, Flat and High contrast keep the flat stage.

| id | Label | Thesis | Accent light / dark |
|---|---|---|---|
| `platinum` | Platinum | the original macOS-light look — soft gradients, cool grays | `#0a60ff` / `#4f95ff` |
| `graphite` | Graphite | desaturated pro-tool grays, muted accent, quieter chrome | `#5f6b7a` / `#8b97a6` |
| `contrast` | High contrast | hard borders (ink-ratio mixes), no shadows, maximum text contrast; one ground per mode | `#0033cc` / `#66aaff` |
| `flat` | Stylish flat | no gradients, no shadows — color does the talking; sub-axis `data-flat="hi\|lo"` | hi `#4443d6` / `#8b8aee`; lo `#3c4652` / `#9aa4b0` |
| `mono` | Mono | one surface literal + seven aliases, hairline separations mixed from ink; vault dots are the only color | `#1d1d1f` / `#f0f0f2` |
| *(absent)* / `platinum-ii` | Platinum II | **the default** — the same machine, better machined — Platinum's construction with the lavender cast taken out of the grays, one step more text contrast, deeper cobalt accent | `#1d59d8` / `#6a9bff` |
| `instrument` | Instrument | warm technical paper, warm ink, one calm teal accent; success leans olive to stay apart from the teal | `#0c6e62` / `#3fb3a4` |
| `carbide` | Carbide | dark-first cold graphite — hairline depth (controls and cards drop their shadows; the window keeps its own), periwinkle accent | `#3d55cc` / `#7c96ff` |
| `sequoia` | Sequoia | the current macOS look — near-white stage under cool-neutral chrome, hairlines mixed from ink at 10%, translucent materials where the host allows | `#0060f0` / `#5aa1ff` |
| `rsh` | Family site | warm greys and one blue from the family site's design tokens; the personal dashboard's look; white page, warm-grey dark | `#1c70c8` / `#58a0ea` |

Platinum II, Instrument and Carbide are the **machined family**: bright-light
primary view — a white-adjacent stage and cards, structure carried by
hairlines and a slight tint on the chrome
rails rather than by gray background steps — and an Obsidian-style **sunken
dark stage**: each re-points the stage seam `--ds-main-bg` (§2c) at its own
`--ds-bg-stage` in its `.dark` block, dropping the center work area below
the rail/panel chrome that frames it.

Sequoia shares the bright-light half and takes the same seam the other way. Its
dark `--ds-bg-stage` sits ABOVE the chrome rather than below it, so re-pointing
`--ds-main-bg` at that seed LIFTS the work area — the macOS treatment, where the
sidebar is the darker surface and the content area the lighter one. It is also
the only preset that states the material group (§2b), which is what makes its
chrome translucent when the host turns materials on.

Every preset, rendered from the shipped roster and captured by
`scripts/capture-theme-gallery-screenshots.ts`. Each cell is its own
`data-theme` subtree: the chrome strip is rail · panel · the stage seam, the
second strip is the three materials and the scrim over that theme's own
wallpaper, and the values under it are read back off the cell. The full set,
with the data-viz gallery beside it, is at
[screenshots/theme-presets/index.html](screenshots/theme-presets/index.html).

![Theme presets, light](screenshots/theme-presets/presets-light.png)

![Theme presets, dark](screenshots/theme-presets/presets-dark.png)

Where a theme's dark values diverge from the source mocks (Graphite's and
Contrast's and Flat's dark accents were re-tuned for contrast), the
divergence is documented at the declaration in `tokens.css`. That is the
rule: divergences from source are recorded where they live. The machined
family carries no divergences — its evaluated seeds shipped verbatim.

### Writing a theme

A theme is data — Tier-1 seeds in a preset block keyed on `data-theme` (a
preset, never a `:root` shadow), registered through the same public API the
built-ins use. First-party presets live inside `@layer osdlc-ui-tokens`
with the rest of this package's tokens; a consumer's own stylesheet loads
OUTSIDE that layer, which is what lets it outrank the layered `.dark` block:

```ts
useAppearance().registerTheme({
  id: 'acme', label: 'Acme', description: 'One-line picker description.',
})
```

Rules for preset blocks:

- **Color seeds only, with shadow the one sanctioned exception.** Radius,
  density, motion, fonts and the icon scale ride their own axes; a theme
  block must not silently own another axis. Four themes (High contrast,
  Flat, Mono, Carbide) do state shadow, where depth is part of the thesis —
  safe because `[data-shadow]` sits later in the layer, so an explicit user
  choice still wins.
- **Both modes.** Any color the light block states is restated in the
  `.dark` block; relationships (`var()`, `color-mix()`) are stated once and
  re-resolve. The light block outranks `.dark`, so an unrestated literal
  paints its light value in dark mode.
- **Tier-2 exceptions only where the relationship genuinely breaks**, as
  short commented overrides (zeroed gradient weights, a mode-invariant
  tile).
- A theme that cannot be expressed in tokens is proof the vocabulary is
  incomplete — extend the vocabulary (spec first), don't fork a component.

The mirror-image of a Tier-2 exception lives at the AXES, not in the preset:
where a shared axis derivation fails a specific theme's seeds, the axis pins
a per-theme block (`[data-theme='x'][data-<axis>='v']`, plus its `.dark`
pair) beside its own blocks in `tokens.css`, with the measurement that forced
it — the contrast axis's `aa` pairs and the rail axis's chassis and wash
pins. Theme presets stay color seeds; axis corrections stay at the axis.

The procedure — the full seed checklist, the registration walkthrough, the
contrast obligations with their measurements, and the verification recipe —
is [theme-authoring.md](./theme-authoring.md). The rules above are the law;
that guide is how to follow them.

## 11. Appearance Axes

`useAppearance` manages twelve orthogonal axes; eleven are stamped on `<html>`
as data attributes (defaults are expressed by ABSENCE — the attribute is
removed at its default value). `mode` is the twelfth axis, delegated to
`useDsTheme` and carried by the `.dark` class, never by an attribute.

| Axis | Values (default first) | Attribute | Consumer |
|---|---|---|---|
| mode | `system` → resolves light/dark | `.dark` class | tokens (§4) |
| theme | `platinum-ii` \| `platinum` \| `graphite` \| `contrast` \| `flat` \| `mono` \| `instrument` \| `carbide` \| `sequoia` \| `rsh` \| registered | `data-theme` | token presets (§10) |
| flatColor | `hi` \| `lo` — Flat only; present-with-value while Flat is active | `data-flat` | token presets |
| density | `cozy` \| `comfy` \| `compact` \| `trim` | `data-density` | tokens: titlebar 46/52/37/46px, statusbar 28/31/24/28, spacing 15/18/10/15, font 13.5/13.5/12.5/13, caption 12/12/12/11, micro 11/11/11/10, control heights |
| radius | `soft` \| `sharp` \| `round` \| `crisp` | `data-radius` | tokens: the six chrome radii only (§2d) |
| shadow | `soft` \| `flat` \| `deep` | `data-shadow` | tokens: the four shadow groups; the one axis that collides with themes — an explicit choice wins |
| rail | `flat` \| `washed` \| `chassis` | `data-rail` | tokens: re-points the Tier-2 scope-rail group (§2c), derived from the active theme's own seeds; the frame scopes it onto `[data-pane='scope']` |
| contrast | `aa` \| `standard` | `data-contrast` | tokens: re-points the three quiet text tiers and the four status inks |
| path | `crumb` \| `chips` \| `fused` | `data-path` | component (titlebar context path) |
| icons | `outline` \| registered | `data-icons` | component (icon rendering registry; `solid`/`duotone` are catalogued `available: false` because Iconify masks carry no stroke/fill to re-point) |
| panels | `auto` \| indicator id | `data-panels` | `@osdlc/panes` (the user layer of its indicator precedence chain) |
| paneRadius | `square` \| `round` | `data-pane-radius` | host layout (bridges `@osdlc/panes`' `--pane-radius` from `--ds-radius-surface` when `round`; own axis, not a `data-radius` value — §2d's six chrome radii are untouched) |

Product identity is deliberately NOT an axis. `--ds-hue` (§2g) is a product
constant declared in CSS, not a user choice, so nothing here stamps it and
nothing persists it.

**`trim` and `crisp` are the macOS type scale and radii, as axis values.** The
revamp asks for a 13pt body over an 11pt caption and radii of 6, 10 and 12px.
Both are axis-owned, so neither is a theme's to carry and neither moves until
something opts in. `trim` takes Cozy's chrome unchanged — same titlebar, status
bar, spacing and control heights — and moves only the two type sizes. `crisp`
maps the triple onto the six chrome radii: 6 for controls and groups, 10 for
surfaces and tiles, 12 for the window. The names say nothing about a look,
because an axis value is not a theme.

| value | window | surface | control | group | tile | pill |
|---|---|---|---|---|---|---|
| `soft` (default) | 11 | 11 | 6 | 7 | 11 | 999 |
| `crisp` | 12 | 10 | 6 | 6 | 10 | 999 |

`--ds-density-caption` is the token `trim` needs and the axis did not have.
Captions are sized with Tailwind's `text-xs`, which is `0.75rem` against
`<html>` — and nothing gives `<html>` a font-size, so a caption has always
measured 12px and has never tracked `--ds-density-font` (which lands on `body`).
The token's default is that measured 12px, so nothing moves; `comfy`, `cozy` and
`compact` restate it for the subtree reason every density value restates its
tokens. One utility reads it, `.ds-text-caption` (§15a). A component opts in by
using it in place of `text-xs`; captions still on `text-xs` stay 12px under
`trim`.

`--ds-density-micro` is the step below the caption, for the smallest dense
labels: a calendar's hour marks and entries, a rail's item labels. It is always
the caption less 1px, so 11px at every density but `trim`, where it is 10px,
and each density block states it where it states the caption. One utility
reads it, `.ds-text-micro` (§15a), in place of an arbitrary `text-[11px]` or
`text-[10px]`.

Screenshots of both values, beside the same stories at the defaults:
[screenshots/axes-trim-crisp/index.html](screenshots/axes-trim-crisp/index.html).

The contrast axis deserves its own note: **`aa` is the default**, and
`standard` opts into the design mocks verbatim, which were never
contrast-audited — the three quiet text tiers sit below WCAG AA in every theme
but High Contrast. `aa` moves OKLCH lightness only so the tier ladder keeps its
shape, and the axis never lowers anything (under High Contrast it is a no-op
by construction). The same axis owns the status inks,
`--ds-status-{success,warning,error,info}-ink`: the status hues as small text,
AA by default and the raw `--ds-status-*` under `standard`, which the Nuxt UI
bridge's `--ui-success`/`-warning`/`-error`/`-info` read. The bare
`--ds-status-*` stay the fills, dots, borders and chart marks. The measured
ratio tables live at the axis in `tokens.css`; `token-contrast-check.ts
status-ink` is the gate for the inks.

The rail axis is the one whose consumer is a token group AND a frame seam.
`flat` (absence) is today's rendering by construction — the scope-rail
group's Tier-2 defaults are aliases. `washed` mixes the accent into the
panel ground at `--ds-rail-wash-strength` (8/12%, the wash-weight pattern);
`chassis` derives a dark, accent-cast rail from the theme's own ink and
accent, with a derived light ink ladder in light mode and the theme's own
ink in dark. Both are derived from seeds, so registered themes get them for
free; per-theme pins live at the axis (§10). The measured chassis ink table
lives at the axis in `tokens.css`. Scope cards keep the window's card
grounds and ink under every treatment.

API surface (`app/composables/useAppearance.ts`): `useAppearance()`, `DS_APPEARANCE_DEFAULTS`,
`normalizeAppearance()`, `appearanceAttributes()` (returns `null` for the PACKAGE default = remove
the attribute), `registerTheme()` / the icon-rendering registry, the persistence seam
`setAppearanceStore()` / `createLocalStorageAppearanceStore()` (default: one JSON blob under
`determined.appearance` holding only the axes the person chose; `mode` is deliberately excluded —
color-mode owns it), and the product-defaults seam `setAppearanceDefaults()` /
`appearanceDefaults()`. Components never call this — they consume tokens; the composable is for app
chrome and host root setup.

The two seams are the same shape on purpose: module-scope, installed from a
client plugin before the first `useAppearance()`, and re-reading anything
already hydrated so a late install still takes effect. `setAppearanceDefaults()`
takes what a product declared in `appConfig.appearance` (§2g.1) and merges it
over `DS_APPEARANCE_DEFAULTS`; the result is the fallback `normalizeAppearance()`
merges the stored state over, and the value `reset()` returns to. Product values
are coerced like any untrusted input — an axis a product spells wrong lands on
the package constant.

`appearanceAttributes()` compares against `DS_APPEARANCE_DEFAULTS` and never
against the product's, and that is load-bearing: absence means the bare `:root`
block, so a product default that is not the package default has to be stamped or
its token block never matches.

## 12. Nuxt UI Bridge

The foot of `tokens.css`, **outside the cascade layer** (it must beat
`@nuxt/ui`'s own `@layer theme`), declared on `:root, .dark, [data-theme]`
(substitution timing — see the comment at the bridge). Direction of
derivation: **`--ui-* ← --ds-*`**, one way, always. Raw `U*` components
(UButton, UInput, UCard, …) render the active theme without naming a
`--ui-*` variable anywhere in this package, and a `U*` beside a `D*` shows
no seam.

Mapped: the surface ladder (`--ui-bg` = `--ds-bg-base`, muted = surface,
elevated = elevated, accented = hover), the inverted trio (ink ↔ ground;
`--ui-text-inverted` takes `--ds-bg-elevated`, the same stop as
`--ds-accent-fg`), the five text tiers onto the three-plus-two `--ds-text-*`
set (with contract fallbacks), borders (`accented` → `--ds-border-control`),
`--ui-primary` + the four status aliases, a **derived 11-stop
`--ui-color-primary-50…950` ramp** (`color-mix` in oklab; `-500` IS
`--ds-accent`, so the whole ramp re-centres per theme and mode), and
`--ui-radius` = `--ds-radius-xs`.

Deliberately not bridged: `--ui-secondary` (one accent, not two), the
numeric neutral/status ramps, `--ui-header-height`, `--ui-container`.

`app/app.config.ts` still declares Nuxt UI color *names*
(`primary: 'indigo'`, `neutral: 'zinc'`, …). Those names exist so Nuxt UI's
variant machinery and the Storybook token generator have aliases to chew on;
the *painted* values come from this bridge. Do not read the names as the
palette.

Nuxt UI itself defaults every form control's fill and every overlay's
floating panel to `bg-default` (the page ground); `app/app.config.ts` sets
these once for every consumer — controls (`input`, `textarea`, `select`,
`selectMenu`, `inputMenu`, `inputNumber`) on `bg-muted`, overlay panels
(`modal`, `popover`, `slideover`, `drawer`, `tooltip`, `dropdownMenu`,
and `select`/`selectMenu`/`inputMenu`'s own dropdown) on `bg-elevated`,
including their `arrow` slot where they have one — restating Nuxt UI's own
bridge classes rather than this bridge. `contextMenu` and `navigationMenu`
aren't covered; this repo doesn't use either yet.

## 13. App-Frame Token Contract

`@sdlc/app-frame` names no design-system layer; the host composes one in
(`extends: ['@sdlc/app-frame', '@osdlc/ui']`). The frame + `D*`
components depend on nothing determined-specific — only the 25 contract
tokens (§2a). Any host DS layer that supplies those tokens (mapped against
its own palette) plus the `D*` components satisfies the frame; because the
bridge (§12) rests on contract tokens with appearance-vocabulary fallbacks,
a 25-token host also gets a themed Nuxt UI for free.

This layer is rendering-mode-neutral: its `nuxt.config.ts` declares no `ssr`,
so the consuming app declares its own.

This layer's `main.css` already imports `tailwindcss` and `@nuxt/ui`, so a
consuming app must not import either again. A second import ships Tailwind's
preflight/base layer twice in the built CSS.

The values in this package are Determined's; a host overrides **values,
never token names**. The appearance vocabulary (§2b–§2d) is the optional
extension the multi-vault workbench chrome consumes. The frame's two pane
seams — the scope-rail group and the stage seam `--ds-main-bg` (§2c) —
consume vocabulary tokens through contract-token fallbacks, so a 25-token
host renders both panes exactly as before either seam existed. The
identity-hue family is vocabulary, not contract, so a 25-token host that
declares `--ds-hue` (§2g) gets nothing until it also supplies that family.

## 14. Projections

A projection generates a whole family of tokens from one seed plus a rule,
rather than listing them per theme. A theme states the seed; the family
follows. This is the same shape as Tier 2, at a larger grain: the unit of
reuse is a palette, not a component state.

### 14a. Data-viz

Charts carry data, so their colors have a different job from the app's
chrome: the steps must stay apart from each other, not match the furniture.
The `--ds-viz-*` family is that set.

**Colour space.** oklch. A ladder of hues only reads as even in a
perceptually uniform space — in `hsl()` a yellow at fixed S and L is far
lighter than a blue at the same numbers, so the steps crowd in the
yellow-green region. Tailwind v4 and `@nuxt/ui` v4 already emit `oklch()`
throughout this package's own CSS, and both need `@property` and
`color-mix()`, which are newer than `oklch()`. Every target that renders the
token layer renders these tokens.

**The seed.** CSS cannot take a hex apart into hue, saturation and
lightness, so "the accent, rotated" is not derivable from `--ds-accent`. The
projection takes one Tier-1 seed instead — `--ds-viz-hue`, a unitless oklch
hue angle.

It sits **outside the per-theme colour-seed contract**, exactly like the
vault group and for the same reason: `--ds-vault-hue` is Tier 1 but carries
per-vault identity rather than theme identity, so a preset with no opinion
inherits it. `--ds-viz-hue` carries data-viz identity. It defaults to the
default accent's own hue (263); every built-in theme but Instrument inherits
that and states nothing. Instrument states 182 because its accent is teal, the
same move Flat-lo makes on `--ds-hue-chroma`. A hue number is mode-invariant,
so a theme states it once.

Inheriting rather than restating carries the vault group's trade-off too: a
`data-theme` subtree draws the root's anchor unless the preset states its
own.

**Chroma and lightness are not the theme's.** They come from the projection,
never from the accent. Mono's accent is near-black in light and near-white in
dark; Graphite's is a desaturated slate. Anchoring chroma on the accent would
collapse both to eight greys, and a chart inside a monochrome UI still has to
be readable.

**What this is: a default palette plus a per-theme override hook.** The
categorical steps depend on the anchor and on nothing else that varies by
theme, and only Instrument moves the anchor. So every built-in theme except Instrument
renders a byte-identical categorical ladder, and Instrument renders
that ladder rotated 81°.

That is the intent. Chart marks carry data and should not chase the chrome; a
series color that shifts when the user changes theme costs the reader the one
thing a categorical palette is for. What the projection buys is the override:
a theme with a real opinion about its charts states `--ds-viz-hue` and the
whole ladder rotates with it, in both modes, from one number.

The ramp is the part that does track the theme in every built-in theme. It mixes the
first step into each theme's own `--ds-bg-surface`, so its low end sits on the
ground it is drawn on.

| Token | Derivation |
|---|---|
| `--ds-viz-hue` | **Tier 1, outside the seed contract.** Unitless oklch hue angle. 263 default, 182 for Instrument. |
| `--ds-viz-l` | Ladder lightness. `0.585` light, `0.755` dark. |
| `--ds-viz-c-1`…`-8` | Per-step chroma, tuned for the two shipped anchors and capped at 0.15 light / 0.155 dark. A theme with a distant anchor overrides these alongside `--ds-viz-hue`. |
| `--ds-viz-cat-1`…`-8` | `oklch(var(--ds-viz-l) var(--ds-viz-c-N) calc(var(--ds-viz-hue) + Δ))`, Δ = 0° 180° 45° 225° 90° 270° 135° 315°. |
| `--ds-viz-ramp-tip` | Far end of the ground scale: `#000000` light, `#ffffff` dark. |
| `--ds-viz-ramp-1`…`-4` | `--ds-viz-cat-1` mixed into `--ds-bg-surface` at 14% / 38% / 66% / 100%. |
| `--ds-viz-ramp-5` | `--ds-viz-cat-1` 72% mixed with `--ds-viz-ramp-tip`. |
| `--ds-viz-surface` | `--ds-bg-base` — the window ground. A chart canvas is full-bleed, not a card, and `--ds-bg-base` is a contract token. |
| `--ds-viz-ink` | `--ds-text-primary` |
| `--ds-viz-axis` | `--ds-text-muted` |
| `--ds-viz-grid` | `--ds-border-subtle` |
| `--ds-viz-neutral` | The overflow category: `--ds-text-muted` at 60% over `--ds-viz-surface`. A mark, not ink, so it has to recede on both grounds. |
| `--ds-viz-link` | `--ds-text-muted` at 70% alpha. |
| `--ds-viz-tooltip-bg` | `--ds-bg-elevated` |
| `--ds-viz-tooltip-fg` | `--ds-text-primary` |
| `--ds-viz-tooltip-border` | `--ds-border` |
| `--ds-viz-band-weight-a` / `-b` | Split-band weights over the ink. 2% / 5% light, 3% / 7% dark. |
| `--ds-viz-band-a` / `-b` | `--ds-text-primary` at those weights over `--ds-viz-surface`, the ground the bands are drawn on. |

**The ladder.** Eight hues 45° apart, emitted so consecutive series land on
opposite sides of the wheel. One lightness per mode, so every step clears 3:1
against every theme's `--ds-bg-surface` in its own mode — 3:1 is the bar for a
chart *mark*, which is a large shape rather than text. Measured worst case is
3.23:1 (Graphite light); the best is 10.2:1 (Contrast dark).

**The chroma table is tuned for the two anchors this package ships** — hue
263 and hue 182. It is not a general answer and it does not travel. The sRGB
ceiling swings by nearly 3× around the wheel at L 0.585 — 0.100 at hue 195,
0.288 at hue 315 — so a number that is the ceiling at 263 is well over it
somewhere else. At anchor 90, four of the sixteen steps (eight per mode)
exceed their ceiling, one of them by half again.

A theme registering a distant anchor should therefore **override
`--ds-viz-c-1`…`-8` alongside `--ds-viz-hue`**. That is a supported hook, not a
workaround: the chroma tokens are ordinary custom properties on the same
selector list, and a theme block stating its own eight replaces the table for
that theme in that mode. Without the override, oklch still degrades
gracefully — the browser reduces chroma and holds lightness and hue, so the
ladder stays even and stays in order — but two steps clipped to the same
ceiling stop being distinguishable from each other. For the two shipped
anchors, no step is gamut-clipped in any shipped theme, so what is declared
is what is painted.

**The ramp.** Sequential, five stops, mixed from the first categorical step
into the active surface and then past it toward the far end of the ground
scale. Mixes rather than fresh `oklch()` literals: the result is in gamut by
construction at any anchor, and the low end sits on the surface it is drawn
on.

**The chrome is not new color.** Axis, gridline, tooltip and band tokens are
`var()` and `color-mix()` over seeds that already exist. Only the data steps
are new.

**Reading them.** `useVizPalette()` (`app/composables/useVizPalette.ts`)
resolves the family off an element and returns plain color strings:

```ts
const { palette } = useVizPalette()      // measures document.documentElement
palette.value.categorical                // string[8]
palette.value.ramp                       // string[5], low → high
palette.value.chrome.axis                // and surface, ink, grid, neutral,
                                         // link, tooltipBg/Fg/Border, bandA/B
```

Pass an element ref to measure a `data-theme` subtree instead. Two mechanics
matter and are load-bearing:

- A Tier-2 token read with `getComputedStyle` hands back its
  `oklch(var(…) …)` **text**, not a color. The composable assigns each token
  to a real property on a hidden probe and reads that back.
- The resolved value serialises as `oklch(…)`, which is valid CSS and poor
  JavaScript — chart libraries parse these strings to derive hovers and
  gradients, and older parsers only know `rgb`, `hsl` and hex. The composable
  rasterises through a 1×1 canvas so consumers always receive `rgb()` /
  `rgba()`.

Reactivity follows the DOM, not the appearance store: a `MutationObserver`
watches `class`, `data-theme`, `data-flat` and `data-contrast` on the measured
element and on `<html>`. That covers a themed subtree, `@nuxtjs/color-mode`
writing `.dark` outside the store, and hosts (Storybook) that render this
layer with no Nuxt state at all.

**No slot is ever empty.** A canvas consumer cannot let CSS handle a missing
color — being unable to is why the composable exists — so every slot falls
back to the default theme's own resolved value for the detected mode. That
covers SSR, a host that never loaded the token layer, and a partial layer,
which resolves slot by slot. The fallback values live in one named constant in
the composable and are regenerated when the region's lightness, chroma table
or chrome derivations change.

`@sdlc/graph-canvas` reads the same custom properties directly, without
depending on this package: it uses the projection where the host supplies it
and keeps its validated literal palette as the fallback where the host does
not.

![Data-viz projection, light](screenshots/viz-projection-gallery-light.png)

![Data-viz projection, dark](screenshots/viz-projection-gallery-dark.png)

### 14b. Doc sites

Starlight has its own theming vocabulary, so a doc site cannot read `--ds-*`
directly — it never loads this layer. The projection expresses the default
seeds in Starlight's `--sl-color-*` names and ships the result as a
`customCss` file in the site template, so every site materialized from that
template carries the skin without per-site work.

Two things make it different from §14a. It is **static**: the values are
resolved literals, because `var(--ds-*)` would not resolve on a page that has
no token layer. And it is **generated once, not at render time** — a committed
artifact rebuilt by `scripts/seed-projection.ts`, with a `--check` mode in
`just ci-guards` that fails when the artifact drifts from the seeds or when a
projected text pair falls below its contrast minimum.

It follows whichever theme holds the default, because it reads the
un-attributed `:root` and `.dark` blocks rather than a named preset.
Promoting a different theme to the default re-skins the doc sites.

Starlight inverts the usual convention: it states its dark values on a bare
`:root` and its light values under `:root[data-theme='light']`. The
projection follows that order rather than this file's.

### 14c. Review reports

A generated review report is a standalone HTML file. It never loads this
layer, and it is often read outside the app entirely, so it carries its own
palette inline. The projection expresses the default seeds as an `--r-*` block
that the report service injects into every report's `<style>`.

Static and generated, for the same reasons as §14b, and guarded the same way.
Light only: a report has one appearance, so the artifact declares the single
mode it ships and the contrast check measures that mode alone.

One rule this projection makes explicit. `--ds-accent` and the status seeds are
**fill** colours. The layer derives `--ds-accent-text` by pulling the accent 28%
toward the primary ink because the raw seed fails AA as small text, and the
status seeds have the same problem — success and warning measure 4.16 and 4.03
on the light ground. Every seed that becomes ink in a report takes that same
pull. A status colour reaches a ground only as a wash, with body ink on top.

## 15. Styling Idiom Per Layer

Every layer paints with the same `--ds-*` tokens (§2). They differ in the
*mechanism* that carries a token to an element. The mechanism is a per-layer
choice, stated here so that a move between layers is a deliberate restyle
rather than a lift and shift.

### 15a. `@osdlc/ui` — token utilities

Components write a token as a Tailwind arbitrary value on a utility:
`bg-(--ds-bg-surface)`, `text-(--ds-text-muted)`, `border-(--ds-border)`,
`rounded-(--ds-radius-md)` (§2f). That is the only form. The bracket spelling
`[color:var(--ds-…)]` appears nowhere and is not to be introduced.

Where the visual decision is semantic, the class string is not written at the
call site at all — it comes back from a `dsSemantics` helper (`surfaceClasses()`,
`focusRing`, §6). `DsCard.vue` shows both: `surfaceClasses()` for its shell,
token utilities for its text.

**Two classes are the exception: `.ds-text-caption` and `.ds-text-micro`**,
declared in `tokens.css` inside `@layer utilities`. A caption is a type STEP — a
size and its leading together — and no single utility binds both to one token:
`text-(length:--ds-density-caption)` moves the size and leaves the leading to
whatever the element inherits. The leading is the size plus 4px, so at the
default `12 + 4 = 16` is exactly the `0.75rem/1rem` Tailwind's `text-xs` states
and a component switching to the class renders unchanged. `.ds-text-micro` is
the same argument one step down: `--ds-density-micro` and a leading of the size
plus 4px, 15px at the default. Each class sets the leading, so a component
writes no `leading-*` beside it. A further such class needs the same argument:
one token, two properties that have to move together.

BEM class names and `:deep()` are not this package's idiom, and a `<style>`
block is legitimate only for a reason on the §15e list.

### 15b. `@sdlc/app-frame` — BEM plus `<style scoped>`

Chrome components name their parts (`shell-titlebar`,
`shell-titlebar__actions`) and style them in a `<style scoped>` block that
reads `var(--ds-…)` directly. Every style block in the package is scoped; none
is global. Token utilities appear in layouts, not in chrome components.

This is a choice, not a toolchain limit. Tailwind and `@nuxt/ui` are
dependencies of the package, `@nuxt/ui` is in the `nuxt.config.ts` module list,
and `app/layouts/default.vue` uses token utilities today. Two reasons keep the
named-class form in chrome:

- **Provenance stays auditable.** The chrome is a pixel-faithful port of an
  HTML/CSS mock, and each rule keeps the mock's original selector in a comment
  above it (`ShellTitlebar.vue`, `ShellScopeDots.vue`). A named class can carry
  that note; a utility string erases it.
- **Some fixes are cascade fixes.** `app/assets/shell.css` restores
  `user-select: text` on controls because `user-select` inherits and Vue's
  `scoped` scopes the selector, not inheritance. A utility cannot state a rule
  about what a component's unknown children inherit.

### 15c. Experiences — the `@osdlc/ui` idiom

An experience is application surface, not chrome. It writes token utilities and
`dsSemantics` helpers, the same as `@osdlc/ui`, under the same exception
list (§15e). Scoped CSS carrying `var(--ds-…)` throughout a component is what an
experience looks like before it has been restyled, not a second sanctioned
idiom. `solutions/determined/experiences/agent-chat` is the standing example:
it consumes the design language correctly and still styles all of its
components the app-frame way.

### 15d. Products — no styling

`solutions/determined/products/` holds no `.vue` files. A product is a `nuxt.config.ts`, a
`product.ts`, a `package.json`, and `src-tauri/`. It composes layers, declares identity (`--ds-hue`,
§2g) and appearance defaults (`appConfig.appearance`, §2g.1), and writes no component styling at
all. A style rule appearing in a product means the component belongs in an experience or in
`@osdlc/ui`.

### 15e. When a `<style scoped>` block is legitimate

The list is the same in every layer, and it is short:

1. **Vue transition classes.** `*-enter-active` / `*-leave-to` have no utility
   form (`DsToast.vue`).
2. **`:deep()` into markup the component does not write** — a child's
   internals, a third-party widget, or backend-emitted HTML
   (`VimEditor.vue` for CodeMirror; the notes search page for `:deep(mark)`).
   A layer styling the same internals for every host reaches them from its own
   global sheet instead, and needs no `:deep()` at all —
   `markdown-ui/app/assets/css/markdown-ui.css`'s `.md-editor .cm-*` block is
   the worked example.
3. **Cascade and inheritance fixes** that `scoped` cannot express
   (`app-frame/app/assets/shell.css`).
4. **A shape with no utility** — a `color-mix()` ring, a sub-pixel inset shadow
   (`ShellScopeDots.vue`).

Anything else is a utility string that has not been written yet. A block that
does qualify still reads tokens: a literal color inside `<style>` violates §2
wherever it appears.

### 15f. `:style` — numbers and token names, never colors

Two legitimate uses:

- **Computed geometry.** A number that depends on data: `DsMenu.vue`'s
  `maxHeight`, `DsMediaFrame.vue`'s `aspectRatio`.
- **A token identity chosen at runtime.** Script picks the token *name* and the
  style reads it — `DsStatusDot.vue` maps `StatusKind` to a `--ds-status-*` name
  and emits `var(…)`, never a color. Setting a `--ds-*` custom property from
  data, such as a per-item `--ds-vault-hue`, is the same case.

Never a literal color. `:style="{ color: '#c33' }"` is the violation
`text-red-500` is.

One gotcha for the custom-property form: an element that sets only
`--ds-vault-hue` keeps painting the hue declared at `:root`, because a
`var()`-composed custom property resolves where it is declared. Restate
`--ds-vault-color` next to the hue on the same element (`ShellScopeDots.vue`).

### 15g. Standalone `.css` files — theming what you do not own

A `.css` file outside a component binds something the repo did not write to the
`--ds-*` tokens: an OS skin (`ui/app/assets/css/os.css`), a third-party
library's theming contract (`experiences/flows/app/assets/flows.css`,
`experiences/notes/app/assets/notes.css`), or a ported subtree
(`experiences/graph/app/assets/graph.css`). Such a file sets the library's own
variables and avoids overriding its selectors — that restraint is what keeps
the experience from forking the library's look.

A standalone `.css` file is not a home for component styling that would
otherwise be utilities.

### 15h. Moving code between layers

**Code moved between layers is restyled to the destination's idiom as part of
the move.** A chrome component promoted into `@osdlc/ui` drops its BEM
block and its `<style scoped>` and comes out as token utilities plus
`dsSemantics`. A component pushed down into `@sdlc/app-frame` chrome takes a
named class and a scoped block. Carrying the source idiom along is the drift
this section prevents: it is how one package ends up with two ways to write the
same paint, neither of them wrong locally.

## 16. Entry Primitives

Five components carry data capture: a picker, a number field, a chip row, a
timestamp field and a description list. They are shared UI, not domain UI —
the fitness quick-entry screens are their first consumer, and any form can
use them. Full reference: [quick-entry.md](./quick-entry.md).

| Component | What it is | Model |
|---|---|---|
| `DsQuickPick` | Type-to-filter picker, rows ranked recent → frequent → alphabetical, `Enter` on the top row, `Esc` to clear, optional `create` / `online` tail rows | `QuickPickItem \| null` |
| `DsNumberStepper` | Number field showing one unit and emitting another; typed `60kg` / `135lb` / `2:30` / `5k`; `↑`/`↓` step | `number \| null`, canonical |
| `DsChipChoice` | One tab stop over a small closed set; `←`/`→` move, `Space` toggles | `string \| null`, or `string[]` |
| `DsDateTimeInput` | Text-first timestamp: `now`, `-1d`, `yesterday 7pm`, `19:30`, ISO; read in an IANA zone | ISO8601 UTC `string \| null` |
| `DsDescriptionList` | A read-only `<dl>` of term/value pairs | — |

Three plain functions in `app/utils/` hold the rules, so a page that needs one
without a component gets the same answer: `rankQuickPick` (the ordering),
`parseQuantity` / `displayQuantity` (unit conversion), `parseWhen` /
`formatZonedWhen` (time parsing).

**What is still missing.** There is no calendar popover — `DsDateTimeInput` is
deliberately text-first, and a page that needs a grid of dates composes one
beside it. There is no `DTextarea`; multi-line text still reaches for
`UTextarea` directly.

## 17. The Capture Surface

Four components carry a free-text capture surface — the dialog it opens in,
the field it is typed into, the meter a result is read back on, and the frame
media sits in. They are shared UI, not domain UI: the fitness ⌘K surface is
their first consumer, and any host with a sentence to take can use them. Full
reference: [capture-surface.md](./capture-surface.md).

| Component | What it is | Model |
|---|---|---|
| `DsDialogBlur` | Centred panel over a scrim that blurs the page behind it; `sm \| md \| lg` panel widths, `changes` asks before discarding, `bare` for viewers, `close` carries `escape \| scrim \| back \| programmatic` | `boolean`, or the item shown (open) |
| `DCaptureBar` | Text field with a `#proposal` slot, `DsKbd` hints and a confidence readout; `⏎` `⌘⏎` `⇥` `↑`/`↓` `⎋` leave as events | `string` |
| `DsMeterRow` | Label, value and a 0–1 bar; `null` is an empty track, `status` picks the fill token | — |
| `DsMediaFrame` | Fixed-ratio hairline box with `#overlay` and `#empty` slots | — |

`DsCommandPalette` has a `#lead` slot for the same family: a strip above the
filter input where a mode chip or a breadcrumb goes.

It also takes `#field-lead` (a token in the field row, dropped on
`@backspace-empty`), `#item-lead="{ item }"` (a mark column at the start of
every row), `#foot` (a line under the list), `DsMenuItem.trailingText` (a
plain-text hint beside the `trailingHint` chord) and `look` (lands as
`data-palette-look` on the modal content). Its parts carry
`ds-command-palette__*` classes so a consumer restyles the surface from its
own stylesheet. None of these changes a palette that does not use them.

For a palette over server-ranked records it also takes, all opt-in:

| Prop / event | What it does |
|---|---|
| `filter="none"` | Shows `groups` as given, with no local filter (Nuxt UI's `ignoreFilter`, cmdk's `shouldFilter={false}`). Default `local`. |
| `loading`, `error` | `loading` sets `aria-busy` on the list and shows "Searching…" when there are no rows; `error` is a message shown above the rows (`role="alert"`) in place of "No matches". |
| `DsMenuItem.secondary`, `DsMenuItem.icon` | A muted second line under the label, and an icon name in the lead column. `#item-lead` still wins over `icon`. |
| live region | A polite `role="status"` region announces "N results" or "No matches" 400 ms after the count settles, and nothing while `loading` or on `error` (which has its own alert). With `filter="none"` the active row returns to the top hit when the rows or query change. |
| `select(key, modifiers)` | The second argument is `{ meta, ctrl, shift, alt }`, so ⌘↵ can open a new tab. Existing one-argument listeners are unaffected. |
| `presentation="sheet"` | Below `sm`, docks to the bottom with an 85dvh sheet and 44px rows. Default `modal`. |
| `scopes`, `v-model:scope` | The caller's chip list (`{ key, label, prefix? }`), shown under the field as a labelled group of toggle buttons with a roving tabindex: Tab moves from the field to the active chip and on out, arrows and Home/End move between chips and select, and a click picks one. `scope` always holds the shown key (a null becomes the first chip's on mount). A `prefix` (`>`, `/`) typed as the first character of an empty field selects its chip and is not inserted; paste, IME composition and a prefix whose chip is already active type as text. ⌫ in an empty field returns to the first chip. The palette does not filter by scope: the caller reads `scope` and supplies the `groups`. `scopesLabel` names the group. |

The ⌘K, `/` and ⌘⇧P key bindings stay the host's job: it sets `scope` before it opens the palette.

### The palette contribution registry

What a page adds to a palette while it is mounted lives in `utils/paletteContribution.ts`
(`@osdlc/ui/utils/paletteContribution`), not in any shell. It is framework-free beyond Vue: no
Nuxt, no window. A host mounts one palette per string key and reads that key's claims; a page
claims under the key while its effect scope lives.

| Export | What it does |
|---|---|
| `contributePaletteIn(key, source)` | Hold a claim under `key` that follows `source` (a getter, ref or object) until the scope is disposed or the returned disposer runs. Claims stack; the newest non-empty one wins. |
| `paletteContributionFor(key)`, `usePaletteContributionFor(key)` | Read side for the host palette: the winning contribution, plain or as a computed. |
| `resolvePaletteContribution(c)` | The contribution's static `groups` as `DsCommandPalette` rows, plus `runners` and `leads` maps by row key (`contributedItemKey`). |
| `createPaletteSourceRunner()` | Asks the contribution's `sources` for rows. `run(sources, query, scope)` resolves `{ rows, failed }`, or `null` when a later run superseded it; `cancel()` on close. |
| `CommandPaletteContribution` | `fieldIcon`, `token`, `placeholder`, `groups`, `sources`, `foot`, `look`. |

A `PaletteSource` is `{ id, label?, minChars?, scopes?, search(query, { scope, signal }) }` and
`search` returns `PaletteItem[]`. **Newest request wins**: starting a run aborts the previous
run's `signal` and drops its rows even if `search` ignores the signal, so pass `signal` to `fetch`
and do not debounce by hand. A source asks only when the query has at least `minChars` characters
(default 1) and the active scope is in `scopes` (omitted means every scope). A source that throws
sets `failed` and the other sources still answer; an `AbortError` is not a failure. `DsQuickPick`'s
`source(query)` is the single-field version of the same idea.

Used with `DsCommandPalette filter="none"`, `loading` while a run is in flight and `error` from
`failed`. An app that extends `@osdlc/ui` and not app-frame (the dashboard) calls
`contributePaletteIn('dashboard', ...)` and mounts its own palette over the same key. In
app-frame the key is the shell window id: `useCommandPaletteContribution.ts` is the window
adapter and re-exports the core under its old names, so `ShellPalette` and the experiences
change nothing.

**`DsDialogBlur` is the only component that may read a blur token.**
`--ds-scrim-blur` is one of the two tokens `backdrop-filter` is allowed to read
(§2b), and this is where the dialog half of that rule lives. A second surface
that wants a blurred ground composes this component or states its case for a
new token — it does not write a radius of its own.

Its `size` is the one prop in the package whose scale is not `DsSize` (§5).
`sm | md | lg` are panel widths — 28, 36 and 48rem — because a dialog is
furniture rather than a control, and the compact control scale has nothing to
say about how wide a centred panel should be.

`DsMeterRow` takes `status`, not an intent. The fill means "how is this
going", which is the `StatusKind` vocabulary (§6); `ActionIntent` describes
what a button does and has no bar to paint.
