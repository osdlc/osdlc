/**
 * Every call the clients make, in one namespace: the single-run verbs of
 * `verbs.ts`, those verbs with the clone looked up first (`on-clone.ts`), and
 * the multi-step calls built on `gh api`.
 */

export * from './verbs.ts'
export * from './on-clone.ts'
export * from './pr-reads.ts'
export * from './pr-writes.ts'
export * from './repo-reads.ts'
