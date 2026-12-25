import {
  computed,
  nextTick,
  ref,
  toValue,
  unref,
  useId,
  watch,
  type ComputedRef,
  type MaybeRef,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue'

import { filterGroups, type PaletteFilter } from '../filter.ts'
import { isComposingKey, isUnmodified, modifiersOf } from '../keys.ts'
import { settleActive, stepActive } from '../movement.ts'
import { resultCountText } from '../resultCount.ts'
import type { PaletteGroup, PaletteItem, PaletteModifiers, PaletteScope } from '../types.ts'
import { elementId, findById } from './elementId.ts'
import { keepFocus } from './keepFocus.ts'
import { useResultAnnouncement } from './useResultAnnouncement.ts'
import { useScopeChips } from './useScopeChips.ts'

/** Options of {@link useCommandPalette}. */
export interface UseCommandPaletteOptions<T extends PaletteItem = PaletteItem> {
  groups: MaybeRefOrGetter<readonly PaletteGroup<T>[]>
  /**
   * Opening clears the query and activates the top hit. Escape and choosing a row set it to `false`.
   * Mounted already open, the palette keeps the `query` and the `activeKey` it was given.
   */
  open: Ref<boolean>
  /** Pass your own refs, such as `defineModel` ones, to control these from outside. */
  query?: Ref<string>
  activeKey?: Ref<string | null>
  /** Always holds the key of the active chip once `scopes` has one. */
  scope?: Ref<string | null>
  /** A value or a ref, not a getter: a function here is a ranker. Default `local`. */
  filter?: MaybeRef<PaletteFilter<T>>
  /** The palette does not filter by scope: supply the `groups` that fit the active one. */
  scopes?: MaybeRefOrGetter<readonly PaletteScope[] | undefined>
  /** Accessible name of the list, such as "Commands". */
  label?: MaybeRefOrGetter<string | undefined>
  /** Accessible name of the chip row. Default "Search in". */
  scopesLabel?: MaybeRefOrGetter<string | undefined>
  /** Rows are on their way: the list is marked busy and no count is announced. */
  loading?: MaybeRefOrGetter<boolean | undefined>
  /** An error is showing, so no count is announced. Render the message with `role="alert"`. */
  hasError?: MaybeRefOrGetter<boolean | undefined>
  /** The announced result count, to translate it. Default {@link resultCountText}. */
  countText?: (count: number) => string
  /**
   * Enter or an arrow key is about to act. A debounced search can catch up here: `groups` is read
   * again after this returns, so rows that arrive later are not seen.
   */
  onBeforeAct?: () => void
  /** A row was chosen by Enter or click. The palette closes right after. */
  onSelect?: (item: T, modifiers: PaletteModifiers) => void
  /** ⌫ pressed (not held) in an empty field, such as to remove a token shown before the input. */
  onBackspaceEmpty?: () => void
}

/** The state of the list and the ways to change it. */
function usePaletteList<T extends PaletteItem>(
  options: UseCommandPaletteOptions<T>,
  scope: Ref<string | null>,
  findOption: (key: string) => HTMLElement | null,
) {
  const { open } = options
  const query = options.query ?? ref('')
  const activeKey = options.activeKey ?? ref<string | null>(null)
  const filter = () => unref(options.filter) ?? 'local'

  const groups = computed(() => filterGroups(toValue(options.groups), query.value, filter()))
  const items = computed(() => groups.value.flatMap((group) => group.items))
  const ranking = computed(() => JSON.stringify([query.value, items.value.map((item) => item.key)]))

  // The key last written here or by the caller, for `settle` to start from: opening writes a new
  // key and then settles, before a parent that holds the model has rendered.
  let latestKey = activeKey.value
  watch(activeKey, (key) => (latestKey = key), { flush: 'sync' })

  // Returns the key as well as storing it: a ref bound to a parent's model reads back its old
  // value until the parent has rendered.
  function activate(key: string | null): string | null {
    latestKey = key
    activeKey.value = key
    return key
  }

  // The row the person moved to, by arrow key or pointer. Rows that arrive for the same search leave
  // it active wherever they put it. A new query or scope is a new search, and forgets it.
  let picked: { key: string; by: 'arrow' | 'pointer' } | null = null
  watch([query, scope], () => (picked = null), { flush: 'sync' })

  function pick(key: string, by: 'arrow' | 'pointer') {
    picked = { key, by }
    activate(key)
  }

  // Focus stays in the input, so the browser does not scroll the list by itself.
  function scrollTo(key: string | null) {
    if (key !== null) findOption(key)?.scrollIntoView?.({ block: 'nearest' })
  }

  let settledRanking = ranking.value
  function settle(): string | null {
    if (picked?.key !== latestKey) picked = null
    const reranked = filter() !== 'local' && !picked && ranking.value !== settledRanking
    settledRanking = ranking.value
    return activate(settleActive(items.value, latestKey, reranked))
  }
  const disabledKeys = computed(() =>
    JSON.stringify(items.value.filter((item) => item.disabled).map((item) => item.key)),
  )
  watch([items, ranking, disabledKeys, query], ([rows], [previousRows, , , previousQuery]) => {
    const previousKey = latestKey
    const key = settle()
    const place = (list: readonly T[]) => list.findIndex((item) => item.key === key)
    // Rows that arrive later leave a list the person has scrolled where it is, unless they push
    // away the row the arrow keys are on. Under a pointer, scrolling would move the rows again.
    const pushed = picked?.by === 'arrow' && place(rows) !== place(previousRows)
    if (key !== previousKey || query.value !== previousQuery || pushed) {
      void nextTick(() => scrollTo(key))
    }
  })

  // Mounted already open, `open` does not change, so the watcher below does not run.
  if (open.value && latestKey === null) {
    const first = settleActive(items.value, null)
    if (first !== null) activate(first)
  }

  watch(open, (isOpen) => {
    if (!isOpen) return
    picked = null
    query.value = ''
    // From the blank query, not from `items`: a query bound to a parent's model still holds the
    // last search here.
    const blank = filterGroups(toValue(options.groups), '', filter())
    activate(
      settleActive(
        blank.flatMap((group) => group.items),
        null,
      ),
    )
  })

  function move(step: 1 | -1) {
    options.onBeforeAct?.()
    // Before the first arrow a list may have no active row, and `settle` would pick one.
    const from = ranking.value === settledRanking ? activeKey.value : settle()
    const next = stepActive(items.value, from, step)
    if (next === null) return
    pick(next, 'arrow')
    scrollTo(next)
  }

  function choose(key: string | null, event: KeyboardEvent | MouseEvent) {
    const item = items.value.find((candidate) => candidate.key === key)
    if (!item || item.disabled) return
    options.onSelect?.(item, modifiersOf(event))
    open.value = false
  }

  /** Rows may have changed since the last render, so Enter settles first. */
  function chooseActive(event: KeyboardEvent) {
    options.onBeforeAct?.()
    choose(ranking.value === settledRanking ? activeKey.value : settle(), event)
  }

  return { query, activeKey, groups, items, activate, pick, move, choose, chooseActive }
}

/**
 * A command palette without markup: reactive state, and functions that return the attributes
 * and listeners of each element. Bind them with `v-bind`, and the query with `v-model`.
 *
 * The input is a `combobox` that keeps focus and points at the active `option` of the `listbox`.
 */
export function useCommandPalette<T extends PaletteItem = PaletteItem>(
  options: UseCommandPaletteOptions<T>,
) {
  const baseId = `command-palette-${useId()}`
  const listId = `${baseId}-list`
  const optionId = (key: string) => elementId(`${baseId}-option`, key)
  const groupLabelId = (index: number) => `${baseId}-group-${index}`

  // Known from its first event on, and only needed in a shadow root, where `document` finds nothing.
  let input: Element | null = null
  const scope = options.scope ?? ref<string | null>(null)
  const list = usePaletteList(options, scope, (key) => findById(optionId(key), input))
  const { query, activeKey, groups, items } = list
  const scopes = () => toValue(options.scopes) ?? []
  const chips = useScopeChips(
    baseId,
    scopes,
    scope,
    () => toValue(options.scopesLabel) ?? 'Search in',
    () => {
      options.open.value = false
    },
  )

  const loading = () => toValue(options.loading) ?? false
  const announcement = useResultAnnouncement(() =>
    loading() || toValue(options.hasError)
      ? null
      : (options.countText ?? resultCountText)(items.value.length),
  )
  const activeItem: ComputedRef<T | null> = computed(
    () => items.value.find((item) => item.key === activeKey.value) ?? null,
  )

  function onKeydown(event: KeyboardEvent) {
    input = event.currentTarget as Element
    if (isComposingKey(event)) return
    const arrow = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : null
    if (arrow !== null && isUnmodified(event)) {
      event.preventDefault()
      list.move(arrow)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      list.chooseActive(event)
    } else if (event.key === 'Escape') {
      options.open.value = false
    } else if (event.key === 'Backspace' && query.value === '' && !event.repeat) {
      chips.reset()
      options.onBackspaceEmpty?.()
    }
  }

  return {
    query,
    activeKey,
    scope,
    /** The groups to render, after filtering. */
    groups,
    /** Every row of `groups`, in order. */
    items,
    activeItem,
    /** Text for the live region of `getStatusProps`. */
    announcement,
    move: list.move,
    getInputProps: () => ({
      role: 'combobox',
      'aria-autocomplete': 'list' as const,
      'aria-expanded': items.value.length > 0,
      'aria-controls': listId,
      'aria-activedescendant': activeItem.value ? optionId(activeItem.value.key) : undefined,
      onKeydown,
      onBeforeinput: (event: Event) => {
        input = event.currentTarget as Element
        chips.onBeforeinput(event)
      },
    }),
    /** A `listbox` only while it has rows or waits for them: an empty one is invalid. */
    getListProps() {
      const isListbox = items.value.length > 0 || loading()
      return {
        id: listId,
        role: isListbox ? 'listbox' : undefined,
        // An element without a role cannot have a name.
        'aria-label': isListbox ? toValue(options.label) : undefined,
        'aria-busy': loading() || undefined,
      }
    },
    /** For the element around one group's rows. `index` is its place in `groups`. */
    getGroupProps: (group: PaletteGroup<T>, index: number) => ({
      role: group.label ? 'group' : undefined,
      'aria-labelledby': group.label ? groupLabelId(index) : undefined,
    }),
    getGroupLabelProps: (index: number) => ({
      id: groupLabelId(index),
      role: 'presentation',
      onMousedown: keepFocus,
    }),
    getOptionProps: (item: T) => ({
      id: optionId(item.key),
      role: 'option',
      'aria-selected': item.key === activeKey.value,
      'aria-disabled': item.disabled || undefined,
      'data-active': item.key === activeKey.value ? '' : undefined,
      onMousedown: keepFocus,
      onClick: (event: MouseEvent) => list.choose(item.key, event),
      // Not `mouseenter`: that also fires when the list scrolls under a resting pointer, and
      // would take the active row away from the arrow keys.
      onPointermove: (event: PointerEvent) => {
        if (item.disabled) return
        // A finger that starts to scroll the list moves over a row without choosing it.
        if (event.pointerType === 'touch') list.activate(item.key)
        else list.pick(item.key, 'pointer')
      },
    }),
    getStatusProps: () => ({ role: 'status', 'aria-live': 'polite' as const }),
    getScopeGroupProps: chips.getScopeGroupProps,
    getScopeProps: chips.getScopeProps,
  }
}

/** What {@link useCommandPalette} returns. */
export type CommandPalette<T extends PaletteItem = PaletteItem> = ReturnType<
  typeof useCommandPalette<T>
>
