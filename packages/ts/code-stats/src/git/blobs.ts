import type { CatFileEntry } from '@osdlc/typed-git'

import { CodeStatsError, guardCommand } from '../error.ts'
import { contentOf, DEFAULT_MAX_BYTES } from '../files/read.ts'
import type { FileContent } from '../types.ts'
import type { Repo } from './repo.ts'

/**
 * The most blob bytes one `catFileBatch` run is asked for. A stream holds
 * about one run's contents at once, and larger runs read no faster.
 */
const BATCH_BYTES = 16_000_000

/** git reads object names a line at a time, so a name cannot hold a newline or NUL, or end in a CR. */
const UNREADABLE_NAME = /[\n\0]|\r$/

function contentOfEntry(entry: CatFileEntry | undefined): FileContent {
  switch (entry?.kind) {
    case 'text':
    case 'binary':
      return contentOf(entry.bytes)
    case 'too-large':
      return { kind: 'too-large', bytes: entry.size }
    default:
      return { kind: 'missing' }
  }
}

/**
 * Reads objects by any object name git takes: a sha or `rev:path`, with
 * the path relative to the repository root. Objects over `maxBytes` are not
 * read; the rest are read through typed-git's `catFileBatch`, in runs of
 * about `batchBytes` (default {@link BATCH_BYTES}).
 */
export function readObjects(
  repo: Repo,
  names: readonly string[],
  maxBytes = DEFAULT_MAX_BYTES,
  batchBytes = BATCH_BYTES,
): Map<string, FileContent> {
  return new Map(streamObjects(repo, names, maxBytes, batchBytes))
}

/**
 * {@link readObjects} one name at a time, in the order given, repeats
 * included. Each run is made when the first name it holds is asked for, and
 * a content is dropped after the last name that asks for it, so about one
 * run's contents are held at once.
 */
export function* streamObjects(
  repo: Repo,
  names: readonly string[],
  maxBytes = DEFAULT_MAX_BYTES,
  batchBytes = BATCH_BYTES,
): Generator<[string, FileContent]> {
  const lastAsked = new Map<string, number>()
  for (const [i, name] of names.entries()) lastAsked.set(name, i)
  const held = new Map<string, FileContent>()
  const readable = [...lastAsked.keys()].filter((n) => {
    if (UNREADABLE_NAME.test(n)) held.set(n, { kind: 'missing' })
    return !UNREADABLE_NAME.test(n)
  })
  // Chunks follow first asks, so a name not yet held is in the next chunk.
  // The generator runs git as it is iterated, so a failure surfaces in `next`.
  const chunks =
    readable.length === 0
      ? null
      : repo.git.catFileBatchChunks(readable, { maxBytes, chunkBytes: batchBytes })
  const nextChunk = () => guardCommand('could not read objects from git', () => chunks?.next())
  for (const [i, name] of names.entries()) {
    while (!held.has(name)) {
      const next = nextChunk()
      if (next === undefined || next.done === true) {
        throw new CodeStatsError(`git did not read ${name}`)
      }
      for (const [n, entry] of next.value) held.set(n, contentOfEntry(entry))
    }
    yield [name, held.get(name) ?? { kind: 'missing' }]
    if (lastAsked.get(name) === i) held.delete(name)
  }
}

/** Reads of `<rev>:<path>` ({@link readObjects}), keyed by path. */
export function readAt(
  repo: Repo,
  rev: string,
  paths: readonly string[],
  maxBytes: number | undefined,
): Map<string, FileContent> {
  const contents = readObjects(
    repo,
    paths.map((p) => `${rev}:${p}`),
    maxBytes,
  )
  return new Map(paths.map((p) => [p, contents.get(`${rev}:${p}`) ?? { kind: 'missing' }]))
}
