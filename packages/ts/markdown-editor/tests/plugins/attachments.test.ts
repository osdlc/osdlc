/**
 * Attachments plugin tests: pending markers and their mapping, resolve and
 * reject flows, per-line stacking of multi-file batches, paste/drop handlers,
 * and the destroyed-view guard. Runs a real EditorView under happy-dom.
 */

import { describe, expect, test } from 'vitest'
import { helpers } from '../setup-dom.ts'

const { EditorSelection, EditorState } = await import('@codemirror/state')
const { EditorView } = await import('@codemirror/view')
const { markdownEditorExtensions } = await import('../../src/index.ts')
const { handleAttachmentDrop, handleAttachmentPaste, insertAttachments, pendingAttachmentsField } =
  await import('../../src/plugins/attachments.ts')

interface UploadCall {
  file: File
  notePath: string | undefined
  resolve(target: string): void
  reject(err: unknown): void
}

interface MountOptions {
  selection?: number
  notePath?: string
  /** false leaves `saveAttachment` off the provider. */
  withSave?: boolean
  readOnly?: boolean
}

/** A mounted view whose provider records `saveAttachment` calls as deferreds. */
function mount(doc = '', options: MountOptions = {}) {
  const calls: UploadCall[] = []
  const provider = helpers.stubProvider()
  if (options.withSave !== false) {
    provider.saveAttachment = (file, notePath) =>
      new Promise<string>((resolve, reject) => {
        calls.push({ file, notePath, resolve, reject })
      })
  }
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  const view = new EditorView({
    state: EditorState.create({
      doc,
      ...(options.selection != null
        ? { selection: EditorSelection.cursor(options.selection) }
        : {}),
      extensions: markdownEditorExtensions({
        provider,
        ...(options.notePath !== undefined ? { notePath: options.notePath } : {}),
        ...(options.readOnly ? { readOnly: true } : {}),
      }),
    }),
    parent,
  })
  return { view, calls, parent }
}

function file(name = 'pic.png'): File {
  return new File(['x'], name, { type: 'image/png' })
}

function pending(view: InstanceType<typeof EditorView>) {
  return view.state.field(pendingAttachmentsField)
}

/** Let settled `saveAttachment` promises run their callbacks. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe('insertAttachments', () => {
  test('adds a pending marker widget, then inserts the embed at it on resolve', async () => {
    const { view, calls } = mount('ab', { selection: 1 })
    insertAttachments(view, [file('pic.png')])
    expect(pending(view)).toEqual([{ id: expect.any(Number), pos: 1, name: 'pic.png' }])
    expect(view.dom.querySelector('.cm-attachment-pending')?.textContent).toBe('Uploading pic.png…')

    calls[0]?.resolve('returned/target.png')
    await settle()
    expect(view.state.doc.toString()).toBe('a![[returned/target.png]]b')
    expect(pending(view)).toEqual([])
    expect(view.dom.querySelector('.cm-attachment-pending')).toBeNull()
    view.destroy()
  })

  test('marker maps through an edit before it; embed lands shifted', async () => {
    const { view, calls } = mount('hello', { selection: 5 })
    insertAttachments(view, [file()])
    view.dispatch({ changes: { from: 0, insert: 'XX' } })
    expect(pending(view)[0]?.pos).toBe(7)

    calls[0]?.resolve('t.png')
    await settle()
    expect(view.state.doc.toString()).toBe('XXhello![[t.png]]')
    view.destroy()
  })

  test('an edit after the marker leaves it unshifted', async () => {
    const { view, calls } = mount('hello', { selection: 2 })
    insertAttachments(view, [file()])
    view.dispatch({ changes: { from: 4, insert: 'YY' } })
    expect(pending(view)[0]?.pos).toBe(2)

    calls[0]?.resolve('t.png')
    await settle()
    expect(view.state.doc.toString()).toBe('he![[t.png]]llYYo')
    view.destroy()
  })

  test('a deletion spanning the marker drops it, and the resolve inserts nothing', async () => {
    const { view, calls } = mount('hello', { selection: 2 })
    insertAttachments(view, [file()])
    view.dispatch({ changes: { from: 1, to: 4 } })
    expect(pending(view)).toEqual([])

    calls[0]?.resolve('t.png')
    await settle()
    expect(view.state.doc.toString()).toBe('ho')
    view.destroy()
  })

  test('reject removes the marker and leaves the document unchanged', async () => {
    const { view, calls } = mount('doc', { selection: 3 })
    insertAttachments(view, [file()])
    expect(pending(view)).toHaveLength(1)

    calls[0]?.reject(new Error('save failed'))
    await settle()
    expect(pending(view)).toEqual([])
    expect(view.state.doc.toString()).toBe('doc')
    view.destroy()
  })

  test('read-only editor: nothing is uploaded or embedded', async () => {
    const { view, calls } = mount('ab', { readOnly: true })
    insertAttachments(view, [file()])
    expect(calls).toHaveLength(0)
    expect(pending(view)).toHaveLength(0)
    expect(view.state.doc.toString()).toBe('ab')
    view.destroy()
  })

  test('no saveAttachment on the provider: silent no-op', () => {
    const { view } = mount('doc', { withSave: false, selection: 1 })
    insertAttachments(view, [file()])
    expect(pending(view)).toEqual([])
    expect(view.state.doc.toString()).toBe('doc')
    view.destroy()
  })

  test('multiple files resolve one embed per line, in order', async () => {
    const { view, calls } = mount('', { selection: 0 })
    insertAttachments(view, [file('a.png'), file('b.png')])
    expect(pending(view)).toHaveLength(2)

    calls[0]?.resolve('a.png')
    await settle()
    calls[1]?.resolve('b.png')
    await settle()
    expect(view.state.doc.toString()).toBe('![[a.png]]\n![[b.png]]')
    expect(pending(view)).toEqual([])
    view.destroy()
  })

  test('out-of-order resolution still stacks one embed per line', async () => {
    const { view, calls } = mount('', { selection: 0 })
    insertAttachments(view, [file('a.png'), file('b.png')])

    // The second file settles first; embed order is resolution order.
    calls[1]?.resolve('b.png')
    await settle()
    calls[0]?.resolve('a.png')
    await settle()
    expect(view.state.doc.toString()).toBe('![[b.png]]\n![[a.png]]')
    expect(pending(view)).toEqual([])
    view.destroy()
  })

  test('forwards notePath to saveAttachment', () => {
    const { view, calls } = mount('', { notePath: 'notes/alpha.md' })
    insertAttachments(view, [file()])
    expect(calls[0]?.notePath).toBe('notes/alpha.md')
    view.destroy()
  })

  test('a resolve after view.destroy() throws nothing and changes nothing', async () => {
    const { view, calls } = mount('doc', { selection: 1 })
    insertAttachments(view, [file()])
    view.destroy()

    calls[0]?.resolve('t.png')
    await settle()
    expect(view.state.doc.toString()).toBe('doc')
  })
})

/** A structural paste event; happy-dom's real ClipboardEvent also carries files. */
function pasteEvent(files: File[]) {
  let prevented = false
  const event = {
    clipboardData: files.length > 0 ? { files } : null,
    preventDefault: () => {
      prevented = true
    },
  } as unknown as ClipboardEvent
  return { event, wasPrevented: () => prevented }
}

/** happy-dom's DragEvent drops `dataTransfer`, so drop events stay structural. */
function dropEvent(files: File[]) {
  let prevented = false
  const event = {
    dataTransfer: files.length > 0 ? { files } : null,
    clientX: 0,
    clientY: 0,
    preventDefault: () => {
      prevented = true
    },
  } as unknown as DragEvent
  return { event, wasPrevented: () => prevented }
}

describe('paste handler', () => {
  test('claims a paste carrying files and starts the flow at the selection head', () => {
    const { view, calls } = mount('ab', { selection: 1 })
    const { event, wasPrevented } = pasteEvent([file('pic.png')])
    expect(handleAttachmentPaste(event, view)).toBe(true)
    expect(wasPrevented()).toBe(true)
    expect(pending(view)).toEqual([{ id: expect.any(Number), pos: 1, name: 'pic.png' }])
    expect(calls).toHaveLength(1)
    view.destroy()
  })

  test('a real ClipboardEvent dispatched on the content DOM reaches the handler', () => {
    const { view, calls } = mount('ab', { selection: 2 })
    const dt = new DataTransfer()
    dt.items.add(file('real.png'))
    view.contentDOM.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
    )
    expect(pending(view)).toEqual([{ id: expect.any(Number), pos: 2, name: 'real.png' }])
    expect(calls).toHaveLength(1)
    view.destroy()
  })

  test('read-only editor: a pasted file is not uploaded or embedded', async () => {
    const { view, calls } = mount('ab', { selection: 0, readOnly: true })
    const dt = new DataTransfer()
    dt.items.add(file('real.png'))
    view.contentDOM.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
    )
    const { event, wasPrevented } = pasteEvent([file('pic.png')])
    expect(handleAttachmentPaste(event, view)).toBe(false)
    expect(wasPrevented()).toBe(false)
    await settle()
    expect(calls).toHaveLength(0)
    expect(pending(view)).toEqual([])
    expect(view.state.doc.toString()).toBe('ab')
    view.destroy()
  })

  test('paste without files returns false and does not preventDefault', () => {
    const { view } = mount('ab')
    const { event, wasPrevented } = pasteEvent([])
    expect(handleAttachmentPaste(event, view)).toBe(false)
    expect(wasPrevented()).toBe(false)
    view.destroy()
  })

  test('no saveAttachment: returns false without touching the event', () => {
    const { view } = mount('ab', { withSave: false })
    const { event, wasPrevented } = pasteEvent([file()])
    expect(handleAttachmentPaste(event, view)).toBe(false)
    expect(wasPrevented()).toBe(false)
    expect(pending(view)).toEqual([])
    view.destroy()
  })
})

describe('drop handler', () => {
  test('claims a drop carrying files at the posAtCoords position', () => {
    const { view, calls } = mount('hello', { selection: 3 })
    const { event, wasPrevented } = dropEvent([file('drop.png')])
    expect(handleAttachmentDrop(event, view)).toBe(true)
    expect(wasPrevented()).toBe(true)
    // happy-dom has no layout: (0,0) maps to position 0.
    expect(pending(view)).toEqual([{ id: expect.any(Number), pos: 0, name: 'drop.png' }])
    expect(calls).toHaveLength(1)
    view.destroy()
  })

  test('unmappable drop coordinates fall back to the selection head', () => {
    const { view, calls } = mount('hello', { selection: 3 })
    // The overload set demands a number for `precise: false`; the null branch
    // is exactly what this test forces.
    view.posAtCoords = (() => null) as unknown as typeof view.posAtCoords
    const { event } = dropEvent([file('drop.png')])
    expect(handleAttachmentDrop(event, view)).toBe(true)
    expect(pending(view)).toEqual([{ id: expect.any(Number), pos: 3, name: 'drop.png' }])
    expect(calls).toHaveLength(1)
    view.destroy()
  })

  test('read-only editor: a dropped file is not uploaded or embedded', () => {
    const { view, calls } = mount('ab', { readOnly: true })
    const { event, wasPrevented } = dropEvent([file('drop.png')])
    expect(handleAttachmentDrop(event, view)).toBe(false)
    expect(wasPrevented()).toBe(false)
    expect(calls).toHaveLength(0)
    expect(pending(view)).toEqual([])
    view.destroy()
  })

  test('drop without files returns false and does not preventDefault', () => {
    const { view } = mount('ab')
    const { event, wasPrevented } = dropEvent([])
    expect(handleAttachmentDrop(event, view)).toBe(false)
    expect(wasPrevented()).toBe(false)
    view.destroy()
  })

  test('no saveAttachment: returns false without touching the event', () => {
    const { view } = mount('ab', { withSave: false })
    const { event, wasPrevented } = dropEvent([file()])
    expect(handleAttachmentDrop(event, view)).toBe(false)
    expect(wasPrevented()).toBe(false)
    view.destroy()
  })
})
