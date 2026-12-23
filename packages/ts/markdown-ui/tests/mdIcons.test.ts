/**
 * `mdRenderIcon` covers the engine's catalogue: every command that declares an
 * `icon` renders through it (jsdom) and names an icon lucide actually
 * carries, and a name that is not a lucide token renders nothing.
 */

import { describe, expect, test } from 'vitest'

const { EditorState } = await import('@codemirror/state')
const { allCommands, markdownEditorExtensions } = await import('@osdlc/markdown-editor')
const { mdRenderIcon } = await import('../app/utils/mdIcons')
const lucide = (await import('@iconify-json/lucide/icons.json')).default as {
  icons: Record<string, unknown>
  aliases?: Record<string, unknown>
}

/** A token names a real icon, so a typo is a test failure and not a blank span. */
function inLucide(token: string): boolean {
  const name = token.replace(/^i-lucide-/, '')
  return name in lucide.icons || name in (lucide.aliases ?? {})
}

type LinkResolution = import('@osdlc/markdown-editor').LinkResolution

/** Minimal vault seam; nothing here resolves. */
const provider = {
  searchNotes: async () => [],
  searchTags: async () => [],
  resolveLink: (target: string): LinkResolution => ({ kind: 'missing', display: target }),
  assetUrl: () => null,
}

describe('mdRenderIcon', () => {
  test('every catalogue icon renders', () => {
    const state = EditorState.create({
      doc: '',
      extensions: markdownEditorExtensions({ provider }),
    })
    const icons = allCommands(state)
      .map((command) => command.icon)
      .filter((icon): icon is string => typeof icon === 'string')
    expect(icons.length).toBeGreaterThan(0)

    const missing = icons.filter((icon) => mdRenderIcon(icon) === null)
    expect(missing).toEqual([])

    // A token the collection does not carry renders a span that stays blank,
    // so the catalogue is spell-checked against lucide itself.
    expect(icons.filter((icon) => !inLucide(icon))).toEqual([])

    const el = mdRenderIcon('i-lucide-bold')
    expect(el?.tagName).toBe('SPAN')
    expect(el?.className).toBe('i-lucide-bold')
    expect(el?.getAttribute('aria-hidden')).toBe('true')
  })

  test('a host token outside the catalogue renders, and a non-token does not', () => {
    // What a `LoadedNote.icon` carries: a kind glyph this package never lists.
    expect(mdRenderIcon('i-lucide-terminal')?.className).toBe('i-lucide-terminal')
    expect(inLucide('i-lucide-terminal')).toBe(true)
    expect(mdRenderIcon('i-heroicons-bolt')).toBeNull()
    expect(mdRenderIcon('lucide-bold')).toBeNull()
    expect(mdRenderIcon('')).toBeNull()
  })
})
