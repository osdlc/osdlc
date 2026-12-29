/**
 * An operation refuses what `validateCanvasData` would reject, so a valid
 * canvas stays valid. The cases with a cast are what an untyped caller, or
 * parsed JSON, can send.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

import { validateCanvasData } from '../../src/data/validation.ts'
import { executeBatch, executeOperation } from '../../src/model/executor.ts'
import type { CanvasOperation, ErrorCode, SizeDimension } from '../../src/model/types.ts'
import type { ICanvasContent, IEdge, INode, NodeUpdate } from '../../src/types.ts'

const box = { x: 0, y: 0, width: 100, height: 50 }
const text = (id: string, over: Partial<typeof box> = {}): INode => ({
  id,
  type: 'text',
  text: id,
  ...box,
  ...over,
})

function canvas(): ICanvasContent {
  return {
    nodes: [
      text('a'),
      text('b', { x: 200 }),
      { id: 'f', type: 'file', file: 'a.md', ...box },
      { id: 'g', type: 'group', ...box },
    ],
    edges: [
      { id: 'e1', fromNode: 'a', toNode: 'b' },
      { id: 'e2', fromNode: 'b', toNode: 'a' },
    ],
  }
}

const op = (operation: unknown): CanvasOperation => operation as CanvasOperation

const REFUSED: [name: string, operation: CanvasOperation, code: ErrorCode, message: string][] = [
  [
    'createNode with an empty id',
    { type: 'createNode', node: { ...text('') } },
    'VALIDATION_FAILED',
    'Node id cannot be empty',
  ],
  [
    'createNode without its required property',
    op({ type: 'createNode', node: { type: 'text', ...box } }),
    'VALIDATION_FAILED',
    'Text node must have a text property (string)',
  ],
  [
    'createNode with a subpath that has no #',
    { type: 'createNode', node: { type: 'file', file: 'a.md', subpath: 'Heading', ...box } },
    'VALIDATION_FAILED',
    'File node subpath must start with #',
  ],
  [
    'createNode with an unknown type',
    op({ type: 'createNode', node: { type: 'image', ...box } }),
    'INVALID_NODE_TYPE',
    'Invalid node type "image"',
  ],
  [
    'updateNode with a subpath that has no #',
    { type: 'updateNode', nodeId: 'f', updates: { subpath: 'Heading' } },
    'VALIDATION_FAILED',
    'File node subpath must start with #',
  ],
  [
    'updateNode with an unknown background style',
    op({ type: 'updateNode', nodeId: 'g', updates: { backgroundStyle: 'stretch' } }),
    'VALIDATION_FAILED',
    'Invalid backgroundStyle "stretch"',
  ],
  [
    'updateNode to an unknown type',
    op({ type: 'updateNode', nodeId: 'a', updates: { type: 'image' } }),
    'INVALID_NODE_TYPE',
    'Invalid node type "image"',
  ],
  [
    'updateNode with another id',
    op({ type: 'updateNode', nodeId: 'a', updates: { id: 'b' } }),
    'VALIDATION_FAILED',
    'Node id cannot be changed',
  ],
  [
    'createEdge with an empty id',
    { type: 'createEdge', edge: { id: '', fromNode: 'a', toNode: 'b' } },
    'VALIDATION_FAILED',
    'Edge id cannot be empty',
  ],
  [
    'createEdge with an unknown side',
    op({ type: 'createEdge', edge: { fromNode: 'a', toNode: 'b', fromSide: 'up' } }),
    'VALIDATION_FAILED',
    'Invalid fromSide "up"',
  ],
  [
    'updateEdge with an unknown marker',
    op({ type: 'updateEdge', edgeId: 'e1', updates: { toEnd: 'dot' } }),
    'VALIDATION_FAILED',
    'Invalid toEnd "dot"',
  ],
  [
    'updateEdge with another id',
    op({ type: 'updateEdge', edgeId: 'e1', updates: { id: 'e2' } }),
    'VALIDATION_FAILED',
    'Edge id cannot be changed',
  ],
]

describe('a value the validator would reject', () => {
  it.each(REFUSED)('%s is refused', (_name, operation, code, message) => {
    const before = canvas()
    for (const result of [
      executeOperation(before, operation),
      executeBatch(before, [operation]), // the batch path has its own dispatch
    ]) {
      expect(result).toMatchObject({ success: false, error: { code } })
      if (!result.success) expect(result.error.message).toContain(message)
    }
    expect(before).toEqual(canvas())
  })
})

describe('a position that overflows', () => {
  const far = (): ICanvasContent => ({
    nodes: [text('l', { x: -1.5e308 }), text('m', { x: 1e308 }), text('r', { x: 1.5e308 })],
    edges: [],
  })

  it.each<[string, CanvasOperation]>([
    ['moveNodes', { type: 'moveNodes', nodeIds: ['m'], deltaX: 1e308, deltaY: 0 }],
    ['duplicateNodes', { type: 'duplicateNodes', nodeIds: ['m'], offsetX: 1e308, offsetY: 0 }],
    ['alignNodes', { type: 'alignNodes', nodeIds: ['m', 'r'], direction: 'center-h' }],
    [
      'distributeNodes',
      { type: 'distributeNodes', nodeIds: ['l', 'm', 'r'], direction: 'horizontal' },
    ],
  ])('%s fails with INVALID_POSITION', (_name, operation) => {
    const before = far()
    expect(executeOperation(before, operation)).toMatchObject({
      success: false,
      error: { code: 'INVALID_POSITION' },
    })
    expect(before).toEqual(far())
  })
})

it('a refusal in a nested batch drops what ran before it', () => {
  const before = canvas()
  const result = executeBatch(before, [
    { type: 'moveNodes', nodeIds: ['a'], deltaX: 5, deltaY: 0 },
    {
      type: 'batch',
      operations: [
        { type: 'deleteNodes', nodeIds: ['b'] },
        { type: 'updateNode', nodeId: 'f', updates: { subpath: 'Heading' } },
      ],
    },
  ])
  expect(result).toMatchObject({ success: false, error: { code: 'VALIDATION_FAILED' } })
  expect(before).toEqual(canvas())
})

describe('a canvas that was already invalid', () => {
  const loaded = (): ICanvasContent => ({
    nodes: [{ id: 'f', type: 'file', file: 'a.md', subpath: 'Heading', ...box }],
    edges: [{ id: 'e', fromNode: 'f', toNode: 'gone' }],
  })

  it('takes an update that leaves the bad property alone', () => {
    expect(
      executeOperation(loaded(), { type: 'updateNode', nodeId: 'f', updates: { color: '1' } }),
    ).toMatchObject({ success: true })
    expect(
      executeOperation(loaded(), { type: 'updateEdge', edgeId: 'e', updates: { label: 'x' } }),
    ).toMatchObject({ success: true })
  })

  it('takes an edge update that moves one end while the other points at no node', () => {
    const set = (updates: Partial<IEdge>) =>
      executeOperation(loaded(), { type: 'updateEdge', edgeId: 'e', updates })
    expect(set({ fromNode: 'f', label: 'x' }).success).toBe(true)
    const repaired = set({ toNode: 'f' })
    expect(repaired.success).toBe(true)
    if (repaired.success) expect(repaired.canvas.edges[0]).toMatchObject({ toNode: 'f' })
    // Naming the missing node again sets it, so it is refused.
    expect(set({ toNode: 'gone' })).toMatchObject({
      success: false,
      error: { code: 'INVALID_EDGE_ENDPOINT' },
    })
  })

  it('takes an update that repairs the property, and refuses another bad value', () => {
    const set = (subpath: string) =>
      executeOperation(loaded(), { type: 'updateNode', nodeId: 'f', updates: { subpath } })
    const repaired = set('#Heading')
    expect(repaired.success).toBe(true)
    if (repaired.success) expect(repaired.canvas.nodes[0]).toMatchObject({ subpath: '#Heading' })
    expect(set('Other')).toMatchObject({ success: false, error: { code: 'VALIDATION_FAILED' } })
  })
})

it('updateNode refuses a node that stays without a property its type requires', () => {
  const loaded: ICanvasContent = { nodes: [{ id: 'a', type: 'text', ...box } as INode], edges: [] }
  const set = (updates: NodeUpdate) =>
    executeOperation(loaded, { type: 'updateNode', nodeId: 'a', updates })
  expect(set({ color: '1' })).toMatchObject({
    success: false,
    error: { code: 'VALIDATION_FAILED' },
  })
  expect(set({ color: '1', text: '' }).success).toBe(true)
})

describe('a missing coordinate', () => {
  /** Node `a` has no `y`, as an unvalidated file can. */
  const loaded = (): ICanvasContent => {
    const { y: _y, ...rest } = text('a')
    return { nodes: [rest as INode, text('b', { x: 10 }), text('c', { x: 500 })], edges: [] }
  }
  const nodeIds = ['a', 'b', 'c']

  it('does not stop an operation on the other axis', () => {
    for (const operation of [
      { type: 'alignNodes', nodeIds, direction: 'left' },
      { type: 'distributeNodes', nodeIds, direction: 'horizontal' },
    ] satisfies CanvasOperation[]) {
      expect(executeOperation(loaded(), operation).success).toBe(true)
    }
  })

  it('stops an operation that would write NaN', () => {
    for (const operation of [
      { type: 'alignNodes', nodeIds, direction: 'top' },
      { type: 'distributeNodes', nodeIds, direction: 'vertical' },
      { type: 'moveNodes', nodeIds, deltaX: 1, deltaY: 1 },
      { type: 'duplicateNodes', nodeIds, offsetX: 1, offsetY: 1 },
    ] satisfies CanvasOperation[]) {
      expect(executeOperation(loaded(), operation)).toMatchObject({
        success: false,
        error: { code: 'INVALID_POSITION' },
      })
    }
  })
})

describe('a bad size on the node to match', () => {
  /** Node `a` has a bad width, as an unvalidated file can. Its height is fine. */
  const loaded = (width: unknown): ICanvasContent => ({
    nodes: [
      { ...text('a'), width } as INode,
      text('b', { width: 20, height: 20 }),
      text('c', { width: 30, height: 30 }),
    ],
    edges: [],
  })
  const match = (nodeIds: string[], dimension: SizeDimension): CanvasOperation => ({
    type: 'matchNodeSize',
    nodeIds,
    dimension,
  })

  it.each([-5, 0, NaN, Infinity, undefined, null, '10'])('%s is not copied', (width) => {
    for (const dimension of ['width', 'both'] as const) {
      const before = loaded(width)
      expect(executeOperation(before, match(['a', 'b', 'c'], dimension))).toMatchObject({
        success: false,
        error: {
          code: 'INVALID_DIMENSIONS',
          message: 'width must be a positive finite number',
        },
      })
      expect(before).toEqual(loaded(width))
    }
  })

  it('does not stop a match on the other dimension, or to a node with a good size', () => {
    const height = executeOperation(loaded(-5), match(['a', 'b'], 'height'))
    expect(height.success).toBe(true)
    if (height.success) expect(height.canvas.nodes[1]).toMatchObject({ width: 20, height: 50 })

    const repaired = executeOperation(loaded(-5), match(['b', 'a'], 'both'))
    expect(repaired.success).toBe(true)
    if (repaired.success) expect(repaired.canvas.nodes[0]).toMatchObject({ width: 20, height: 20 })
  })

  it('a bad height is refused the same way', () => {
    const before: ICanvasContent = { nodes: [text('a', { height: 0 }), text('b')], edges: [] }
    expect(executeOperation(before, match(['a', 'b'], 'both'))).toMatchObject({
      success: false,
      error: { code: 'INVALID_DIMENSIONS', message: 'height must be a positive finite number' },
    })
    expect(executeOperation(before, match(['a', 'b'], 'width')).success).toBe(true)
  })
})

it('an error that is not a refusal is thrown, even with a code and a message', () => {
  const broken = Object.assign(new Error('disk on fire'), { code: 'EIO' })
  const operation: CanvasOperation = {
    type: 'deleteNodes',
    get nodeIds(): string[] {
      throw broken
    },
  }
  expect(() => executeOperation(canvas(), operation)).toThrow(broken)
  expect(() => executeBatch(canvas(), [operation])).toThrow(broken)
})

describe('generated ids', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([0, 0.123456])('are unique and not empty when Math.random repeats %s', (value) => {
    vi.spyOn(Math, 'random').mockReturnValue(value)
    const create: CanvasOperation = { type: 'createNode', node: { type: 'text', text: '', ...box } }
    const connect: CanvasOperation = { type: 'createEdge', edge: { fromNode: 'a', toNode: 'b' } }
    const result = executeBatch(canvas(), [
      create,
      create,
      { type: 'duplicateNodes', nodeIds: ['a', 'b'], offsetX: 10, offsetY: 10 },
      connect,
      connect,
    ])
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(validateCanvasData(result.canvas).errors).toEqual([])
    expect(new Set(result.created?.nodeIds).size).toBe(4)
    expect(new Set(result.created?.edgeIds).size).toBe(2)
  })
})
