import type { KeyPress, TargetLike } from '../src/index.ts'

/** A key press with no modifier held, landing on `target`. */
export const press = (key: string, extra: Partial<KeyPress> = {}): KeyPress => ({
  key,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...extra,
})

export const body: TargetLike = { tagName: 'BODY', closest: () => null }
export const input: TargetLike = { tagName: 'INPUT', closest: () => null }
/** The editable element of an editor whose wrapper is `.cm-editor`. */
export const editor: TargetLike = {
  tagName: 'DIV',
  isContentEditable: true,
  closest: (selector) => (selector.includes('.cm-editor') ? {} : null),
}
