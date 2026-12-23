/**
 * The docs registry — chapter assembly and page addressing.
 *
 * Two behaviours carry the manual and are worth pinning here rather than
 * discovering in a product. **Chapters keep registration order** rather than
 * alphabetising; which chapter that puts first is explained on
 * `useDocChapters` in `app/composables/useDocs.ts`. And **an address is
 * module-qualified**, because ids are only unique within a module: two
 * experiences both shipping `getting-started` is the expected case, not a
 * collision to design away.
 */
import { afterEach, describe, expect, test } from 'vitest'
import {
  docAddress,
  findDoc,
  firstDoc,
  registerDoc,
  resetDocs,
  useDocChapters,
  useDocs,
} from '../app/composables/useDocs'
import { registerModule, disposeModules } from '../app/composables/useContributions'

afterEach(() => {
  resetDocs()
  disposeModules()
})

describe('the registry', () => {
  test('a page is stamped with the module that contributed it', () => {
    registerDoc('agent-pants', 'Agent Pants', {
      id: 'getting-started',
      title: 'Getting started',
      source: () => '# hi',
    })
    const [doc] = useDocs().value
    expect(doc?.from).toBe('agent-pants')
    expect(doc?.fromTitle).toBe('Agent Pants')
    expect(docAddress(doc!)).toBe('agent-pants/getting-started')
  })

  test('two modules may ship the same page id', () => {
    const page = { id: 'getting-started', title: 'Getting started', source: () => '' }
    registerDoc('notes', 'Notes', page)
    registerDoc('agent-pants', 'Agent Pants', page)

    expect(useDocs().value).toHaveLength(2)
    expect(findDoc('notes/getting-started')?.fromTitle).toBe('Notes')
    expect(findDoc('agent-pants/getting-started')?.fromTitle).toBe('Agent Pants')
  })

  test('a duplicate within one module is ignored, not stacked', () => {
    const page = { id: 'dup', title: 'First', source: () => '' }
    registerDoc('a', 'A', page)
    registerDoc('a', 'A', { ...page, title: 'Second' })

    expect(useDocs().value).toHaveLength(1)
    expect(useDocs().value[0]?.title).toBe('First')
  })

  test('the disposer removes by identity', () => {
    const dispose = registerDoc('a', 'A', { id: 'p', title: 'P', source: () => '' })
    registerDoc('b', 'B', { id: 'p', title: 'P', source: () => '' })
    dispose()

    expect(useDocs().value).toHaveLength(1)
    expect(useDocs().value[0]?.from).toBe('b')
  })

  test('an unknown address resolves to nothing rather than throwing', () => {
    expect(findDoc('nobody/nothing')).toBeUndefined()
    expect(findDoc(undefined)).toBeUndefined()
    expect(firstDoc()).toBeUndefined()
  })
})

describe('ordering', () => {
  test('chapters keep registration order; pages sort by order then title', () => {
    registerDoc('second', 'Second', { id: 'b', title: 'B', order: 20, source: () => '' })
    registerDoc('second', 'Second', { id: 'a', title: 'A', order: 10, source: () => '' })
    registerDoc('first', 'First', { id: 'c', title: 'C', source: () => '' })

    const chapters = useDocChapters().value
    expect(chapters.map((c) => c.from)).toEqual(['second', 'first'])
    expect(chapters[0]?.pages.map((p) => p.id)).toEqual(['a', 'b'])
  })

  test('pages declaring no order fall back to title, never to arbitrary', () => {
    registerDoc('a', 'A', { id: 'z', title: 'Zebra', source: () => '' })
    registerDoc('a', 'A', { id: 'm', title: 'Moose', source: () => '' })
    registerDoc('a', 'A', { id: 'first', title: 'Aardvark', order: 1, source: () => '' })

    expect(useDocs().value.map((d) => d.id)).toEqual(['first', 'm', 'z'])
  })

  test('the manual opens on the first page of the first chapter', () => {
    registerDoc('a', 'A', { id: 'late', title: 'Late', order: 90, source: () => '' })
    registerDoc('a', 'A', { id: 'early', title: 'Early', order: 10, source: () => '' })
    registerDoc('b', 'B', { id: 'other', title: 'Other', order: 1, source: () => '' })

    expect(docAddress(firstDoc()!)).toBe('a/early')
  })
})

describe('registered through a module manifest', () => {
  test("contributed docs land in the registry under the module's own title", () => {
    registerModule({
      id: 'agent-pants',
      title: 'Agent Pants',
      contributes: {
        docs: [{ id: 'publishing', title: 'Publishing', source: () => '# Publishing' }],
      },
    })

    const doc = findDoc('agent-pants/publishing')
    expect(doc?.fromTitle).toBe('Agent Pants')
    expect(doc?.title).toBe('Publishing')
  })

  test('a module contributing no docs adds no chapter', () => {
    registerModule({ id: 'quiet', title: 'Quiet' })
    expect(useDocChapters().value).toHaveLength(0)
  })
})

describe('sources', () => {
  test('a loader may be sync or async; both are awaited the same', async () => {
    registerDoc('a', 'A', { id: 'sync', title: 'Sync', order: 1, source: () => 'plain' })
    registerDoc('a', 'A', {
      id: 'async',
      title: 'Async',
      order: 2,
      source: () => Promise.resolve('lazy'),
    })

    expect(await findDoc('a/sync')!.source()).toBe('plain')
    expect(await findDoc('a/async')!.source()).toBe('lazy')
  })
})
