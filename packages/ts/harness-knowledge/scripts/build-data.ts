// Compiles the harness reference corpus (packages/corpora/harness-reference/corpus) into
// data/harness-knowledge.json, which is not committed. `build` runs it before tsc, so the
// JSON module src/data.ts imports exists.
//
// Every `basis` link names the commit the corpus is compiled at, HEAD. A build from a commit of
// origin/main gives links that last. Any other HEAD gives links to a commit that may never be
// published, and this prints a warning.
//
// data/harness-knowledge.schema.json is committed and reviewed by hand, so it is checked here
// against what the compiler writes, not overwritten.
//
// The Rust twin, packages/rust/harness-knowledge, commits a copy of both files in its own data/
// (a published crate cannot read outside its folder). When the compiled values differ from that
// copy's, ignoring the commit the links name, the build rewrites the copy, so a corpus change
// shows up as a change to commit there. Nothing is written when only the commit differs, so a
// plain build leaves the tree clean. A checkout without the crate (the extracted package) skips
// this.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { withoutSource } from './check-release.ts'

const DATA = resolve(import.meta.dirname, '../data')
const ROOT = resolve(import.meta.dirname, '../../../..')
const COMPILE = join(ROOT, 'packages/corpora/harness-reference/src/compile/compile.ts')
const RUST_DATA = join(ROOT, 'packages/rust/harness-knowledge/data')
const DATA_FILE = 'harness-knowledge.json'
const SCHEMA_FILE = 'harness-knowledge.schema.json'

/** The text of `path`, or null when it is absent. */
function readOrNull(path: string): string | null {
  return existsSync(path) ? readFileSync(path, 'utf-8') : null
}

/** Whether two compiled files hold the same values, wherever they were compiled. */
function sameValues(a: string, b: string): boolean {
  try {
    return withoutSource(a) === withoutSource(b)
  } catch {
    return false
  }
}

/** Rewrite the Rust crate's copy of the data and schema where its values are not these. */
function refreshRustCopy(): void {
  if (!existsSync(RUST_DATA)) return
  const data = readFileSync(join(DATA, DATA_FILE), 'utf-8')
  const copy = readOrNull(join(RUST_DATA, DATA_FILE))
  if (copy === null || !sameValues(copy, data)) {
    copyFileSync(join(DATA, DATA_FILE), join(RUST_DATA, DATA_FILE))
    process.stderr.write(`refreshed packages/rust/harness-knowledge/data/${DATA_FILE}\n`)
  }
  const schema = readFileSync(join(DATA, SCHEMA_FILE), 'utf-8')
  if (readOrNull(join(RUST_DATA, SCHEMA_FILE)) !== schema) {
    copyFileSync(join(DATA, SCHEMA_FILE), join(RUST_DATA, SCHEMA_FILE))
    process.stderr.write(`refreshed packages/rust/harness-knowledge/data/${SCHEMA_FILE}\n`)
  }
}

/** Whether HEAD is a commit of origin/main, so that basis links at it will last. */
function onMain(): boolean {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', 'HEAD', 'origin/main'], {
      cwd: ROOT,
      stdio: 'ignore',
    })
    return true
  } catch {
    return false
  }
}

function main(): void {
  const out = mkdtempSync(join(tmpdir(), 'harness-knowledge-'))
  try {
    execFileSync(process.execPath, [COMPILE, '--out', out], {
      stdio: ['ignore', 'ignore', 'inherit'],
    })
    if (
      readFileSync(join(out, SCHEMA_FILE), 'utf-8') !==
      readFileSync(join(DATA, SCHEMA_FILE), 'utf-8')
    )
      throw new Error(
        `data/${SCHEMA_FILE} is not what the compiler writes. Rewrite it with ` +
          '`node ../../corpora/harness-reference/src/compile/compile.ts --out data`.',
      )
    copyFileSync(join(out, DATA_FILE), join(DATA, DATA_FILE))
    refreshRustCopy()
    if (!onMain())
      process.stderr.write(
        'warning: HEAD is not a commit of origin/main, so the basis links in ' +
          `data/${DATA_FILE} name a commit that may not be published.\n`,
      )
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

main()
