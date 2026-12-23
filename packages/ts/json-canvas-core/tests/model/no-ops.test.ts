/**
 * An operation that changes nothing returns the canvas it was given, which
 * history reads as "record no step and keep the redo stack".
 */

import { describe, expect, it } from 'vitest'

import { executeBatch, executeOperation } from '../../src/model/executor.ts'
import { SnapshotHistory } from '../../src/model/history.ts'
import type { CanvasOperation } from '../../src/model/types.ts'
import type { ICanvasContent, INode } from '../../src/types.ts'

const node = (id: string): INode => ({
  id,
  type: 'text',
  x: 0,
  y: 0,
  width: 100,
  height: 50,
  text: id,
})

const canvas = (): ICanvasContent => ({
  nodes: [node('a'), node('b'), node('c')],
  edges: [{ id: 'e', fromNode: 'a', toNode: 'b', label: 'x' }],
})

const NO_OPS: [string, CanvasOperation][] = [
  ['deleteNodes with no ids', { type: 'deleteNodes', nodeIds: [] }],
  ['deleteEdges with no ids', { type: 'deleteEdges', edgeIds: [] }],
  ['duplicateNodes with no ids', { type: 'duplicateNodes', nodeIds: [], offsetX: 1, offsetY: 1 }],
  ['updateNode with no updates', { type: 'updateNode', nodeId: 'a', updates: {} }],
  ['updateNode to the same values', { type: 'updateNode', nodeId: 'a', updates: { x: 0 } }],
  [
    'updateNode that clears an absent property',
    {
      type: 'updateNode',
      nodeId: 'a',
      updates: { color: undefined },
    } as unknown as CanvasOperation,
  ],
  ['updateEdge to the same values', { type: 'updateEdge', edgeId: 'e', updates: { label: 'x' } }],
]

describe('an operation that changes nothing', () => {
  it.each(NO_OPS)('%s returns the same canvas and reports no created ids', (_name, operation) => {
    const before = canvas()
    const result = executeOperation(before, operation)
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.canvas).toBe(before)
    expect(result).not.toHaveProperty('created')
    // The README warns of this: the input is the result, so it is frozen too.
    expect(Object.isFrozen(before.nodes[0])).toBe(true)
  })

  it('returns the same canvas from a batch, nested or not', () => {
    const operations = NO_OPS.map(([, operation]) => operation)
    const before = canvas()
    const result = executeBatch(before, [...operations, { type: 'batch', operations }])
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.canvas).toBe(before)
    expect(result).not.toHaveProperty('created')

    const history = new SnapshotHistory(before)
    history.executeBatch(operations)
    history.executeBatch([])
    expect(history.undoSize).toBe(0)
  })

  it('a batch that undoes its own changes still counts as a change', () => {
    const before = canvas()
    const history = new SnapshotHistory(before)
    history.executeBatch([
      { type: 'moveNodes', nodeIds: ['a'], deltaX: 5, deltaY: 0 },
      { type: 'moveNodes', nodeIds: ['a'], deltaX: -5, deltaY: 0 },
    ])
    expect(history.current).toEqual(before)
    expect(history.undoSize).toBe(1)
  })

  it.each(NO_OPS)('%s records no step and keeps redo', (_name, operation) => {
    const history = new SnapshotHistory(canvas())
    history.execute({ type: 'moveNodes', nodeIds: ['a'], deltaX: 5, deltaY: 0 })
    history.undo()
    history.execute(operation)
    expect([history.undoSize, history.redoSize]).toEqual([0, 1])
  })
})

it('deleteNodes keeps the edges array when no edge goes', () => {
  const before = canvas()
  const result = executeOperation(before, { type: 'deleteNodes', nodeIds: ['c'] })
  expect(result.success).toBe(true)
  if (result.success) {
    expect(result.canvas.nodes.map((n) => n.id)).toEqual(['a', 'b'])
    expect(result.canvas.edges).toBe(before.edges)
  }
})
