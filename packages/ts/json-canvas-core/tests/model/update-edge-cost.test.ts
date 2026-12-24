/**
 * What `updateEdge` reads. It once built a set of every node id on each call, so
 * a batch cost the number of updates times the number of nodes. Counting reads
 * keeps the test independent of the speed of the machine.
 */

import { expect, it } from 'vitest'

import { executeBatch } from '../../src/model/executor.ts'
import type { UpdateEdgeOperation } from '../../src/model/types.ts'
import type { ICanvasContent, INode } from '../../src/types.ts'

/** The times a node's id is read while one batch runs `count` edge updates. */
function idReads(count: number, updates: UpdateEdgeOperation['updates']): number {
  let reads = 0
  const nodes = Array.from({ length: 50 }, (_, index): INode => {
    const node = { type: 'text', x: 0, y: 0, width: 100, height: 50, text: '' } as const
    return Object.defineProperty({ ...node, id: '' }, 'id', {
      enumerable: true,
      configurable: true,
      get: () => {
        reads++
        return `n${index}`
      },
    })
  })
  const canvas: ICanvasContent = {
    nodes,
    edges: Array.from({ length: 20 }, (_, index) => ({
      id: `e${index}`,
      fromNode: 'n0',
      toNode: 'n49',
    })),
  }

  const result = executeBatch(
    canvas,
    Array.from({ length: count }, (_, index) => ({
      type: 'updateEdge',
      edgeId: `e${index}`,
      updates,
    })),
  )
  expect(result.success).toBe(true)
  return reads
}

it('reads no more nodes for more updates that keep both endpoints', () => {
  const updates = { label: 'x', color: '1', toSide: 'left' } as const
  expect(idReads(20, updates)).toBe(idReads(1, updates))
})

it('reads nodes only up to the new endpoint of an update that sets one', () => {
  const updates = { fromNode: 'n4' }
  // Finding n4 reads five ids. The other 45 nodes stay unread.
  expect(idReads(20, updates) - idReads(1, updates)).toBe(19 * 5)
})
