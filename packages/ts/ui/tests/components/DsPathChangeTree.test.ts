/**
 * `DsPathChangeTree` rendered on its own, as the adopt flow's Plan tab uses it:
 * a path tree drawn on the after side, where a node changed in place reads as
 * modified and any other changed node as added.
 */
import { describe, expect, test } from 'vitest'

import { mountComponent } from '../setup/mountComponent'
import type { DsPathChangeNode } from '../../app/components/DsPathChange.vue'
import DsPathChangeTree from '../../app/components/DsPathChangeTree.vue'

const NODE: DsPathChangeNode = {
  key: 'sdlc',
  label: 'sdlc',
  isFile: false,
  changed: false,
  children: [
    { key: 'sdlc/new.md', label: 'new.md', isFile: true, changed: true },
    { key: 'sdlc/old.md', label: 'old.md', isFile: true, changed: true, modified: true },
  ],
}

describe('DsPathChangeTree standalone', () => {
  test('marks an added leaf "added" and a modified leaf "modified", with the unchanged folder unmarked', () => {
    const mounted = mountComponent(DsPathChangeTree, { node: NODE, side: 'after' })
    const rows = [...mounted.host.querySelectorAll('li > div')]
    expect(rows.map((r) => r.textContent)).toEqual(['sdlc', 'new.mdadded', 'old.mdmodified'])
    expect(rows[1]!.className).toContain('--ds-status-success-wash')
    expect(rows[2]!.className).toContain('--ds-status-warning-wash')
    mounted.unmount()
  })

  test('on the before side a changed leaf is removed whatever its modified flag', () => {
    const mounted = mountComponent(DsPathChangeTree, { node: NODE, side: 'before' })
    const sr = [...mounted.host.querySelectorAll('.sr-only')].map((e) => e.textContent)
    expect(sr).toEqual(['removed', 'removed'])
    mounted.unmount()
  })
})
