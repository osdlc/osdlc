// The cached provider's contract with its sources. Polish's
// usePolishMarkdownProvider.test.ts covers batching, invalidation and assets
// through its adapter; this covers what an adapter relies on.
import { describe, expect, test } from 'vitest'
import { createMdCachedProvider, type MdCachedSources } from '../app/utils/mdCachedProvider'

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function sources(over: Partial<MdCachedSources> = {}) {
  const asked: string[][] = []
  const read: string[] = []
  const base: MdCachedSources = {
    async resolveTargets(_from, targets) {
      asked.push(targets)
      return targets.map((target) => ({ target, path: target === 'a' ? 'a.md' : null }))
    },
    async readNote(path) {
      read.push(path)
      return {
        body: `body of ${path}`,
        frontmatterYaml: 'k: v',
        links: [{ target: 'seeded', path: 'x/seeded.md' }],
      }
    },
    async assetUrl() {
      return null
    },
  }
  return { sources: { ...base, ...over }, asked, read }
}

describe('createMdCachedProvider', () => {
  test('a loaded note seeds its own links, so they resolve with no request', async () => {
    const s = sources()
    const provider = createMdCachedProvider(s.sources)
    expect(await provider.loadNote!('n.md')).toEqual({
      body: 'body of n.md',
      frontmatterYaml: 'k: v',
    })
    expect(provider.resolveLink('seeded', 'n.md')).toMatchObject({
      kind: 'note',
      path: 'x/seeded.md',
    })
    expect(s.asked).toEqual([])
  })

  test('a source answering null for a note loads nothing, and a note is read once', async () => {
    const s = sources({ readNote: async () => null })
    const provider = createMdCachedProvider(s.sources)
    expect(await provider.loadNote!('pic.png')).toBeNull()
    const t = sources()
    const cached = createMdCachedProvider(t.sources)
    await cached.loadNote!('n.md')
    await cached.loadNote!('n.md')
    expect(t.read).toEqual(['n.md'])
  })

  test('a reset forgets resolutions and asks again', async () => {
    const s = sources()
    const provider = createMdCachedProvider(s.sources)
    provider.resolveLink('a', 'n.md')
    await settle()
    expect(provider.resolveLink('a', 'n.md').kind).toBe('note')
    provider.reset()
    expect(provider.resolveLink('a', 'n.md').kind).toBe('missing')
    await settle()
    expect(s.asked).toEqual([['a'], ['a']])
  })
})
