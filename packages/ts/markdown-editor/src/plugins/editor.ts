/** Editor-level commands: save, mode toggle, and attachment insertion. */

import { saveDocument } from '../commands.ts'
import type { EditorCommand } from '../commands/catalogue.ts'
import { defineEditorPlugin } from '../plugin.ts'
import { getMode, modeForced, optionsFacet, setMode } from '../state.ts'
import { insertAttachments } from './attachments.ts'

const editorSave: EditorCommand = {
  id: 'editor.save',
  label: 'Save',
  icon: 'i-lucide-save',
  keybinding: 'mod+s',
  preventDefault: true,
  group: 'editor',
  run: saveDocument,
  slash: false,
  isEnabled: (state) => state.facet(optionsFacet)?.onSave != null,
}

// No keybinding: the mode chord belongs to the chrome, not the editor.
const editorToggleMode: EditorCommand = {
  id: 'editor.toggle-mode',
  label: 'Toggle source mode',
  icon: 'i-lucide-eye',
  group: 'editor',
  run: (view) => {
    setMode(view, getMode(view.state) === 'live' ? 'source' : 'live')
    return true
  },
  slash: false,
  isEnabled: (state) => modeForced(state) === null && !state.readOnly,
}

/**
 * The payload seam the toolbar consumes: `runCommand(view,
 * 'insert.attachment', files)` inserts picked `File`s via `runWith`; without
 * a payload, `run` asks the chrome to open a picker (`onPickAttachment`).
 */
const insertAttachment: EditorCommand = {
  id: 'insert.attachment',
  label: 'Insert attachment',
  icon: 'i-lucide-paperclip',
  group: 'insert',
  scope: 'block',
  run: (view) => {
    const options = view.state.facet(optionsFacet)
    if (!options?.onPickAttachment) return false
    options.onPickAttachment()
    return true
  },
  runWith: (view, payload) => {
    insertAttachments(view, payload as readonly File[])
    return true
  },
  isEnabled: (state) => {
    if (state.readOnly) return false
    const options = state.facet(optionsFacet)
    return options?.onPickAttachment != null || options?.provider.saveAttachment != null
  },
  slash: { keywords: ['attach', 'file', 'image', 'upload'], detail: 'Attach a file' },
}

export const editorPlugin = defineEditorPlugin({
  id: 'core.editor',
  commands: [editorSave, editorToggleMode, insertAttachment],
})
