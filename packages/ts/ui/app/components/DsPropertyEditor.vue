<script setup lang="ts">
// @experimental
// `DsPropertyEditor` — a note's frontmatter as editable rows, for any note-like
// editor. Presentational: it shows rows, holds the draft of the one open
// edit, and emits what the person asked for. The host saves: it may write the
// whole block, or a batch with undo.
//
// The look is a properties header: a collapsible "Properties" bar with
// the field count, rows split by hairlines, monospace values, row tools on
// hover or focus, and bordered "Add property" and "Edit as text" buttons.
// Surfaces, borders, sizes and focus rings come from the `--ds-pe-*` tokens
// defined below; text, accent and status colours read `--ds-*` directly. A
// host may point the `--ds-pe-*` tokens at its own.
// App pieces come in through slots: `meta` (a blueprint chip, a line range),
// `mark` or `row.label` (a "not in blueprint" label), `value`, `extra`,
// `status`, `empty` and `footer`.
//
// `save="explicit"` shows values at rest and opens one edit at a time with
// Save and Cancel. `save="instant"` shows each value's widget but YAML's at
// rest and emits `set` on each commit. A checkbox saves on toggle unless
// `checkboxSave="save-mode"`, when it follows `save`.
//
// A value edit and the add row carry a type picker. A type is the key's for
// the whole vault, so picking one emits `setType`, apart from the value's
// `set`. In an app with no vault-wide types, `typeScope="note"` makes a pick
// shape this value alone: there is no `setType`, and `set` and `add` carry the
// kind. A blueprint's type wins over the vault type in notes it matches.
// Neither applies to a value that only YAML can hold (`inferPropertyKind`): it
// is shown and edited as YAML.
//
// A value edit saved as it was opened gives back the row's own value, so
// nothing its widget cannot show, such as a fraction of a second or text that
// is no date, is lost.
//
// Dates keep the form the note wrote them in. A new one takes `dateFormat`,
// else `YYYY-MM-DD`, or local time with no zone for a date and time.
// `DsDateTimeInput`'s UTC output is written as is only with `writeUtc`.
//
// An open edit is `v-model:edit`. It closes when the host sets it to null,
// or when `saving` falls back to false with no `problem`. A problem keeps
// the edit open with what was typed; a conflict offers Reload.
//
// `readonly` locks every row and says so in the header, with the host's
// `readonlyReason` under it. A single row locks itself with `row.readonly`.
//
// Keys: Enter saves and Escape cancels. In YAML, ⌘Enter or Ctrl+Enter saves.
// While an edit is open, keys stay inside the editor so a host's own
// shortcuts do not fire, and Enter and Escape in another row's field do
// nothing to it. After an edit closes, focus goes to the button for that edit
// (a row's Edit, Rename or Delete, "Add property", "Edit as text"), else to
// "Add property".
//
// `suggestions` complete a list's items and a text value.
//
// Consumes: DsPropertyRow, DsPropertyInput, DsPropertyProblem, isImeKeydown,
// propertyKind, propertyDraft, propertyDate, `--ds-*` tokens.
import { computed, nextTick, onMounted, ref, useId, watch } from 'vue'

import DsPropertyInput from './DsPropertyInput.vue'
import DsPropertyProblem from './DsPropertyProblem.vue'
import DsPropertyRow, { type DsPropertyRowData, type DsPropertyRowMode } from './DsPropertyRow.vue'
import {
  formatPropertyDate,
  formatPropertyDateTime,
  propertyDateTimePattern,
  propertyDateTimeToIso,
  PROPERTY_DATE_FALLBACK,
  PROPERTY_DATETIME_FALLBACK,
  type DsPropertyDateFormats,
} from '../utils/propertyDate'
import { isImeKeydown } from '../utils/keys'
import { propertyDraftOf, propertyValueOf } from '../utils/propertyDraft'
import {
  inferPropertyKind,
  inferPropertyKindFromText,
  PROPERTY_DATE_RE,
  PROPERTY_KIND_LABEL,
  propertyFenceLine,
  type DsPropertyKind,
} from '../utils/propertyKind'

/** The open edit. A `draft` seeds it, e.g. to restore what was typed. */
export type DsPropertyEdit =
  | {
      mode: DsPropertyRowMode
      key: string
      draft?: unknown
      name?: string
      type?: DsPropertyKind | 'auto'
    }
  | { mode: 'add'; name?: string; kind?: DsPropertyKind | 'auto'; draft?: unknown }
  | { mode: 'text'; draft?: string }

export interface DsPropertySaveProblem {
  kind: 'conflict' | 'error'
  text: string
}

const props = withDefaults(
  defineProps<{
    rows: DsPropertyRowData[]
    save?: 'instant' | 'explicit'
    /** `immediate` saves a checkbox on toggle; `save-mode` follows `save`. */
    checkboxSave?: 'immediate' | 'save-mode'
    /** Nothing can be edited. The header says "Read only" with a lock. */
    readonly?: boolean
    /** Why, in the host's words: "Backup copy". Shown under the header. */
    readonlyReason?: string
    /** The host is writing the open edit. */
    saving?: boolean
    /** Why the last save did not land. Shown under the open edit. */
    problem?: DsPropertySaveProblem | null
    /** The whole block as YAML. Without it there is no "Edit as text". */
    text?: string
    /** The type of each key across the vault, where one is set. In `typeScope="note"`, in this note. */
    vaultTypes?: Record<string, DsPropertyKind>
    /** Show the type picker on a value edit and on add. */
    typePicker?: boolean
    /**
     * What a picked type applies to: the key in every note (`setType` is emitted), or `note`, this
     * value alone, whose kind comes with `set` or `add`. Give that kind back in `vaultTypes`, so an
     * empty date stays a date; a row's own `kind` would take its picker away.
     */
    typeScope?: 'vault' | 'note'
    timezone?: string
    /** Patterns for a new date or date and time. */
    dateFormat?: DsPropertyDateFormats
    /** Write `DsDateTimeInput`'s ISO UTC value as is, rather than in the note's form. */
    writeUtc?: boolean
    /** Completions by key, for a list's items or a text value. */
    suggestions?: Record<string, string[]>
    /** The header folds the rows away. */
    collapsible?: boolean
    /** The group's name. */
    label?: string
  }>(),
  {
    save: 'explicit',
    checkboxSave: 'immediate',
    readonly: false,
    readonlyReason: undefined,
    saving: false,
    problem: null,
    text: undefined,
    vaultTypes: () => ({}),
    typePicker: true,
    typeScope: 'vault',
    timezone: 'UTC',
    dateFormat: () => ({}),
    writeUtc: false,
    suggestions: () => ({}),
    collapsible: true,
    label: 'Properties',
  },
)

const edit = defineModel<DsPropertyEdit | null>('edit', { default: null })
const folded = defineModel<boolean>('folded', { default: false })

const emit = defineEmits<{
  /** A value changed. A `yaml` value is its YAML source. */
  set: [key: string, value: unknown, kind: DsPropertyKind]
  /** A key's type, for every note in the vault. `null` clears it. */
  setType: [key: string, kind: DsPropertyKind | null]
  rename: [from: string, to: string]
  delete: [key: string]
  add: [key: string, value: unknown, kind: DsPropertyKind]
  /** The whole block, replaced by this YAML. */
  text: [yaml: string]
  /** After a conflict: read the note again. */
  reload: []
}>()

const id = useId()
const root = ref<HTMLElement | null>(null)
const KINDS = Object.keys(PROPERTY_KIND_LABEL) as DsPropertyKind[]
const kindName = (k: DsPropertyKind) => PROPERTY_KIND_LABEL[k]

const rowOf = (key: string) => props.rows.find((r) => r.key === key)
/** `record`'s own entry for a key, which may be spelled like one of `Object.prototype`'s. */
function own<T>(record: Record<string, T>, key: string): T | undefined {
  // Read first: Vue tracks the read of an absent key, not `hasOwn`.
  const entry = record[key]
  return Object.hasOwn(record, key) ? entry : undefined
}
const vaultType = (key: string): DsPropertyKind | 'auto' => own(props.vaultTypes, key) ?? 'auto'
/**
 * A row's kind: its own, else YAML for a value no other widget can hold, else its blueprint's, the
 * vault's, then its value's.
 */
function kindOf(
  r: DsPropertyRowData,
  type: DsPropertyKind | 'auto' = vaultType(r.key),
): DsPropertyKind {
  if (r.kind) return r.kind
  const reads = inferPropertyKind(r.value)
  if (reads === 'yaml') return reads
  return r.blueprintKind?.kind ?? (type === 'auto' ? reads : type)
}

/**
 * The kind an open value edit shows: the row's own `kind`, then a type picked
 * here that differs from the vault's, then `kindOf` with the picked type.
 */
const editKindOf = (r: DsPropertyRowData, picked: DsPropertyKind | 'auto') =>
  r.kind ?? (picked !== 'auto' && picked !== vaultType(r.key) ? picked : kindOf(r, picked))

/** The draft a widget starts from. A date and time becomes the instant `DsDateTimeInput` reads. */
function seed(kind: DsPropertyKind, r: DsPropertyRowData | undefined): unknown {
  if (kind === 'datetime' && typeof r?.value === 'string') {
    // A day alone reads as midnight, so a type change from Date keeps the day.
    const text = PROPERTY_DATE_RE.test(r.value) ? `${r.value}T00:00` : r.value
    return propertyDateTimeToIso(text, props.timezone) ?? ''
  }
  return propertyDraftOf(kind, r?.value ?? null, r?.source)
}

/** A date or date and time in the form it is written: the note's own, else the host's. */
function stored(kind: DsPropertyKind, value: unknown, r?: DsPropertyRowData): unknown {
  if (typeof value !== 'string' || !value) return value
  const prev = typeof r?.value === 'string' ? r.value : null
  if (kind === 'datetime') {
    if (props.writeUtc) return value
    const pattern = (prev && propertyDateTimePattern(prev)) ?? props.dateFormat.datetime
    return formatPropertyDateTime(value, props.timezone, pattern ?? PROPERTY_DATETIME_FALLBACK)
  }
  if (kind === 'date') {
    if (prev && PROPERTY_DATE_RE.test(prev)) return value
    return formatPropertyDate(value, props.dateFormat.date ?? PROPERTY_DATE_FALLBACK)
  }
  return value
}

/** A value edit's draft as `seed` made it. */
let seeded: unknown = ''
/** The row's value as JSON when the open edit was seeded. */
let seededValue: string | undefined
/** The person changed the open edit's draft. */
let touched = false

/**
 * Whether a save gives back the row's own value: the draft `d` is still `from`, its seed, and the
 * type was not changed, or was changed to a date the value cannot be read as. YAML always saves its
 * draft, as text. So do a boolean, whose switch shows all it saves, and a `Date` and a missing value,
 * which have no text in the note to keep.
 */
function keeps(kind: DsPropertyKind, d: unknown, from: unknown, r: DsPropertyRowData): boolean {
  if (kind === 'yaml' || typeof r.value === 'boolean') return false
  if (r.value === null || r.value === undefined || r.value instanceof Date) return false
  if (JSON.stringify(d) !== JSON.stringify(from)) return false
  return kind === kindOf(r) || ((kind === 'date' || kind === 'datetime') && from === '')
}

/** The open value edit's first draft, for `keepsEdit`. */
function seedEdit(kind: DsPropertyKind, row: DsPropertyRowData): unknown {
  seeded = seed(kind, row)
  seededValue = JSON.stringify(row.value)
  touched = false
  return seeded
}

/**
 * Whether the open edit gives back the row's own value. It does not when the row was reloaded with
 * another value, which the widget does not show, or when a switch was pressed, even back again.
 */
function keepsEdit(kind: DsPropertyKind, row: DsPropertyRowData): boolean {
  if (kind === 'checkbox' && touched) return false
  return JSON.stringify(row.value) === seededValue && keeps(kind, draft.value, seeded, row)
}

const draft = ref<unknown>('')
const name = ref('')
const type = ref<DsPropertyKind | 'auto'>('auto')
/** The add row's type was picked by hand, so a typed name does not reset it. */
let typePicked = false
/** What the person last entered in the add row. Each type picked or named converts it again. */
const entered = ref<{ kind: DsPropertyKind; draft: unknown }>({ kind: 'text', draft: '' })
/** A problem the editor finds itself, before anything is emitted. */
const local = ref<string | null>(null)
/** The open edit's date and time holds text it cannot read, which is not in the draft. */
let unreadable = false
/**
 * An arrow key was pressed in a text field with completions, so the next Enter may be the browser's
 * to take the marked one. Some browsers send that Enter to the page before the text changes.
 */
let choosing = false
const UNREADABLE = 'The text typed is not a date and time.'
/**
 * A delete or rename was sent, so its row may leave after the edit closes. `to` is the renamed row,
 * the only one the focus may go to.
 */
let left: { to: string | null } | null = null

/** A record by property key, with no inherited keys. */
const byKey = <T,>(): Record<string, T> => Object.create(null)
/** Each row's at-rest widget keeps its own draft. */
const atRest = ref(byKey<unknown>())
/** Why an at-rest widget's last commit did not save, by key. */
const atRestErrors = ref(byKey<string>())
/** What each at-rest draft was seeded from, so only a changed row is re-seeded. */
let seededFrom = new Map<string, string>()
watch(
  () => [props.rows, props.vaultTypes, props.timezone] as const,
  ([rows]) => {
    const next = byKey<unknown>()
    const errors = byKey<string>()
    const seeds = new Map<string, string>()
    for (const r of rows) {
      const kind = kindOf(r)
      // The zone only shapes a date and time's seed.
      const zone = kind === 'datetime' ? props.timezone : null
      const from = JSON.stringify([kind, r.value ?? null, r.source ?? null, zone])
      seeds.set(r.key, from)
      const keep = seededFrom.get(r.key) === from && r.key in atRest.value
      next[r.key] = keep ? atRest.value[r.key] : seed(kind, r)
      const error = atRestErrors.value[r.key]
      if (keep && error !== undefined) errors[r.key] = error
    }
    seededFrom = seeds
    atRest.value = next
    atRestErrors.value = errors
  },
  { immediate: true, deep: true },
)

watch(
  edit,
  (e) => {
    local.value = null
    unreadable = false
    choosing = false
    if (!e) return
    left = null
    if (e.mode === 'text') {
      draft.value = e.draft ?? props.text ?? ''
    } else if (e.mode === 'add') {
      name.value = e.name ?? ''
      typePicked = !!e.kind
      type.value = e.kind ?? vaultType(name.value)
      const kind = type.value === 'auto' ? 'text' : type.value
      draft.value = e.draft ?? propertyDraftOf(kind, null)
      entered.value = e.draft === undefined ? { kind: 'text', draft: '' } : { kind, draft: e.draft }
    } else {
      const row = rowOf(e.key)
      name.value = e.name ?? e.key
      type.value = e.type ?? vaultType(e.key)
      const from = row ? seedEdit(editKindOf(row, type.value), row) : ''
      draft.value = e.draft ?? from
    }
  },
  { immediate: true },
)

/** What was entered in the add row, as text. */
const enteredText = computed(() => {
  const { kind, draft: d } = entered.value
  if (Array.isArray(d)) return d.join(', ')
  return String((kind === 'datetime' ? stored(kind, d) : d) ?? '')
})

/** Typed text as the draft of `kind`: `a, b` is two items of a list. */
function draftOfText(kind: DsPropertyKind, text: string): unknown {
  const t = text.trim()
  switch (kind) {
    case 'list':
      return t
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    case 'checkbox':
      return t === 'true'
    case 'date':
    case 'datetime':
      return seed(kind, { key: '', value: t })
    default:
      return text
  }
}

/** The add row's type, and what was entered in it as that type's draft. */
function setAddType(next: DsPropertyKind | 'auto') {
  if (next === type.value) return
  type.value = next
  setUnreadable(false)
  const kind = next === 'auto' ? 'text' : next
  draft.value =
    kind === entered.value.kind ? entered.value.draft : draftOfText(kind, enteredText.value)
}

/** A new type re-seeds the open value edit, or converts what was entered in the add row. */
function pickType(next: DsPropertyKind | 'auto') {
  const e = edit.value
  if (e?.mode === 'add') {
    typePicked = true
    setAddType(next)
    return
  }
  const row = e?.mode === 'value' ? rowOf(e.key) : undefined
  const was = row && editKindOf(row, type.value)
  type.value = next
  if (!row) return
  const kind = editKindOf(row, next)
  // The same widget stays, with the text it holds.
  if (kind === was) return
  setUnreadable(false)
  draft.value = seedEdit(kind, row)
}

watch(name, (n) => {
  if (edit.value?.mode === 'add' && !typePicked) setAddType(vaultType(n.trim()))
})

/** What the text entered in the add row reads as. */
const autoKind = computed(() => inferPropertyKindFromText(enteredText.value))
/** The add row's kind: the picked type, else what the typed text reads as. */
const addKind = computed<DsPropertyKind>(() =>
  type.value === 'auto' ? autoKind.value : type.value,
)

function setAddDraft(value: unknown) {
  draft.value = value
  entered.value = { kind: type.value === 'auto' ? 'text' : type.value, draft: value }
  setUnreadable(false)
}

/** The picker's choices; Auto names what the value reads as. */
function typeItems(auto: DsPropertyKind) {
  return [
    { label: `Auto (${kindName(auto)})`, value: 'auto' },
    ...KINDS.map((k) => ({ label: kindName(k), value: k })),
  ]
}

/** What a type choice does, for the lines under the open edit. */
function typeNotes(key: string, row?: DsPropertyRowData): string[] {
  const out: string[] = []
  const was = vaultType(key)
  const k = key || 'this property'
  if (props.typeScope === 'vault') {
    if (type.value !== was) {
      out.push(
        type.value === 'auto'
          ? `Clears the type of ${k} in every note. Each value then decides.`
          : `Sets ${k} to ${kindName(type.value)} in every note.`,
      )
    } else if (was !== 'auto') {
      out.push(`${k} is ${kindName(was)} in every note.`)
    }
  }
  if (row?.blueprintKind) {
    const b = row.blueprintKind
    const picked = type.value !== 'auto' && type.value !== was && type.value !== b.kind
    out.push(
      picked
        ? `The ${b.name} blueprint makes ${k} ${kindName(b.kind)} in notes it matches. The type you picked is used while you edit; the blueprint wins when the note is shown.`
        : `The ${b.name} blueprint makes ${k} ${kindName(b.kind)} in notes it matches.${props.typeScope === 'vault' ? ' That wins over the vault type here.' : ''}`,
    )
  }
  return out
}

/** How a date and time will be written, while one is being edited. */
function savesAs(kind: DsPropertyKind, row?: DsPropertyRowData): string[] {
  if (kind !== 'datetime' || typeof draft.value !== 'string' || !draft.value) return []
  const value = row && keepsEdit(kind, row) ? row.value : stored(kind, draft.value, row)
  return [`Saves as ${String(value)}`]
}

const rowNotes = (row: DsPropertyRowData) => {
  const e = edit.value
  if (e?.mode !== 'value' || e.key !== row.key) return []
  const kind = editKindOf(row, type.value)
  return [...(props.typePicker ? typeNotes(row.key, row) : []), ...savesAs(kind, row)]
}
const addNotes = computed(() => {
  const out = props.typePicker ? typeNotes(name.value.trim()) : []
  if (type.value === 'auto' && String(draft.value ?? '').trim())
    out.push(`Reads as ${kindName(addKind.value)}.`)
  return out
})

/** The problem to show: the editor's own first, then the host's. */
const shown = computed<DsPropertySaveProblem | null>(() =>
  local.value ? { kind: 'error', text: local.value } : props.problem,
)

function open(e: DsPropertyEdit) {
  if (!props.saving) edit.value = e
}

function close() {
  edit.value = null
}

function nameProblem(next: string, from?: string): string | null {
  if (!next) return 'A property needs a name.'
  if (next !== from && rowOf(next) && !rowOf(next)?.missing) return `${next} is already a property.`
  return null
}

/** A type picked for `key` is to be told to the host, as the key's type in every note. */
const setsType = (key: string) =>
  props.typePicker && props.typeScope === 'vault' && type.value !== vaultType(key)

function commit() {
  const e = edit.value
  if (!e || props.saving) return
  local.value = null
  // It may have been locked since the edit opened.
  const row = 'key' in e ? rowOf(e.key) : undefined
  if (props.readonly || row?.readonly) return void (local.value = 'This is read only now.')
  if (unreadable) return void (local.value = UNREADABLE)
  if (e.mode === 'text') {
    const line = propertyFenceLine(String(draft.value))
    if (line) {
      local.value = `Line ${line} is ${String(draft.value).split('\n')[line - 1]!.trim()}, which ends the block. Remove it to save.`
      return
    }
    emit('text', String(draft.value))
    return
  }
  if (e.mode === 'delete') {
    left = { to: null }
    emit('delete', e.key)
    return
  }
  if (e.mode === 'rename') {
    const next = name.value.trim()
    if (next === e.key) return close()
    local.value = nameProblem(next, e.key)
    if (local.value) return
    left = { to: next }
    emit('rename', e.key, next)
    return
  }
  if (e.mode === 'add') {
    const key = name.value.trim()
    local.value = nameProblem(key)
    if (local.value) return
    const kind = addKind.value
    const text = String(draft.value ?? '')
    const isAuto = type.value === 'auto'
    const d = !isAuto
      ? draft.value
      : kind === 'date' || kind === 'datetime'
        ? text.trim()
        : draftOfText(kind, text)
    const v = propertyValueOf(kind, d)
    if (!v.ok) return void (local.value = v.error)
    if (setsType(key)) emit('setType', key, type.value === 'auto' ? null : type.value)
    // Under Auto, date-and-time text is already in the form the person wrote. Only a
    // picked type holds the ISO instant that `stored` converts.
    emit('add', key, isAuto && kind === 'datetime' ? v.value : stored(kind, v.value), kind)
    return
  }
  if (!row) return
  const kind = editKindOf(row, type.value)
  const v = propertyValueOf(kind, draft.value, row.value)
  if (!v.ok) return void (local.value = v.error)
  const value = keepsEdit(kind, row) ? row.value : stored(kind, v.value, row)
  const typeChanged = setsType(e.key)
  if (typeChanged) emit('setType', e.key, type.value === 'auto' ? null : type.value)
  if (!typeChanged || JSON.stringify(value) !== JSON.stringify(row.value))
    emit('set', e.key, value, kind)
}

function cancel() {
  if (props.saving) return
  left = null
  close()
}

/** The problem under a row: the open edit's, or its at-rest widget's. */
const problemFor = (key: string): DsPropertySaveProblem | null =>
  rowMode(key)
    ? shown.value
    : key in atRestErrors.value
      ? { kind: 'error', text: atRestErrors.value[key]! }
      : null

/**
 * An at-rest widget committed.
 *
 * TODO: The save and its error state are shared with the open edit, so an at-rest save on another
 * row can close that edit or show its error there. Track at-rest saves apart from the edit's.
 */
function commitAtRest(row: DsPropertyRowData) {
  if (props.readonly || row.readonly) return
  const kind = kindOf(row)
  const d = atRest.value[row.key]
  const v = propertyValueOf(kind, d, row.value)
  if (!v.ok) {
    atRestErrors.value[row.key] = v.error
    return
  }
  delete atRestErrors.value[row.key]
  // A switch commits only when it is pressed.
  if (kind !== 'checkbox' && keeps(kind, d, seed(kind, row), row)) return
  const value = stored(kind, v.value, row)
  if (JSON.stringify(value) === JSON.stringify(row.value)) return
  emit('set', row.key, value, kind)
}

// A save that lands closes the edit.
watch(
  () => props.saving,
  (now, was) => {
    if (was && !now && !props.problem && !local.value) close()
  },
)

/** The browser may be showing completions for the text in `t`. */
function completes(t: HTMLElement): boolean {
  if (!(t instanceof HTMLInputElement) || !t.list) return false
  const text = t.value.toLowerCase()
  return [...t.list.querySelectorAll('option')].some((o) => o.value.toLowerCase().includes(text))
}

function onKeydown(e: KeyboardEvent) {
  if (!edit.value || isImeKeydown(e)) return
  const t = e.target as HTMLElement
  // Another row's at-rest field. Its keys are not for the open edit.
  const field = t.closest('[data-property-input]')
  const scope = editScope()
  if (field && scope && !scope.contains(field)) return e.stopPropagation()
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    cancel()
    return
  }
  e.stopPropagation()
  const chose = choosing
  choosing = (e.key === 'ArrowDown' || e.key === 'ArrowUp') && completes(t)
  if (e.key !== 'Enter' || chose) return
  if (t instanceof HTMLTextAreaElement && !(e.metaKey || e.ctrlKey)) return
  // In a list, Enter on typed text adds a pill; Enter on an empty field saves.
  if (t.closest('[data-kind="list"]') && (t as HTMLInputElement).value) return
  if (t instanceof HTMLButtonElement || t instanceof HTMLSelectElement) return
  e.preventDefault()
  commit()
}

const FOCUSABLE = 'input, textarea, button, select, [tabindex]:not([tabindex="-1"])'

function focusIn(scope: Element | null | undefined, select: boolean) {
  const mark = scope?.querySelector<HTMLElement>('[data-property-focus]')
  // A list's text field comes after its pills' Remove buttons.
  const el = mark?.matches(FOCUSABLE)
    ? mark
    : (mark?.querySelector<HTMLElement>('input, textarea') ??
      mark?.querySelector<HTMLElement>(FOCUSABLE))
  el?.focus()
  if (select && el instanceof HTMLInputElement && el.type === 'text') el.select()
}

function editScope(): Element | null | undefined {
  const e = edit.value
  if (!e) return null
  if (e.mode === 'add' || e.mode === 'text')
    return root.value?.querySelector(`[data-property-${e.mode}]`)
  return root.value?.querySelector(`[data-property-key="${CSS.escape(e.key)}"]`)
}

/** Which row and mode an edit is on, so a switch to another row moves focus. */
const editId = (e: DsPropertyEdit) => `${e.mode}:${'key' in e ? e.key : ''}`

/** The button that opens `e`. The buttons an edit replaces are drawn anew when it closes. */
function openerOf(e: DsPropertyEdit, gone: typeof left): HTMLElement | null | undefined {
  if (e.mode === 'add') return null
  if (e.mode === 'text') return root.value?.querySelector<HTMLElement>('[data-property-text-open]')
  const button = e.mode === 'value' ? 'edit' : e.mode
  const of = (key: string) =>
    root.value?.querySelector<HTMLElement>(
      `[data-property-key="${CSS.escape(key)}"] [data-property-${button}]`,
    )
  if (gone) return gone.to === null ? null : of(gone.to)
  return of(e.key)
}

watch(
  edit,
  async (e, was) => {
    const gone = left
    await nextTick()
    if (e) {
      if (!was || editId(was) !== editId(e)) focusIn(editScope(), true)
      return
    }
    const button =
      (was && openerOf(was, gone)) ??
      root.value?.querySelector<HTMLElement>('[data-property-add-open]')
    button?.focus()
  },
  { flush: 'post' },
)

// An edit the host opens before mount gets focus too.
onMounted(async () => {
  await nextTick()
  if (edit.value) focusIn(editScope(), true)
})

function setDraft(key: string, value: unknown) {
  if (rowMode(key)) {
    draft.value = value
    touched = true
    setUnreadable(false)
  } else {
    atRest.value[key] = value
    delete atRestErrors.value[key]
  }
}

/** The open edit's widget was left with text it cannot read, or reads it again. */
function setUnreadable(now: boolean) {
  unreadable = now
  if (!now && local.value === UNREADABLE) local.value = null
}

const rowMode = (key: string) => {
  const e = edit.value
  return e && e.mode !== 'add' && e.mode !== 'text' && e.key === key ? e.mode : null
}
/** The value's widget shows at rest: every kind but YAML in instant save, a checkbox when it saves on toggle. */
const atRestFor = (r: DsPropertyRowData) => {
  const k = kindOf(r)
  if (props.save === 'instant') return k !== 'yaml'
  return k === 'checkbox' && props.checkboxSave === 'immediate'
}
const editable = computed(() => !props.readonly)
const count = computed(() => props.rows.filter((r) => !r.missing).length)
const summary = computed(() => `${count.value} ${count.value === 1 ? 'field' : 'fields'}`)
const status = computed(() => (props.saving ? 'Saving…' : ''))
</script>

<template>
  <section
    ref="root"
    class="ds-pe"
    :class="{ 'ds-pe--folded': folded, 'ds-pe--readonly': readonly }"
    :aria-labelledby="`${id}-title`"
    :aria-describedby="readonly && readonlyReason ? `${id}-readonly` : undefined"
    data-property-editor
    :data-property-save-mode="save"
    @keydown="onKeydown"
    @input="choosing = false"
  >
    <component
      :is="collapsible ? 'button' : 'div'"
      :type="collapsible ? 'button' : undefined"
      class="ds-pe-head"
      :aria-expanded="collapsible ? !folded : undefined"
      data-property-fold
      @click="collapsible ? (folded = !folded) : undefined"
    >
      <UIcon
        v-if="collapsible"
        name="i-lucide-chevron-right"
        class="ds-pe-head__chev"
        :class="{ 'ds-pe-head__chev--open': !folded }"
      />
      <span :id="`${id}-title`" class="ds-pe-head__title">{{ label }}</span>
      <span v-if="folded" class="ds-pe-head__summary">{{ summary }}</span>
      <span v-if="readonly" class="ds-pe-head__ro" data-property-readonly>
        <UIcon name="i-lucide-lock" aria-hidden="true" />
        Read only
      </span>
      <span class="ds-pe-head__spacer" />
      <span v-if="!folded" class="ds-pe-head__summary" data-property-summary>{{ summary }}</span>
      <slot name="meta" />
    </component>
    <span class="sr-only" aria-live="polite">{{ status }}</span>

    <template v-if="!folded">
      <p
        v-if="readonly && readonlyReason"
        :id="`${id}-readonly`"
        class="ds-pe-reason"
        data-property-readonly-reason
      >
        {{ readonlyReason }}
      </p>
      <div v-if="$slots.status" class="ds-pe-status"><slot name="status" /></div>

      <!-- The whole block as YAML. -->
      <div v-if="edit?.mode === 'text'" class="ds-pe-textedit" data-property-text>
        <label :for="`${id}-yaml`" class="ds-pe-textedit__label">Properties as YAML</label>
        <textarea
          :id="`${id}-yaml`"
          v-model="draft as string"
          class="ds-pe-field ds-pe-field--text"
          rows="8"
          spellcheck="false"
          :readonly="saving"
          :aria-invalid="shown?.kind === 'error' ? 'true' : undefined"
          :aria-describedby="`${id}-yaml-hint${shown ? ` ${id}-problem` : ''}`"
          data-property-focus
        />
        <p :id="`${id}-yaml-hint`" class="ds-pe-textedit__hint">
          ⌘Enter saves. Escape cancels. Leave out the --- lines.
        </p>
        <div class="ds-pe-textedit__acts">
          <button
            type="button"
            class="ds-pe-btn ds-pe-btn--primary"
            :aria-disabled="saving ? 'true' : undefined"
            data-property-save
            @click="commit"
          >
            {{ saving ? 'Saving…' : 'Save' }}
          </button>
          <button
            type="button"
            class="ds-pe-btn"
            :aria-disabled="saving ? 'true' : undefined"
            @click="cancel"
          >
            Cancel
          </button>
        </div>
        <DsPropertyProblem
          v-if="shown"
          :id="`${id}-problem`"
          :problem="shown"
          @reload="emit('reload')"
        />
      </div>

      <template v-else>
        <p v-if="rows.length === 0" class="ds-pe-empty">
          <slot name="empty">No properties yet.</slot>
        </p>
        <ul v-else class="ds-pe-rows" :aria-label="label">
          <DsPropertyRow
            v-for="row in rows"
            :key="row.key"
            :row="row"
            :kind="rowMode(row.key) === 'value' ? editKindOf(row, type) : kindOf(row)"
            :mode="rowMode(row.key)"
            :at-rest="atRestFor(row)"
            :readonly="readonly"
            :saving="saving"
            :timezone="timezone"
            :suggestions="own(suggestions, row.key) ?? []"
            :types="typePicker && !row.kind ? typeItems(kindOf(row, 'auto')) : []"
            :notes="rowNotes(row)"
            :problem="problemFor(row.key)"
            :draft="rowMode(row.key) ? draft : atRest[row.key]"
            :name="rowMode(row.key) ? name : row.key"
            :type="type"
            @update:draft="setDraft(row.key, $event)"
            @update:name="name = $event"
            @update:type="pickType($event as DsPropertyKind | 'auto')"
            @open="open({ mode: $event, key: row.key })"
            @save="commit"
            @cancel="cancel"
            @reload="emit('reload')"
            @commit="commitAtRest(row)"
            @unreadable="rowMode(row.key) ? setUnreadable($event) : undefined"
          >
            <template v-if="$slots.value" #value="slot">
              <slot name="value" v-bind="slot" />
            </template>
            <template v-if="$slots.extra" #extra="slot">
              <slot name="extra" v-bind="slot" />
            </template>
            <template v-if="$slots.mark" #mark="slot"><slot name="mark" v-bind="slot" /></template>
          </DsPropertyRow>
        </ul>

        <!-- Add a property: a row of its own under the others. -->
        <div
          v-if="edit?.mode === 'add'"
          class="ds-pe-row ds-pe-row--edit ds-pe-row--add"
          data-property-add
        >
          <div class="ds-pe-row__grid">
            <span class="ds-pe-row__key">
              <UIcon name="i-lucide-plus" class="ds-pe-row__icon" aria-hidden="true" />
              <input
                v-model="name"
                type="text"
                class="ds-pe-field"
                aria-label="Property name"
                placeholder="name"
                autocomplete="off"
                spellcheck="false"
                :readonly="saving"
                :aria-invalid="shown?.kind === 'error' ? 'true' : undefined"
                data-property-focus
              />
            </span>
            <span class="ds-pe-row__val">
              <DsPropertyInput
                :model-value="draft"
                :kind="type === 'auto' ? 'text' : type"
                label="Value"
                :timezone="timezone"
                :readonly="saving"
                @update:model-value="setAddDraft"
                @unreadable="setUnreadable"
              />
              <select
                v-if="typePicker"
                :value="type"
                class="ds-pe-select"
                aria-label="Type"
                :disabled="saving"
                data-property-type
                @change="
                  pickType(($event.target as HTMLSelectElement).value as DsPropertyKind | 'auto')
                "
              >
                <option v-for="t in typeItems(autoKind)" :key="t.value" :value="t.value">
                  {{ t.label }}
                </option>
              </select>
            </span>
            <span class="ds-pe-row__mark">
              <button
                type="button"
                class="ds-pe-btn ds-pe-btn--primary"
                :aria-disabled="saving ? 'true' : undefined"
                data-property-save
                @click="commit"
              >
                {{ saving ? 'Saving…' : 'Add' }}
              </button>
              <button
                type="button"
                class="ds-pe-btn"
                :aria-disabled="saving ? 'true' : undefined"
                @click="cancel"
              >
                Cancel
              </button>
            </span>
          </div>
          <div v-if="addNotes.length" class="ds-pe-sub ds-pe-sub--notes" data-property-notes>
            <p v-for="n in addNotes" :key="n" class="ds-pe-note">
              <UIcon name="i-lucide-info" class="ds-pe-note__icon" aria-hidden="true" />
              {{ n }}
            </p>
          </div>
          <DsPropertyProblem
            v-if="shown"
            class="ds-pe-sub"
            :problem="shown"
            @reload="emit('reload')"
          />
        </div>

        <div v-if="(editable && edit?.mode !== 'add') || $slots.footer" class="ds-pe-acts">
          <template v-if="editable && edit?.mode !== 'add'">
            <button
              type="button"
              class="ds-pe-btn"
              data-property-add-open
              @click="open({ mode: 'add' })"
            >
              <UIcon name="i-lucide-plus" class="ds-pe-btn__icon" />
              Add property
            </button>
            <button
              v-if="text !== undefined"
              type="button"
              class="ds-pe-btn"
              data-property-text-open
              @click="open({ mode: 'text' })"
            >
              Edit as text
            </button>
          </template>
          <slot name="footer" />
        </div>
      </template>
    </template>
  </section>
</template>

<style>
/*
 * The `--ds-pe-*` colour defaults use `color-mix()` values over the host's tokens,
 * so the editor's colours follow the theme out of the box. The defaults sit
 * under `:where()`, so a host's own selector or an inline style on the editor
 * wins. Classes are prefixed
 * `ds-pe` and shared by `DsPropertyRow`, `DsPropertyInput` and `DsPropertyProblem`.
 */
:where(.ds-pe) {
  --ds-pe-text-body: 13px;
  --ds-pe-text: 12px;
  --ds-pe-text-small: 11px;
  --ds-pe-weight-strong: 600;
  --ds-pe-radius-group: var(--ds-radius-group);
  --ds-pe-radius-control: var(--ds-radius-control);
  --ds-pe-control-h: 22px;
  --ds-pe-bg: color-mix(in srgb, var(--ds-text-primary) 2.5%, var(--ds-bg-elevated));
  --ds-pe-border: color-mix(in srgb, var(--ds-text-primary) 7%, transparent);
  --ds-pe-rule: color-mix(in srgb, var(--ds-text-primary) 9%, transparent);
  --ds-pe-hover: color-mix(in srgb, var(--ds-text-primary) 4%, transparent);
  --ds-pe-select: color-mix(in srgb, var(--ds-accent) 12%, transparent);
  --ds-pe-field-bg: color-mix(in srgb, var(--ds-text-primary) 5%, transparent);
  --ds-pe-chip-bg: color-mix(in srgb, var(--ds-text-primary) 6%, transparent);
  --ds-pe-focus-ring: 0 0 0 3px color-mix(in srgb, var(--ds-accent) 45%, transparent);
  --ds-pe-focus-ring-inset: inset 0 0 0 3px color-mix(in srgb, var(--ds-accent) 45%, transparent);
  --ds-pe-button-bg: var(--ds-bg-control);
  --ds-pe-button-border: color-mix(in srgb, var(--ds-text-primary) 14%, transparent);
  --ds-pe-button-shadow: var(--ds-shadow-control);
}
.ds-pe {
  container: ds-pe / inline-size;
  border-radius: var(--ds-pe-radius-group);
  background: var(--ds-pe-bg);
  box-shadow: 0 0 0 0.5px var(--ds-pe-border);
  color: var(--ds-text-primary);
  font-family: var(--ds-font-sans);
  font-size: var(--ds-pe-text-body);
  transition: background-color 160ms ease-out;
}
:where(.dark) :where(.ds-pe) {
  --ds-pe-bg: color-mix(
    in srgb,
    var(--ds-text-primary) 3%,
    color-mix(in srgb, var(--ds-text-primary) 5.5%, var(--ds-bg-surface))
  );
  --ds-pe-rule: color-mix(in srgb, var(--ds-text-primary) 11%, transparent);
  --ds-pe-chip-bg: color-mix(in srgb, var(--ds-text-primary) 9%, transparent);
  --ds-pe-button-bg: color-mix(in srgb, var(--ds-text-primary) 12%, transparent);
  --ds-pe-button-border: transparent;
  --ds-pe-button-shadow: none;
  /* Lighter than light's 12%: the muted and error inks on the wash keep 4.5:1. */
  --ds-pe-select: color-mix(in srgb, var(--ds-accent) 7%, transparent);
}
.ds-pe--folded {
  background: transparent;
  box-shadow: none;
}

/* Header. */
.ds-pe-head {
  display: flex;
  width: 100%;
  min-width: 0;
  height: 30px;
  align-items: center;
  gap: 7px;
  padding: 0 12px 0 8px;
  border-radius: var(--ds-pe-radius-group);
  color: var(--ds-text-secondary);
  font-size: var(--ds-pe-text);
  text-align: left;
  cursor: default;
}
button.ds-pe-head:hover {
  background: var(--ds-pe-hover);
}
.ds-pe-head:focus-visible {
  outline: none;
  box-shadow: var(--ds-pe-focus-ring-inset);
}
.ds-pe--folded .ds-pe-head {
  border-radius: 0;
  box-shadow: inset 0 -0.5px 0 var(--ds-pe-rule);
}
.ds-pe-head__chev {
  width: 12px;
  height: 12px;
  flex: 0 0 auto;
  color: var(--ds-text-muted);
  transition: transform 160ms ease-out;
}
.ds-pe-head__chev--open {
  transform: rotate(90deg);
}
.ds-pe-head__title {
  color: var(--ds-text-primary);
  font-weight: var(--ds-pe-weight-strong);
}
.ds-pe-head__summary {
  overflow: hidden;
  color: var(--ds-text-muted);
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ds-pe-head__spacer {
  flex: 1 1 auto;
}
.ds-pe-head__ro {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
  color: var(--ds-text-secondary);
  font-size: var(--ds-pe-text-small);
  font-weight: 500;
}
.ds-pe-head__ro .iconify {
  width: 11px;
  height: 11px;
}
/* For a host's `meta` slot: a chip (a blueprint) and dim text (a line range). */
.ds-pe-chip {
  flex: 0 0 auto;
  padding: 0 7px;
  border-radius: var(--ds-radius-pill);
  background: var(--ds-pe-chip-bg);
  color: var(--ds-text-secondary);
  font-size: var(--ds-pe-text-small);
  line-height: 18px;
}
.ds-pe-dim {
  flex: 0 0 auto;
  color: var(--ds-text-dim);
  font-size: var(--ds-pe-text-small);
  font-variant-numeric: tabular-nums;
}
.ds-pe-reason,
.ds-pe-status,
.ds-pe-empty {
  margin: 0;
  padding: 0 12px 6px 30px;
  color: var(--ds-text-secondary);
  font-size: var(--ds-pe-text-small);
}
.ds-pe-empty {
  padding-bottom: 8px;
  color: var(--ds-text-muted);
  font-size: var(--ds-pe-text);
}

/* Rows. */
.ds-pe-rows {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0 0 6px;
  list-style: none;
}
.ds-pe-row + .ds-pe-row {
  box-shadow: inset 0 0.5px 0 var(--ds-pe-rule);
}
.ds-pe-row__grid {
  display: grid;
  min-height: 28px;
  grid-template-columns: 132px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 0 12px 0 10px;
}
.ds-pe-row:not(.ds-pe-row--edit, .ds-pe-row--locked):hover {
  background: var(--ds-pe-hover);
}
.ds-pe-row--edit {
  background: var(--ds-pe-select);
}
.ds-pe-row--edit > .ds-pe-row__grid {
  min-height: 34px;
  padding-block: 3px;
}
.ds-pe-row__key {
  display: inline-flex;
  min-width: 0;
  align-items: center;
  gap: 7px;
  overflow: hidden;
  color: var(--ds-text-secondary);
  white-space: nowrap;
}
.ds-pe-row__name {
  overflow: hidden;
  text-overflow: ellipsis;
}
.ds-pe-row__icon {
  width: 13px;
  height: 13px;
  flex: 0 0 auto;
  color: var(--ds-text-muted);
}
.ds-pe-row__lock {
  display: inline-flex;
  flex: 0 0 auto;
  color: var(--ds-text-muted);
}
.ds-pe-row__lock .iconify {
  width: 11px;
  height: 11px;
}
.ds-pe-row__val {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 8px;
}
.ds-pe-row__value {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 8px;
  overflow: hidden;
  white-space: nowrap;
}
.ds-pe-mono {
  overflow: hidden;
  font-family: var(--ds-font-mono);
  font-size: var(--ds-pe-text);
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ds-pe-ghost {
  color: var(--ds-text-dim);
  font-size: var(--ds-pe-text);
  font-style: italic;
}
.ds-pe-row--missing .ds-pe-row__key {
  color: var(--ds-text-muted);
}
.ds-pe-row--missing:not(.ds-pe-row--edit) .ds-pe-row__val {
  align-self: stretch;
  margin: 4px 0;
  padding: 0 8px;
  border: 0.5px dashed color-mix(in srgb, var(--ds-text-primary) 22%, transparent);
  border-radius: var(--ds-pe-radius-control);
}
.ds-pe-row__kind,
.ds-pe-row__was,
.ds-pe-row__label {
  flex: 0 0 auto;
  color: var(--ds-text-muted);
  font-size: var(--ds-pe-text-small);
  white-space: nowrap;
}
.ds-pe-row__label {
  color: var(--ds-text-dim);
}
.ds-pe-row__ask {
  color: var(--ds-text-primary);
}
.ds-pe-row__mark {
  display: inline-flex;
  min-width: 10px;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}
.ds-pe-row__tools {
  display: inline-flex;
  gap: 1px;
  opacity: 0;
  transition: opacity 120ms ease-out;
}
.ds-pe-row:hover .ds-pe-row__tools,
.ds-pe-row:focus-within .ds-pe-row__tools {
  opacity: 1;
}
/* 24px: the least target size of WCAG 2.5.8. */
.ds-pe-tool {
  display: inline-flex;
  width: 24px;
  height: 24px;
  align-items: center;
  justify-content: center;
  border-radius: var(--ds-pe-radius-control);
  color: var(--ds-text-muted);
}
.ds-pe-tool:hover {
  background: var(--ds-pe-hover);
  color: var(--ds-text-primary);
}
.ds-pe-tool:focus-visible {
  outline: none;
  box-shadow: var(--ds-pe-focus-ring);
}
.ds-pe-tool .iconify {
  width: 13px;
  height: 13px;
}
.ds-pe-sub {
  margin: 0;
  padding: 0 12px 8px 30px;
  font-size: var(--ds-pe-text-small);
}
.ds-pe-sub--hint {
  color: var(--ds-text-muted);
}
.ds-pe-sub--notes {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ds-pe-note {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  color: var(--ds-text-secondary);
}
.ds-pe-note__icon {
  width: 12px;
  height: 12px;
  flex: 0 0 auto;
  color: var(--ds-text-muted);
}

/* Fields. */
.ds-pe-input {
  display: flex;
  min-width: 0;
  flex: 1 1 auto;
  flex-direction: column;
}
.ds-pe-field {
  width: 100%;
  min-width: 0;
  height: 24px;
  padding: 0 7px;
  border: 0;
  border-radius: var(--ds-pe-radius-control);
  background: var(--ds-pe-field-bg);
  box-shadow: 0 0 0 0.5px var(--ds-pe-border);
  color: var(--ds-text-primary);
  font-family: var(--ds-font-mono);
  font-size: var(--ds-pe-text);
}
.ds-pe-field:focus-visible,
.ds-pe-select:focus-visible {
  outline: none;
  box-shadow: var(--ds-pe-focus-ring);
}
.ds-pe-field--num {
  width: 9em;
}
.ds-pe-field--date {
  width: 11em;
}
.ds-pe-field--text {
  height: auto;
  min-height: 120px;
  padding: 8px 10px;
  resize: vertical;
}
.ds-pe-select {
  flex: 0 0 auto;
  height: var(--ds-pe-control-h);
  padding: 0 4px 0 6px;
  border: 0.5px solid var(--ds-pe-button-border);
  border-radius: var(--ds-pe-radius-control);
  background: var(--ds-pe-button-bg);
  box-shadow: var(--ds-pe-button-shadow);
  color: var(--ds-text-primary);
  font-size: var(--ds-pe-text-small);
}
.ds-pe-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.ds-pe-switch__text {
  color: var(--ds-text-secondary);
  font-family: var(--ds-font-mono);
  font-size: var(--ds-pe-text);
}

/* Buttons. */
.ds-pe-btn {
  display: inline-flex;
  height: var(--ds-pe-control-h);
  flex: 0 0 auto;
  align-items: center;
  gap: 5px;
  padding: 0 10px;
  border: 0.5px solid var(--ds-pe-button-border);
  border-radius: var(--ds-pe-radius-control);
  background: var(--ds-pe-button-bg);
  box-shadow: var(--ds-pe-button-shadow);
  color: var(--ds-text-primary);
  font: inherit;
  font-size: var(--ds-pe-text-body);
  font-weight: 450;
  white-space: nowrap;
  cursor: default;
}
.ds-pe-btn:focus-visible {
  outline: none;
  box-shadow: var(--ds-pe-focus-ring);
}
.ds-pe-btn--primary {
  border-color: transparent;
  background: var(--ds-accent);
  color: var(--ds-accent-fg);
  font-weight: 500;
}
.ds-pe-btn--primary:hover {
  background: var(--ds-accent-hover);
}
/* Solid, as a danger action is everywhere else: the error ink on a raised button misses
   4.5:1 in dark. */
.ds-pe-btn--danger {
  border-color: transparent;
  background: var(--ds-status-error);
  color: var(--ds-status-error-fg);
  font-weight: 500;
}
.ds-pe-btn--danger:hover {
  background: var(--ds-status-error-hover);
}
.ds-pe-btn[aria-disabled='true'] {
  opacity: 0.5;
}
.ds-pe-btn__icon {
  width: 12px;
  height: 12px;
}
.ds-pe-acts {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
  padding: 2px 12px 10px 30px;
}

/* Edit as text. */
.ds-pe-textedit {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 12px 10px 30px;
  background: var(--ds-pe-select);
}
.ds-pe-textedit__label,
.ds-pe-textedit__hint {
  margin: 0;
  color: var(--ds-text-secondary);
  font-size: var(--ds-pe-text-small);
}
.ds-pe-textedit__hint {
  color: var(--ds-text-muted);
}
.ds-pe-textedit__acts {
  display: flex;
  gap: 6px;
}

/* A save's problem. */
.ds-pe-problem {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  margin: 0;
  color: var(--ds-text-secondary);
  font-size: var(--ds-pe-text);
}
.ds-pe-problem--error {
  color: var(--ds-status-error-ink);
}
.ds-pe-problem__icon {
  width: 13px;
  height: 13px;
  flex: 0 0 auto;
}
.ds-pe-problem--conflict .ds-pe-problem__icon {
  color: var(--ds-status-warning-ink);
}

@media (prefers-reduced-motion: reduce) {
  .ds-pe,
  .ds-pe-head__chev,
  .ds-pe-row__tools {
    transition: none;
  }
}
@container ds-pe (max-width: 560px) {
  .ds-pe-row__grid {
    grid-template-columns: 104px minmax(0, 1fr) auto;
  }
}

/* A finger cannot hover, and needs 44px. */
@media (pointer: coarse) {
  .ds-pe-head {
    height: 44px;
  }
  .ds-pe-row__grid {
    min-height: 44px;
  }
  .ds-pe-row__tools {
    opacity: 1;
  }
  .ds-pe-tool {
    width: 36px;
    height: 44px;
  }
  .ds-pe-btn {
    min-height: 44px;
  }
}
</style>
