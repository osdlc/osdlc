/**
 * Vim mode tracking: a thin, framework-free wrapper around
 * `@replit/codemirror-vim`'s CM5-compat `vim-mode-change` signal, so a host
 * (the Vue wrapper, a status-bar indicator) can follow the active mode
 * without importing the vim package itself.
 */

import type { EditorView } from '@codemirror/view'
import { getCM } from '@replit/codemirror-vim'

/**
 * The vim sub-modes a status bar distinguishes, collapsed from CM5's
 * `{mode, subMode}` pair.
 *
 * @experimental
 */
export type VimMode = 'normal' | 'insert' | 'replace' | 'visual' | 'visual-line' | 'visual-block'

function toVimMode(info: { mode: string; subMode?: string }): VimMode {
  if (info.mode === 'visual') {
    if (info.subMode === 'linewise') return 'visual-line'
    if (info.subMode === 'blockwise') return 'visual-block'
    return 'visual'
  }
  if (info.mode === 'insert') return 'insert'
  if (info.mode === 'replace') return 'replace'
  return 'normal'
}

/**
 * Subscribe to `view`'s vim mode changes. A no-op unsubscribe when `view` has
 * no vim extension installed at call time — `getCM` returns null then.
 *
 * Vim's own `enterVimMode` signals the initial `'normal'` mode synchronously,
 * during `vim()`'s view-plugin construction — before any listener attached
 * here can be registered — so `onChange` fires only on later transitions.
 * Callers default their own state to `'normal'`, matching vim's real start.
 */
export function vimModeListener(view: EditorView, onChange: (mode: VimMode) => void): () => void {
  const cm = getCM(view)
  if (!cm) return () => {}
  const handler = (info: { mode: string; subMode?: string }) => onChange(toVimMode(info))
  cm.on('vim-mode-change', handler)
  return () => cm.off('vim-mode-change', handler)
}
