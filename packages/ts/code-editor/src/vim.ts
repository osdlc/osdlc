import { Prec, type Extension } from '@codemirror/state'
import { ViewPlugin } from '@codemirror/view'
import { getCM, vim } from '@replit/codemirror-vim'

import { saveCommand } from './editing.ts'

/** `:w` calls `save` on the plugin's own editor object when that has one. */
const writeSaves = ViewPlugin.define((view) => {
  const cm = getCM(view)
  if (cm) Object.assign(cm, { save: () => view.state.facet(saveCommand)[0]?.(view) })
  return {}
})

/**
 * Vim keys through `@replit/codemirror-vim`, or nothing when `enabled` is false. `:w` saves through
 * `codeSaveKeymap`. It is `Prec.high`, because CodeMirror runs all keymaps in one handler, placed
 * where the first one stands: a keymap listed before vim would take keys such as Backspace from
 * normal mode.
 *
 * @experimental
 */
export function codeVimExtension(enabled: boolean): Extension {
  return enabled ? Prec.high([vim(), writeSaves]) : []
}
