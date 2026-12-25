// `check-release` with an `npm` of its own on the PATH, which serves the published versions a test
// gives it. The comparison is the real `pack-schema diff`.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'

const DIR = join(import.meta.dirname, '..')

interface Pack {
  version: string
  description: string
  kinds: Record<string, unknown>
}
const CURRENT = JSON.parse(readFileSync(join(DIR, 'src/generated/pack.json'), 'utf8')) as Pack

/** `npm view` prints versions.json, and `npm pack` leaves the tarball of a version or tag in the cwd. */
const NPM = `
const { cpSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const [command, spec] = process.argv.slice(2)
if (command === 'view') process.stdout.write(readFileSync(join(__dirname, 'versions.json')))
else if (command === 'pack' && spec.startsWith('@osdlc/pack-system@'))
  cpSync(join(__dirname, spec.split('@').at(-1) + '.tgz'), 'osdlc-pack-system.tgz')
else process.exit(1)
`

/** A command on the PATH that runs `script`. A shebang cannot name a Node whose path has a space. */
function command(name: string, script: string) {
  writeFileSync(join(dir, `bin/${name}.cjs`), script)
  const sh = `#!/bin/sh\nexec "${process.execPath}" "${join(dir, `bin/${name}.cjs`)}" "$@"\n`
  writeFileSync(join(dir, 'bin', name), sh, { mode: 0o755 })
}

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pack-system-check-release-'))
  for (const sub of ['bin', 'repo/src/generated', 'npm/package/dist/generated'])
    mkdirSync(join(dir, sub), { recursive: true })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** Puts `pack` on the fake npm, under a version or tag. */
function publish(tag: string, pack: Pack) {
  writeFileSync(join(dir, 'npm/package/dist/generated/pack.json'), JSON.stringify(pack))
  const tar = ['-czf', join(dir, `bin/${tag}.tgz`), '-C', join(dir, 'npm'), 'package']
  expect(spawnSync('tar', tar).status).toBe(0)
}

/**
 * Runs the check on `next`, with `latest` as npm's latest pack and `versions` as npm lists them.
 * `own` is the published pack of `next`'s version, when that version is on npm.
 */
function check(
  next: Pack,
  latest: Pack,
  versions: string | string[] = [latest.version],
  own: Pack = latest,
) {
  command('npm', NPM)
  writeFileSync(join(dir, 'bin/versions.json'), JSON.stringify(versions))
  const { version } = next
  publish('latest', latest)
  if ([versions].flat().includes(version)) publish(version, own)
  const manifest = { name: '@osdlc/pack-system', version }
  writeFileSync(join(dir, 'repo/package.json'), JSON.stringify(manifest))
  writeFileSync(join(dir, 'repo/src/generated/pack.json'), JSON.stringify(next))
  return run()
}

function run() {
  const path = [join(dir, 'bin'), join(DIR, 'node_modules/.bin'), process.env['PATH']]
  return spawnSync(process.execPath, [join(DIR, 'scripts/check-release.mjs')], {
    cwd: join(dir, 'repo'),
    encoding: 'utf8',
    env: { ...process.env, PATH: path.join(delimiter) },
  })
}

const at = (version: string, over: Partial<Pack> = {}): Pack => ({ ...CURRENT, version, ...over })
/** The pack with a kind that the current one does not have, so moving to the current one breaks. */
const withKind = { kinds: { ...CURRENT.kinds, gone: { props: {} } } }

test('passes a release whose bump fits the change', () => {
  const patch = check(at('0.1.2'), at('0.1.1', { description: 'Older.' }))
  expect(patch.status).toBe(0)
  expect(patch.stdout).toContain('patch description: changed')
  const minor = check(at('0.2.0'), at('0.1.1', withKind))
  expect(minor.status).toBe(0)
  expect(minor.stdout).toContain('breaking kinds.gone: removed')
})

test('fails a release whose bump is too small, and names the change', () => {
  const r = check(at('0.1.2'), at('0.1.1', withKind))
  expect(r.status).toBe(1)
  expect(r.stdout).toContain('breaking kinds.gone: removed')
  expect(r.stdout).toContain('0.1.2 is too small')
})

test.each([['0.1.1'], [['0.1.0', '0.1.1']]])(
  'passes a version that is on npm, and still names the change (%j)',
  (versions) => {
    const r = check(at('0.1.1'), at('0.1.1', withKind), versions)
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('breaking kinds.gone: removed')
    expect(r.stdout).toContain('0.1.1 is on npm already')
  },
)

test('compares a branch behind the last release with its own version, not the latest', () => {
  const latest = at('0.2.0', withKind)
  const versions = ['0.1.1', '0.2.0']
  const same = check(at('0.1.1'), latest, versions, at('0.1.1'))
  expect(same.status).toBe(0)
  expect(same.stdout).toBe('system 0.1.1 -> 0.1.1: no changes\n')
  const changed = check(at('0.1.1', { description: 'Newer.' }), latest, versions, at('0.1.1'))
  expect(changed.status).toBe(0)
  expect(changed.stdout).toContain('patch description: changed')
  expect(changed.stdout).not.toContain('kinds.gone')
})

test('fails when the published pack cannot be read, even when the version is on npm', () => {
  const r = check(at('0.1.1'), at('not a version'), ['0.1.1'])
  expect(r.status).toBe(2)
})

test('fails when pack-schema crashes, even when the version is on npm', () => {
  command('pack-schema', "console.log('patch kinds.repo'); throw new Error('no dist')")
  const r = check(at('0.1.1'), at('0.1.1'))
  expect(r.status).toBe(1)
  expect(r.stderr).toContain('no dist')
  expect(r.stdout).toBe('patch kinds.repo\n')
})

test('fails when npm does', () => {
  cpSync(join(DIR, 'package.json'), join(dir, 'repo/package.json'))
  command('npm', "console.error('E500'); process.exit(1)")
  const r = run()
  expect(r.status).toBe(1)
  expect(r.stderr).toContain('E500')
})
