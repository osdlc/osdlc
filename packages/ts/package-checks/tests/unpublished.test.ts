import { strict as assert } from 'node:assert'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { afterEach, beforeEach, test } from 'vitest'

import { findUnpublished, npmVersions, unpublishedText } from '@osdlc/package-checks'

const realFetch = globalThis.fetch
const path = process.env['PATH']
let root = ''
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'unpublished-')))
})
afterEach(() => {
  globalThis.fetch = realFetch
  process.env['PATH'] = path
  rmSync(root, { recursive: true, force: true })
})

// The stand-ins for pnpm and cargo have a `#!` line, which Windows does not run.
test.skipIf(process.platform === 'win32')(
  'lists what needs a first release, apart from what CI publishes',
  async () => {
    const pkg = (name: string, version: string, extra = {}) => ({
      name: `@osdlc/${name}`,
      version,
      path: join(root, 'packages/ts', name),
      ...extra,
    })
    const crate = (name: string, version: string, publish = '') => {
      mkdirSync(join(root, 'packages/rust', name), { recursive: true })
      const manifest_path = join(root, 'packages/rust', name, 'Cargo.toml')
      writeFileSync(manifest_path, `[package]\nname = "${name}"\n${publish}`)
      return { name, version, manifest_path }
    }
    const program = (name: string, output: unknown) => {
      const file = join(root, name)
      writeFileSync(
        file,
        `#!${process.execPath}\nconsole.log(${JSON.stringify(JSON.stringify(output))})\n`,
      )
      chmodSync(file, 0o755)
    }
    program('pnpm', [
      { name: 'root', path: root, private: true },
      pkg('new', '0.1.0'),
      pkg('staged', '0.2.0'),
      pkg('staged-old', '0.2.0'),
      pkg('behind', '0.3.0'),
      pkg('current', '0.4.0'),
      pkg('hidden', '0.1.0', { private: true }),
      { name: 'other', version: '1.0.0', path: join(root, 'other') },
    ])
    program('cargo', {
      packages: [
        crate('fresh', '0.1.0'),
        crate('held', '0.1.0', 'publish = false\n'),
        crate('held-done', '0.1.0', 'publish = false\n'),
        crate('bumped', '0.2.0'),
        crate('done', '0.1.0'),
        crate('never', '0.1.0', 'publish = false\n'),
      ],
    })
    writeFileSync(join(root, 'pnpm-workspace.yaml'), '')
    writeFileSync(join(root, 'packages/rust/Cargo.toml'), '')
    writeFileSync(join(root, 'package-checks.json'), '{"unreleasedCrates":["never"]}')
    process.env['PATH'] = `${root}${delimiter}${path}`

    const published: Record<string, string[]> = {
      '@osdlc%2Fstaged': ['0.0.1-stage'],
      '@osdlc%2Fstaged-old': ['0.0.0-stage'],
      '@osdlc%2Fbehind': ['0.0.1-stage', '0.2.0'],
      '@osdlc%2Fcurrent': ['0.4.0'],
      'held-done': ['0.1.0'],
      bumped: ['0.1.0'],
      done: ['0.1.0'],
    }
    globalThis.fetch = (async (url: string) => {
      const versions = published[url.slice(url.lastIndexOf('/') + 1)]
      if (versions === undefined) return new Response(null, { status: 404 })
      return url.startsWith('https://registry.npmjs.org/')
        ? Response.json({ versions: Object.fromEntries(versions.map((v) => [v, {}])) })
        : new Response(versions.map((vers) => JSON.stringify({ vers })).join('\n'))
    }) as typeof fetch

    assert.equal(
      unpublishedText(await findUnpublished(root)),
      `npm: needs a first release
  @osdlc/new 0.1.0: not on npm
  @osdlc/staged 0.2.0: npm has only the placeholder
  @osdlc/staged-old 0.2.0: npm has only the placeholder

  pnpm exec package-checks stage packages/ts/new packages/ts/staged packages/ts/staged-old

crates.io: needs a first release
  fresh 0.1.0: not on crates.io
  held 0.1.0: not on crates.io
  held-done 0.1.0: crates.io has 0.1.0, and it is still held back in its Cargo.toml

  pnpm exec package-checks first-release fresh held held-done

Left to CI
  @osdlc/behind 0.3.0: npm has 0.2.0
  bumped 0.2.0: crates.io has 0.1.0`,
    )
  },
)

test('says so when nothing needs a first release', () => {
  assert.equal(
    unpublishedText({ npm: [], crates: [] }),
    'npm: no library needs a first release.\n\ncrates.io: no library needs a first release.',
  )
})

test('an npm failure is an error, not a missing package', async () => {
  globalThis.fetch = (async () => new Response(null, { status: 503 })) as typeof fetch
  await assert.rejects(npmVersions('@osdlc/x'), /npm returned 503 for @osdlc\/x/)
})
