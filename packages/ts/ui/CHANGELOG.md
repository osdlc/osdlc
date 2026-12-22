# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `DDialogBlur` takes over what the dashboard's `AppOverlay` did: `changes` (asks "Discard your
  changes?" through `useDConfirm` before Escape, a scrim click or back drops an edited form), `bare`
  and `scrim="media"` with an `#outside` slot (viewers), `flush`, an item as `v-model` (set to
  `null` on close, slots frozen while it leaves), the close reason `back`, and `data-d-dialog-panel`
  on the panel. It keeps inside the safe area and above the iOS keyboard, and the body scrolls under
  a fixed header and footer.
- `useCloseWatcher` (Android's back button or gesture closes the newest overlay) and
  `useVisualViewport` (the part of the page the iOS keyboard leaves), moved from the dashboard.
  `useCloseWatcher` takes a `refused` callback for a close that was refused.
- `--d-scrim-media-bg`, the viewer scrim.
- `useDialogMount`: the modal of `DDialogBlur`, `DConfirmDialog` and `DCommandPalette` exists from
  opening to the end of its leave, so a dialog opened over another is above it whichever component
  mounted first (a `DConfirmDialog` mounted once at the app root used to sit beneath every dialog
  mounted after it).
- A `rsh` theme preset ("Family site"): the family site's warm greys and blue, light and dark. A
  product picks it with `appConfig.appearance = { theme: 'rsh' }`, as fitness picks `sequoia`; the
  personal dashboard does. It states 21 light and 20 dark seeds and inherits the rest. See
  theme-authoring.md.
- The pure half of `DSchemaForm`, in `@determined/ui/headless`: a JSON Schema's `$ref` followed
  (`schemaFormResolve`) and a tagged union's tag (`schemaFormTag`), and a value changed at one JSON
  pointer with every other key in its place (`schemaFormGet`, `schemaFormSet`, `schemaFormRemove`),
  with a host's fields matched by pointer, definition or format (`schemaFormMatch`). It checks no
  value and builds no code at run time.
- `DSchemaForm`: a JSON document drawn as a form from its JSON Schema. Objects (a nested one folds),
  text, numbers, switches, choices and open choices, with labels, help, required marks, a
  `default` shown as a hint, and the host's issues at their fields and in a list above. An absent
  optional field is a chip under "Not set" and is never written; "Remove" deletes a key.
  `schemaFormPlace` says where an issue is drawn, `schemaFormJoin` makes a pointer, and the context
  key `D_SCHEMA_FORM` and `DSchemaFormContext` are what a host's field reads of the form.
  `src/testing/stubs.ts` holds `FORM_STUBS`, stand-ins for the Nuxt UI controls it renders.
- `DSchemaForm` draws lists (rows that are added, removed and moved by buttons, which keep the
  focus), maps (rows of a name and a value; a name that is used or empty is refused) and any other
  JSON as a raw block in place, kept as it is. A key the schema does not name is a raw block too,
  noted "Not in the schema" unless a `patternProperties` pattern fits it. A raw block writes only
  text that parses, and `rawReadonly` makes every raw block read-only. `jsonDraftOf`,
  `jsonDraftRead` and `jsonDraftStale` (`@determined/ui/headless`) hold the half-typed JSON rule.
  Its text boxes, number boxes and choices carry their row's name (`aria-label`), and an integer's
  stepper is named "(required)" as the other controls are.
- `DSchemaForm` draws unions (`DSchemaUnion`: a choice of the variants, by the tag drawn once or by
  the value's shape, then the chosen one; each remembers its last value while mounted) and takes a
  host's own `fields`, which replace a leaf's control or sit above a part's with "All fields" under
  them. `ui:storybook-a11y` runs the stories' accessibility check.
- `schemaFormRoundTrip` (`@determined/ui/testing/schema-form`): a host's test mounts `DSchemaForm`
  on a document of its own, edits every leaf in turn and every tagged union's variant and back, and
  reads what was undrawn, leaked, inert or not kept by a registered field.
- A host's field of `DSchemaForm` gets `label`, the one its generated control would have. It
  declares `DSchemaFieldProps` and `DSchemaFieldEmits` whole, so no prop lands on its root as an
  attribute, and may emit `update:held` while it holds input it has not written.
- `DSchemaForm`'s `update:unwritten`: a sorted list of `DSchemaUnwritten`, each a pointer and its
  source, the input the form shows that is not in its value, none while the form is read-only.
  `unparsed` is a raw block whose text does not parse. `held` is a host's field that emitted
  `update:held`, a number box cleared while the document has a value there, an integer's box left
  with text that reads as no number, "Other" picked with an empty box while the document has a
  value there, or a map's row that shows a refused name.
- `DSchemaForm` keeps a union's remembered values and a list's or map's row ids by a path that
  names each row by its id, for as long as the form is mounted, so a union below a host's field
  keeps them when the field gives way to the generated controls and back, and a moved row keeps its
  own; a list whose length changes from outside keeps the ids of the items still there. A host that
  shows another document gives the form a new `key`.
- `DSchemaForm` keeps the generated controls under a host's field for a part mounted when the field
  gives way or comes back, so the box being typed in keeps its focus. A host's field for a leaf
  that starts to accept the value while the focus is in the leaf's node waits until the focus
  leaves the node, and, where a press focuses no button (Safari), until a press in the node is let
  go, so a click on the leaf's "Remove" lands. `at` gives the node's first control the focus.
- `DSchemaIssues` draws every issue list of `DSchemaForm` and of a host's field, and
  `DSchemaSection` the frame of an object (which folds), a list, a map and a union: the header, the
  description, the issues, the rows or the line that says there are none, and "Add".
  `schemaFormSegments` reads a pointer, `schemaFormParent` gives a pointer's parent,
  `schemaFormText` a value as a person reads it, and `schemaFormWords` a key in words.
- `@determined/ui/headless` exports `DSchemaForm`'s public surface by name, and nothing else of
  it: the types, the field contract, `D_SCHEMA_FORM` and `DSchemaFormContext`, `schemaFormGet`,
  `schemaFormSet`, `schemaFormRemove`, `schemaFormSegments`, `schemaFormJoin`, `schemaFormParent`,
  `schemaFormResolve`, `schemaFormTag`, `schemaFormMatch`, `schemaFormPlace`, `schemaFormText` and
  `schemaFormWords` (docs/schema-form.md, "Public surface"), `useSchemaHostField`, and
  `jsonDraft`'s rule. It reaches no `#imports`, so plain `tsc` reads it: `type DOs` moved from
  `useDOs` to `utils/os`, which it exports; `useDOs` no longer exports the type.
  `@determined/ui/testing/schema-form` exports `schemaFormRoundTrip` and `FORM_STUBS`, whose
  `UButton` draws its `label` when its slot draws nothing, and whose `USelect` gives each option
  its item's value as text.
- `useSchemaHostField` (`@determined/ui/headless`): a host's field's controls described by its
  issues and its own message, invalid while either says so, and `update:held` emitted as it holds
  and lets go. A host's field draws its issues with `DSchemaIssues`.
- `DSchemaForm` draws a text, number or switch leaf whose value is not of its schema's `type` as a
  raw block noted "This value is not a number" (or a string, an integer, a boolean), which shows
  the value and holds what is typed: before, a number box with a string in it was empty.
- `DNumberStepper` emits `unreadable` on each commit, true when it leaves text that reads as no
  number in the box. An integer's stepper in `DSchemaForm` is as wide as a duration's number box,
  not the row.
- A map's name that is an array index, such as "2", moves its row first, and the name box has the
  focus again at the row's new place.
- `docs/schema-form.md`: how a host mounts `DSchemaForm`, the keywords it reads, a host's field,
  `update:unwritten`, the `data-schema-*` attributes, the public surface and the testing entry.
- `DSchemaForm` reads a union with no tag first by the branches whose keys do not refuse the value,
  when there are any: a key's `const` or `enum`, or a closed object that does not know a key; of
  those, the object branch holding the most required keys wins. A `$ref` that does
  not decode names no schema; an `enum` that is not a list is no enum, an `anyOf` with no branch
  is no union, and a `true` branch is any value. A key such as `__proto__` is read from an
  object's own `properties` only.
- `DSettingRow` takes `inset` (default true, today's padding; false for a row in a padded body),
  `wrap` (the label and description wrap instead of truncating), `busy` (`aria-busy` on the group
  and a spinner before the control) and a `#below` slot for a line under the row, such as an
  error. Its default slot is given `describedBy`, the description's id, for the control's
  `aria-describedby`.
- `DFieldRow`'s description is the group's `aria-describedby`, and its default slot is given
  `describedBy` as `DSettingRow`'s is.
- `DRowList divided`: flush rows with a rule between them and no gap. Its `DListRow`s read it by
  inject (`D_ROW_LIST_DIVIDED`) and drop their border, radius and surface.
- `--d-density-micro` (11px; 10px under `trim`, the caption less 1px at every density) and the
  utility `.d-text-micro`, its leading the size plus 4px: a type step below the caption.
- `DSettingRow` and `DFieldRow` give their default slot `labelledBy`, the label's id, for the
  control's `aria-labelledby`.
- `DMenu`'s `menu` gives each row `role="menuitem"`; `DContextMenu` sets it.

### Changed

- `./utils/*` and `./app/utils/*` in `exports` are lists of the files other packages import:
  `chords`, `dataGrid`, `dataGridEdit`, `dataGridSources`, `dSemantics`, `dTabSet`, `format`,
  `imageZoom`, `keys`, `paletteContribution`, `panScroll` and `zoned/wallClock`. Any other file of
  `app/utils/` does not resolve from outside the package.
- `DConfirmDialog` and `DCommandPalette` close on Android's back. Only `DDialogBlur`'s Escape
  steps aside to the close watcher while one is active.
- `DDialogBlur`'s `modelValue` is `unknown` (an item or a boolean) and `update:modelValue` emits
  `false | null`; `close` is also emitted at once when the person asks to close, not only when the
  host sets the model.
- Safe-area padding on `DDialogBlur`, `DCommandPalette` and `DToast`.
- `DDialogBlur`, `DConfirmDialog` and `DCommandPalette` set `z-50` on the scrim and panel, so a
  host's fixed bar at `z-50` no longer paints over a dialog; `DToast` is `z-[60]`, above them.
- Every story but the two design studies below passes axe's WCAG A and AA rules, and the
  preview sets `a11y.test: 'error'`, so `storybook-check` fails a story with a violation. The
  markup changed for it:
  - `DListRow`: an interactive row is a `role="button"` element inside its `<li>`, as a link row
    is an anchor inside it, so the list holds only list items. A caller's attributes land on that
    row or anchor, not on the `<li>`.
  - `DMenu`: rows keep their height under `maxHeight` (they shrank to 16px), and the card scrolls.
  - `DTabStrip`: the tablist is the scrolling row of tabs; the `#trailing` slot is beside it.
  - `DCommandPalette` and `DQuickPick`: the list is a listbox only while it has options (or, in
    the palette, while it loads).
  - `DNumberStepper` and `DTagInput`: `aria-disabled` on the frame when disabled.
  - `DTable`: `striped` rows take half the `--d-bg-hover` wash in dark.
  - `DPropertyEditor`: the row tools are 24px; the delete button is solid error; the edit wash is
    7% accent in dark.
  - `DNotesDisclosure`: 4px between the row's button and its actions.
  - `DDialogBlur`: the body takes focus (`tabindex="0"`) while it scrolls.
  - `DFieldRow`: the label has an id.

  The two design studies, `Explorations/Graphite Mac Minimal` and `Explorations/Palette
  Candidates`, set `a11y.test: 'todo'`: their colours are what they show, so their violations are
  listed, not failed. `@determined/ui/storybook/preview` leaves `a11y.test` at the addon's default,
  `todo`, for a consumer to set.

### Why not an existing library

JSON Forms 3.8.0 (`@jsonforms/core`, `@jsonforms/vue`, `@jsonforms/vue-vanilla`) was tried over a
product's job schema with two Determined-styled controls, and it passed every check of the trial
but one: "No code built at run time". The library needs `ajv`, which builds each validator with
`new Function`, and it chooses a union's branch that way even when it validates nothing.

Two lessons of the trial for the form built here:

- A union's branch is chosen by its tag, with no validator. A union with no tag is told apart by
  its value's shape. The trial's schema had four: a string or an object; a list or a `const` word;
  a string or an object with one required key; and a string either way, a known name or any other
  (an open choice).
- A key the document does not have stays absent. A switch writes `false` only where the document
  had a value, or where the person added it by its "Not set" chip, as `false`; and an object the
  form made is removed once the value under it is removed.

## [0.10.0] - 2026-11-26

### Added

- `utils/paletteContribution`: the command-palette contribution registry moved here from
  `@sdlc/app-frame`, keyed by a string rather than a shell window: `contributePaletteIn`,
  `paletteContributionFor`, `resolvePaletteContribution`, the `Palette*` types, and the new
  `PaletteSource` (async rows from `query`, `scope` and an `AbortSignal`, newest request wins) with
  `createPaletteSourceRunner`. See design-system.md section 17.
- `DCommandPalette`, all opt-in: `filter="none"` for server-ranked rows; `loading` and `error`;
  `DMenuItem.secondary` and `icon`; a polite result-count live region; modifier keys as the second
  argument of `select`; `presentation="sheet"` for phones; and scope chips (`scopes`,
  `v-model:scope`, `scopesLabel`) that are a roving-tabindex group (Tab enters it, arrows move) and
  that a leading `>` or `/` typed into an empty field selects. Types `DPaletteScope` and
  `DPaletteModifiers`. See design-system.md section 17.
- Phone rules, for every app: the `*-safe-N` utilities (moved from the dashboard); 16px field text,
  a 36px control floor (`--d-control-h-*` and a `min-h-9` app.config floor) under `pointer: coarse`.
  See README "Phone rules".
- `DImageViewer`: one image, centred, with Fit, 100%, zoom steps, ⌘-wheel and pinch zoom, drag to
  pan, and + − 0 while focused. Says so itself when the image will not decode; emits `load` with
  the image's own size and `error`.
- `utils/imageZoom` (the viewer's zoom maths) and `utils/panScroll` (drag-to-pan for any scroll
  box, moved from exp-media's `compare.ts`).
- `DGRID_LIST_SEPARATOR` (`;`), the list separator `dGridCoerce` and the `DDataGrid` editor share.
- `DDataGrid`'s `#cell` slot passes `grouping`, the column's digit-grouping choice, for a host that
  falls back to `DDataGridCell`.

### Changed

- **Breaking for web apps:** `overscroll-behavior: none` on `html, body` is now opt-in, under
  `html[data-d-overscroll="none"]`. `@sdlc/app-frame` and the desktop apps set it.
- `DDialogBlur anchor="top"` uses `10dvh`; the panel, `DCommandPalette` list and `DQuickPick`
  results are `overscroll-contain`.
- Depends on `@osdlc/color` `^1.0.1` from npm instead of `@sksizer/color`.

### Fixed

- `DDataGrid`: number detection needs digits before an exponent, so `E1` stays text; ISO dates
  must end where the date or time ends; a grid that mounts pending or recovers from an error now
  tracks its viewport; a cell stays in the tab order when the active row is windowed out; an
  unchanged edit emits nothing, and list edits split on `;`, not `,`; an edit whose row scrolls
  out of the window is committed; rows with an empty `cellIssues` are not counted as flagged.
- `DDataGridCell` used alone groups digits from 10,000 again when `grouping` is left out.
- `DPropertyEditor`: each row keeps its own at-rest parse error, cleared when that row is edited,
  saved or re-seeded; a vault type or timezone change re-seeds the drafts it affects; the count
  chip is a pill again.
- `DPropertyRow` shows a `Date` of kind datetime in the row's timezone, not as a UTC ISO string.

## [0.9.0] - 2026-10-10

### Added

- Screen-reader text for a `DDescriptionList` value or `DMeterRow` value that is a mark rather than
  text.
- Tokens for a split view of a snapshot's changes
  ([#2900](https://github.com/sksizer/dev/pull/2900)).
- Window rubber-band scrolling is turned off in Tauri apps
  ([#2894](https://github.com/sksizer/dev/pull/2894)).

### Changed

- **BREAKING:** the `DTree` component is deleted; the Help surface now lives on app-frame's
  `NodeTreePane` ([#2789](https://github.com/sksizer/dev/pull/2789)).
- **BREAKING (tooling):** the Storybook screenshot-baseline runner moved out to
  `@sksizer/story-harness`; `storybook:check` and `storybook:baseline` now call it
  ([#2800](https://github.com/sksizer/dev/pull/2800)).

## [0.8.0] - 2026-09-29

### Added

- Per-story Storybook screenshot baselines, light and dark
  ([#2406](https://github.com/sksizer/dev/pull/2406)).
- `DCommandPalette` gains a field token, item leads, a foot slot and a look hook.

### Changed

- Every Nuxt UI form control defaults to the neutral focus ring, and control and overlay fills move
  onto `bg-muted` and `bg-elevated`.

### Fixed

- The layer's app config ships as plain JavaScript so consumers can resolve it
  ([#2191](https://github.com/sksizer/dev/pull/2191)).
- The Storybook build works on Storybook 10.5.

## [0.7.0] - 2026-09-12

### Added

- Five quick-entry primitives with ranking, quantity and time helpers; attributes land on the
  control rather than its wrapper, and a quick pick can hand a page a handle on each row.
- A capture surface: `DCaptureBar`, `DMeterRow`, `DMediaFrame`, `DDialogBlur` (the one place
  `backdrop-filter` enters the system), and a lead slot on `DCommandPalette`.
- Appearance: a `sequoia` theme preset, crisp-radius and trim density axis values, material and
  scrim tokens, and products declaring appearance defaults in `appConfig`.
- A subdued pane focus ring and rounded panel corners as an axis (shared with panes and app-frame).
- A row-level actions slot on `DNotesDisclosure`.
- Docs for the quick-entry primitives and the capture-surface family, with screenshots.

### Changed

- sRGB and WCAG maths come from the shared `@sksizer/color` package, which also settles a breakpoint
  the two earlier copies disagreed on.

### Fixed

- The capture bar takes Tab forwards only and no longer disarms Escape for a surrounding dialog.

## [0.6.0] - 2026-09-07

### Added

- Confirm-once dialogs and a refusal dialog.
- Field info, a notes disclosure, and content-width tabs.
- Notifications in the house style, including a compact one-line toast.
- Path changes render as before and after folder trees (`DPathChange`), highlighting only the
  segments that differ.
- A refused rename or move offers Try again.

### Fixed

- `DConflictDialog` names its own `UModal` for assistive technology.
- Layer test helpers no longer leak into consumer typechecks.
- The Storybook primary accent.

## [0.5.0] - 2026-09-04

### Added

- Four design-token gaps closed after the pumice palette burn-down.
- Portable chord utilities, moved from app-frame into the design layer, and `useAnchoredPosition`
  (measure, flip, clamp) extracted from `DContextMenu`.
- An OKLCH guard that checks the token layer, with a shared `toSrgb` rasterisation helper.

### Changed

- **BREAKING:** the config consumers resolve is split from the layer's own, so consumers and the
  layer typecheck separately.
- The `@determined/ui/utils/*` exports subpath is documented and restored.

### Fixed

- Ten defects from a whole-codebase bug sweep.
- Disabled state was advisory on three paths that could still act.
- The token gate resolves Chromium from the version this package declares.

## [0.4.0] - 2026-08-30

The design-language rework: one documented design language for the layer.

### Added

- Built-in themes `platinum-ii`, `instrument` and `carbide`; Platinum II becomes the default.
- A rail appearance axis (flat, washed, chassis).
- A product declares a hue and its chrome takes the tint; the identity hue moves from HSL to OKLCH.
- Charts and review reports take a palette generated from the theme seeds.
- The layer names its public import surface.
- Docs for authoring a theme, the one-styling-idiom-per-layer rule, and the `UButton` soft/ghost
  boundary.

### Changed

- **BREAKING:** the layer no longer declares `ssr`; consumers own it.
- **BREAKING:** one icon language, lucide only, in ui and app-frame.
- **BREAKING:** font and density tokens are wired and the `shell.css` aliases are retired.
- The design-system spec is rewritten to match what ships.

### Fixed

- The layer stops leaking its dev files and CSS into consumers.
- The unused `dataVizPalette` is dropped.

## [0.3.0] - 2026-08-22

### Added

- Notes-surface building blocks: `DTabStrip` and `DTree`, context-menu and `DMenu` extensions, and
  `DTagInput` improvements.
- `useAppearance` and a much larger token set, for multi-vault scope with one appearance owner.
- macOS-style text-input key handling in `DCommandPalette`.

### Changed

- `DTabStrip` is hardened for accessibility and scale.

## [0.2.0] - 2026-08-06

### Changed

- One display-format module in `@determined/ui`; experiences drop their forks.
- The Nuxt fleet aligns to Nuxt 4.4.8 and `@nuxt/ui` 4.10.0.
- The package joined the moon task graph.

## [0.1.0] - 2026-07-18

### Added

- Initial `@determined/ui` Nuxt layer: D-prefixed, intent-driven components routed through semantic
  design tokens, with a design-system spec, OS adaptation and exploration themes.
- Core component library with stories, `DSettingRow`, and the page-layout components `DPage`,
  `DPageHeader` and `DStatGrid`.
- A Storybook rig with a Nuxt UI token bridge, and an experience migration guide.
- `DPageHeader` subtitle slot and mono title.

### Changed

- App-frame's design-system layer becomes host-configured, and the `--d-*` token contract is
  documented.
