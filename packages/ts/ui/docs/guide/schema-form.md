---
title: DsSchemaForm
---

`DsSchemaForm` draws a JSON document as a form from its JSON Schema. It checks no value and builds
no code at run time: the host's engine checks the document and hands the form its issues, and a
union's branch is read from the value, not by checking the value against a schema. A host can put
its own fields in place of the generated ones.

The component is `DsSchemaForm`, auto-imported in an app that extends the layer. Its types and the
pointer helpers come from `@osdlc/ui/src/index.ts` ("Public surface" below); the test helper from
`@osdlc/ui/src/testing/schemaFormRoundTrip.ts`.

## Mounting it

```vue
<DsSchemaForm
  :key="document.id"
  :schema="schema"
  :model-value="draft ?? document"
  :base="document"
  :issues="issues"
  :fields="FIELDS"
  :at="at"
  :raw-readonly="!textEditable"
  @update:model-value="draft = $event"
  @update:unwritten="unwritten = $event"
/>
```

| Prop | What it is |
| --- | --- |
| `schema` | The document's JSON Schema, draft 7 or 2020-12, as parsed JSON |
| `modelValue` | The document. The form only reads it: an edit emits a new value, `schemaFormSet` of the old one at the node's pointer, and a removal `schemaFormRemove`. Give each emitted value back as `modelValue` |
| `base` | The document as first loaded, not the live draft. It tells an object the document has from one the form made: an object the form made opens, and goes again when "Remove" leaves it with no key, unless it is a list's item. The two are matched by pointer, so in a list whose items have been moved or removed since, an item is told by the one `base` has at its index. Absent, it is the `modelValue` the form was mounted with |
| `issues` | The host's issues, each `{ path, severity, message }`, `path` a JSON pointer. Each is drawn at the node `path` names, or the nearest drawn node above it, and in a list above the form, labelled by the field it names |
| `fields` | The host's own fields ("A host's field" below) |
| `at` | A JSON pointer. The form opens every section on the way, scrolls the node into view and gives its first control the focus |
| `readonly` | Nothing is written, whoever asks, a host's field included |
| `rawReadonly` | Every raw JSON block read-only, every other control as `readonly` says |

While it is mounted, the form remembers each union's branches' last values and each list's and
map's row ids. To show another document, give the form a new `key`, so nothing remembered of the
first reaches the second.

An optional key the document does not have stays absent, a chip under "Not set", until the person
adds it. Nothing is written as `null` or as a `default`.

## The keywords it reads

The form's own list of them is internal; this table is the one to read.

| Group | Keywords |
| --- | --- |
| A node's kind and its children | `type`, `properties`, `required`, `additionalProperties`, `patternProperties`, `items`, `enum`, `const`, `anyOf`, `$ref`, `definitions`, `$defs` |
| Shown | `title` (the label), `description` (the help), `default` (a hint under a text, number, switch or choice control, never written), `format` (what a host's field is matched by) |
| Read past: the form checks no value | `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minLength`, `maxLength`, `pattern`, `minItems`, `maxItems`, `uniqueItems`, `$schema`, `$id`, `$comment` |

A schema with any other keyword, `oneOf`, `allOf`, `not` or `if` among them, is drawn as a raw JSON
block: the value as JSON in a text box, written only when the text parses. So is a type that names
`null`, a list whose `items` is not one schema, a key an object's `properties` do not name, an
object, a list or a map whose value is not one, and a union's value that is none of its branches.
So is a text, number or switch leaf whose value is not of its schema's `type`, such as `"30s"` where
the schema says `number`: the block says "This value is not a number", and keeps the value until
the person types another. While the focus is in the block it stays, even once its text fits the
type. A choice shows a value of no option in its placeholder.

A `$ref` must be local (`#/...`) and name a schema: `schemaFormResolve` throws on one that does not
start with `#`, and throws `The $ref "…" names no schema` on one that names nothing or whose `%`
escapes do not decode, so the form throws when it draws a node, a label or a union's branch whose
schema is one. The `title`, `description` and `default` beside a `$ref` win over its target's, and
any other keyword beside it is read past.

What each kind is drawn as:

| Kind | Drawn as |
| --- | --- |
| `object` | Its required fields, the optional ones that are set, the keys it does not name (as raw blocks), and a chip per absent field. A nested object folds |
| `map` | An object whose schema has no `properties` and does not set `additionalProperties: false`: rows of a name and a value |
| `list` | One row per item, with "Move up", "Move down", "Remove" and "Add" |
| `tagged-union` | An `anyOf` whose branches all hold one key as a different `const`: the tag is a choice, the branch's other keys follow |
| `union` | Any other `anyOf`, or a `type` that is a list: a "Kind" choice, then the branch the value is ("A union with no tag" below) |
| `enum`, `open-enum` | A choice; an open one (an `anyOf` of an `enum` and a plain string) adds "Other" |
| `string`, `number`, `boolean` | A text box (one of several lines where the text holds a line break), a number box (a stepper for an `integer`), a switch |
| `json` | A raw JSON block |

An `enum` that is not a list is read as no `enum`, and an `anyOf` with no branch as no union. A
`true` among a union's branches is a branch of any value, drawn as a raw block.

### A union with no tag

The branch of a union with no tag is read from the value. A branch fits the value when the value
is of its JSON `type` and its `const` or `enum`, if it has one, holds the value. Of the branches
that fit, those whose keys do not refuse an object value come first, when there are any: a key
whose property has a `const` or `enum` that does not hold the key's value refuses it, and so does a
key a closed branch (`additionalProperties: false`) does not know. A stray key that every closed
branch refuses so keeps the branch the rest of the value reads as. Then the object branch whose
required keys the value all holds, and that has the most of them, is the value's; on a tie, the
first. With none, the first branch.

## A host's field

A field is a component the form draws where its `match` fits, by a pointer (`*` for one segment),
a definition's name (the place's own `$ref`), or a `format`. A pointer match wins over a definition,
a definition over a format; within one, the list's order. `accepts`, when given, can refuse a value
the field cannot show: the generated controls are drawn instead, and the field comes back when it
accepts the value again. A field for a leaf that comes back while the focus is in the leaf's node
waits until the focus leaves the node, so the box being typed in stays. Where a press does not
focus the button pressed, as in Safari, a press in the node holds the wait until it is let go, so
the click on the leaf's "Remove" lands.

```ts
import type { DsSchemaField } from '@osdlc/ui/src/index.ts'

export const FIELDS: DsSchemaField[] = [
  {
    match: { format: 'app-duration' },
    component: DurationField,
    accepts: (value) => typeof value === 'string' && /^\d+[smhd]$/.test(value),
  },
  { match: { pointer: '/metadata/id' }, component: ReadOnlyText },
]
```

For a leaf, the field takes the control's place, with "Remove" beside it when the key is optional.
For a part (an object, a map, a list or a union), the field is drawn above the generated controls,
which fold under "All fields", so nothing the field leaves out is out of reach.

The component takes `DsSchemaFieldProps` and emits `DsSchemaFieldEmits`, declared whole:

```vue
<script setup lang="ts">
import type { DsSchemaFieldEmits, DsSchemaFieldProps } from '@osdlc/ui/src/index.ts'

const props = defineProps<DsSchemaFieldProps>()
const emit = defineEmits<DsSchemaFieldEmits<string>>()
</script>
```

| Prop | What it is |
| --- | --- |
| `modelValue` | The value at `pointer`, `unknown` |
| `schema` | The node's schema, its `$ref` followed |
| `pointer` | Where the field is drawn |
| `label` | The label the generated control would have |
| `issues` | The issues at `pointer` and under it |
| `readonly` | The form's: while it is true, nothing the field emits is written |

| Event | What it does |
| --- | --- |
| `update:modelValue` | Writes the value at the field's pointer, and nowhere else |
| `update:held` | `true` while the field shows input it has not written, `false` once it writes or lets go. A field that never emits it never holds |

Declare every prop, read or not: a prop a field does not declare lands on its root element as an
attribute. A field that reads its value as one type, which its `accepts` makes sure of, narrows
it: `defineProps<DsSchemaFieldProps & { modelValue: Item[] }>()`. Do not make the props type generic:
Vue's compiler keeps what it resolves for one use of a generic type for every other.

A field writes from the value it was given: it keeps every key it does not show, and returns the
same value when nothing changed.

`useSchemaHostField(props, emit, { held })` wires what every field repeats. It emits
`update:held` each time `held()` changes, and gives `controlAttrs` for each control, described by
the issues and, while the field holds, by its own message, and invalid on an issue of severity
`error` or while it holds. The field draws its issues with `DsSchemaIssues` under `issuesId`, as the
generated controls do, and its message under `heldId`. A field that never holds leaves out `held`.

```vue
<script setup lang="ts">
import {
  useSchemaHostField,
  type DsSchemaFieldEmits,
  type DsSchemaFieldProps,
} from '@osdlc/ui/src/index.ts'
import { ref } from 'vue'

const props = defineProps<DsSchemaFieldProps>()
const emit = defineEmits<DsSchemaFieldEmits<string>>()
const typed = ref<string>()
const { issuesId, heldId, controlAttrs } = useSchemaHostField(props, emit, {
  held: () => typed.value !== undefined,
})
</script>

<template>
  <DsInput v-bind="controlAttrs" :model-value="typed ?? modelValue" />
  <p v-if="typed !== undefined" :id="heldId">Write a whole number.</p>
  <DsSchemaIssues :id="issuesId" :issues="issues" />
</template>
```

## Input not in the value

`update:unwritten` lists the input the form shows that is not in its value, each time the list
changes, `[]` once it empties. Each entry is a `DsSchemaUnwritten`, `{ pointer, source }`, sorted by
pointer, then source:

| `source` | What holds it |
| --- | --- |
| `unparsed` | A raw JSON block whose text does not parse |
| `held` | A host's field that emitted `update:held` with `true`, until it emits `false` or gives way to the generated controls; a generated leaf whose box shows something other than the value: a number box cleared while the document has a value there, an integer's box left with text that reads as no number, "Other" picked with an empty box while the document has a value there; or a map whose row shows a refused name (one another key has, or none), at the map's pointer, until the name is written or reverted or the row is removed. A refused name that is free later, as when the key that had it is removed, stays held, and the row says that Enter writes it |

An entry leaves the list when the block, field, leaf or map that holds it is unmounted. A read-only
form lists none. A host keeps its own Save off while the list is not empty, and can give a reason by
source.

## The `data-schema-*` attributes

Tests, `at` and a host's own checks find the form's parts by these.

| Attribute | On |
| --- | --- |
| `data-schema-form` | The form's root |
| `data-schema-pointer`, `data-schema-kind` | Each node's root: its pointer and its kind (`object`, `list`, …). A host's field's node has the kind `field`; the generated controls under its "All fields" carry the same pointer with the part's own kind. A union's branch, drawn at the union's pointer, has neither |
| `data-schema-issues` | The list of every issue above the form |
| `data-schema-issue` | One issue under a node, with its severity |
| `data-schema-fold` | A nested object's fold button |
| `data-schema-all-fields` | The "All fields" button under a host's field for a part |
| `data-schema-remove` | Every "Remove": an optional key's (a leaf, a part, a host's field, a raw block) and a row's |
| `data-schema-list`, `data-schema-map` | A list's and a map's section |
| `data-schema-row`, `data-schema-row-remove`, `data-schema-move` (`up`, `down`), `data-schema-add` | A list's or a map's rows and their buttons |
| `data-schema-map-name`, `data-schema-name-refused` | A map row's name field, and the message when its name is refused (another key has it, or it is empty) or was refused and is not written yet |
| `data-schema-union`, `data-schema-variant` | A union's section, and its choice of branch |
| `data-schema-raw`, `data-schema-json` | A raw block's text box, and its read-only text |
| `data-schema-unparsed` | The message under a raw block whose text does not parse |
| `data-schema-note` | A raw block's note, such as "Not in the schema" |

## Public surface

`@osdlc/ui/src/index.ts` exports these names of the form, and no other. Each works without Nuxt;
`useSchemaHostField` needs Vue.

- `DS_SCHEMA_FORM` and `DsSchemaFormContext`: the context the form provides to every node under it.
  They are the host field's contract: a field that reads the form's draft injects it, and a test
  that mounts a field alone provides it.
- `schemaFormGet`
- `schemaFormJoin`
- `schemaFormMatch`
- `schemaFormParent`
- `schemaFormPlace`
- `schemaFormRemove`
- `schemaFormResolve`
- `schemaFormSegments`
- `schemaFormSet`
- `schemaFormTag`
- `schemaFormText`
- `schemaFormWords`
- `useSchemaHostField` and its types `DsSchemaHostField`, `DsSchemaHostFieldAttrs` and
  `DsSchemaHostFieldOptions` ("A host's field" above)
- The types `DsSchema`, `DsSchemaField`, `DsSchemaFieldEmits`, `DsSchemaFieldProps`, `DsSchemaIssue`,
  `DsSchemaKind` and `DsSchemaUnwritten`

The rest is internal, and may change with the components. `app/utils/schemaForm/internal.ts` holds
what only the components read (the keywords the form reads, the memory paths, the name of a `$ref`'s
definition): neither `src/index.ts` nor Nuxt's auto-imports reach it. `src/index.ts` does not export
the other names of `app/utils/schemaForm.ts` either, but Nuxt auto-imports them into an app that
extends the layer, as it does every util at the top of `app/utils/`. The package has no `exports`
map, so an import by path reaches any file; use only the names above.
`jsonDraft`'s half-typed JSON rule is exported by `@osdlc/ui/src/index.ts` too.

## Testing: `@osdlc/ui/src/testing/schemaFormRoundTrip.ts`

`schemaFormRoundTrip(schema, document, { fields, components })` mounts the form on one document in
the test's DOM, drives it as a person does, and reports. It asserts nothing and imports no test
runner, so it runs under any test runner. `components` are the host's own, registered over
`FORM_STUBS`, the stand-ins for the Nuxt UI controls the form renders, which the entry exports too.

```ts
import { FORM_STUBS, schemaFormRoundTrip } from '@osdlc/ui/src/testing/schemaFormRoundTrip'

const trip = await schemaFormRoundTrip(SCHEMA, document, { fields: FIELDS, components })
expect(trip.unchanged).toBe(true)
expect(trip.leaked).toEqual([])
expect(trip.undrawn).toEqual([])
expect(trip.inert).toEqual([])
expect(trip.fields.filter((f) => !f.kept)).toEqual([])
expect(trip.variants.filter((v) => !v.restored)).toEqual([])
```

| Report | What it says |
| --- | --- |
| `unchanged` | Mounted and not edited, the form's value equals the document as JSON, key order included |
| `undrawn` | Leaves no control and no raw block draws |
| `leaked` | Each leaf edited in turn, with the pointers that changed beside it |
| `inert` | Leaves the helper could not edit |
| `fields` | Each host's field mounted, and whether its part was kept through an edit beside it |
| `variants` | Each tagged union, and whether picking each other branch and the first again gave the document back |
