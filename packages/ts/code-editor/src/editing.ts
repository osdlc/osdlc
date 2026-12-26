/**
 * The editing behaviours of `CodeSurface`, as extensions and a predicate that work on a bare
 * `EditorState` or `Transaction`. An `EditorView` needs a DOM and an `EditorState` does not, so
 * these can be tested, and used, without one.
 */
import { Annotation, EditorState, Facet, type Extension, type Transaction } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'

/**
 * Read-only, in the two halves CodeMirror splits it into.
 *
 * `EditorState.readOnly` is what every editing command checks before it does
 * anything: it is why `Enter`, `Tab` and the delete keys refuse. Neither
 * facet stops a programmatic `dispatch`, which is how `CodeSurface` still
 * replaces the document when `content` changes.
 *
 * `EditorView.editable` is what stops the browser: no `contenteditable`, so no
 * typing, no paste, no drop, and no caret to invite any of them.
 *
 * `tabindex="0"` keeps read-only content focusable, so the arrow and page keys
 * can scroll it.
 *
 * @experimental
 */
export function codeReadOnlyExtension(readOnly: boolean): Extension {
  return readOnly
    ? [
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorView.contentAttributes.of({ tabindex: '0' }),
      ]
    : []
}

/**
 * The accessible name of the editor's `role="textbox"` content element.
 *
 * @experimental
 */
export function codeLabelExtension(label: string): Extension {
  return EditorView.contentAttributes.of({ 'aria-label': label })
}

/** What saves the document of a view. The first one wins, as for a key. `:w` in vim runs it. */
export const saveCommand = Facet.define<(view: EditorView) => void>()

/**
 * `Mod-s`, and `:w` with `codeVimExtension`, bound to `onSave` with the document as it stands. `text` reads
 * the document out; the default joins lines with `\n`, and `CodeSurface`
 * passes one that keeps the file's own line break.
 *
 * It takes the key from the browser, whose own save dialog would open too.
 *
 * @experimental
 */
export function codeSaveKeymap(
  onSave: (value: string) => void,
  text: (view: EditorView) => string = (view) => view.state.doc.toString(),
): Extension {
  const save = (view: EditorView): void => onSave(text(view))
  return [
    saveCommand.of(save),
    keymap.of([
      {
        key: 'Mod-s',
        preventDefault: true,
        run: (view) => {
          save(view)
          return true
        },
      },
    ]),
  ]
}

/**
 * Marks the transaction that puts a new `content` prop in the document, and carries that text. The
 * text came from the host, so emitting `update:content` for it would send the host its own write.
 */
export const codeContentSyncAnnotation = Annotation.define<string>()

/** Whether a transaction is an edit to report: the document changed, and not by a new `content`. */
export function codeEmitsContentChange(tr: Transaction): boolean {
  return tr.docChanged && tr.annotation(codeContentSyncAnnotation) === undefined
}
