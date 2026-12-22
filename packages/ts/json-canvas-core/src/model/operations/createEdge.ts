// =============================================================================
// Create Edge Operation
// =============================================================================

import { isValidColor, validateEdge } from '../../data/validation.ts'
import type { ICanvasContent, IEdge } from '../../types.ts'
import type { CreateEdgeOperation, HandlerResult } from '../types.ts'
import { handlerFailure, handlerSuccess } from '../types.ts'
import { badElement, edgeExists, generateUniqueId, nodeExists } from './helpers.ts'

export function handleCreateEdge(canvas: ICanvasContent, op: CreateEdgeOperation): HandlerResult {
  const id = op.edge.id ?? generateUniqueId(canvas.edges)

  // A generated id is unique already
  if (op.edge.id !== undefined && edgeExists(canvas, id)) {
    return handlerFailure('ID_ALREADY_EXISTS', `Edge with ID "${id}" already exists`)
  }

  // Validate endpoint nodes exist
  if (!nodeExists(canvas, op.edge.fromNode)) {
    return handlerFailure('INVALID_EDGE_ENDPOINT', `fromNode "${op.edge.fromNode}" not found`)
  }
  if (!nodeExists(canvas, op.edge.toNode)) {
    return handlerFailure('INVALID_EDGE_ENDPOINT', `toNode "${op.edge.toNode}" not found`)
  }

  // Validate color if provided
  if (op.edge.color !== undefined && !isValidColor(op.edge.color)) {
    return handlerFailure('INVALID_COLOR', `Invalid color: "${op.edge.color}"`)
  }

  // Create the edge
  const edge: IEdge = { ...op.edge, id }

  // Everything else the canvas validator would reject, such as an empty id or
  // an unknown side. Both endpoints were found above.
  const endpoints = new Set([edge.fromNode, edge.toNode])
  const badEdge = badElement(validateEdge(edge, 'edge', endpoints), 'edge')
  if (badEdge) {
    return badEdge
  }

  // Add to canvas
  canvas.edges.push(edge)

  return handlerSuccess({ edgeIds: [id] })
}
