// =============================================================================
// Shared Helpers for Operations
// =============================================================================

import type { ValidationError } from '../../data/validation.ts'
import type { ICanvasContent, INode } from '../../types.ts'
import type { HandlerResult } from '../types.ts'
import { handlerFailure } from '../types.ts'

// =============================================================================
// ID Generation
// =============================================================================

/** Generate a random hex ID for nodes/edges. */
export function generateId(): string {
  return Math.random().toString(16).slice(2, 14)
}

/**
 * A generated id that none of `elements` has. A taken or empty id gets a
 * suffix instead of a new draw, so a source that repeats itself still ends.
 */
export function generateUniqueId(elements: readonly { id: string }[]): string {
  return uniqueIdOutside(new Set(elements.map((element) => element.id)))
}

/** A generated id that is not in `taken`. For a caller that makes several. */
export function uniqueIdOutside(taken: ReadonlySet<string>): string {
  const base = generateId()
  let id = base
  for (let n = 1; id === '' || taken.has(id); n++) {
    id = `${base}${n.toString(16)}`
  }
  return id
}

// =============================================================================
// Lookup Helpers
// =============================================================================

export function findNodeIndex(canvas: ICanvasContent, nodeId: string): number {
  return canvas.nodes.findIndex((n) => n.id === nodeId)
}

export function findEdgeIndex(canvas: ICanvasContent, edgeId: string): number {
  return canvas.edges.findIndex((e) => e.id === edgeId)
}

export function nodeExists(canvas: ICanvasContent, nodeId: string): boolean {
  return findNodeIndex(canvas, nodeId) !== -1
}

export function edgeExists(canvas: ICanvasContent, edgeId: string): boolean {
  return findEdgeIndex(canvas, edgeId) !== -1
}

export function getNode(canvas: ICanvasContent, nodeId: string): INode | undefined {
  const index = findNodeIndex(canvas, nodeId)
  return index !== -1 ? canvas.nodes[index] : undefined
}

// =============================================================================
// Id Lists
// =============================================================================

/** The ids with repeats dropped, in first-seen order. An id listed twice counts once. */
export function distinctIds(ids: readonly string[]): string[] {
  return [...new Set(ids)]
}

// =============================================================================
// Updates
// =============================================================================

/**
 * True when `updates` would change `existing`. Clearing a property that is
 * absent changes nothing.
 */
export function changesSomething(existing: object, updates: object): boolean {
  const current = existing as Record<string, unknown>
  return Object.entries(updates).some(([key, value]) => current[key] !== value)
}

/**
 * The problems an update is to blame for: those on a property it sets, those
 * the element did not have before, and a required property that is missing. A
 * canvas that was never validated can hold other problems, and those do not
 * stop an update that leaves them alone.
 *
 * Both lists come from validating the element with the path `root`.
 */
export function problemsFromUpdate(
  before: ValidationError[],
  after: ValidationError[],
  updates: object,
  root: string,
): ValidationError[] {
  const known = new Set(before.map((error) => error.path))
  return after.filter(
    (error) =>
      error.code === 'MISSING_REQUIRED' ||
      Object.hasOwn(updates, error.path.slice(root.length + 1)) ||
      !known.has(error.path),
  )
}

/** A failure that reports every problem, otherwise undefined when there is none. */
export function badElement(problems: ValidationError[], root: string): HandlerResult | undefined {
  if (problems.length === 0) return undefined
  const badType = problems.some((error) => error.path === `${root}.type`)
  return handlerFailure(
    badType ? 'INVALID_NODE_TYPE' : 'VALIDATION_FAILED',
    problems.map((error) => error.message).join('; '),
  )
}

// =============================================================================
// Geometry Validation
// =============================================================================

/** A failure when `value` is not a finite coordinate, otherwise undefined. */
export function badPosition(field: string, value: unknown): HandlerResult | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return handlerFailure('INVALID_POSITION', `${field} must be a finite number`)
  }
  return undefined
}

/** A failure when `value` is not a positive finite size, otherwise undefined. */
export function badDimension(field: string, value: unknown): HandlerResult | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return handlerFailure('INVALID_DIMENSIONS', `${field} must be a positive finite number`)
  }
  return undefined
}

/**
 * A failure when a coordinate an operation wrote is not finite, otherwise
 * undefined. Finite inputs can still add up to more than a number holds. Name
 * only the axes that were written: a canvas that was never validated can hold a
 * bad value on the other one.
 */
export function badNodePosition(
  nodes: readonly INode[],
  axes: readonly ('x' | 'y')[],
): HandlerResult | undefined {
  for (const node of nodes) {
    for (const axis of axes) {
      const bad = badPosition(axis, node[axis])
      if (bad) return bad
    }
  }
  return undefined
}
