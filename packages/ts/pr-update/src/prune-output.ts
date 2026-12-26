/**
 * What a prune did, as the JSON output shows it: under `mirror prune`, and under `pruned` in the
 * output of an `update` that pruned at its end. A leaf module, so both schemas can use it.
 */

import { z } from 'zod'

const pruneEntry = z.object({
  kind: z.enum(['worktree', 'kept', 'clone', 'leftover']),
  path: z.string(),
  repo: z.string().optional().describe('host/owner/name, when known.'),
  bytes: z.number().int(),
  reason: z.string().optional().describe('Why it was left, or the error that stopped it.'),
  skip: z
    .enum(['folder', 'foreign', 'busy', 'in-use', 'kept'])
    .optional()
    .describe(
      'For one left alone, the kind of reason: a folder someone else could write to or owns (folder), not a clone pr-update may change (foreign), another run holds its lock (busy), a worktree in use (in-use), kept worktrees (kept).',
    ),
})

/** The lists of a prune report, as an object schema's fields. */
export const pruneLists = {
  removed: z.array(pruneEntry).describe('What was removed, or would be with --dry-run.'),
  skipped: z.array(pruneEntry).describe('What was left alone, with why.'),
  failed: z.array(pruneEntry).describe('What could not be removed or read, with the error.'),
  freedBytes: z.number().int(),
}
