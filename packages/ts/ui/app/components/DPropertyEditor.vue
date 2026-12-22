<script setup lang="ts">
// `DPropertyEditor` — a note's frontmatter as editable rows, shared by Notes
// and Polish. Presentational: it shows rows, holds the draft of the one open
// edit, and emits what the person asked for. The host saves. Notes writes
// the whole block; Polish writes a batch with Undo, git and an etag.
//
// The look is Polish's properties header: a collapsible "Properties" bar with
// the field count, rows split by hairlines, monospace values, row tools on
// hover or focus, and bordered "Add property" and "Edit as text" buttons.
// Surfaces, borders, sizes and focus rings come from the `--dpe-*` tokens
// defined below; text, accent and status colours read `--d-*` directly. A
// host may point the `--dpe-*` tokens at its own, as the Polish story
// `Polish/Note/Shared property editor` does with `--polish-*`.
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
// `set`. A blueprint's type wins over the vault type in notes it matches.
//
// Dates keep the form the note wrote them in. A new one takes `dateFormat`,
// else `YYYY-MM-DD`, or local time with no zone for a date and time.
// `DDateTimeInput`'s UTC output is written as is only with `writeUtc`.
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
// shortcuts do not fire. After an edit closes, focus returns to the control
// that opened it.
//
// Consumes: DPropertyRow, DPropertyInput, DPropertyProblem, propertyKind,
// propertyDraft, propertyDate, `--d-*` tokens.
import { computed, nextTick, onMounted, ref, useId, watch } from 'vue'

import DPropertyInput from './DPropertyInput.vue'
import DPropertyProblem from './DPropertyProblem.vue'
import DPropertyRow, { type DPropertyRowData, type DPropertyRowMode } from './DPropertyRow.vue'
import {
  formatPropertyDate,
  formatPropertyDateTime,
  propertyDateTimePattern,
  propertyDateTimeToIso,
  PROPERTY_DATE_FALLBACK,
  PROPERTY_DATETIME_FALLBACK,
  type DPropertyDateFormats,
} from '../utils/propertyDate'
import { propertyDraftOf, propertyValueOf } from '../utils/propertyDraft'
import {
  inferPropertyKind,
  inferPropertyKindFromText,
  PROPERTY_DATE_RE,
  PROPERTY_KIND_LABEL,
  propertyFenceLine,
  type DPropertyKind,
} from '../utils/propertyKind'

/** The open edit. A `draft` seeds it, e.g. to restore what was typed. */
export type DPropertyEdit =
  | {
      mode: DPropertyRowMode
      key: string
      draft?: unknown
      name?: string
      type?: DPropertyKind | 'auto'
    }
  | { mode: 'add'; name?: string; kind?: DPropertyKind | 'auto'; draft?: unknown }
  | { mode: 'text'; draft?: string }

export interface DPropertySaveProblem {
  kind: 'conflict' | 'error'
  text: string
}

const props = withDefaults(
  defineProps<{
    rows: DPropertyRowData[]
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
    problem?: DPropertySaveProblem | null
    /** The whole block as YAML. Without it there is no "Edit as text". */
    text?: string
    /** The type of each key across the vault, where one is set. */
    vaultTypes?: Record<string, DPropertyKind>
    /** Show the type picker on a value edit and on add. */
    typePicker?: boolean
    timezone?: string
    /** Patterns for a new date or date and time. */
    dateFormat?: DPropertyDateFormats
    /** Write `DDateTimeInput`'s ISO UTC value as is, rather than in the note's form. */
    writeUtc?: boolean
    /** List completions by key. */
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
    timezone: 'UTC',
    dateFormat: () => ({}),
    writeUtc: false,
    suggestions: () => ({}),
    collapsible: true,
    label: 'Properties',
  },
)

const edit = defineModel<DPropertyEdit | null>('edit', { default: null })
const folded = defineModel<boolean>('folded', { default: false })

const emit = defineEmits<{
  /** A value changed. A `yaml` value is its YAML source. */
  set: [key: string, value: unknown, kind: DPropertyKind]
  /** A key's type, for every note in the vault. `null` clears it. */
  setType: [key: string, kind: DPropertyKind | null]
  rename: [from: string, to: string]
  delete: [key: string]
  add: [key: string, value: unknown, kind: DPropertyKind]
  /** The whole block, replaced by this YAML. */
  text: [yaml: string]
  /** After a conflict: read the note again. */
  reload: []
}>()

const id = useId()
const root = ref<HTMLElement | null>(null)
const KINDS = Object.keys(PROPERTY_KIND_LABEL) as DPropertyKind[]
const kindName = (k: DPropertyKind) => PROPERTY_KIND_LABEL[k]

const rowOf = (key: string) => props.rows.find((r) => r.key === key)
const vaultType = (key: string): DPropertyKind | 'auto' => props.vaultTypes[key] ?? 'auto'
/** A row's kind: its own, its blueprint's, the vault's, then its value's. */
const kindOf = (r: DPropertyRowData, type: DPropertyKind | 'auto' = vaultType(r.key)) =>
  r.kind ?? r.blueprintKind?.kind ?? (type === 'auto' ? inferPropertyKind(r.value) : type)

/**
 * The kind an open value edit shows: the row's own `kind`, then a type picked
 * here that differs from the vault's, then `kindOf` with the picked type.
 */
const editKindOf = (r: DPropertyRowData, picked: DPropertyKind | 'auto') =>
  r.kind ?? (picked !== 'auto' && picked !== vaultType(r.key) ? picked : kindOf(r, picked))

/** The draft a widget starts from. A date and time becomes the instant `DDateTimeInput` reads. */
function seed(kind: DPropertyKind, r: DPropertyRowData | undefined): unknown {
  if (kind === 'datetime' && typeof r?.value === 'string') {
    // A day alone reads as midnight, so a type change from Date keeps the day.
    const text = PROPERTY_DATE_RE.test(r.value) ? `${r.value}T00:00` : r.value
    return propertyDateTimeToIso(text, props.timezone) ?? ''
  }
  return propertyDraftOf(kind, r?.value ?? null, r?.source)
}

/** A date or date and time in the form it is written: the note's own, else the host's. */
function stored(kind: DPropertyKind, value: unknown, r?: DPropertyRowData): unknown {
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

const draft = ref<unknown>('')
const name = ref('')
const type = ref<DPropertyKind | 'auto'>('auto')
/** The add row's type was picked by hand, so a typed name does not reset it. */
let typePicked = false
/** A problem the editor finds itself, before anything is emitted. */
const local = ref<string | null>(null)

/** Each row's at-rest widget keeps its own draft. */
const atRest = ref<Record<string, unknown>>({})
/** Why an at-rest widget's last commit did not save, by key. */
const atRestErrors = ref<Record<string, string>>({})
/** What each at-rest draft was seeded from, so only a changed row is re-seeded. */
let seededFrom = new Map<string, string>()
watch(
  () => [props.rows, props.vaultTypes, props.timezone] as const,
  ([rows]) => {
    const next: Record<string, unknown> = {}
    const errors: Record<string, string> = {}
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
    if (!e) return
    if (e.mode === 'text') {
      draft.value = e.draft ?? props.text ?? ''
    } else if (e.mode === 'add') {
      name.value = e.name ?? ''
      typePicked = !!e.kind
      type.value = e.kind ?? vaultType(name.value)
      draft.value = e.draft ?? propertyDraftOf(type.value === 'auto' ? 'text' : type.value, null)
    } else {
      const row = rowOf(e.key)
      name.value = e.name ?? e.key
      type.value = e.type ?? vaultType(e.key)
      draft.value = e.draft ?? (row ? seed(editKindOf(row, type.value), row) : '')
    }
  },
  { immediate: true },
)

/** A new type re-seeds the open value edit, or the add row's empty value. */
function pickType(next: DPropertyKind | 'auto') {
  const e = edit.value
  type.value = next
  if (e?.mode === 'add') {
    typePicked = true
    draft.value = propertyDraftOf(next === 'auto' ? 'text' : next, null)
  } else if (e?.mode === 'value') {
    const row = rowOf(e.key)
    if (row) draft.value = seed(editKindOf(row, next), row)
  }
}

watch(name, (n) => {
  if (edit.value?.mode === 'add' && !typePicked) type.value = vaultType(n.trim())
})

/** The add row's kind: the picked type, else what the typed text reads as. */
const addKind = computed<DPropertyKind>(() =>
  type.value === 'auto' ? inferPropertyKindFromText(String(draft.value ?? '')) : type.value,
)

/** The picker's choices; Auto names what the value reads as. */
function typeItems(auto: DPropertyKind) {
  return [
    { label: `Auto (${kindName(auto)})`, value: 'auto' },
    ...KINDS.map((k) => ({ label: kindName(k), value: k })),
  ]
}

/** What a type choice does, for the lines under the open edit. */
function typeNotes(key: string, row?: DPropertyRowData): string[] {
  const out: string[] = []
  const was = vaultType(key)
  const k = key || 'this property'
  if (type.value !== was) {
    out.push(
      type.value === 'auto'
        ? `Clears the type of ${k} in every note. Each value then decides.`
        : `Sets ${k} to ${kindName(type.value)} in every note.`,
    )
  } else if (was !== 'auto') {
    out.push(`${k} is ${kindName(was)} in every note.`)
  }
  if (row?.blueprintKind) {
    const b = row.blueprintKind
    const picked = type.value !== 'auto' && type.value !== was && type.value !== b.kind
    out.push(
      picked
        ? `The ${b.name} blueprint makes ${k} ${kindName(b.kind)} in notes it matches. The type you picked is used while you edit; the blueprint wins when the note is shown.`
        : `The ${b.name} blueprint makes ${k} ${kindName(b.kind)} in notes it matches. That wins over the vault type here.`,
    )
  }
  return out
}

/** How a date and time will be written, while one is being edited. */
function savesAs(kind: DPropertyKind, row?: DPropertyRowData): string[] {
  if (kind !== 'datetime' || typeof draft.value !== 'string' || !draft.value) return []
  return [`Saves as ${String(stored(kind, draft.value, row))}`]
}

const rowNotes = (row: DPropertyRowData) => {
  const e = edit.value
  if (e?.mode !== 'value' || e.key !== row.key) return []
  const kind = editKindOf(row, type.value)
  return [...(props.typePicker ? typeNotes(row.key, row) : []), ...savesAs(kind, row)]
}
const addNotes = computed(() => {
  const out = props.typePicker && type.value !== 'auto' ? typeNotes(name.value.trim()) : []
  if (type.value === 'auto' && String(draft.value ?? '').trim())
    out.push(`Reads as ${kindName(addKind.value)}.`)
  return out
})

/** The problem to show: the editor's own first, then the host's. */
const shown = computed<DPropertySaveProblem | null>(() =>
  local.value ? { kind: 'error', text: local.value } : props.problem,
)

/** The control focus goes back to when the edit closes. */
let opener: HTMLElement | null = null

function open(e: DPropertyEdit) {
  if (props.saving) return
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  edit.value = e
}

function close() {
  edit.value = null
}

function nameProblem(next: string, from?: string): string | null {
  if (!next) return 'A property needs a name.'
  if (next !== from && rowOf(next) && !rowOf(next)?.missing) return `${next} is already a property.`
  return null
}

function commit() {
  const e = edit.value
  if (!e || props.saving) return
  local.value = null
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
    emit('delete', e.key)
    return
  }
  if (e.mode === 'rename') {
    const next = name.value.trim()
    if (next === e.key) return close()
    local.value = nameProblem(next, e.key)
    if (!local.value) emit('rename', e.key, next)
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
      : kind === 'list'
        ? text
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : kind === 'checkbox'
          ? text.trim() === 'true'
          : kind === 'date' || kind === 'datetime'
            ? text.trim()
            : draft.value
    const v = propertyValueOf(kind, d)
    if (!v.ok) return void (local.value = v.error)
    if (props.typePicker && type.value !== vaultType(key))
      emit('setType', key, type.value === 'auto' ? null : type.value)
    // Under Auto, date-and-time text is already in the form the person wrote. Only a
    // picked type holds the ISO instant that `stored` converts.
    emit('add', key, isAuto && kind === 'datetime' ? v.value : stored(kind, v.value), kind)
    return
  }
  const row = rowOf(e.key)
  if (!row) return
  const kind = editKindOf(row, type.value)
  const v = propertyValueOf(kind, draft.value)
  if (!v.ok) return void (local.value = v.error)
  const value = stored(kind, v.value, row)
  const typeChanged = props.typePicker && type.value !== vaultType(e.key)
  if (typeChanged) emit('setType', e.key, type.value === 'auto' ? null : type.value)
  if (!typeChanged || JSON.stringify(value) !== JSON.stringify(row.value))
    emit('set', e.key, value, kind)
}

function cancel() {
  if (!props.saving) close()
}

/** The problem under a row: the open edit's, or its at-rest widget's. */
const problemFor = (key: string): DPropertySaveProblem | null =>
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
function commitAtRest(row: DPropertyRowData) {
  const kind = kindOf(row)
  const v = propertyValueOf(kind, atRest.value[row.key])
  if (!v.ok) {
    atRestErrors.value[row.key] = v.error
    return
  }
  delete atRestErrors.value[row.key]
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

// TODO: With an edit open on one row, Enter or Escape in another row's at-rest field reaches this
// handler and saves or cancels that edit. Act only on keys from inside the edit's own scope.
function onKeydown(e: KeyboardEvent) {
  if (!edit.value || e.isComposing) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    cancel()
    return
  }
  e.stopPropagation()
  if (e.key !== 'Enter') return
  const t = e.target as HTMLElement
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
  const el = mark?.matches(FOCUSABLE) ? mark : mark?.querySelector<HTMLElement>(FOCUSABLE)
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
const editId = (e: DPropertyEdit) => `${e.mode}:${'key' in e ? e.key : ''}`

watch(
  edit,
  async (e, was) => {
    await nextTick()
    if (e) {
      if (!was || editId(was) !== editId(e)) focusIn(editScope(), true)
      return
    }
    if (opener?.isConnected) opener.focus()
    else root.value?.querySelector<HTMLElement>('[data-property-add-open]')?.focus()
    opener = null
  },
  { flush: 'post' },
)

// An edit the host opens before mount gets focus too.
onMounted(async () => {
  await nextTick()
  if (edit.value) focusIn(editScope(), true)
})

function setDraft(key: string, value: unknown) {
  if (rowMode(key)) draft.value = value
  else {
    atRest.value[key] = value
    delete atRestErrors.value[key]
  }
}

const rowMode = (key: string) => {
  const e = edit.value
  return e && e.mode !== 'add' && e.mode !== 'text' && e.key === key ? e.mode : null
}
/** The value's widget shows at rest: every kind but YAML in instant save, a checkbox when it saves on toggle. */
const atRestFor = (r: DPropertyRowData) => {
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
    class="dpe"
    :class="{ 'dpe--folded': folded, 'dpe--readonly': readonly }"
    :aria-labelledby="`${id}-title`"
    :aria-describedby="readonly && readonlyReason ? `${id}-readonly` : undefined"
    data-property-editor
    :data-property-save-mode="save"
    @keydown="onKeydown"
  >
    <component
      :is="collapsible ? 'button' : 'div'"
      :type="collapsible ? 'button' : undefined"
      class="dpe-head"
      :aria-expanded="collapsible ? !folded : undefined"
      data-property-fold
      @click="collapsible ? (folded = !folded) : undefined"
    >
      <UIcon
        v-if="collapsible"
        name="i-lucide-chevron-right"
        class="dpe-head__chev"
        :class="{ 'dpe-head__chev--open': !folded }"
      />
      <span :id="`${id}-title`" class="dpe-head__title">{{ label }}</span>
      <span v-if="folded" class="dpe-head__summary">{{ summary }}</span>
      <span v-if="readonly" class="dpe-head__ro" data-property-readonly>
        <UIcon name="i-lucide-lock" aria-hidden="true" />
        Read only
      </span>
      <span class="dpe-head__spacer" />
      <span v-if="!folded" class="dpe-head__summary" data-property-summary>{{ summary }}</span>
      <slot name="meta" />
    </component>
    <span class="sr-only" aria-live="polite">{{ status }}</span>

    <template v-if="!folded">
      <p
        v-if="readonly && readonlyReason"
        :id="`${id}-readonly`"
        class="dpe-reason"
        data-property-readonly-reason
      >
        {{ readonlyReason }}
      </p>
      <div v-if="$slots.status" class="dpe-status"><slot name="status" /></div>

      <!-- The whole block as YAML. -->
      <div v-if="edit?.mode === 'text'" class="dpe-textedit" data-property-text>
        <label :for="`${id}-yaml`" class="dpe-textedit__label">Properties as YAML</label>
        <textarea
          :id="`${id}-yaml`"
          v-model="draft as string"
          class="dpe-field dpe-field--text"
          rows="8"
          spellcheck="false"
          :readonly="saving"
          :aria-invalid="shown?.kind === 'error' ? 'true' : undefined"
          :aria-describedby="`${id}-yaml-hint${shown ? ` ${id}-problem` : ''}`"
          data-property-focus
        />
        <p :id="`${id}-yaml-hint`" class="dpe-textedit__hint">
          ⌘Enter saves. Escape cancels. Leave out the --- lines.
        </p>
        <div class="dpe-textedit__acts">
          <button
            type="button"
            class="dpe-btn dpe-btn--primary"
            :aria-disabled="saving ? 'true' : undefined"
            data-property-save
            @click="commit"
          >
            {{ saving ? 'Saving…' : 'Save' }}
          </button>
          <button
            type="button"
            class="dpe-btn"
            :aria-disabled="saving ? 'true' : undefined"
            @click="cancel"
          >
            Cancel
          </button>
        </div>
        <DPropertyProblem
          v-if="shown"
          :id="`${id}-problem`"
          :problem="shown"
          @reload="emit('reload')"
        />
      </div>

      <template v-else>
        <p v-if="rows.length === 0" class="dpe-empty">
          <slot name="empty">No properties yet.</slot>
        </p>
        <ul v-else class="dpe-rows" :aria-label="label">
          <DPropertyRow
            v-for="row in rows"
            :key="row.key"
            :row="row"
            :kind="rowMode(row.key) === 'value' ? editKindOf(row, type) : kindOf(row)"
            :mode="rowMode(row.key)"
            :at-rest="atRestFor(row)"
            :readonly="readonly"
            :saving="saving"
            :timezone="timezone"
            :suggestions="suggestions[row.key] ?? []"
            :types="typePicker && !row.kind ? typeItems(kindOf(row, 'auto')) : []"
            :notes="rowNotes(row)"
            :problem="problemFor(row.key)"
            :draft="rowMode(row.key) ? draft : atRest[row.key]"
            :name="rowMode(row.key) ? name : row.key"
            :type="type"
            @update:draft="setDraft(row.key, $event)"
            @update:name="name = $event"
            @update:type="pickType($event as DPropertyKind | 'auto')"
            @open="open({ mode: $event, key: row.key })"
            @save="commit"
            @cancel="cancel"
            @reload="emit('reload')"
            @commit="commitAtRest(row)"
          >
            <template v-if="$slots.value" #value="slot">
              <slot name="value" v-bind="slot" />
            </template>
            <template v-if="$slots.extra" #extra="slot">
              <slot name="extra" v-bind="slot" />
            </template>
            <template v-if="$slots.mark" #mark="slot"><slot name="mark" v-bind="slot" /></template>
          </DPropertyRow>
        </ul>

        <!-- Add a property: a row of its own under the others. -->
        <div
          v-if="edit?.mode === 'add'"
          class="dpe-row dpe-row--edit dpe-row--add"
          data-property-add
        >
          <div class="dpe-row__grid">
            <span class="dpe-row__key">
              <UIcon name="i-lucide-plus" class="dpe-row__icon" aria-hidden="true" />
              <input
                v-model="name"
                type="text"
                class="dpe-field"
                aria-label="Property name"
                placeholder="name"
                autocomplete="off"
                spellcheck="false"
                :readonly="saving"
                :aria-invalid="shown?.kind === 'error' ? 'true' : undefined"
                data-property-focus
              />
            </span>
            <span class="dpe-row__val">
              <DPropertyInput
                v-model="draft"
                :kind="type === 'auto' ? 'text' : type"
                label="Value"
                :timezone="timezone"
                :readonly="saving"
              />
              <select
                v-if="typePicker"
                :value="type"
                class="dpe-select"
                aria-label="Type"
                :disabled="saving"
                data-property-type
                @change="
                  pickType(($event.target as HTMLSelectElement).value as DPropertyKind | 'auto')
                "
              >
                <option v-for="t in typeItems(addKind)" :key="t.value" :value="t.value">
                  {{ t.label }}
                </option>
              </select>
            </span>
            <span class="dpe-row__mark">
              <button
                type="button"
                class="dpe-btn dpe-btn--primary"
                :aria-disabled="saving ? 'true' : undefined"
                data-property-save
                @click="commit"
              >
                {{ saving ? 'Saving…' : 'Add' }}
              </button>
              <button
                type="button"
                class="dpe-btn"
                :aria-disabled="saving ? 'true' : undefined"
                @click="cancel"
              >
                Cancel
              </button>
            </span>
          </div>
          <div v-if="addNotes.length" class="dpe-sub dpe-sub--notes" data-property-notes>
            <p v-for="n in addNotes" :key="n" class="dpe-note">
              <UIcon name="i-lucide-info" class="dpe-note__icon" aria-hidden="true" />
              {{ n }}
            </p>
          </div>
          <DPropertyProblem
            v-if="shown"
            class="dpe-sub"
            :problem="shown"
            @reload="emit('reload')"
          />
        </div>

        <div v-if="(editable && edit?.mode !== 'add') || $slots.footer" class="dpe-acts">
          <template v-if="editable && edit?.mode !== 'add'">
            <button
              type="button"
              class="dpe-btn"
              data-property-add-open
              @click="open({ mode: 'add' })"
            >
              <UIcon name="i-lucide-plus" class="dpe-btn__icon" />
              Add property
            </button>
            <button
              v-if="text !== undefined"
              type="button"
              class="dpe-btn"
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
 * The `--dpe-*` colour defaults use the same `color-mix()` values as Polish's
 * theme, so the editor's colours match Polish out of the box. The defaults sit
 * under `:where()`, so a host's own selector or an inline style on the editor
 * wins. Classes are prefixed
 * `dpe` and shared by `DPropertyRow`, `DPropertyInput` and `DPropertyProblem`.
 */
:where(.dpe) {
  --dpe-text-body: 13px;
  --dpe-text: 12px;
  --dpe-text-small: 11px;
  --dpe-weight-strong: 600;
  --dpe-radius-group: var(--d-radius-group);
  --dpe-radius-control: var(--d-radius-control);
  --dpe-control-h: 22px;
  --dpe-bg: color-mix(in srgb, var(--d-text-primary) 2.5%, var(--d-bg-elevated));
  --dpe-border: color-mix(in srgb, var(--d-text-primary) 7%, transparent);
  --dpe-rule: color-mix(in srgb, var(--d-text-primary) 9%, transparent);
  --dpe-hover: color-mix(in srgb, var(--d-text-primary) 4%, transparent);
  --dpe-select: color-mix(in srgb, var(--d-accent) 12%, transparent);
  --dpe-field-bg: color-mix(in srgb, var(--d-text-primary) 5%, transparent);
  --dpe-chip-bg: color-mix(in srgb, var(--d-text-primary) 6%, transparent);
  --dpe-focus-ring: 0 0 0 3px color-mix(in srgb, var(--d-accent) 45%, transparent);
  --dpe-focus-ring-inset: inset 0 0 0 3px color-mix(in srgb, var(--d-accent) 45%, transparent);
  --dpe-button-bg: var(--d-bg-control);
  --dpe-button-border: color-mix(in srgb, var(--d-text-primary) 14%, transparent);
  --dpe-button-shadow: var(--d-shadow-control);
}
.dpe {
  container: dpe / inline-size;
  border-radius: var(--dpe-radius-group);
  background: var(--dpe-bg);
  box-shadow: 0 0 0 0.5px var(--dpe-border);
  color: var(--d-text-primary);
  font-family: var(--d-font-sans);
  font-size: var(--dpe-text-body);
  transition: background-color 160ms ease-out;
}
:where(.dark) :where(.dpe) {
  --dpe-bg: color-mix(
    in srgb,
    var(--d-text-primary) 3%,
    color-mix(in srgb, var(--d-text-primary) 5.5%, var(--d-bg-surface))
  );
  --dpe-rule: color-mix(in srgb, var(--d-text-primary) 11%, transparent);
  --dpe-chip-bg: color-mix(in srgb, var(--d-text-primary) 9%, transparent);
  --dpe-button-bg: color-mix(in srgb, var(--d-text-primary) 12%, transparent);
  --dpe-button-border: transparent;
  --dpe-button-shadow: none;
  /* Lighter than light's 12%: the muted and error inks on the wash keep 4.5:1. */
  --dpe-select: color-mix(in srgb, var(--d-accent) 7%, transparent);
}
.dpe--folded {
  background: transparent;
  box-shadow: none;
}

/* Header. */
.dpe-head {
  display: flex;
  width: 100%;
  min-width: 0;
  height: 30px;
  align-items: center;
  gap: 7px;
  padding: 0 12px 0 8px;
  border-radius: var(--dpe-radius-group);
  color: var(--d-text-secondary);
  font-size: var(--dpe-text);
  text-align: left;
  cursor: default;
}
button.dpe-head:hover {
  background: var(--dpe-hover);
}
.dpe-head:focus-visible {
  outline: none;
  box-shadow: var(--dpe-focus-ring-inset);
}
.dpe--folded .dpe-head {
  border-radius: 0;
  box-shadow: inset 0 -0.5px 0 var(--dpe-rule);
}
.dpe-head__chev {
  width: 12px;
  height: 12px;
  flex: 0 0 auto;
  color: var(--d-text-muted);
  transition: transform 160ms ease-out;
}
.dpe-head__chev--open {
  transform: rotate(90deg);
}
.dpe-head__title {
  color: var(--d-text-primary);
  font-weight: var(--dpe-weight-strong);
}
.dpe-head__summary {
  overflow: hidden;
  color: var(--d-text-muted);
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dpe-head__spacer {
  flex: 1 1 auto;
}
.dpe-head__ro {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
  color: var(--d-text-secondary);
  font-size: var(--dpe-text-small);
  font-weight: 500;
}
.dpe-head__ro .iconify {
  width: 11px;
  height: 11px;
}
/* For a host's `meta` slot: a chip (a blueprint) and dim text (a line range). */
.dpe-chip {
  flex: 0 0 auto;
  padding: 0 7px;
  border-radius: var(--d-radius-pill);
  background: var(--dpe-chip-bg);
  color: var(--d-text-secondary);
  font-size: var(--dpe-text-small);
  line-height: 18px;
}
.dpe-dim {
  flex: 0 0 auto;
  color: var(--d-text-dim);
  font-size: var(--dpe-text-small);
  font-variant-numeric: tabular-nums;
}
.dpe-reason,
.dpe-status,
.dpe-empty {
  margin: 0;
  padding: 0 12px 6px 30px;
  color: var(--d-text-secondary);
  font-size: var(--dpe-text-small);
}
.dpe-empty {
  padding-bottom: 8px;
  color: var(--d-text-muted);
  font-size: var(--dpe-text);
}

/* Rows. */
.dpe-rows {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0 0 6px;
  list-style: none;
}
.dpe-row + .dpe-row {
  box-shadow: inset 0 0.5px 0 var(--dpe-rule);
}
.dpe-row__grid {
  display: grid;
  min-height: 28px;
  grid-template-columns: 132px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 0 12px 0 10px;
}
.dpe-row:not(.dpe-row--edit, .dpe-row--locked):hover {
  background: var(--dpe-hover);
}
.dpe-row--edit {
  background: var(--dpe-select);
}
.dpe-row--edit > .dpe-row__grid {
  min-height: 34px;
  padding-block: 3px;
}
.dpe-row__key {
  display: inline-flex;
  min-width: 0;
  align-items: center;
  gap: 7px;
  overflow: hidden;
  color: var(--d-text-secondary);
  white-space: nowrap;
}
.dpe-row__name {
  overflow: hidden;
  text-overflow: ellipsis;
}
.dpe-row__icon {
  width: 13px;
  height: 13px;
  flex: 0 0 auto;
  color: var(--d-text-muted);
}
.dpe-row__lock {
  display: inline-flex;
  flex: 0 0 auto;
  color: var(--d-text-muted);
}
.dpe-row__lock .iconify {
  width: 11px;
  height: 11px;
}
.dpe-row__val {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 8px;
}
.dpe-row__value {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 8px;
  overflow: hidden;
  white-space: nowrap;
}
.dpe-mono {
  overflow: hidden;
  font-family: var(--d-font-mono);
  font-size: var(--dpe-text);
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dpe-ghost {
  color: var(--d-text-dim);
  font-size: var(--dpe-text);
  font-style: italic;
}
.dpe-row--missing .dpe-row__key {
  color: var(--d-text-muted);
}
.dpe-row--missing:not(.dpe-row--edit) .dpe-row__val {
  align-self: stretch;
  margin: 4px 0;
  padding: 0 8px;
  border: 0.5px dashed color-mix(in srgb, var(--d-text-primary) 22%, transparent);
  border-radius: var(--dpe-radius-control);
}
.dpe-row__kind,
.dpe-row__was,
.dpe-row__label {
  flex: 0 0 auto;
  color: var(--d-text-muted);
  font-size: var(--dpe-text-small);
  white-space: nowrap;
}
.dpe-row__label {
  color: var(--d-text-dim);
}
.dpe-row__ask {
  color: var(--d-text-primary);
}
.dpe-row__mark {
  display: inline-flex;
  min-width: 10px;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}
.dpe-row__tools {
  display: inline-flex;
  gap: 1px;
  opacity: 0;
  transition: opacity 120ms ease-out;
}
.dpe-row:hover .dpe-row__tools,
.dpe-row:focus-within .dpe-row__tools {
  opacity: 1;
}
/* 24px: the least target size of WCAG 2.5.8. */
.dpe-tool {
  display: inline-flex;
  width: 24px;
  height: 24px;
  align-items: center;
  justify-content: center;
  border-radius: var(--dpe-radius-control);
  color: var(--d-text-muted);
}
.dpe-tool:hover {
  background: var(--dpe-hover);
  color: var(--d-text-primary);
}
.dpe-tool:focus-visible {
  outline: none;
  box-shadow: var(--dpe-focus-ring);
}
.dpe-tool .iconify {
  width: 13px;
  height: 13px;
}
.dpe-sub {
  margin: 0;
  padding: 0 12px 8px 30px;
  font-size: var(--dpe-text-small);
}
.dpe-sub--hint {
  color: var(--d-text-muted);
}
.dpe-sub--notes {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.dpe-note {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  color: var(--d-text-secondary);
}
.dpe-note__icon {
  width: 12px;
  height: 12px;
  flex: 0 0 auto;
  color: var(--d-text-muted);
}

/* Fields. */
.dpe-input {
  display: flex;
  min-width: 0;
  flex: 1 1 auto;
  flex-direction: column;
}
.dpe-field {
  width: 100%;
  min-width: 0;
  height: 24px;
  padding: 0 7px;
  border: 0;
  border-radius: var(--dpe-radius-control);
  background: var(--dpe-field-bg);
  box-shadow: 0 0 0 0.5px var(--dpe-border);
  color: var(--d-text-primary);
  font-family: var(--d-font-mono);
  font-size: var(--dpe-text);
}
.dpe-field:focus-visible,
.dpe-select:focus-visible {
  outline: none;
  box-shadow: var(--dpe-focus-ring);
}
.dpe-field--num {
  width: 9em;
}
.dpe-field--date {
  width: 11em;
}
.dpe-field--text {
  height: auto;
  min-height: 120px;
  padding: 8px 10px;
  resize: vertical;
}
.dpe-select {
  flex: 0 0 auto;
  height: var(--dpe-control-h);
  padding: 0 4px 0 6px;
  border: 0.5px solid var(--dpe-button-border);
  border-radius: var(--dpe-radius-control);
  background: var(--dpe-button-bg);
  box-shadow: var(--dpe-button-shadow);
  color: var(--d-text-primary);
  font-size: var(--dpe-text-small);
}
.dpe-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.dpe-switch__text {
  color: var(--d-text-secondary);
  font-family: var(--d-font-mono);
  font-size: var(--dpe-text);
}

/* Buttons. */
.dpe-btn {
  display: inline-flex;
  height: var(--dpe-control-h);
  flex: 0 0 auto;
  align-items: center;
  gap: 5px;
  padding: 0 10px;
  border: 0.5px solid var(--dpe-button-border);
  border-radius: var(--dpe-radius-control);
  background: var(--dpe-button-bg);
  box-shadow: var(--dpe-button-shadow);
  color: var(--d-text-primary);
  font: inherit;
  font-size: var(--dpe-text-body);
  font-weight: 450;
  white-space: nowrap;
  cursor: default;
}
.dpe-btn:focus-visible {
  outline: none;
  box-shadow: var(--dpe-focus-ring);
}
.dpe-btn--primary {
  border-color: transparent;
  background: var(--d-accent);
  color: var(--d-accent-fg);
  font-weight: 500;
}
.dpe-btn--primary:hover {
  background: var(--d-accent-hover);
}
/* Solid, as a danger action is everywhere else: the error ink on a raised button misses
   4.5:1 in dark. */
.dpe-btn--danger {
  border-color: transparent;
  background: var(--d-status-error);
  color: var(--d-status-error-fg);
  font-weight: 500;
}
.dpe-btn--danger:hover {
  background: var(--d-status-error-hover);
}
.dpe-btn[aria-disabled='true'] {
  opacity: 0.5;
}
.dpe-btn__icon {
  width: 12px;
  height: 12px;
}
.dpe-acts {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
  padding: 2px 12px 10px 30px;
}

/* Edit as text. */
.dpe-textedit {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 12px 10px 30px;
  background: var(--dpe-select);
}
.dpe-textedit__label,
.dpe-textedit__hint {
  margin: 0;
  color: var(--d-text-secondary);
  font-size: var(--dpe-text-small);
}
.dpe-textedit__hint {
  color: var(--d-text-muted);
}
.dpe-textedit__acts {
  display: flex;
  gap: 6px;
}

/* A save's problem. */
.dpe-problem {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  margin: 0;
  color: var(--d-text-secondary);
  font-size: var(--dpe-text);
}
.dpe-problem--error {
  color: var(--d-status-error-ink);
}
.dpe-problem__icon {
  width: 13px;
  height: 13px;
  flex: 0 0 auto;
}
.dpe-problem--conflict .dpe-problem__icon {
  color: var(--d-status-warning-ink);
}

@media (prefers-reduced-motion: reduce) {
  .dpe,
  .dpe-head__chev,
  .dpe-row__tools {
    transition: none;
  }
}
@container dpe (max-width: 560px) {
  .dpe-row__grid {
    grid-template-columns: 104px minmax(0, 1fr) auto;
  }
}
</style>
