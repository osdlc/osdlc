// =============================================================================
// Update Edge Operation
// =============================================================================

import { isValidColor, validateEdge } from '../../data/validation.ts'
import type { ICanvasContent, IEdge } from '../../types.ts'
import type { HandlerResult, UpdateEdgeOperation } from '../types.ts'
import { handlerFailure, handlerSuccess } from '../types.ts'
import {
  badElement,
  changesSomething,
  findEdgeIndex,
  nodeExists,
  problemsFromUpdate,
} from './helpers.ts'

export function handleUpdateEdge(canvas: ICanvasContent, op: UpdateEdgeOperation): HandlerResult {
  const index = findEdgeIndex(canvas, op.edgeId)
  // Reading the element here rather than testing `index === -1` makes the
  // not-found check and the narrowing the same test: `edges[-1]` is undefined.
  const existing = canvas.edges[index]
  if (!existing) {
    return handlerFailure('EDGE_NOT_FOUND', `Edge with ID "${op.edgeId}" not found`)
  }

  // The types leave `id` out. A changed id could repeat another edge's.
  if ('id' in op.updates && op.updates.id !== existing.id) {
    return handlerFailure('VALIDATION_FAILED', 'Edge id cannot be changed')
  }

  // Validate endpoint nodes if being updated
  if ('fromNode' in op.updates && !nodeExists(canvas, op.updates.fromNode as string)) {
    return handlerFailure('INVALID_EDGE_ENDPOINT', `fromNode "${op.updates.fromNode}" not found`)
  }
  if ('toNode' in op.updates && !nodeExists(canvas, op.updates.toNode as string)) {
    return handlerFailure('INVALID_EDGE_ENDPOINT', `toNode "${op.updates.toNode}" not found`)
  }

  // Validate color if being updated
  if ('color' in op.updates && op.updates.color !== undefined) {
    if (!isValidColor(op.updates.color)) {
      return handlerFailure('INVALID_COLOR', `Invalid color: "${op.updates.color}"`)
    }
  }

  // Everything else the canvas validator would reject, such as an unknown side.
  // A new endpoint was found above, and a missing node at an endpoint the update
  // leaves alone does not stop it, so all of them count as known. Reading the
  // canvas for them would make every update cost the number of nodes.
  const merged: IEdge = { ...existing, ...op.updates }
  const endpoints = new Set([existing.fromNode, existing.toNode, merged.fromNode, merged.toNode])
  const badEdge = badElement(
    problemsFromUpdate(
      validateEdge(existing, 'edge', endpoints),
      validateEdge(merged, 'edge', endpoints),
      op.updates,
      'edge',
    ),
    'edge',
  )
  if (badEdge) {
    return badEdge
  }

  // Writing an equal edge would still make a new canvas, and an undo step.
  if (!changesSomething(existing, op.updates)) {
    return handlerSuccess()
  }

  // Apply updates
  canvas.edges[index] = merged

  return handlerSuccess()
}
