import { describe, expect, test } from 'vitest'
import { mdCanvasRenderer } from '../app/utils/mdCanvasRenderer'

describe('mdCanvasRenderer', () => {
  test('declares the seam contract', () => {
    const renderer = mdCanvasRenderer()
    expect(renderer.id).toBe('markdown-render')
    expect(renderer.sanitized).toBe(true)
  })

  test('renders a wikilink through the markdown-render pipeline', async () => {
    const html = await mdCanvasRenderer().render('See [[Note]] here')
    expect(html).toContain('<a class="wikilink')
    expect(html).toContain('Note</a>')
  })

  test('the pipeline strips event handlers from raw HTML', async () => {
    const html = await mdCanvasRenderer().render('<img src="x" onerror="alert(1)">\n\nok')
    expect(html).not.toContain('onerror')
    expect(html).toContain('ok')
  })

  test('forwards render options', async () => {
    const html = await mdCanvasRenderer({
      resolveLink: () => ({ kind: 'note', path: 'vault/Note.md', display: 'Note' }),
    }).render('[[Note]]')
    expect(html).toContain('href="vault/Note.md"')
  })
})

describe('mdCanvasRenderer sanitize option', () => {
  test('does not claim sanitized output when sanitizing is off', () => {
    expect(mdCanvasRenderer({ sanitize: false }).sanitized).toBe(false)
  })
})
