// =============================================================================
// Delete Nodes Operation
// =============================================================================

import type { ICanvasContent } from '../../types.ts'
import type { DeleteNodesOperation, HandlerResult } from '../types.ts'
import { handlerFailure, handlerSuccess } from '../types.ts'
import { nodeExists } from './helpers.ts'

export function handleDeleteNodes(canvas: ICanvasContent, op: DeleteNodesOperation): HandlerResult {
  // Validate all nodes exist
  for (const nodeId of op.nodeIds) {
    if (!nodeExists(canvas, nodeId)) {
      return handlerFailure('NODE_NOT_FOUND', `Node with ID "${nodeId}" not found`)
    }
  }

  const nodeIdSet = new Set(op.nodeIds)

  // A new array counts as a change even when it holds the same elements, so
  // each one is assigned only when something goes.
  if (nodeIdSet.size === 0) {
    return handlerSuccess()
  }

  // Remove connected edges first
  const edges = canvas.edges.filter(
    (edge) => !nodeIdSet.has(edge.fromNode) && !nodeIdSet.has(edge.toNode),
  )
  if (edges.length < canvas.edges.length) {
    canvas.edges = edges
  }

  // Remove the nodes
  canvas.nodes = canvas.nodes.filter((node) => !nodeIdSet.has(node.id))

  return handlerSuccess()
}
