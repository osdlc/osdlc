/**
 * Every call the clients make, in one namespace: the single-run verbs of
 * `verbs.ts` and the multi-step calls built on `gh api`.
 */

export * from './verbs.ts'
export * from './pr-reads.ts'
export * from './pr-writes.ts'
export * from './repo-reads.ts'
