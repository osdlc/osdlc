/**
 * Attachment paste/drop and insertion. Active only when the provider
 * has `saveAttachment`: pasted or dropped files each get a pending marker at
 * the target position, the file is saved through the provider, and the
 * resolved target is inserted as an `![[target]]` embed at the marker's
 * current (mapped) position. Without `saveAttachment`, or in a read-only
 * editor, paste and drop fall through to CodeMirror's defaults untouched.
 */

import { MapMode, StateEffect, StateField } from '@codemirror/state'
import { Decoration, dropCursor, EditorView, ViewPlugin, WidgetType } from '@codemirror/view'
import { defineEditorPlugin } from '../plugin.ts'
import { optionsFacet } from '../state.ts'

/** One in-flight upload: the marker's current position and the display name. */
export interface PendingAttachment {
  id: number
  pos: number
  name: string
}

let nextId = 0

/**
 * Markers associate rightward (assoc 1): text inserted exactly at a marker
 * pushes it after the insertion, like a cursor — which is also what stacks a
 * batch's embeds as siblings resolve at the shared position.
 */
const MARKER_ASSOC = 1

const addPendingEffect = StateEffect.define<PendingAttachment>({
  map: (value, mapping) => ({ ...value, pos: mapping.mapPos(value.pos, MARKER_ASSOC) }),
})
/** Success: rides the transaction that inserts the embed at the marker. */
const resolvePendingEffect = StateEffect.define<number>()
/** Failure: the marker is removed and nothing is inserted. */
const removePendingEffect = StateEffect.define<number>()

/** Inline point widget shown while an upload is in flight. */
export class PendingAttachmentWidget extends WidgetType {
  constructor(readonly name: string) {
    super()
  }

  override eq(other: PendingAttachmentWidget): boolean {
    return other.name === this.name
  }

  override toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'cm-attachment-pending'
    span.textContent = `Uploading ${this.name}…`
    return span
  }

  override ignoreEvent(): boolean {
    return true
  }
}

function pendingDecorations(entries: readonly PendingAttachment[]) {
  return Decoration.set(
    entries.map((entry) =>
      Decoration.widget({
        widget: new PendingAttachmentWidget(entry.name),
        side: 1,
        obsKind: 'widget',
      }).range(entry.pos),
    ),
    true,
  )
}

/**
 * In-flight uploads. Positions map through document changes; a deletion
 * spanning a marker drops it (`MapMode.TrackDel`), which also cancels the
 * insert — resolution reads the live entry and finds none.
 */
export const pendingAttachmentsField = StateField.define<readonly PendingAttachment[]>({
  create: () => [],
  update(entries, tr) {
    let next = entries
    if (tr.docChanged) {
      const mapped: PendingAttachment[] = []
      for (const entry of entries) {
        const pos = tr.changes.mapPos(entry.pos, MARKER_ASSOC, MapMode.TrackDel)
        if (pos !== null) mapped.push(pos === entry.pos ? entry : { ...entry, pos })
      }
      next = mapped
    }
    for (const effect of tr.effects) {
      if (effect.is(addPendingEffect)) next = [...next, effect.value]
      else if (effect.is(resolvePendingEffect) || effect.is(removePendingEffect))
        next = next.filter((entry) => entry.id !== effect.value)
    }
    return next
  },
  provide: (field) => EditorView.decorations.from(field, pendingDecorations),
})

/** Views whose `destroy` has run; late-settling uploads check before dispatching. */
const destroyedViews = new WeakSet<EditorView>()

const destroyWatcher = ViewPlugin.define((view) => ({
  destroy: () => destroyedViews.add(view),
}))

function finishUpload(view: EditorView, id: number, target: string): void {
  if (destroyedViews.has(view)) return
  const entries = view.state.field(pendingAttachmentsField, false)
  const entry = entries?.find((e) => e.id === id)
  // Marker gone (deleted out from under the upload): drop the insert.
  if (!entries || !entry) return
  // While a sibling still shares the position, append a line break so a
  // multi-file batch stacks one embed per line whatever the settle order.
  // Embed order is resolution order, not file order.
  const stacked = entries.some((e) => e.id !== id && e.pos === entry.pos)
  const embed = `![[${target}]]${stacked ? view.state.lineBreak : ''}`
  view.dispatch({
    changes: { from: entry.pos, insert: embed },
    effects: resolvePendingEffect.of(id),
  })
}

function cancelUpload(view: EditorView, id: number): void {
  if (destroyedViews.has(view)) return
  const entries = view.state.field(pendingAttachmentsField, false)
  if (!entries?.some((e) => e.id === id)) return
  view.dispatch({ effects: removePendingEffect.of(id) })
}

/**
 * Start the upload flow for `files` at `pos`: one marker per file, then one
 * resolve dispatch per settled save. No-op when the editor is read-only or the
 * provider has no `saveAttachment`. Failures remove the marker silently.
 */
function queueUploads(view: EditorView, files: readonly File[], pos: number): void {
  if (view.state.readOnly) return
  const options = view.state.facet(optionsFacet)
  const save = options?.provider.saveAttachment
  if (!options || !save || files.length === 0) return
  const queued = files.map((file) => ({ file, id: nextId++ }))
  view.dispatch({
    effects: queued.map(({ file, id }) => addPendingEffect.of({ id, pos, name: file.name })),
  })
  for (const { file, id } of queued) {
    save.call(options.provider, file, options.notePath).then(
      (target) => finishUpload(view, id, target),
      () => cancelUpload(view, id),
    )
  }
}

/** Paste and drop upload only into a writable editor with a provider that saves. */
function acceptsAttachments(view: EditorView): boolean {
  return !view.state.readOnly && !!view.state.facet(optionsFacet)?.provider.saveAttachment
}

/**
 * Paste handler: claims the event and starts the upload flow at the main
 * selection head when files are present, the editor is writable, and the
 * provider can save them; returns false otherwise so CodeMirror's defaults
 * apply. Exported for tests.
 */
export function handleAttachmentPaste(event: ClipboardEvent, view: EditorView): boolean {
  if (!acceptsAttachments(view)) return false
  const files = event.clipboardData?.files
  if (!files?.length) return false
  event.preventDefault()
  queueUploads(view, Array.from(files), view.state.selection.main.head)
  return true
}

/**
 * Drop handler: like paste, at the drop coordinates (falling back to the main
 * selection head when they map to no position). Exported for tests.
 */
export function handleAttachmentDrop(event: DragEvent, view: EditorView): boolean {
  if (!acceptsAttachments(view)) return false
  const files = event.dataTransfer?.files
  if (!files?.length) return false
  event.preventDefault()
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
  queueUploads(view, Array.from(files), pos ?? view.state.selection.main.head)
  return true
}

export const attachmentsPlugin = defineEditorPlugin({
  id: 'core.attachments',
  theme: EditorView.theme({
    '.cm-attachment-pending': {
      display: 'inline-block',
      padding: '0 0.4em',
      borderRadius: '4px',
      fontSize: '0.85em',
      fontStyle: 'italic',
      backgroundColor: 'var(--markdown-code-bg, #f6f8fa)',
      color: 'var(--markdown-muted, #656d76)',
    },
  }),
  extensions: [
    pendingAttachmentsField,
    destroyWatcher,
    dropCursor(),
    EditorView.domEventHandlers({ paste: handleAttachmentPaste, drop: handleAttachmentDrop }),
  ],
})

/**
 * Save `files` through `provider.saveAttachment` and insert an `![[target]]`
 * embed per file at the main selection head — the same flow paste and drop
 * run. No-op when the editor is read-only or the provider has no
 * `saveAttachment`.
 *
 * @experimental
 */
export function insertAttachments(view: EditorView, files: readonly File[]): void {
  queueUploads(view, files, view.state.selection.main.head)
}
