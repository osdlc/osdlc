import type { Extension } from '@codemirror/state'
import { vim } from '@replit/codemirror-vim'

/**
 * Vim keys through `@replit/codemirror-vim`, or nothing when `enabled` is false. Put it ahead of
 * the default keymap: at equal precedence the earlier extension wins.
 *
 * @experimental
 */
export function codeVimExtension(enabled: boolean): Extension {
  return enabled ? vim() : []
}
