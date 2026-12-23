#!/usr/bin/env node
/**
 * bundle-package.mjs — bundle scripts/bundle-entry.ts into one ESM file that runs under
 * plain `node` with nothing installed beside it, or, with `--check`, check that the file
 * at `--out` already holds that build.
 *
 *   node scripts/bundle-package.mjs --out <file> [--check]
 *
 * Run from the package's folder. `--out` is relative to it. Every import is inlined. The
 * banner names the package and its version, not where it was built, so the output is the
 * same wherever the package lives.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { build } from 'esbuild'

const fail = (message) => {
  process.stderr.write(`bundle: ${message}\n`)
  process.exit(1)
}

const { values } = parseArgs({
  options: { out: { type: 'string' }, check: { type: 'boolean', default: false } },
})
if (values.out === undefined) fail('usage: bundle-package.mjs --out <file> [--check]')

const dir = process.cwd()
const pkg = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'))

const result = await build({
  entryPoints: [resolve(dir, 'scripts/bundle-entry.ts')],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  legalComments: 'none',
  logLevel: 'silent',
}).catch((err) => fail(err.message))

const banner = `#!/usr/bin/env node\n// GENERATED from ${pkg.name}@${pkg.version} — DO NOT EDIT.\n`
const text = banner + result.outputFiles[0].text
const out = resolve(dir, values.out)

if (values.check) {
  const current = existsSync(out) ? readFileSync(out, 'utf8') : null
  if (current !== text) fail(`${out} is stale; rerun without --check`)
  process.stdout.write(`bundle: ${out} is current\n`)
} else {
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, text, { mode: 0o755 })
  process.stdout.write(`bundle: wrote ${out} (${text.length} bytes)\n`)
}
