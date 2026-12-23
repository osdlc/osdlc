import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { AsyncGit } from '@osdlc/typed-git/client'

/** Directory names the walk never enters. */
const SKIP_DIRS: ReadonlySet<string> = new Set(['node_modules', 'target', 'dist', '.git'])

/** How the file set was found. */
export type FileSource = 'git' | 'walk'

export interface FileList {
  source: FileSource
  /** Root-relative, `/`-separated, sorted. */
  paths: string[]
}

/**
 * The files an index reads. In a git checkout, the tracked files under `root`
 * (`git ls-files`, through typed-git and so through the command seam). Anywhere else, a
 * directory walk that skips `SKIP_DIRS`; the walk reads no `.gitignore`.
 */
export async function listFiles(root: string): Promise<FileList> {
  const git = new AsyncGit(root)
  if ((await git.topLevel()) !== null) {
    // Run from `root`, git lists only what is under it, relative to it.
    return { source: 'git', paths: (await git.lsFiles()).sort() }
  }
  const paths: string[] = []
  await walk(root, paths)
  return { source: 'walk', paths: paths.sort() }
}

/**
 * Collect the root-relative path of every non-directory entry under `root`, skipping
 * `SKIP_DIRS`. Symlinks are collected, not followed, so a link cycle cannot loop the walk.
 */
async function walk(root: string, out: string[]): Promise<void> {
  const pending = ['']
  for (let rel = pending.pop(); rel !== undefined; rel = pending.pop()) {
    const entries = await readdir(join(root, rel), { withFileTypes: true })
    for (const e of entries) {
      const child = rel === '' ? e.name : `${rel}/${e.name}`
      if (!e.isDirectory()) out.push(child)
      else if (!SKIP_DIRS.has(e.name)) pending.push(child)
    }
  }
}
