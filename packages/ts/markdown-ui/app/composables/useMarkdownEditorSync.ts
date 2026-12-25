/**
 * Doc sync between a host's model ref and the editor's text ref.
 *
 * `useMarkdownEditor` two-way-syncs a `doc` ref: a user keystroke writes it,
 * and so does the host when a save lands, a conflict resolves, or the path
 * changes. Only the first is an edit — echoing an external write back into
 * `model` would mark a note dirty the instant it was saved. `applying` is the
 * guard: raised while an external `model` write is pushed into `text`, so the
 * `text` watcher can tell the host's write apart from the user's.
 */

import { type Ref, ref, watch } from 'vue'

/**
 * Keep an editor's text in step with a host's `model` without reporting the
 * host's own writes as edits. Pass the returned `text` to `useMarkdownEditor`
 * as `doc`. A user edit is written to `model`. A write to `model`, such as a
 * reload from disk, goes to the editor and is not echoed back. Use it when you
 * mount the editor yourself; `MdSurface` already does this for its `v-model`.
 * Call it in `setup`.
 *
 * @experimental
 */
export function useMarkdownEditorSync(model: Ref<string>): { text: Ref<string> } {
  const text = ref(model.value)

  /** True while an external `model` write is being applied to `text`. */
  let applying = false

  // User edit → model. Guarded so external writes do not loop back out.
  watch(text, (value) => {
    if (applying) return
    if (value === model.value) return
    model.value = value
  })

  // Model → editor text. Fires on external writes only; the guard is released
  // after the `text` watcher has run, so the write it sees is still inside it.
  watch(model, (value) => {
    if (value === text.value) return
    applying = true
    text.value = value
    void Promise.resolve().then(() => {
      applying = false
    })
  })

  return { text }
}
