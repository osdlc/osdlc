---
title: Quick entry — the capture primitives
---

Five components and three helpers for forms people fill in many times a day:
a training log, a food diary, a blood-pressure reading. Their goal: the common case takes one keystroke, nothing needs the
mouse, and every list narrows as you type.

They are shared UI, not domain UI. Any form can use them.

| Component | Use it for |
|---|---|
| [`DsQuickPick`](#dsquickpick) | A list too long to scan — exercises, foods, activity kinds, locations, people |
| [`DsNumberStepper`](#dsnumberstepper) | A number with a unit — weight, reps, RPE, duration, distance, quantity |
| [`DsChipChoice`](#dschipchoice) | A small closed set — set type, meal slot, RPE 6–10, lap kind |
| [`DsDateTimeInput`](#dsdatetimeinput) | A timestamp — `taken_at`, `consumed_at`, `started_at` |
| [`DsDescriptionList`](#dsdescriptionlist) | A read-only detail panel — nutrients, an observation's readings |

On `DsQuickPick` and `DsNumberStepper` every attribute except `class` and
`style` lands on the inner `input`, so a `data-*` test hook or a form `name`
reaches the control while `class` still sizes the box. Each component binds
its own `type`, `role` and `aria-*` after them, so those always win — give the
control its accessible name through the `label` prop.

The rules the components enforce live in three plain functions under
`app/utils/`, so a page that needs one without a component gets the same
answer. They are auto-imported into every app that extends this layer.

## The keyboard contract

Every one of these is operable without the mouse, and they agree on what the
keys mean:

| Key | Meaning |
|---|---|
| `Enter` | Take the obvious answer — the top-ranked row, the typed number, the typed time |
| `Esc` | In `DsQuickPick`, clear what was typed; a second press clears the pick. With nothing left to clear, and in the other fields (which take no Esc), it is left to the page |
| `↑` `↓` | Move a list, step a number |
| `←` `→` | Move within a chip row |
| `Space` | Toggle the focused chip |

`DsQuickPick` never takes modified arrows (`⌘↑`, `⌥↓`, `⇧↑`). They are text
navigation inside the field, and swallowing them makes a field behave unlike
every other one on the machine. `DsNumberStepper` and `DsChipChoice` do not check
modifiers: any `↑`/`↓` steps the number, and any arrow moves the chip.

## DsQuickPick

A text field with a ranked list under it. Rows carry an id, a label, optional
secondary text (muscle group, brand, unit) and optional history.

```vue
<DsQuickPick
  v-model="exercise"
  :items="exercises"
  label="Exercise"
  placeholder="Exercise…"
/>
```

**Rows come from one prop or the other, never both.**

- `items` — a catalog the page already holds. This component filters and ranks
  it as you type, with no round trip. Right for exercises, activity kinds,
  measure kinds: small, already loaded, and a request per keystroke buys
  nothing.
- `source` — `(query) => Promise<QuickPickItem[]>`, asked on every query
  change. Its rows are ranked but **not** filtered again, because the server
  already decided what matches. Right for foods and for history searches.
  Responses are token-guarded: a slow answer for `chi` cannot overwrite a fast
  one for `chick`. A source that throws leaves the last rows in place; the page
  owns error reporting.

**Ranking is three bands** — the rule in `rankQuickPick`. The server's history
searches lead with the same recent → frequent order:

1. Rows used before, most recent first.
2. Rows with a use count but no recorded last use, most used first.
3. Everything else, alphabetically.

A dated row therefore beats a much more frequent undated one, which is the
point: the thing just done is nearly always the thing about to be done again.
A catalog with no history at all degrades to plain alphabetical, which is the
last band of the same rule.

**Tail rows** are off by default. Set `createLabel` and a row offering the typed
text appears once something is typed; set `onlineLabel` and a second one
appears. Both only `emit` — this component never creates or fetches anything.

```vue
<DsQuickPick
  v-model="food"
  :source="searchFoods"
  create-label="Create"
  online-label="Search online"
  @create="openNewFoodForm($event)"
  @online="lookUpOnline($event)"
/>
```

### Props

| Prop | Type | Default | Purpose |
|---|---|---|---|
| `items` | `QuickPickItem[]` | `[]` | Rows the page holds. Filtered and ranked locally. |
| `source` | `(query: string) => Promise<QuickPickItem[]>` | — | Server-backed search. Ranked, not refiltered. |
| `placeholder` | `string` | `Search…` | |
| `label` | `string` | `Search` | Accessible name for the field and the list. |
| `createLabel` | `string?` | — | Set to offer a "create the typed text" tail row. |
| `onlineLabel` | `string?` | — | Set to offer a "look it up elsewhere" tail row. |
| `emptyLabel` | `string` | `No matches` | Shown when nothing matches. |
| `optionAttr` | `string?` | — | An attribute stamped on every row, carrying that row's id. |
| `disabled` | `boolean` | `false` | |
| `autofocus` | `boolean` | `false` | |

`optionAttr` is how a page reaches one row. Fallthrough attributes land on the
input, so a `data-*` hook passed to the component names the field and nothing
else; `option-attr="data-food-option"` puts the same kind of handle on every
row, with the row's id as its value.

Models: `v-model` (the picked `QuickPickItem | null`) and `v-model:query` (the
typed text, so a page can seed or read it).

Events: `create` and `online`, each with the trimmed query.

Exposed: `focus()`, for the page rules that own focus — `/` on a list page,
`⌘K` on the shell.

### Item shape

```ts
interface QuickPickItem {
  id: string
  label: string
  secondary?: string   // muscle group, brand, unit — matched by the query too
  lastUsedAt?: string  // ISO8601; absent means never used
  useCount?: number    // absent means zero
  disabled?: boolean
}
```

## DsNumberStepper

Shows the person's unit, emits the model's. `modelValue` is always canonical —
grams, metres, seconds, a count, an RPE — and `unit` is only what the field
displays. A page never converts.

```vue
<DsNumberStepper
  v-model="weightGrams"
  canonical="grams"
  unit="lb"
  :step="2.5"
  :min="0"
  label="Weight"
/>
```

Typed text goes through `parseQuantity`, so all of these land whatever the
field is showing:

| Typed | Canonical | Note |
|---|---|---|
| `60kg` | 60000 grams | |
| `135lb` | 61235 grams | |
| `2:30` | 150 seconds | The clock shape is a duration only |
| `1:02:30` | 3750 seconds | |
| `5k` | 5000 metres | |
| `45m` | 2700 seconds *or* 45 metres | Suffixes are per canonical unit, so this is never ambiguous |
| `60` | Read in the field's `unit` | A bare number takes the display unit |

`step` is expressed in the **display** unit, because that is what a step means:
a 2.5 lb plate, a 1 kg plate, one rep, half an RPE point, five seconds.
Stepping converts back afterwards. `min` and `max` are canonical and clamp both
the steps and typed values. The model holds whole grams, metres, seconds and
counts, so a step too small to change it moves by one of those instead: `+` on
a metres field shown in feet adds one metre.

Unreadable text is not written to the model and stays in the field for the
person to fix. An emptied field emits `null` — an empty field means "unset",
not zero.

### Props

| Prop | Type | Default | Purpose |
|---|---|---|---|
| `canonical` | `'grams' \| 'metres' \| 'seconds' \| 'count' \| 'rpe'` | — | What the model stores. |
| `unit` | `string` | `''` | The unit on screen. Empty for counts and RPE. |
| `step` | `number` | `1` | One press of `↑` or `+`, in the display unit. |
| `precision` | `number` | `3` | Decimals the display is rounded to. Pass `1` for a unit spoken to one decimal (kg, lb). |
| `min` / `max` | `number?` | — | Bounds, canonical. |
| `label` | `string?` | — | Accessible name. |
| `placeholder` | `string?` | — | |
| `disabled` | `boolean` | `false` | |

Event: `unreadable`, on each commit, with whether the field keeps text it could
not read. A step or a new value that replaces such text sends `false`.

## DsChipChoice

One tab stop over a small closed set. `→`/`↓` and `←`/`↑` move between chips,
`Home`/`End` jump to the ends, `Space` and `Enter` toggle the focused chip —
those two are the chip's own `<button>` behaviour, not handled here. The tab
stop starts on the chosen chip, so tabbing in lands on the current answer.

```vue
<DsChipChoice v-model="setType" :options="setTypes" label="Set type" />
```

`multiple` changes the model type: a single choice is a `string | null`, a
multiple choice a `string[]`. Picking the selected chip again in single mode
clears it — a closed set with no "none" chip otherwise has no way back to
unset.

The row is `role="group"` in both modes, with `aria-pressed` on each chip. Not
a radiogroup: that would need `aria-checked` on the same elements, and an
element cannot honestly be both.

Past roughly a dozen options a chip row stops being scannable; reach for
`DsQuickPick`.

### Props

| Prop | Type | Default | Purpose |
|---|---|---|---|
| `options` | `{ value, label, disabled? }[]` | — | The closed set. |
| `label` | `string` | — | Accessible name for the row. Required. |
| `multiple` | `boolean` | `false` | Several at once, and a `string[]` model. |
| `size` | `'xs' \| 'sm' \| 'md'` | `'sm'` | |
| `disabled` | `boolean` | `false` | |

## DsDateTimeInput

Text-first timestamp entry. Reads what people type in an IANA timezone and
emits ISO8601 UTC to the second.

```vue
<DsDateTimeInput v-model="takenAt" :timezone="person.timezone" label="Taken at" />
```

| Typed | Meaning |
|---|---|
| `now` | The current instant |
| `-1d`, `+2h`, `-30m`, `-1w` | Offset from now |
| `yesterday`, `today 07:30`, `tomorrow 7pm` | That day, that clock time |
| `2026-09-07`, `2026-09-07T07:30`, `2026-09-07 07:30:15` | That wall clock in the zone |
| `2026-09-07T07:30:00Z`, `…+02:00` | Already absolute; the zone is ignored |
| `7pm`, `19:30` | That clock time today, in the zone |

The zone is a prop, not the device's setting, because the person's day
boundary is the person's. At 02:30 UTC it is still yesterday evening in
Chicago and already late morning in Tokyo, so `19:30` typed into the same field
lands on a different calendar day in each zone. `-1d` and `-1w` are calendar
steps — the same wall clock, N days earlier — so they stay at the same time of
day across a daylight-saving change; `-2h` is an instant step, because an hour
is an hour.

A wall clock that a daylight-saving change repeats is read as the first of the
two. One it skips moves forward by the gap, so 02:30 is 03:30.

A bare day word keeps the current clock time, so `yesterday` and `-1d` mean the
same thing.

A bare number is refused. `7` in a field that also takes `-1d` and a date is
too ambiguous to guess at, so a clock time needs a colon or an am/pm.

Under the field a hint names the weekday and the zone (`Sun · America/Chicago`),
so a value that landed on the wrong day is visible without doing the arithmetic.
Unreadable text marks the field invalid and is not written to the model.
Clearing the field emits `null`.

There is no calendar popover. A capture screen asks for a time several times a
minute, and reaching for a grid of dates to say "an hour ago" is slower than
typing it.

### Props

| Prop | Type | Default | Purpose |
|---|---|---|---|
| `timezone` | `string` | — | IANA zone the text is read in. Required. |
| `label` | `string` | `When` | Accessible name. |
| `placeholder` | `string` | `now, -1d, yesterday 7pm, 19:30` | |
| `disabled` | `boolean` | `false` | |
| `describedby` | `string?` | — | Ids for the field's `aria-describedby`, such as the page's own error text. |
| `invalid` | `boolean` | `false` | Marks the field invalid when the page refuses the value. |

Event: `unreadable`, on each commit, with whether the field keeps text it could
not read. "Set to now", a new value that replaces such text, or removing the field while
it holds such text sends `false`.

An unknown `timezone` throws `RangeError` from `Intl`. That is a programming
error — the zone comes from stored person data, not from the field — so it
surfaces rather than degrading to UTC.

## DsDescriptionList

A real `<dl>` for read-only term/value pairs.

```vue
<DsDescriptionList :items="nutrients" :columns="2" />
```

`columns` is a maximum, not a fixed grid: the list collapses to one column on a
narrow surface, so a two-column nutrient panel still reads on a phone. Each
item is `{ term, value, label?, note? }`; the note is a muted line under the
value — a source, a unit, a caveat — and `label` is what a screen reader says
in place of a value that is a mark such as "…".

For editable fields use `DsFieldRow`; for tabular data with a repeating row
shape use `DsTable`.

## The helpers

Import them directly when a page needs the rule without the component.

### `rankQuickPick(items, query?)`

Filters by a case-insensitive substring over `label` and `secondary`, then
orders recent → frequent → alphabetical. An empty query ranks everything. The
input array is not mutated. `quickPickMatches(item, query)` is the filter half
on its own.

No fuzzy relevance scoring: it would be a fourth ordering key competing with
the three above.

### `parseQuantity(text, canonical, displayUnit?)` and `displayQuantity(value, canonical, displayUnit?)`

Text into the canonical unit, and back. `parseQuantity` returns `null` for text
that is not a quantity, for a typed suffix the canonical unit does not accept
(`5k` is not a mass), and for blank text — an empty field means "unset". A
comma is read only as a thousands group: `1,200` is 1200, but `2,5` and
`12,3,4` are `null`, because stripping the comma would read a decimal comma as
a number ten times too large.

With no typed suffix the number is read in `displayUnit`. A `displayUnit` the
canonical unit has no factor for (`s` or `bpm` on a count) means no
conversion, the same rule `displayQuantity` applies on the way out, so a field
can read back the number it shows. The same rule applies to a spelling the
table does not list: `'kilogrammes'` on a mass reads `60` as 60 g, not 60 kg,
so check the unit a field passes.

Accepted suffixes are looked up per canonical unit, which is what resolves the
collisions: `m` is metres for a distance and minutes for a duration, `k` is
kilometres for a distance and nothing at all for a mass. `QUANTITY_UNITS` is
the table.

Canonical values are rounded — whole grams, metres, seconds and counts, one
decimal for RPE. `displayQuantity` rounds to three places, which is finer than
any unit on screen and keeps both float noise and the canonical rounding out of
the field: 61235 g reads back as 135 lb, not 135.0001 lb.

### `parseWhen(text, { timezone, now? })` and `formatZonedWhen(iso, timezone)`

Text into ISO8601 UTC, and an instant into the `YYYY-MM-DD HH:MM` wall clock a
zone shows (`:SS` appended when the seconds are not zero). `parseWhen` reads
that output back to the same instant, which is what lets a field rewrite itself
from the parsed value without changing it. The exception is the repeated
fall-back hour: its wall clock names two instants and `parseWhen` reads the
first, so `DsDateTimeInput` does not re-read text the person has not edited.

Empty text is the current instant, the same as `now`. Text that is not a time,
or a time outside the years 0100 to 9999, is `null`.

The zone arithmetic runs on `Intl.DateTimeFormat` parts. There is no date
library, and none is needed for this.

`now` exists for tests: pass a fixed instant and every relative form becomes
deterministic.
