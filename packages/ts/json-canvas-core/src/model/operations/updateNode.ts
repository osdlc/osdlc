// =============================================================================
// Update Node Operation
// =============================================================================

import { isValidColor, validateNode } from '../../data/validation.ts'
import type { ICanvasContent, INode } from '../../types.ts'
import type { HandlerResult, UpdateNodeOperation } from '../types.ts'
import { handlerFailure, handlerSuccess } from '../types.ts'
import {
  badDimension,
  badElement,
  badPosition,
  changesSomething,
  findNodeIndex,
  problemsFromUpdate,
} from './helpers.ts'

export function handleUpdateNode(canvas: ICanvasContent, op: UpdateNodeOperation): HandlerResult {
  const index = findNodeIndex(canvas, op.nodeId)
  // Reading the element here rather than testing `index === -1` makes the
  // not-found check and the narrowing the same test: `nodes[-1]` is undefined.
  const existing = canvas.nodes[index]
  if (!existing) {
    return handlerFailure('NODE_NOT_FOUND', `Node with ID "${op.nodeId}" not found`)
  }

  const updates = op.updates as Record<string, unknown>

  // The types leave `id` out. A changed id would orphan the node's edges.
  if ('id' in updates && updates.id !== existing.id) {
    return handlerFailure('VALIDATION_FAILED', 'Node id cannot be changed')
  }

  if ('color' in updates && updates.color !== undefined) {
    if (!isValidColor(updates.color as string)) {
      return handlerFailure('INVALID_COLOR', `Invalid color: "${updates.color}"`)
    }
  }

  const badGeometry =
    ('x' in updates ? badPosition('x', updates.x) : undefined) ??
    ('y' in updates ? badPosition('y', updates.y) : undefined) ??
    ('width' in updates ? badDimension('width', updates.width) : undefined) ??
    ('height' in updates ? badDimension('height', updates.height) : undefined)
  if (badGeometry) {
    return badGeometry
  }

  // An explicitly undefined value clears an optional property: it stays as a
  // key with no value, which JSON leaves out. Validate the merged node, so the
  // same call cannot strip a property its type requires or set a bad value.
  const merged = { ...existing, ...updates }
  const badNode = badElement(
    problemsFromUpdate(
      validateNode(existing, 'node'),
      validateNode(merged, 'node'),
      updates,
      'node',
    ),
    'node',
  )
  if (badNode) {
    return badNode
  }

  // Writing an equal node would still make a new canvas, and an undo step.
  if (!changesSomething(existing, updates)) {
    return handlerSuccess()
  }

  canvas.nodes[index] = merged as INode

  return handlerSuccess()
}
