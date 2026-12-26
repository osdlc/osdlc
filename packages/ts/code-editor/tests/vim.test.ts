import { describe, expect, test } from 'vitest'

import { EditorState } from '@codemirror/state'

import { codeVimExtension } from '../src/vim.ts'

describe('codeVimExtension', () => {
  test('off is the empty extension', () => {
    expect(codeVimExtension(false)).toEqual([])
  })

  test('on installs @replit/codemirror-vim, and a state can be built from it', () => {
    const extension = codeVimExtension(true)
    expect(Array.isArray(extension) ? extension.length > 0 : Boolean(extension)).toBe(true)
    expect(() => EditorState.create({ doc: 'one\ntwo\n', extensions: extension })).not.toThrow()
  })
})
