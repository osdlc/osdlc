# Authoring a Theme (@osdlc/ui)

How to add a theme to the Determined design language, from a solution, a product, or this package.

A theme is two things: a block of CSS custom properties keyed on `data-theme`, and a catalogue
entry registered through `registerTheme()`. Nothing else. There is no component fork, no
`:root` override, and no build step.

[design-system.md](./design-system.md) is the canonical spec and holds the normative rules —
§2a–§2b for the seed names and their meaning, §2c for the derived tier, §2e for the cascade seam,
§10 for the rules a preset block must follow. This guide is the procedure for following them. The
laws are [D-DLNG](../../../../docs/planning/decisions/D-DLNG-design-language.md); the consumption
rule for surfaces is
[S-0010](../../../../docs/planning/standards/S-0010-design-language-consumption.md).

## Quick start

1. Write the light block `[data-theme='zinc']` — literals, then relationships (§1).
2. Write `.dark[data-theme='zinc']` — every literal restated (§2).
3. Put it where it will win. A first-party theme goes in `tokens.css`, inside
   `@layer osdlc-ui-tokens`, in the theme-preset section before the
   `THE EXPLICIT USER AXES` divider. A consumer's stylesheet loads outside that layer (§3).
4. `registerTheme({ id, label, description })` (§6).
5. Open /lab and the settings picker, in both colour modes (§9).

## 1. The seed contract

A theme covers 26 colour seeds per colour mode. They are the colour half of the bare `:root` block.
Instrument and Carbide state all 26 in both modes, and their blocks run longer because each also
carries its own Tier-2 exceptions (§3). Platinum and Platinum II state all but `--ds-text-muted`,
`--ds-text-label` and `--ds-text-dim`, which they inherit from the shared AA seeds (§8).

You must have a position on all 26. You need not state all 26. State a seed when you have an
opinion about it and inherit it when you do not — a preset that restates values it does not care
about drifts away from the package as the derived tier changes underneath it.

Nothing enforces any of this. No test measures a preset against the seed set, and
`registerTheme()` validates nothing (§9).

```css
/* backgrounds — 10 */
--ds-bg-base   --ds-bg-surface   --ds-bg-elevated   --ds-bg-hover
--ds-bg-rail   --ds-bg-panel     --ds-bg-stage
--ds-bg-control  --ds-bg-control-hover  --ds-bg-chip

/* text — 5 */
--ds-text-primary  --ds-text-secondary  --ds-text-muted  --ds-text-label  --ds-text-dim

/* borders — 4 */
--ds-border  --ds-border-subtle  --ds-border-strong  --ds-border-control

/* accent — 2 */
--ds-accent  --ds-accent-hover

/* status — 4 */
--ds-status-success  --ds-status-warning  --ds-status-error  --ds-status-info

/* wallpaper — 1 */
--ds-wallpaper
```

| Seed | What it grounds |
|---|---|
| `--ds-bg-base` | window / page ground |
| `--ds-bg-surface` | cards, panels, rails |
| `--ds-bg-elevated` | overlays, popovers, raised surfaces |
| `--ds-bg-hover` | the interactive hover wash |
| `--ds-bg-rail` | vault pane, mini-rail, icon rail |
| `--ds-bg-panel` | browse column, context panel |
| `--ds-bg-stage` | center stage / content ground |
| `--ds-bg-control` | buttons, chips, segmented controls |
| `--ds-bg-control-hover` | control hover |
| `--ds-bg-chip` | chips, pills, tab groups |
| `--ds-text-primary` | body and heading ink |
| `--ds-text-secondary` | the second ink tier |
| `--ds-text-muted` | quiet metadata |
| `--ds-text-label` | column headings, field labels |
| `--ds-text-dim` | lowest-emphasis metadata |
| `--ds-border` | the default separation |
| `--ds-border-subtle` | the quiet separation |
| `--ds-border-strong` | hard structural separations |
| `--ds-border-control` | control outlines |
| `--ds-accent` | the accent as FILL — washes, rings, gradients, solid selections |
| `--ds-accent-hover` | the accent's hover stop |
| `--ds-status-success` | success as FILL — dots, borders, chart marks; text reads `--ds-status-success-ink` |
| `--ds-status-warning` | warning as FILL — dots, borders, chart marks; text reads `--ds-status-warning-ink` |
| `--ds-status-error` | error as FILL — dots, borders, chart marks; text reads `--ds-status-error-ink` |
| `--ds-status-info` | info as FILL — dots, borders, chart marks; text reads `--ds-status-info-ink` |
| `--ds-wallpaper` | the desktop ground behind the windows; per-theme art, not derivable |

Three of these carry extra weight, because the settings theme card previews a theme by painting
three real tokens in a themed subtree: `--ds-bg-rail`, `--ds-bg-stage` and `--ds-icon-tile-bg`
(derived from `--ds-accent`). A preset that omits one of them previews as whatever it inherits.

### The vault group is outside the 26

`--ds-vault-hue`, `--ds-vault-chroma`, `--ds-vault-lightness`, `--ds-vault-color`, `--ds-vault-fg` and
`--ds-vault-offline` are Tier-1 seeds (design-system.md §2b), but they are not the theme's. They
carry per-vault identity, not theme identity: `--ds-vault-hue` is set per element by the code that
renders a vault, over a hue / chroma / lightness OKLCH ramp seeded once at `:root`. The ramp is
mode-invariant by design, so the `.dark` block restates only `--ds-vault-offline`, which is a flat
palette grey rather than a hue stop.

A theme leaves the group alone. There is one precedent for touching it: Flat's low-colour sub-axis
sets `--ds-hue-chroma: 0.035` in `[data-theme='flat'][data-flat='lo']` and its dark pair, which is
the token-layer equivalent of the mock's `filter: grayscale(.75)` on the vault dots. Mono is the
counter-case — it desaturates everything else and deliberately leaves the vault seeds untouched,
because vault dots being the only colour is the theme's defining rule.

If your theme has a genuine opinion about vault chroma, follow Flat-lo: move `--ds-hue-chroma` and
let the ramp resolve. Do not restate `--ds-vault-color`, which is derived from the three seeds.

### The data-viz anchor is outside the 26 too

`--ds-viz-hue` is Tier 1 on the same terms. It is a unitless oklch hue angle that anchors the chart
palette (design-system.md §14a), and it carries data-viz identity rather than theme identity, so a
preset with no opinion inherits it. It defaults to the default accent's own hue. A hue number is
mode-invariant, so a theme that states it states it once, in its light block, and nothing leaks
into dark.

Every built-in theme but Instrument inherits. Instrument states `--ds-viz-hue: 182` because its
accent is teal rather than blue, which is the same move Flat-lo makes on `--ds-hue-chroma`. If your
theme has a genuine opinion about its charts, state the anchor and the whole ladder rotates with it.

Chart chroma and lightness are not yours to set through the accent. They come from the projection,
because a chart inside a monochrome theme still has to be readable — Mono and Graphite would
otherwise render eight greys. If your anchor sits far from the two the package ships, some steps
can exceed the sRGB gamut at the projection's fixed chroma; override `--ds-viz-c-1` through `-8`
alongside the anchor in that case.

### Literals, relationships, and declaring fewer than 26

A seed is covered either by a LITERAL or by a RELATIONSHIP that resolves to one. How many of the 26
are literals is the author's choice, and it decides how much work the dark block has to do — only
literals need restating in dark (§2).

The sdf theme is the clearest case. Its light block states seventeen seed literals and derives the
rest:

```css
--ds-bg-rail:          var(--ds-bg-surface);
--ds-bg-panel:         color-mix(in srgb, var(--ds-bg-surface) 55%, var(--ds-bg-base));
--ds-bg-chip:          color-mix(in srgb, var(--ds-bg-control) 60%, var(--ds-bg-surface));
--ds-bg-hover:         color-mix(in srgb, var(--ds-text-primary) 3%, var(--ds-bg-surface));
--ds-bg-control-hover: color-mix(in srgb, var(--ds-text-primary) 4%, var(--ds-bg-control));
--ds-text-label:       var(--ds-text-muted);
--ds-text-dim:         color-mix(in srgb, var(--ds-text-muted) 95%, var(--ds-bg-base));
--ds-border-control:   color-mix(in srgb, var(--ds-text-primary) 8%, var(--ds-border));
--ds-status-info:      var(--ds-accent);
```

Its dark block restates only the literals — five backgrounds, three text tiers, three borders, two
accents, three status colours, the wallpaper. None of the relationships above is repeated,
because each reads a seed that has already switched.

The status triad is semantic: a theme with no opinion about what "error" looks like should inherit
`--ds-status-success`, `--ds-status-warning` and `--ds-status-error` rather than restyle them
decoratively. sdf states them only because the package's light values fail AA on its ground or on
their own washes, and its dark block restates the package's dark values verbatim so the light ones
cannot leak (§2). It binds `--ds-status-info` to its own accent because the package's default mirrors
info onto a blue that is not sdf's.

Declaration counts are not a contract: a block's count includes Tier-2 overrides and shadow groups,
so it moves with every edit. Count the seeds a block states, and check the rest in tokens.css.

A block states fewer than 26 seeds when it leaves a seed to inherit from `:root` or `.dark`, or
states one as a relationship in the light block only. Mono is the extreme case — its light block
expresses every surface tier as an alias of one literal, so its dark block changes that literal and
the whole ramp re-resolves. Counts above 26 are Tier-2 exceptions, covered in §3.

Do not treat the low counts as permission to omit seeds. The intersection across all ten light
blocks is only twelve properties, and across all ten dark blocks only three — that collapse is
Mono's shape, not a contract.

## 2. Both modes are required

The rule is design-system.md §10's: any colour the light block states is restated in the `.dark`
block, and relationships are stated once. The mechanism explains what breaks.

A theme's light block `[data-theme='x']` is specificity (0,1,0) and sits later in source than the
plain `.dark` block, which is also (0,1,0). The light block therefore outranks `.dark`. The
ordering inside the cascade layer, measured rather than reasoned:

```text
:root                  (0,1,0)  base, light
.dark                  (0,1,0)  later in source
[data-theme='x']       (0,1,0)  later in source
.dark[data-theme='x']  (0,2,0)  higher specificity
```

So an unrestated literal does not fall back to the package's dark value. It paints its LIGHT value
in dark mode, because the light theme block still outranks `.dark` there. A single missed
`--ds-text-primary` puts near-black ink on a near-black ground.

Relationships escape this. `var(--ds-bg-base)` or
`color-mix(in srgb, var(--ds-text-primary) 7%, transparent)` re-resolves in dark, because the seed
it reads has already switched.

Dark mode is the `.dark` CLASS on `<html>`, owned by `@nuxtjs/color-mode` through `useDsTheme()`.
Never `prefers-color-scheme`. A dark subtree needs `.dark` and `data-theme` on one element, because
the selector is `.dark[data-theme='x']`.

## 3. Where a theme block sits, and what it may own

Colour seeds only — a theme block must not silently own another axis (design-system.md §10).

**Placement.** A first-party theme's blocks go in `tokens.css`, inside
`@layer osdlc-ui-tokens` with the other presets, before the `THE EXPLICIT USER AXES` divider.
Every built-in sits there. That ordering is what makes the rule true: the user axes are last in
the layer, so an explicit `data-shadow` or `data-contrast` choice beats the active theme's own
intent by source order, and a preset written after the axes would silently override the user.

A consumer cannot use that position — its file is a separate stylesheet. It loads outside the layer
instead, which puts it above the layer entirely and is what lets `[data-theme='sdf']` at (0,1,0)
outrank the layered `.dark` block (§7).

**Shadow is the one sanctioned exception**, and four themes take it: `contrast`, `flat` and `mono`
declare all four shadow groups, `carbide` declares three. Those themes define their own depth. It
stays safe because of specificity, not politeness: `.dark[data-theme='mono']` states shadow at
(0,2,0), and the matching `.dark[data-shadow='x']` block is also (0,2,0) and later in source, so
the explicit choice still wins. In light mode every theme's shadow block is (0,1,0) and earlier, so
the axis wins there too.

The other counts above 26 are small, commented Tier-2 overrides where a derived relationship
genuinely breaks for the theme:

| Override | Themes | Why |
|---|---|---|
| `--ds-accent-lift` `--ds-accent-sink` `--ds-tile-lift` `--ds-tile-sink` `--ds-button-primary-border` | graphite, contrast, flat, mono — graphite also `--ds-button-primary-bg` | no gradients; the shaping weights are zeroed or flattened |
| `--ds-icon-tile-bg` | mono (both modes), flat-lo | a mode-invariant dock tile, or a tile lifted off the accent |
| `--ds-vault-offline` | platinum (both modes) | a flat palette grey, restated per mode |
| `--ds-main-bg` | the machined family and Sequoia, dark only | the stage seam: sunk below the chrome for the family, lifted above it for Sequoia |
| `--ds-hairline` | sequoia | the divider weight moves to the theme's own 10% ink, so a hairline and a border match |
| `--ds-material-*` `--ds-scrim-blur` | sequoia | the one theme with a translucent chrome (design-system.md §2b) |
| `--ds-warning-fill` | platinum, contrast, platinum-ii, instrument, carbide (both modes) | the warning button fill, picked in light so its `--ds-bg-base` label clears 4.5:1 and restated in dark so that value cannot leak (§2) |
| `--ds-status-*-ink` | contrast, instrument and carbide dark (all four); carbide light (warning, error and info; success is inherited); only `-info-ink` in platinum and sequoia | status text at AA (§8) |

Keep each to a few lines and comment why.

**A theme+axis pin is not a theme owning another axis.**
`[data-theme='x'][data-contrast='standard']` and `[data-theme='x'][data-rail='chassis']` are the
axis telling itself how to apply to that theme, at a higher specificity, and they live in the axis's
own section of `tokens.css`, after the shared axis blocks. The same holds for
`[data-theme='graphite'][data-rail='washed']`. Flat's `[data-theme='flat'][data-flat='hi'|'lo']`
sub-axis has no shared blocks, so its pins sit in the Flat preset, each after its mode's base
block. Theme presets stay colour seeds; axis corrections stay at the axis.

## 4. What you do not write

Tier 2 is the derived layer: component-state slots computed from the seeds, declared once and
inherited by every theme in both modes. Set the accent seed and every accent wash, ring, tab fill,
button gradient and menu selection follows.

```css
/* the accent as INK rather than fill — light, then dark */
--ds-accent-text: color-mix(in srgb, #000000 28%, var(--ds-accent));
--ds-accent-text: color-mix(in srgb, #ffffff 28%, var(--ds-accent));

/* a status seed as a tinted ground rather than as ink */
--ds-status-success-wash: color-mix(in srgb, var(--ds-status-success) var(--ds-wash-firm), transparent);

/* the divider weight, mixed from the ink so it inverts automatically */
--ds-hairline: color-mix(in srgb, var(--ds-text-primary) 7%, transparent);
```

`--ds-accent-fg` is `var(--ds-bg-elevated)`, so the label on a solid accent fill inverts with the
theme automatically.

The rail axis derives both of its treatments — `washed` and `chassis` — from the theme's own
accent, ink and panel seeds, so a registered theme has all three rail values without writing any.
Check them rather than assuming them. The generic derivation lands visibly wide for some seed sets,
which is why Graphite carries a `washed` strength pin (its muted slate accent is a two-hex-step
nudge at the shared 8/12%) and the machined family carries `chassis` pins. If a treatment reads
wrong under your seeds, the fix is a pin at the axis, not an override in your preset.

The Tier-2 block's selector is `:root, .dark, [data-theme]`, and the list is required.
Custom-property substitution resolves on the element holding the declaration and is then inherited
already substituted. A block declared only at `:root` would bake in the root's seeds, so a subtree
carrying `data-theme='acme'` would get Acme's surfaces but the root theme's accent in every wash
and gradient. Naming `[data-theme]` re-runs the substitution on the themed element.

Do not restate a derived value in your preset.

## 5. The default is absence

`<html>` never carries the default theme's `data-theme`. `DS_APPEARANCE_DEFAULTS.theme` is
`'platinum-ii'`, and `appearanceAttributes()` removes the attribute at the default value rather
than stamping it. The bare `:root` and `.dark` blocks hold the default theme's values: every seed
`[data-theme='platinum-ii']` states also appears in `:root` with a byte-identical value, and the
same holds for the dark pair.

The explicit `[data-theme='platinum-ii']` block is therefore a duplicate, and it is not redundant.
It is what a subtree opts back into. The failure it prevents:

The user is on Graphite. The settings picker renders one card per theme, each a wrapper carrying
`:data-theme="String(theme.id)"` and painting three real tokens — `--ds-bg-rail`, `--ds-bg-stage`,
`--ds-icon-tile-bg`. The Platinum II card stamps `data-theme='platinum-ii'` on its wrapper. With no
block matching that selector, nothing re-points the wrapper's seeds, so it inherits the root's —
Graphite's. The picker shows Graphite twice, and the user cannot find the default.

The same applies to every cell in the /lab theme × density matrix, which is why `tokens.css` also
carries an explicit `[data-density='cozy']` block for the default density.

The explicit block cannot match at `<html>`, where the attribute is never present, so it never
enters the theme-vs-mode ordering and changes nothing at the root.

**A theme that is a host's default still needs its explicit `[data-theme='<id>']` block.** This is
the most likely first-timer mistake.

## 6. Registration

The catalogue entry is three fields.

```ts
export interface DsThemeDefinition {
  /** Value stamped into `data-theme` (and the id persisted). */
  id: DsThemeId
  /** Human label for a picker row. */
  label: string
  /** One-line description for a picker row. */
  description?: string
}
```

`DsThemeId` is an OPEN type — `DsThemeBuiltIn | (string & {})` — so the built-in ids autocomplete and
any string is equally valid. Themes are data, so the type is not a closed enum the way the other
axes are.

`registerTheme(definition)` adds the entry, replacing any entry with the same id.
`unregisterTheme(id)` removes it, and appearance falls back to the default theme if the removed one
was active. The doc comment on the interface states the division of labour: "The CSS is the
registrant's business — this is the catalogue entry a settings UI enumerates plus the id that
reaches `data-theme`." `registerTheme()` supplies no styles.

The first-party themes go through the same public call, seeded in a loop over
`BUILT_IN_THEMES`. The first-party path and the third-party path are one path.

`registerTheme()` performs no validation. There is no id-format check, no check that a matching CSS
block exists, and no duplicate warning. An id with no CSS behind it yields a picker card that
previews as the document root.

`description` does double duty: it is the card's `title` tooltip in full, and the settings pane's
`shortNote()` takes everything before the first em dash as the card's sub-label. An em dash is
therefore optional and marks the cut point. Without one — as in graphite, contrast and rsh — the
whole description becomes the sub-label, so keep it short either way. The built-ins are the voice:

```ts
{ id: 'graphite', label: 'Graphite',
  description: 'Desaturated pro-tool grays, muted accent, quieter chrome.' }
{ id: 'instrument', label: 'Instrument',
  description: 'Warm technical paper — drafting-table calm, one teal accent, sunken dark stage.' }
```

The default's description opens with `The default — `.

## 7. Worked example: the sdf theme

`sdf` is the reference descendant theme — a consuming solution registering its own preset through
this seam, in two files.

### The CSS

`solutions/ontological/desktop/src-nuxt/app/assets/css/ds-tokens.css`, loaded as the last `css`
entry in `nuxt.config` and outside `@layer osdlc-ui-tokens`. That is the documented seam, and
it is what lets `[data-theme='sdf']` at (0,1,0) outrank the layered `.dark` block for the values it
states. Abridged, with the shape intact:

```css
/* ── SDF, light ── literals first, then the relationships that cover the rest. */
[data-theme='sdf'] {
  --ds-bg-base:     #eaecf0;   /* the reflected ground                        */
  --ds-bg-surface:  #eef0f4;   /* holds its 1.034:1 step above the ground     */
  --ds-bg-elevated: #ffffff;   /* elevated / stage / control saturate at white */
  --ds-bg-stage:    #ffffff;
  --ds-bg-control:  #ffffff;

  --ds-text-primary:   #1b2029;   /* 13.81 / 6.17:1 on the ground, ratio-matched */
  --ds-text-secondary: #4d5768;
  --ds-text-muted:     #5a6272;   /* not ratio-matched: picked to clear 4.5:1 */

  --ds-border:        #c9ced8;
  --ds-border-subtle: #d8dce5;
  --ds-border-strong: #b5bcc9;

  --ds-accent:       #0951c4;   /* hue 217° / sat 91% held, lightness reflected */
  --ds-accent-hover: #054a9f;

  --ds-status-success: #136c38;   /* the package's light values fail AA here */
  --ds-status-warning: #8a5300;
  --ds-status-error:   #bd0013;

  --ds-wallpaper: linear-gradient(160deg, #dfe4ee 0%, #eaecf0 45%, #e2e7f1 100%);

  /* RELATIONSHIPS. Stated once, in the light block, on purpose: each reads a
     seed that has already switched by the time the dark block applies, so one
     declaration is correct in both modes. */
  --ds-bg-rail:          var(--ds-bg-surface);
  --ds-bg-panel:         color-mix(in srgb, var(--ds-bg-surface) 55%, var(--ds-bg-base));
  --ds-bg-chip:          color-mix(in srgb, var(--ds-bg-control) 60%, var(--ds-bg-surface));
  --ds-bg-hover:         color-mix(in srgb, var(--ds-text-primary) 3%, var(--ds-bg-surface));
  --ds-bg-control-hover: color-mix(in srgb, var(--ds-text-primary) 4%, var(--ds-bg-control));
  --ds-text-label:       var(--ds-text-muted);
  --ds-text-dim:         color-mix(in srgb, var(--ds-text-muted) 95%, var(--ds-bg-base));
  --ds-border-control:   color-mix(in srgb, var(--ds-text-primary) 8%, var(--ds-border));
  --ds-status-info:      var(--ds-accent);
}

/* ── SDF, dark ── only literals. The relationships above re-resolve here. */
.dark[data-theme='sdf'] {
  --ds-bg-base:     #0f1115;   /* shell / page background       */
  --ds-bg-surface:  #12151b;   /* sidebar, panels, rails        */
  --ds-bg-elevated: #1b1f27;   /* overlays, popovers            */
  --ds-bg-stage:    #0b0d11;   /* center stage / content ground */
  --ds-bg-control:  #232832;   /* buttons, chips, segmented     */

  --ds-text-primary:   #d7dce5;
  --ds-text-secondary: #8a93a3;
  --ds-text-muted:     #8890a0;

  --ds-border:        #262b36;
  --ds-border-subtle: #1c2029;
  --ds-border-strong: #0a0c11;

  --ds-accent:       #3d83f6;   /* Tailwind blue-500, nudged lighter for AA */
  --ds-accent-hover: #60a5fa;   /* Tailwind blue-400 */

  --ds-status-success: #3fb27f;   /* the package's dark values, restated */
  --ds-status-warning: #e0af68;
  --ds-status-error:   #f7768e;

  --ds-wallpaper: linear-gradient(160deg, #0b0e14 0%, #141a28 45%, #0f1115 100%);
}
```

Never write `:root { --ds-bg-base: … }` instead. `:root` and `.dark` are both (0,1,0), so a consumer
file that loads last beats the package's dark block as well as its light one. The result is a
mode-mixed palette — dark-mode ink landing on a light ground at around 1.2:1 — and the Nuxt UI
bridge propagates it into every `U*` component in both modes. A preset composes with `.dark`, with
the density / radius / shadow axes, and with the theme picker; a `:root` shadow composes with
nothing.

### The registration

`solutions/ontological/desktop/src-nuxt/app/plugins/appearance.client.ts`:

```ts
export default defineNuxtPlugin({
  name: 'sdf-appearance',
  enforce: 'pre',
  setup() {
    const appearance = useAppearance()

    appearance.registerTheme({
      id: 'sdf',
      label: 'SDF',
      description: 'Cool blue-grey control-plane chrome with a Tailwind-blue accent.',
    })

    if (appearance.theme.value === DS_APPEARANCE_DEFAULTS.theme) {
      appearance.setTheme('sdf')
    }
  },
})
```

`useAppearance` and `DS_APPEARANCE_DEFAULTS` are Nuxt auto-imports from `@osdlc/ui`. A host
that is not configured for auto-import imports them from that package explicitly.

`enforce: 'pre'` runs the plugin before the first paint, so the attribute is stamped rather than
applied a frame late.

The active-theme set is conditional. `useAppearance()` persists the user's axes, so a bare
`setTheme('sdf')` on every boot would overwrite a deliberate choice on the next reload. Setting it
only while the state still holds the package default makes `sdf` the host's default theme without
taking the picker away. The cost is real and accepted: a user who explicitly selects the package
default is returned to `sdf` on the next load, because "chose the default" and "never chose" are
the same persisted value.

Registering the theme puts it in `useAppearance().themes`, which the settings theme picker and the
/lab matrix both enumerate. Neither needs an edit.

### Deriving the second mode

Most themes start life in one colour mode. The sdf theme's header records the five rules it used to
derive a light palette from dark seeds, and they generalise.

1. **Ground: reflect.** Take `--ds-bg-base` into HSL, hold hue and saturation, and reflect lightness
   about 50%. `#0f1115` is `hsl(220 16.7% 7.1%)`, so the light ground is `hsl(220 16.7% 92.9%)` =
   `#eaecf0`. The theme's cast survives the flip.
2. **Surfaces: preserve the contrast RATIO, not the lightness delta.** Equal HSL steps are not
   equal perceptual steps across the range. Each surface tier keeps its WCAG ratio against the
   ground rather than its ΔL — sdf's `--ds-bg-surface` sits 1.034:1 above the ground in dark and
   1.035:1 in light.
3. **Where the ramp saturates, stop at or near white.** A light ground has about 1.19:1 of
   headroom above it where a dark ground has about 19:1, so the upper surface tiers converge
   instead of stepping. Every built-in light theme does this, and how far it goes varies: Platinum
   collapses elevated, control and stage onto `#ffffff`; Platinum II and Carbide take surface with
   them; High contrast and Mono alias four tiers onto a white base; Graphite converges three onto
   `#fbfbfc` and Instrument holds its warm paper stops just off white. Converge the top of the
   ramp, and match the built-ins on how many tiers go.
4. **State the hover washes as relationships, not literals.** An ink wash over the ground lightens
   on dark and darkens on light, so one declaration is correct in both modes.
5. **Re-pick text; reflect the accent.** Choose text tiers on their own hue so each ratio against
   the light ground matches its ratio against the dark ground (sdf: 13.73 → 13.81, 6.10 → 6.17).
   A tier whose matched ratio falls under 4.5:1 is picked to clear AA instead — sdf's muted tier
   matched at 3.1:1, so it was re-picked in both modes. Hold the accent's hue and saturation
   exactly and reflect its lightness (217° / 91%, 59.8% → 40.2%). That also flips the hover
   direction: a lift off the accent in dark, a deepening in light, matching every built-in light
   theme.

## 8. The contrast obligation

**Derived, always on.** `--ds-accent-text` is the accent pushed 28% toward black in light and toward
white in dark — the smallest round step that carries every theme past 4.5:1 against its own worst
case. The binding theme is Flat-hi dark at 4.55:1; the rest sit between 4.7:1 and 15.7:1. Every
surface that paints the accent as small TEXT reads this token; `--ds-accent` stays the fill. The rail
axis has its own always-on bar: chassis ink-secondary, the scope pane's header label, holds ≥ 4.5:1
and lands between 7.31 and 13.34 across themes and modes. Both derive from the seeds, so both are
correct when the seeds are — and both are worth measuring under a new theme rather than assumed.

**AA is the default; `standard` is the opt-out.** Your theme's `--ds-text-muted`, `--ds-text-label`
and `--ds-text-dim` seeds are its AA values (absence of `data-contrast`). The design mocks, which
were never contrast-audited and sit below AA everywhere except High contrast (all three tiers pass)
and Mono dark (muted and label pass, 4.91:1), are `data-contrast='standard'`. The AA values move
OKLCH lightness only, place `dim` just clear of 4.5:1, then step each louder tier 0.02 further in L.
Status text reads `--ds-status-*-ink` for the four non-neutral statuses; neutral text reads
`--ds-text-muted`. A theme seeds the inks beside its `--ds-status-*` the same way (the shared seeds in
`:root` / `.dark` apply when your raw status equals the shared one and its grounds are no tighter
than Graphite's).

The governing threshold is WCAG AA, 4.5:1, measured against the theme's own worst-case surface: the
darkest light ground or lightest dark ground a text tier can land on, in practice `--ds-bg-hover` or
`--ds-bg-control-hover`. Those are real pairings — DsToast, DsListRow, DsMenuRow and DsTagInput all put
muted ink on the hover wash. Every ratio recorded in `tokens.css` is a contrast ratio in the
conventional sense.

A new theme that seeds its own text needs its own `[data-theme='x'][data-contrast='standard']` pin
restating its mock values, and its AA values as its own seeds, only if its text seeds carry a hue
the shared set would strip. Platinum II needs neither: its seeds sit on the same neutral-cool axis
as the shared set, which measures 6.04 / 5.51 / 5.08 light and 4.96 / 4.96 / 4.61 dark on its own
worst-case grounds. Instrument and Carbide do need them — warm paper and blue-slate. Themes with no
text seeds of their own, Flat and Mono, need none. If your theme's text seeds carry a hue, measure
the shared AA seeds against your grounds before deciding.

For the accent: clear 4.5:1 against your own `--ds-bg-base`. The working precedent is the machined
family, which holds its dark accents above 6.3:1 and states the measurement inline at the
declaration:

```css
--ds-accent: #6a9bff;   /* 6.34:1 on --ds-bg-base */  /* platinum-ii */
--ds-accent: #3fb3a4;   /* 6.51:1 on --ds-bg-base */  /* instrument  */
--ds-accent: #7c96ff;   /* 6.53:1 on --ds-bg-base */  /* carbide     */
--ds-accent: #0060f0;   /* 4.68:1 on --ds-bg-base */  /* sequoia, light */
```

The bar binds in LIGHT mode too, and it is where a light-first mock is most likely to miss: a light
ground gives an accent far less room than a dark one. Sequoia's source study states `#0a6cff`, which
measures 4.00:1 on that theme's own ground; holding its hue and saturation and taking lightness from
52% to 47.1% clears the bar and reads as the same blue. Re-tune and record the number, as the themes
above did in the other mode.

Do not hand-tune `--ds-accent-fg` or `--ds-accent-text`. Both derive.

## 9. Verification

Run the suite:

```console
moon run app-frame:test
```

It runs the package's `test` script, `vitest run`, in `packages/ts/app-frame`. Two files cover
appearance: `tests/tokensCascade.test.ts` reads `tokens.css` as source text, and
`tests/useAppearance.test.ts` exercises the pure `normalizeAppearance` / `appearanceAttributes`
seam.

What they assert:

- The stage seam `--ds-main-bg` has exactly one theme-agnostic default, aliasing `--ds-bg-surface`.
- Its re-points are theme-scoped and dark-only.
- Theme presets precede the user-axis section in source, so an explicit axis choice beats a theme's
  own intent.
- The per-theme axis pins exist for the documented themes, sit after the shared axis blocks, and
  each dark pin restates every property its light pin states.
- The default is expressed by absence, and every non-default built-in stamps `data-theme` with its
  id verbatim.

What they do not assert. The stage-seam tests are file-derived: they scan `tokens.css` for every
`--ds-main-bg` declaration and map each to its enclosing selector, so a new theme that touches the
seam anywhere WOULD fail them. Everything else is allowlist-derived, iterating a hard-coded id list
(`MACHINED`, `ORIGINALS`, `NON_DEFAULT_BUILT_INS`), and nothing anywhere measures a preset against
the seed set. A new theme with three seeds, no dark block and a failing accent passes both files
green. **The seed contract is documentation-enforced, not test-enforced.**

So look at the theme. Two surfaces render it directly:

- `/lab` — the theme × density matrix. Each cell stamps its own attributes on a wrapper, and the
  cells are built from `appearance.themes.value`, so a registered theme appears with no edit. There
  is no dedicated task; boot a host that extends the frame and open the page, for example
  `cd solutions/determined/products/polish && bun run dev`, then `http://localhost:15083/lab`.
- Settings ▸ Appearance — the theme picker, whose cards are described in §5.

Check both in light AND dark.
[D-DLNG](../../../../docs/planning/decisions/D-DLNG-design-language.md) requires every
pixel-changing PR to carry before/after screenshot pairs in both modes.

## 10. What static checking cannot catch

Every check above is structural. None of them reads meaning, and semantic colour errors are
structurally valid. Two errors this system accepts and a reader does not:

- An INK token used as a background fill. Structurally a colour; semantically inverted, so the
  surface flips from dark-on-light to light-on-dark between modes.
- A decorative tint mapped onto a semantic status token. A folder card painted with
  `--ds-status-warning-wash` claims to be warning about something, and renders brown on a dark
  ground.

Look at the theme in both colour modes, on real screens, before shipping it.

## 11. Promoting a theme to the default

Moving the default from one theme to another touches seven files. The steps, using Platinum II as
the incoming default:

1. `tokens.css` — copy the incoming theme's 26 seeds into the bare `:root` and `.dark` blocks.
   Keep its `[data-theme='x']` and `.dark[data-theme='x']` blocks; they are the subtree opt-in
   (§5).
2. `tokens.css` — give the outgoing default its own explicit `[data-theme='…']` block if it does
   not have one, or the classic look is lost entirely.
3. `tokens.css` — move any Tier-2 exception the incoming theme carried in its own block to a
   selector that also matches the default. Platinum II sinks the main pane in dark, so
   `.dark[data-theme='platinum-ii'] { --ds-main-bg: var(--ds-bg-stage) }` gains a sibling
   `.dark:not([data-theme]) { --ds-main-bg: var(--ds-bg-stage) }`. Use `:not([data-theme])` rather
   than a bare `.dark`, because the sunken stage is a property of this theme, not of dark mode
   (design-system.md §10).
4. `useAppearance.ts` — point `DS_APPEARANCE_DEFAULTS.theme` at the new id, and update both
   descriptions: the new default's reads as the default, the old one stops claiming it.
5. `app-frame/app/pages/lab.vue` — the theme axis control's `defaultValue`.
6. `app-frame/tests/` — `tokensCascade.test.ts` and `useAppearance.test.ts` both encode which theme
   is the default.
7. `design-system.md` §10 — move the `*(absent)*` marker in the preset table.
8. `app-frame/app/components/SettingsAppearanceSection.vue` — its docblock names the theme that
   holds the default when it explains why the default needs an explicit block.

Grep for the outgoing theme's id before you finish — its name reaches further than its value does.
