<script setup lang="ts">
// @experimental
// `DsPropertyRow` — one property in `DsPropertyEditor`: the key with its kind
// icon, the value, and a mark column holding the host's label and the row's
// tools (edit, rename, delete), which show on hover or focus. It renders the
// row's view or its open edit (a value, a rename, a delete to confirm). The
// editor owns the drafts and the save; this row lays them out and reports
// intent. Styles (`.ds-pe-*`) live in `DsPropertyEditor`.
//
// Values read in monospace. A locked row, or any row of a read-only editor,
// has no tools and no widgets: its value is text, a checkbox reads Yes or No.
import { computed, useId } from 'vue'

import DsPropertyInput from './DsPropertyInput.vue'
import DsPropertyProblem from './DsPropertyProblem.vue'
import { formatPropertyDateTime, PROPERTY_DATETIME_FALLBACK } from '../utils/propertyDate'
import { propertyDraftOf } from '../utils/propertyDraft'
import { PROPERTY_KIND_ICON, PROPERTY_KIND_LABEL, type DsPropertyKind } from '../utils/propertyKind'

/** One row as a host hands it over. */
export interface DsPropertyRowData {
  key: string
  value: unknown
  /**
   * The widget's kind. Left out, it is YAML for a value only YAML can hold, else the blueprint's, the
   * vault type, then the value's.
   */
  kind?: DsPropertyKind
  /** A `yaml` value's own text, so an edit keeps its comments and layout. */
  source?: string
  /** Expected (by a blueprint, say) but not in the note. */
  missing?: boolean
  /** A short line under the row, e.g. "The Meeting blueprint expects a date". */
  hint?: string
  /** A short dim label at the row's end, e.g. "not in blueprint". */
  label?: string
  /** The type a blueprint gives this key in this note. It wins over the vault type. */
  blueprintKind?: { kind: DsPropertyKind; name: string }
  /** A key only the app may set. The row shows a lock and its value as plain text. */
  readonly?: boolean
  /** Why a locked row can't be edited, shown on its lock. */
  readonlyReason?: string
}

export type DsPropertyRowMode = 'value' | 'rename' | 'delete'

const props = withDefaults(
  defineProps<{
    row: DsPropertyRowData
    /** The resolved kind. */
    kind: DsPropertyKind
    /** The edit open on this row, if any. */
    mode?: DsPropertyRowMode | null
    /** The value's widget shows at rest and writes on each commit. */
    atRest?: boolean
    readonly?: boolean
    saving?: boolean
    timezone?: string
    suggestions?: string[]
    /** The type picker's choices, while a value edit is open. */
    types?: { label: string; value: string }[]
    /** Lines under an open edit: what a type change does, what wins, how it saves. */
    notes?: string[]
    /** The problem shown under this row: the open edit's, or its at-rest widget's. */
    problem?: { kind: 'conflict' | 'error'; text: string } | null
  }>(),
  {
    mode: null,
    atRest: false,
    readonly: false,
    saving: false,
    timezone: 'UTC',
    suggestions: () => [],
    types: () => [],
    notes: () => [],
    problem: null,
  },
)

const draft = defineModel<unknown>('draft')
const name = defineModel<string>('name', { default: '' })
const type = defineModel<string>('type', { default: 'auto' })

const emit = defineEmits<{
  open: [mode: DsPropertyRowMode]
  save: []
  cancel: []
  reload: []
  /** An at-rest widget committed `draft`. */
  commit: []
  /** The value's widget was left with text it cannot read, or reads it again. */
  unreadable: [unreadable: boolean]
}>()

const id = useId()
const locked = computed(() => props.readonly || !!props.row.readonly)
/** Locked on its own, inside an editor that is otherwise editable. */
const rowLocked = computed(() => !props.readonly && !!props.row.readonly)
const lockReason = computed(
  () => props.row.readonlyReason ?? "Set by the app. It can't be edited here.",
)
const busy = computed(() => props.saving && !!props.mode)
const kindLabel = computed(() => PROPERTY_KIND_LABEL[props.kind])
const describedBy = computed(
  () =>
    [
      props.row.hint ? `${id}-hint` : null,
      props.notes.length ? `${id}-notes` : null,
      props.problem ? `${id}-problem` : null,
    ]
      .filter(Boolean)
      .join(' ') || undefined,
)

const empty = computed(
  () =>
    props.row.value === null ||
    props.row.value === undefined ||
    props.row.value === '' ||
    (Array.isArray(props.row.value) && props.row.value.length === 0),
)
/** The value as one line of text. */
const shown = computed(() => {
  const v = props.row.value
  if (v instanceof Date) {
    const iso = v.toISOString()
    return props.kind === 'date'
      ? iso.slice(0, 10)
      : formatPropertyDateTime(iso, props.timezone, PROPERTY_DATETIME_FALLBACK)
  }
  if (props.kind === 'checkbox') return v === true ? 'Yes' : 'No'
  if (Array.isArray(v) && props.kind === 'list')
    return (propertyDraftOf('list', v) as string[]).join(', ')
  if (props.kind === 'yaml') {
    if (typeof v === 'string') return v.split('\n')[0] + (v.includes('\n') ? ' …' : '')
    if (Array.isArray(v)) return `${v.length} ${v.length === 1 ? 'item' : 'items'}`
    if (v && typeof v === 'object') {
      const keys = Object.keys(v)
      return `${keys.length} ${keys.length === 1 ? 'key' : 'keys'}: ${keys.join(', ')}`
    }
  }
  return propertyDraftOf('text', v) as string
})

function act(fn: () => void) {
  if (!busy.value) fn()
}
function openValue() {
  if (!locked.value && !props.mode) emit('open', 'value')
}
</script>

<template>
  <li
    class="ds-pe-row"
    :class="{
      'ds-pe-row--edit': !!mode,
      'ds-pe-row--missing': row.missing,
      'ds-pe-row--locked': locked,
    }"
    :data-property-key="row.key"
    :data-property-mode="mode ?? undefined"
    :aria-label="row.key"
  >
    <div class="ds-pe-row__grid">
      <!-- Key, with the kind as an icon and a label, never colour alone. -->
      <span class="ds-pe-row__key">
        <UIcon
          :name="PROPERTY_KIND_ICON[kind]"
          class="ds-pe-row__icon"
          :aria-label="kindLabel"
          role="img"
        />
        <input
          v-if="mode === 'rename'"
          v-model="name"
          type="text"
          class="ds-pe-field"
          :aria-label="`New name for ${row.key}`"
          :aria-invalid="problem?.kind === 'error' ? 'true' : undefined"
          :aria-describedby="describedBy"
          :readonly="busy"
          autocomplete="off"
          spellcheck="false"
          data-property-focus
        />
        <span v-else class="ds-pe-row__name" :title="row.key">{{ row.key }}</span>
        <span v-if="rowLocked" class="ds-pe-row__lock" :title="lockReason" data-property-locked>
          <UIcon name="i-lucide-lock" aria-hidden="true" />
          <span class="sr-only">Locked. {{ lockReason }}</span>
        </span>
      </span>

      <!-- Value. -->
      <span class="ds-pe-row__val" @dblclick="openValue">
        <template v-if="mode === 'value' || (atRest && !locked && !mode)">
          <!-- Keyed, so an opened or closed edit does not keep text the widget had not written. -->
          <DsPropertyInput
            :key="mode ?? 'rest'"
            v-model="draft"
            :kind="kind"
            :label="`Value of ${row.key}`"
            :timezone="timezone"
            :suggestions="suggestions"
            :readonly="busy"
            :invalid="problem?.kind === 'error'"
            :describedby="describedBy"
            @commit="!mode ? emit('commit') : undefined"
            @unreadable="emit('unreadable', $event)"
          />
          <select
            v-if="mode === 'value' && types.length"
            v-model="type"
            class="ds-pe-select"
            :aria-label="`Type of ${row.key}`"
            :aria-describedby="describedBy"
            :disabled="busy"
            data-property-type
          >
            <option v-for="t in types" :key="t.value" :value="t.value">{{ t.label }}</option>
          </select>
          <span v-else-if="mode === 'value'" class="ds-pe-row__kind" data-property-kind>
            {{ kindLabel }}
          </span>
        </template>
        <span v-else-if="mode === 'rename'" class="ds-pe-row__was">was {{ row.key }}</span>
        <span v-else-if="mode === 'delete'" class="ds-pe-row__ask">{{ `Delete ${row.key}?` }}</span>
        <span
          v-else
          class="ds-pe-row__value"
          :title="rowLocked ? lockReason : undefined"
          data-property-value
        >
          <slot name="value" :row="row" :kind="kind">
            <span v-if="row.missing" class="ds-pe-ghost">Not set</span>
            <span v-else-if="empty" class="ds-pe-ghost">Empty</span>
            <span v-else class="ds-pe-mono">{{ shown }}</span>
          </slot>
        </span>
        <slot name="extra" :row="row" />
      </span>

      <!-- Mark: the host's label, then the row's tools or its open edit's buttons. -->
      <span class="ds-pe-row__mark">
        <template v-if="mode">
          <button
            type="button"
            class="ds-pe-btn"
            :class="mode === 'delete' ? 'ds-pe-btn--danger' : 'ds-pe-btn--primary'"
            :aria-disabled="busy ? 'true' : undefined"
            :data-property-focus="mode === 'delete' ? '' : undefined"
            data-property-save
            @click="act(() => emit('save'))"
          >
            {{ busy ? 'Saving…' : mode === 'delete' ? 'Delete' : 'Save' }}
          </button>
          <button
            type="button"
            class="ds-pe-btn"
            :aria-disabled="busy ? 'true' : undefined"
            data-property-cancel
            @click="act(() => emit('cancel'))"
          >
            Cancel
          </button>
        </template>
        <template v-else>
          <slot name="mark" :row="row">
            <span v-if="row.label" class="ds-pe-row__label">{{ row.label }}</span>
          </slot>
          <span v-if="!locked" class="ds-pe-row__tools">
            <button
              type="button"
              class="ds-pe-tool"
              :aria-label="`Edit ${row.key}`"
              :title="kind === 'yaml' ? 'Edit as YAML' : 'Edit value'"
              data-property-edit
              @click="emit('open', 'value')"
            >
              <UIcon :name="kind === 'yaml' ? 'i-lucide-braces' : 'i-lucide-pencil'" />
            </button>
            <template v-if="!row.missing">
              <button
                type="button"
                class="ds-pe-tool"
                :aria-label="`Rename ${row.key}`"
                title="Rename"
                data-property-rename
                @click="emit('open', 'rename')"
              >
                <UIcon name="i-lucide-text-cursor-input" />
              </button>
              <button
                type="button"
                class="ds-pe-tool"
                :aria-label="`Delete ${row.key}`"
                title="Delete"
                data-property-delete
                @click="emit('open', 'delete')"
              >
                <UIcon name="i-lucide-trash-2" />
              </button>
            </template>
          </span>
        </template>
      </span>
    </div>

    <p v-if="row.hint" :id="`${id}-hint`" class="ds-pe-sub ds-pe-sub--hint">{{ row.hint }}</p>
    <div
      v-if="notes.length"
      :id="`${id}-notes`"
      class="ds-pe-sub ds-pe-sub--notes"
      data-property-notes
    >
      <p v-for="n in notes" :key="n" class="ds-pe-note">
        <UIcon name="i-lucide-info" class="ds-pe-note__icon" aria-hidden="true" />
        {{ n }}
      </p>
    </div>
    <DsPropertyProblem
      v-if="problem"
      :id="`${id}-problem`"
      :problem="problem"
      class="ds-pe-sub"
      @reload="emit('reload')"
    />
  </li>
</template>
