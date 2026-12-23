/**
 * `computePathChange`'s ancestor split and per-kind highlighting, plus the
 * mounted component's dense/side-by-side switch and accessibility hooks.
 */
import { describe, expect, test } from 'vitest'

import { mountComponent } from '../setup/mountComponent'
import DsPathChange, {
  computePathChange,
  describeOperation,
  type DsPathChangeNode,
} from '../../app/components/DsPathChange.vue'

/** Walks a node chain by following its single child at each level. */
function chain(node: DsPathChangeNode | null): DsPathChangeNode[] {
  const out: DsPathChangeNode[] = []
  let cur = node
  while (cur) {
    out.push(cur)
    cur = cur.children?.[0] ?? null
  }
  return out
}

describe('computePathChange — ancestor split', () => {
  test('factors the shared leading folders out of both sides', () => {
    const result = computePathChange({
      from: 'marketplaces/acme/plugins/review/skills/release-notes/release-notes.md',
      to: 'marketplaces/acme/plugins/review/skills/release-log/release-log.md',
      kind: 'rename',
    })
    expect(result.ancestor).toEqual(['marketplaces', 'acme', 'plugins', 'review', 'skills'])
    expect(chain(result.before).map((n) => n.label)).toEqual(['release-notes', 'release-notes.md'])
    expect(chain(result.after).map((n) => n.label)).toEqual(['release-log', 'release-log.md'])
  })

  test('an unrelated `to` (a delete into trash) produces an empty ancestor', () => {
    const result = computePathChange({
      from: 'marketplaces/acme/plugins/review/skills/release-notes/release-notes.md',
      to: '.trash/release-notes/release-notes.md',
      kind: 'delete',
    })
    expect(result.ancestor).toEqual([])
  })
})

describe('computePathChange — highlighting', () => {
  test('rename marks both the renamed folder and the renamed file', () => {
    const result = computePathChange({
      from: 'skills/release-notes/release-notes.md',
      to: 'skills/release-log/release-log.md',
      kind: 'rename',
    })
    expect(chain(result.before).map((n) => n.changed)).toEqual([true, true])
    expect(chain(result.after).map((n) => n.changed)).toEqual([true, true])
  })

  test('a move to a different plugin only marks the plugin segment', () => {
    const result = computePathChange({
      from: 'marketplaces/acme/plugins/review/skills/release-notes/release-notes.md',
      to: 'marketplaces/acme/plugins/security/skills/release-notes/release-notes.md',
      kind: 'move',
    })
    // remainder: [review|security, skills, release-notes, release-notes.md]
    expect(chain(result.before).map((n) => [n.label, n.changed])).toEqual([
      ['review', true],
      ['skills', false],
      ['release-notes', false],
      ['release-notes.md', false],
    ])
    expect(chain(result.after).map((n) => [n.label, n.changed])).toEqual([
      ['security', true],
      ['skills', false],
      ['release-notes', false],
      ['release-notes.md', false],
    ])
  })

  test('a move aligns from both ends, so the shared trailing segments read as unchanged', () => {
    const result = computePathChange({
      from: 'marketplaces/acme/plugins/review/skills/commit-message.md',
      to: 'marketplaces/acme/skills/commit-message.md',
      kind: 'move',
    })
    expect(result.ancestor).toEqual(['marketplaces', 'acme'])
    // remainder: before=[plugins, review, skills, commit-message.md], after=[skills, commit-message.md]
    // trailing shared: [skills, commit-message.md], unchanged on the before side.
    expect(chain(result.before).map((n) => [n.label, n.changed])).toEqual([
      ['plugins', true],
      ['review', true],
      ['skills', false],
      ['commit-message.md', false],
    ])
    // The trailing match consumes the entire after-side remainder, so the
    // first trailing segment (`skills`) is promoted to changed instead of
    // the after side going fully plain.
    expect(chain(result.after).map((n) => [n.label, n.changed])).toEqual([
      ['skills', true],
      ['commit-message.md', false],
    ])
  })

  test('a folder-only rename leaves an unchanged file plain under the renamed folder, on both sides', () => {
    const result = computePathChange({
      from: 'skills/release-notes/commit-message.md',
      to: 'skills/release-log/commit-message.md',
      kind: 'rename',
    })
    expect(chain(result.before).map((n) => [n.label, n.changed])).toEqual([
      ['release-notes', true],
      ['commit-message.md', false],
    ])
    expect(chain(result.after).map((n) => [n.label, n.changed])).toEqual([
      ['release-log', true],
      ['commit-message.md', false],
    ])
  })

  test('a move to a shallower destination trims each side to just the segments that actually differ', () => {
    const result = computePathChange({
      from: 'marketplaces/acme/plugins/review/skills/commands/verify.md',
      to: 'marketplaces/tools/verify.md',
      kind: 'move',
    })
    expect(result.ancestor).toEqual(['marketplaces'])
    expect(chain(result.before).map((n) => [n.label, n.changed])).toEqual([
      ['acme', true],
      ['plugins', true],
      ['review', true],
      ['skills', true],
      ['commands', true],
      ['verify.md', false],
    ])
    expect(chain(result.after).map((n) => [n.label, n.changed])).toEqual([
      ['tools', true],
      ['verify.md', false],
    ])
  })

  test('edge rule: when the trailing match would swallow a whole side, the first trailing segment is promoted so the change stays visible', () => {
    const result = computePathChange({
      from: 'commit-message.md',
      to: 'skills/commit-message.md',
      kind: 'move',
    })
    expect(result.ancestor).toEqual([])
    // The before side is nothing but the shared file name — trailing match
    // would otherwise consume the whole remainder, leaving nothing marked
    // changed. It gets promoted to carry the removed treatment instead.
    expect(chain(result.before).map((n) => [n.label, n.changed])).toEqual([
      ['commit-message.md', true],
    ])
    expect(chain(result.after).map((n) => [n.label, n.changed])).toEqual([
      ['skills', true],
      ['commit-message.md', false],
    ])
  })

  test('peers attach under the bundle folder on both sides, unmarked, for a rename', () => {
    const result = computePathChange({
      from: 'skills/release-notes/release-notes.md',
      to: 'skills/release-log/release-log.md',
      kind: 'rename',
      children: ['SKILL.md', 'references/template.md'],
    })
    const beforeBundle = chain(result.before)[0]!
    const labels = beforeBundle.children!.map((c) => c.label)
    expect(labels).toEqual(['release-notes.md', 'SKILL.md', 'references'])
    // The aligned leaf (the renamed file) IS changed; only the peers are not.
    const peerNodes = beforeBundle.children!.filter((c) => c.label !== 'release-notes.md')
    expect(peerNodes.every((c) => c.changed === false)).toBe(true)
    const referencesNode = beforeBundle.children!.find((c) => c.label === 'references')!
    expect(referencesNode.children!.map((c) => c.label)).toEqual(['template.md'])
  })

  test('delete: the before entry is marked removed, the trash destination marked added, ancestor context unmarked', () => {
    const result = computePathChange({
      from: 'marketplaces/acme/plugins/review/skills/release-notes/release-notes.md',
      to: '.trash/release-notes/release-notes.md',
      kind: 'delete',
      children: ['SKILL.md'],
    })
    const before = chain(result.before)
    // [marketplaces, acme, plugins, review, skills, release-notes, release-notes.md]
    expect(before.map((n) => n.changed)).toEqual([false, false, false, false, false, true, true])
    const bundleFolder = before[before.length - 2]!
    expect(bundleFolder.children!.map((c) => [c.label, c.changed])).toEqual([
      ['release-notes.md', true],
      ['SKILL.md', true],
    ])

    const after = chain(result.after)
    expect(after.map((n) => [n.label, n.changed])).toEqual([
      ['.trash', false],
      ['release-notes', true],
      ['release-notes.md', true],
    ])
  })

  test('delete with no trash destination renders only the before side, fully removed', () => {
    const result = computePathChange({
      from: 'skills/release-notes/release-notes.md',
      to: null,
      kind: 'delete',
    })
    expect(result.after).toBeNull()
    // remainder is [skills, release-notes, release-notes.md]: the trailing
    // 2-segment unit (the bundle folder + the file) is removed; `skills`
    // is unrelated ancestor context.
    expect(chain(result.before).map((n) => n.changed)).toEqual([false, true, true])
  })

  test('restore mirrors delete: the trash source is removed, the destination is added', () => {
    const result = computePathChange({
      from: '.trash/release-notes/release-notes.md',
      to: 'marketplaces/acme/plugins/review/skills/release-notes/release-notes.md',
      kind: 'restore',
    })
    expect(chain(result.before).map((n) => n.changed)).toEqual([false, true, true])
    const after = chain(result.after)
    expect(after.map((n) => n.changed)).toEqual([false, false, false, false, false, true, true])
  })
})

describe('computePathChange — what a delete marks', () => {
  const marked = (from: string, extra: { children?: string[]; peersMove?: boolean } = {}) =>
    chain(computePathChange({ from, to: null, kind: 'delete', ...extra }).before)
      .filter((n) => n.changed)
      .map((n) => n.label)

  test('a folder marks itself, not the folder it is in', () => {
    expect(marked('notes/projects/old/')).toEqual(['old'])
  })

  test('a plain file marks itself', () => {
    expect(marked('docs/guide/intro.md')).toEqual(['intro.md'])
    expect(marked('intro.md')).toEqual(['intro.md'])
  })

  test('a file named after its folder, or one with peers, takes its folder along', () => {
    expect(marked('skills/review/review.md')).toEqual(['review', 'review.md'])
    expect(marked('skills/review/SKILL.md', { children: ['a.md'] })).toEqual(['review', 'SKILL.md'])
    expect(marked('skills/review/SKILL.md', { peersMove: true })).toEqual(['review', 'SKILL.md'])
  })

  test('dense marks the same entries, though it lists no peers', () => {
    const removed = (dense: boolean) => {
      const m = mountComponent(DsPathChange, {
        from: 'skills/review/SKILL.md',
        kind: 'delete',
        children: ['SKILL.md'],
        dense,
      })
      const labels = m.host.querySelectorAll('.sr-only').length
      m.unmount()
      return labels
    }
    // Dense: the folder and the file. Otherwise the peer as well.
    expect([removed(true), removed(false)]).toEqual([2, 3])
  })
})

describe('describeOperation', () => {
  test('names both endpoints for a normal change', () => {
    expect(describeOperation('rename', 'skills/a/a.md', 'skills/b/b.md')).toBe(
      'Rename skills/a/a.md to skills/b/b.md',
    )
    expect(describeOperation('move', 'a/x.md', 'b/x.md')).toBe('Move a/x.md to b/x.md')
    expect(describeOperation('restore', '.trash/x.md', 'docs/x.md')).toBe(
      'Restore .trash/x.md to docs/x.md',
    )
  })

  test('a delete with no destination says permanently only when it is', () => {
    expect(describeOperation('delete', 'docs/x.md', null)).toBe('Delete docs/x.md')
    expect(describeOperation('delete', 'docs/x.md', null, true)).toBe(
      'Delete docs/x.md permanently',
    )
  })
})

describe('DsPathChange — layout and accessibility', () => {
  const RENAME_PROPS = {
    from: 'skills/release-notes/release-notes.md',
    to: 'skills/release-log/release-log.md',
    kind: 'rename' as const,
  }

  test('the section carries an accessible name describing the operation', () => {
    const mounted = mountComponent(DsPathChange, RENAME_PROPS)
    const section = mounted.host.querySelector('section')!
    expect(section.getAttribute('aria-label')).toBe(
      'Rename skills/release-notes/release-notes.md to skills/release-log/release-log.md',
    )
    mounted.unmount()
  })

  test('a trash delete with no destination path is not announced as permanent', () => {
    // ApDeleteDialog's shape: the entry goes to `.trash/`, with no path to show.
    const trash = mountComponent(DsPathChange, { from: 'skills/a/a.md', to: null, kind: 'delete' })
    expect(trash.host.querySelector('section')!.getAttribute('aria-label')).toBe(
      'Delete skills/a/a.md',
    )
    trash.unmount()

    const gone = mountComponent(DsPathChange, {
      from: 'skills/a/a.md',
      to: null,
      kind: 'delete',
      permanent: true,
    })
    expect(gone.host.querySelector('section')!.getAttribute('aria-label')).toBe(
      'Delete skills/a/a.md permanently',
    )
    gone.unmount()
  })

  test('changed nodes carry a visually hidden removed/added label', () => {
    const mounted = mountComponent(DsPathChange, RENAME_PROPS)
    const before = mounted.host.querySelector('[aria-label="Before"]')!
    const after = mounted.host.querySelector('[aria-label="After"]')!
    expect([...before.querySelectorAll('.sr-only')].map((el) => el.textContent)).toEqual([
      'removed',
      'removed',
    ])
    expect([...after.querySelectorAll('.sr-only')].map((el) => el.textContent)).toEqual([
      'added',
      'added',
    ])
    mounted.unmount()
  })

  test('is side-by-side by default and stacks under dense', () => {
    const wide = mountComponent(DsPathChange, RENAME_PROPS)
    const wideGrid = wide.host.querySelector('.grid')!
    expect(wideGrid.className).toContain('grid-cols-[repeat(auto-fit,minmax(200px,1fr))]')
    wide.unmount()

    const dense = mountComponent(DsPathChange, { ...RENAME_PROPS, dense: true })
    const denseGrid = dense.host.querySelector('.grid')!
    expect(denseGrid.className).toContain('grid-cols-1')
    dense.unmount()
  })

  test('dense collapses peers into a summary line instead of tree nodes', () => {
    const props = { ...RENAME_PROPS, children: ['SKILL.md', 'commit-message.md'] }

    const spread = mountComponent(DsPathChange, props)
    expect(spread.host.textContent).toContain('SKILL.md')
    expect(spread.host.textContent).not.toContain('peer files move with it')
    spread.unmount()

    const dense = mountComponent(DsPathChange, { ...props, dense: true })
    expect(dense.host.textContent).not.toContain('SKILL.md')
    expect(dense.host.textContent).toContain('2 peer files move with it.')
    dense.unmount()
  })

  test('renders a links summary and an expandable list of the affected files', () => {
    const mounted = mountComponent(DsPathChange, {
      ...RENAME_PROPS,
      links: { count: 3, paths: ['docs/a.md', 'docs/b.md', 'docs/c.md'] },
    })
    expect(mounted.host.textContent).toContain('3 links in other files will be rewritten.')
    const items = [...mounted.host.querySelectorAll('details li')].map((el) => el.textContent)
    expect(items).toEqual(['docs/a.md', 'docs/b.md', 'docs/c.md'])
    mounted.unmount()
  })

  test('omits the links line entirely when the count is zero', () => {
    const mounted = mountComponent(DsPathChange, { ...RENAME_PROPS, links: { count: 0 } })
    expect(mounted.host.textContent).not.toContain('rewritten')
    mounted.unmount()
  })
})
