/**
 * Finds the file behind a symlink, so a write that ends in a rename changes that file and leaves
 * the link in place. The machine file's `write` and the project file's `migrate` both use it.
 * Internal, not in the package index.
 */

import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

/**
 * The file a symlink at `file` points to, through every link in the chain; `file` itself when it
 * is not a link. A link to a missing file gives that file's path, so the write creates it.
 */
export function followLinks(file: string): string {
  let at = file
  // The kernel's own limit on a chain of links.
  for (let hops = 0; hops < 40; hops++) {
    try {
      if (!lstatSync(at).isSymbolicLink()) return at
    } catch {
      return at
    }
    // A relative link starts at the directory that really holds it, which is not
    // `dirname(at)` when that directory is itself reached through a link.
    at = resolve(realpathSync(dirname(at)), readlinkSync(at))
  }
  // A rename onto `at` would replace a link in the chain, so refuse rather than return it.
  throw Object.assign(new Error(`too many levels of symbolic links: ${file}`), { code: 'ELOOP' })
}
