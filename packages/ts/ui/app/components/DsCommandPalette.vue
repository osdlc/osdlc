<script lang="ts">
import type { PaletteModifiers, PaletteScope } from '@osdlc/command-palette'

/** A scope chip. A `prefix` such as `>` or `/`, typed into an empty field, selects it. */
export type DsPaletteScope = PaletteScope

/** The modifier keys held when a row was chosen. */
export type DsPaletteModifiers = PaletteModifiers
</script>

<script setup lang="ts">
// @experimental
// `DsCommandPalette` — the ⌘K launcher: filter input + grouped
// `DsMenuRow`s with keyboard-hint chips, hosted in a modal. A styled skin over
// `useCommandPalette` from `@osdlc/command-palette/vue`, which filters, moves
// the active row, handles the keys and scope chips, and supplies the ARIA
// attributes. Wiring the actual ⌘K shortcut and building the item list from app
// routes/actions is a consuming-app concern.
//
// Disabled rows show, but the arrow keys skip them and they are never active.
//
// Do NOT use for a persistently-open list (use `DsMenu` directly) or a
// single flat list with no search need (also `DsMenu`) — this component's
// value is search-and-navigate over a larger item set.
//
// Slots:
// - `#lead` renders above the filter input, inside the modal — a mode chip or
//   a breadcrumb.
// - `#field-lead` renders in the field row, before the input — a scope token.
//   Pair it with `@backspace-empty`, which fires on ⌫ in an empty field.
// - `#item-lead="{ item }"` renders at the start of every row, in a
//   `ds-command-palette__lead` column — a severity mark, an icon. Passed at
//   all, every row gets the column, so marks line up. Without it the column
//   shows `item.icon`, once any row has one.
// - `#foot` renders under the list — a line of key hints.
// The others render only with their slot.
//
// Server-ranked rows: `filter="none"` (Nuxt UI's `ignoreFilter`, cmdk's
// `shouldFilter={false}`) shows `groups` as given, so a caller that ranks
// elsewhere is not re-filtered. `loading` sets `aria-busy` and shows
// "Searching…" when there are no rows; `error` shows its message above the
// rows (`role="alert"`). The result count is announced through a polite live
// region, 400 ms after it settles and not while `loading`. `item.secondary` is a second line and `item.icon` an icon name,
// both per row. `select` also carries the modifier keys held, so ⌘↵ can open
// a new tab. `presentation="sheet"` docks the palette to the bottom of the
// screen below `sm` (44px rows); the modal is unchanged from `sm` up.
//
// Scope chips: `scopes` is the caller's chip list, rendered as a labelled
// group of toggle buttons under the field. `v-model:scope` always holds the
// chosen key: a `scope` that names no chip becomes the first chip's key. The group
// is a roving tabindex: Tab moves from the field to the active chip and on
// out, Left/Right/Up/Down/Home/End move between chips and select, and a click
// picks one. Typing a `scope.prefix` (`>`, `/`) as the first character of an
// empty field selects that chip and is not inserted; paste, IME composition
// and a prefix whose chip is already active are typed as text. ⌫ in an empty
// field with a non-first chip returns to the first. The palette does not filter by
// scope: the caller reads `scope` and supplies the matching `groups`.
//
// Hints: `item.trailingHint` renders as a `UKbd` chord; `item.trailingText`
// renders as plain text (a folder path, "Review first").
//
// Restyling: `look` lands as `data-palette-look` on the modal content, which
// always carries `ds-command-palette`. The field row, input, list, section
// heading, row, lead, hint and foot carry `ds-command-palette__*` classes, and
// the active row carries `data-active`, so a consumer's stylesheet can
// restyle the surface without forking it. With no `look`, nothing changes.
//
// Semantics: the input is a `combobox` that controls the `listbox` list and
// points `aria-activedescendant` at the active row; each row is an `option`
// with an id and `aria-selected`, and each labelled group is a `group`
// (`display: contents`, so the layout is unchanged).
//
// Consumes: DsMenuRow, UModal, UInput, UKbd, `--ds-text-muted`,
// `--ds-border`.
import { computed } from 'vue'
import { isComposingKey, topHit } from '@osdlc/command-palette'
import { useCommandPalette } from '@osdlc/command-palette/vue'
// Explicit value import for DsMenuRow — see DsMenu.vue's note on Storybook
// portability; DsMenuGroup/DsMenuItem are type-only from DsMenu.vue.
import DsMenuRow from './DsMenuRow.vue'
import type { DsMenuGroup, DsMenuItem } from './DsMenu.vue'
import { escapeToWatcher } from '../utils/overlay/escapeToWatcher'
import { keepOpenOnToastPress } from '../utils/overlay/toastPress'
import { useCloseWatcher } from '../composables/useCloseWatcher'
import { useDialogMount } from '../composables/useDialogMount'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    groups: DsMenuGroup[]
    placeholder?: string
    /** Lands as `data-palette-look` on the modal content, for a consumer's CSS. */
    look?: string
    /** `none` shows `groups` as given, for rows a server already ranked. */
    filter?: 'local' | 'none'
    loading?: boolean
    /** A message; set, it shows above the rows and is announced. */
    error?: string
    /** `sheet` docks to the bottom below `sm`. */
    presentation?: 'modal' | 'sheet'
    scopes?: DsPaletteScope[]
    /** Accessible name of the scope chip group. */
    scopesLabel?: string
  }>(),
  {
    placeholder: 'Type a command or search…',
    filter: 'local',
    presentation: 'modal',
    scopesLabel: 'Search in',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  select: [key: string, modifiers: DsPaletteModifiers]
  /** ⌫ in an empty field — the cue to drop a `#field-lead` token. */
  'backspace-empty': []
}>()

const query = defineModel<string>('query', { default: '' })
const activeKey = defineModel<string | null>('activeKey', { default: null })
const scope = defineModel<string | null>('scope', { default: null })

const open = computed({
  get: () => props.modelValue,
  set: (value: boolean) => {
    if (!value && escape.leaveToWatcher()) return
    emit('update:modelValue', value)
  },
})

// Android's back button or gesture closes it; Escape also reaches the watcher (see useCloseWatcher).
const { mounted, afterLeave } = useDialogMount(() => props.modelValue)
const backActive = useCloseWatcher(
  () => props.modelValue,
  () => emit('update:modelValue', false),
)
// So one Escape does not close the palette and then the dialog under it.
const escape = escapeToWatcher(backActive)

const palette = useCommandPalette<DsMenuItem>({
  groups: () => props.groups,
  open,
  query,
  activeKey,
  scope,
  filter: computed(() => props.filter),
  scopes: () => props.scopes,
  scopesLabel: () => props.scopesLabel,
  loading: () => props.loading,
  hasError: () => Boolean(props.error),
  onSelect: (item, modifiers) => emit('select', item.key, modifiers),
  onBackspaceEmpty: () => emit('backspace-empty'),
})
const { groups: filteredGroups, items: flatItems, announcement } = palette

// Mounted already open, as under a host's own `v-if`, the first row is active too.
if (props.modelValue && activeKey.value === null) activeKey.value = topHit(flatItems.value)

/** `useCommandPalette` closes on Escape; two of them are not its to handle. */
function guardEscape(handle: (event: KeyboardEvent) => void) {
  return (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      // It discards the composition, and the dialog around the field would close on it.
      if (isComposingKey(event)) return event.stopPropagation()
      if (backActive()) return
    }
    handle(event)
  }
}

function inputProps() {
  const attrs = palette.getInputProps()
  return { ...attrs, onKeydown: guardEscape(attrs.onKeydown) }
}

function chipProps(chip: DsPaletteScope) {
  const attrs = palette.getScopeProps(chip)
  return { ...attrs, onKeydown: guardEscape(attrs.onKeydown) }
}

// `content` is spread onto the dialog element, so the look reaches the surface
// a consumer restyles. Cast: the prop's type lists no `data-*` attributes and no listeners.
// The sheet pads its foot by the home indicator; the modal keeps inside the notch and the indicator
// on both axes. All zero where the host sets no `viewport-fit=cover`.
const SHEET_CONTENT =
  'max-sm:inset-x-0 max-sm:top-auto max-sm:bottom-0 max-sm:h-[85dvh] max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:pb-safe-0'
const MODAL_SAFE_CONTENT =
  'max-h-[calc(100dvh-2rem-2*max(env(safe-area-inset-top,0px),env(safe-area-inset-bottom,0px)))] w-[calc(100vw-2rem-2*max(env(safe-area-inset-left,0px),env(safe-area-inset-right,0px)))]'
const contentClass = computed(
  () =>
    `ds-command-palette z-50 sm:max-w-md ${MODAL_SAFE_CONTENT}${props.presentation === 'sheet' ? ` ${SHEET_CONTENT}` : ''}`,
)
const sheet = computed(() => props.presentation === 'sheet')

const hasIcons = computed(() => props.groups.some((g) => g.items.some((item) => item.icon)))

const contentAttrs = computed(
  () =>
    ({
      ...(props.look ? { 'data-palette-look': props.look } : {}),
      onEscapeKeyDown: escape.onEscapeKeyDown,
      onPointerDownOutside: keepOpenOnToastPress,
    }) as never,
)

/** A group's label and its count among the groups with that label, since two may share one. */
function groupKey(index: number): string {
  const label = filteredGroups.value[index]!.label ?? ''
  const nth = filteredGroups.value.slice(0, index).filter((g) => (g.label ?? '') === label).length
  return `${label}-${nth}`
}
</script>

<template>
  <UModal
    v-if="mounted"
    v-model:open="open"
    title="Command palette"
    :ui="{ overlay: 'z-50', content: contentClass }"
    :content="contentAttrs"
    @after:leave="afterLeave"
  >
    <template #content>
      <div class="flex flex-col" :class="sheet ? 'max-sm:h-full max-sm:min-h-0' : ''">
        <div v-if="$slots.lead" class="border-b border-(--ds-border) px-2 py-1.5">
          <slot name="lead" />
        </div>
        <!-- Flex only with a token: the plain row keeps its original box. -->
        <div
          class="ds-command-palette__field border-b border-(--ds-border) p-2"
          :class="$slots['field-lead'] ? 'flex items-center gap-2' : ''"
        >
          <slot name="field-lead" />
          <UInput
            v-model="query"
            autofocus
            size="md"
            class="ds-command-palette__input w-full"
            :placeholder="placeholder"
            v-bind="inputProps()"
          />
        </div>
        <div
          v-if="scopes?.length"
          v-bind="palette.getScopeGroupProps()"
          class="ds-command-palette__scopes flex flex-wrap gap-1.5 border-b border-(--ds-border) px-2 py-1.5"
        >
          <button
            v-for="s in scopes"
            :key="s.key"
            v-bind="chipProps(s)"
            class="ds-command-palette__scope rounded-(--ds-radius-pill) px-2.5 py-0.5 text-xs transition-colors max-sm:min-h-8"
            :class="
              s.key === scope
                ? 'bg-(--ds-accent-wash) text-(--ds-accent-text)'
                : 'bg-(--ds-bg-chip) text-(--ds-text-muted) hover:text-(--ds-text-primary)'
            "
            :data-scope="s.key"
          >
            {{ s.label }}
          </button>
        </div>
        <div
          v-if="error"
          role="alert"
          class="ds-command-palette__error px-3 py-3 mx-1 mt-1 text-center text-xs text-(--ds-status-error-ink)"
        >
          {{ error }}
        </div>
        <!-- A listbox while it has rows or is loading them (`aria-busy`): an empty one
             that is not busy is not a valid listbox, and "No matches" is then plain text. -->
        <div
          v-bind="palette.getListProps()"
          class="ds-command-palette__list max-h-80 overflow-y-auto overscroll-contain p-1"
          :class="sheet ? 'max-sm:max-h-none max-sm:min-h-0 max-sm:flex-1' : ''"
        >
          <div
            v-if="flatItems.length === 0 && !error"
            class="ds-command-palette__empty px-3 py-6 text-center text-xs text-(--ds-text-muted)"
          >
            {{ loading ? 'Searching…' : 'No matches' }}
          </div>
          <div
            v-for="(group, gi) in filteredGroups"
            :key="groupKey(gi)"
            class="contents"
            v-bind="palette.getGroupProps(group, gi)"
          >
            <div
              v-if="group.label"
              v-bind="palette.getGroupLabelProps(gi)"
              class="ds-command-palette__section px-2 pt-2 pb-1 text-[11px] font-medium tracking-wide text-(--ds-text-muted) uppercase"
            >
              {{ group.label }}
            </div>
            <DsMenuRow
              v-for="item in group.items"
              :key="item.key"
              v-bind="palette.getOptionProps(item)"
              tabindex="-1"
              class="ds-command-palette__row"
              :class="[
                item.secondary ? 'h-auto! min-h-(--ds-control-h-sm) py-1.5' : '',
                sheet ? 'max-sm:min-h-11' : '',
              ]"
              :selected="item.key === activeKey"
              :disabled="item.disabled"
              :intent="item.intent"
            >
              {{ item.label }}
              <span
                v-if="item.secondary"
                class="ds-command-palette__secondary block truncate text-[11px] text-(--ds-text-muted)"
              >
                {{ item.secondary }}
              </span>
              <template v-if="$slots['item-lead'] || hasIcons" #leading>
                <span
                  class="ds-command-palette__lead inline-flex shrink-0 items-center"
                  :class="hasIcons ? 'min-w-4' : ''"
                >
                  <slot name="item-lead" :item="item">
                    <UIcon v-if="item.icon" :name="item.icon" class="size-4" />
                  </slot>
                </span>
              </template>
              <template v-if="item.trailingHint" #trailing>
                <UKbd class="ds-command-palette__hint">{{ item.trailingHint }}</UKbd>
              </template>
              <template v-else-if="item.trailingText" #trailing>
                <span class="ds-command-palette__hint text-(--ds-text-muted)">
                  {{ item.trailingText }}
                </span>
              </template>
            </DsMenuRow>
          </div>
        </div>
        <div class="sr-only" data-palette-status v-bind="palette.getStatusProps()">
          {{ announcement }}
        </div>
        <div
          v-if="$slots.foot"
          class="ds-command-palette__foot border-t border-(--ds-border) px-3 py-1.5 text-[11px] text-(--ds-text-muted)"
        >
          <slot name="foot" />
        </div>
      </div>
    </template>
  </UModal>
</template>
