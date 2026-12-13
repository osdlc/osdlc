/** Which `BlockNode` kinds a content leaf can name, as a type guard over the parse tree. */
import type { BlockNode, LeafBlockNode } from './types.js'

/** True for a block of a kind a content leaf can name (`BlockKind`). */
export function isLeafBlock(block: BlockNode): block is LeafBlockNode {
  return (
    block.kind === 'table' ||
    block.kind === 'list' ||
    block.kind === 'code' ||
    block.kind === 'paragraph'
  )
}
