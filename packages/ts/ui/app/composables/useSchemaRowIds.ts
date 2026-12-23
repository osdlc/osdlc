/** @experimental */
import { ref, toRaw, watch, type Ref } from 'vue'

/**
 * The row ids of one list or map of a `DsSchemaForm`. The form keeps one per memory path
 * (`schemaFormMemoryRow`), so a list drawn again, as when a union's variant is picked again, has
 * its rows' ids back.
 */
export interface SchemaRowIds {
  /** The last id given. */
  last: number
  ids: Ref<number[]>
  /** What the rows were matched by when `ids` was last set: a list's items or a map's keys. */
  items: unknown[]
  /** The value the next write gives, and its rows' ids. */
  expected: { value: unknown; ids: number[] } | undefined
}

export function schemaRowIds(): SchemaRowIds {
  return { last: 0, ids: ref([]), items: [], expected: undefined }
}

/**
 * A key per row of a `DsSchemaForm` list or map, so a row's component, its focus, its folds, a raw
 * block's draft and what the form remembers below the row move with its entry. `expect(next, ids)`
 * names the keys the next value's rows have; when the value that comes back is that one, the rows
 * take them. Any other value with as many rows keeps the keys in place (an edit inside a row). One
 * with a different count, such as a host's field adding an item, keeps the key of each row whose
 * item (a list's) or key (a map's) is `===` one the rows had, each old key used once, and gives
 * the rest new keys. Values are compared raw: a host that keeps the document in a `ref()` gives back
 * a reactive proxy of the value written. The keys are kept in `state`, which outlives the list.
 */
export function useSchemaRowIds(items: () => unknown[], value: () => unknown, state: SchemaRowIds) {
  /** Each of `now`'s rows keyed by the row that had its item, else by a new key. */
  const matched = (now: unknown[]) => {
    const free: ({ item: unknown; id: number } | undefined)[] = state.items.map((item, i) => ({
      item,
      id: state.ids.value[i]!,
    }))
    return now.map((item) => {
      const at = free.findIndex((row) => row !== undefined && toRaw(row.item) === toRaw(item))
      if (at < 0) return ++state.last
      const id = free[at]!.id
      free[at] = undefined
      return id
    })
  }
  const settle = (now: unknown) => {
    const rows = items()
    if (state.expected && toRaw(now) === toRaw(state.expected.value)) {
      state.ids.value = state.expected.ids
    } else if (rows.length !== state.ids.value.length) {
      state.ids.value = matched(rows)
    }
    state.items = rows
    state.expected = undefined
  }
  // A list drawn again takes the ids it had, or those a write it made just before expected.
  settle(value())
  watch(value, settle)
  return {
    ids: state.ids,
    /** A key for a row the next value adds. */
    next: () => ++state.last,
    /** Names the keys of the rows of `next`, the value the caller writes after it. */
    expect: (next: unknown, nextIds: number[]) => {
      state.expected = { value: next, ids: nextIds }
    },
  }
}

/**
 * Where the focus goes once row `index` of the list or map `section` is removed: the "Remove" of
 * the row now at that index, else of the row before it, else the section's "Add". Rows and
 * buttons of a list or map nested in a row are not the section's own.
 */
export function schemaRowFocusAfterRemove(section: HTMLElement | null, index: number): void {
  if (!section) return
  const own = (el: Element) => el.parentElement?.closest('[data-schema-list], [data-schema-map]')
  const rows = [...section.querySelectorAll('[data-schema-row]')].filter(
    (row) => own(row) === section,
  )
  const row = rows[index] ?? rows[index - 1]
  const remove = [...(row?.querySelectorAll<HTMLElement>('[data-schema-row-remove]') ?? [])].find(
    (button) => button.closest('[data-schema-row]') === row,
  )
  const add = [...section.querySelectorAll<HTMLElement>('[data-schema-add]')].find(
    (button) => own(button) === section,
  )
  ;(remove ?? add)?.focus()
}
