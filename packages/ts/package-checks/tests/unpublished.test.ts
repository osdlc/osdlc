import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { afterEach, beforeEach, test } from 'vitest'

import { findUnpublished, npmVersions, planText, unpublishedText } from '@osdlc/package-checks'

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
    // cargo gives null for no `publish`, [] for false, else the list.
    const crate = (name: string, version: string, publish: false | string[] | null = null) => {
      mkdirSync(join(root, 'packages/rust', name), { recursive: true })
      const manifest_path = join(root, 'packages/rust', name, 'Cargo.toml')
      writeFileSync(
        manifest_path,
        `[package]\nname = "${name}"\n${publish === null ? '' : `publish = ${JSON.stringify(publish)}\n`}`,
      )
      return { name, version, manifest_path, publish: publish === false ? [] : publish }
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
        crate('held', '0.1.0', false),
        crate('held-done', '0.1.0', false),
        crate('unfinished', '0.1.0', false),
        crate('bumped', '0.2.0'),
        crate('done', '0.1.0'),
        crate('both', '0.1.0', ['internal', 'crates-io']),
        crate('elsewhere', '0.1.0', ['internal']),
        crate('elsewhere-too', '0.2.0', ['internal']),
        crate('never', '0.1.0', false),
      ],
    })
    writeFileSync(join(root, 'pnpm-workspace.yaml'), '')
    writeFileSync(join(root, 'packages/rust/Cargo.toml'), '')
    writeFileSync(join(root, 'package-checks.json'), '{"unreleasedCrates":["never"]}')
    const git = (...argv: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...argv], {
        cwd: root,
        stdio: 'ignore',
      })
    git('init', '-q')
    git('commit', '-q', '--allow-empty', '-m', 'init')
    git('tag', 'held-done/v0.1.0')
    git('remote', 'add', 'origin', root)
    process.env['PATH'] = `${root}${delimiter}${path}`

    const published: Record<string, string[]> = {
      '@osdlc%2Fstaged': ['0.0.1-stage'],
      '@osdlc%2Fstaged-old': ['0.0.0-stage'],
      '@osdlc%2Fbehind': ['0.0.1-stage', '0.2.0'],
      '@osdlc%2Fcurrent': ['0.4.0'],
      'held-done': ['0.1.0'],
      unfinished: ['0.1.0'],
      bumped: ['0.1.0'],
      done: ['0.1.0'],
      // Another crate that has the name on crates.io.
      'elsewhere-too': ['0.1.0'],
    }
    globalThis.fetch = (async (url: string) => {
      const versions = published[url.slice(url.lastIndexOf('/') + 1)]
      if (versions === undefined) return new Response(null, { status: 404 })
      return url.startsWith('https://registry.npmjs.org/')
        ? Response.json({ versions: Object.fromEntries(versions.map((v) => [v, {}])) })
        : new Response(versions.map((vers) => JSON.stringify({ vers })).join('\n'))
    }) as typeof fetch

    const report = await findUnpublished(root)
    assert.equal(
      unpublishedText(report),
      `npm: needs a first release
  @osdlc/new 0.1.0: not on npm
  @osdlc/staged 0.2.0: npm has only the placeholder
  @osdlc/staged-old 0.2.0: npm has only the placeholder

crates.io: needs a first release
  fresh 0.1.0: not on crates.io
  held 0.1.0: not on crates.io
  unfinished 0.1.0: on crates.io, but its setup is not finished
  both 0.1.0: not on crates.io

Publish them all: pnpm exec package-checks publish

Published. Needs a pull request, so CI releases the next version
  held-done 0.1.0: remove its hold in its Cargo.toml

Left to CI
  @osdlc/behind 0.3.0: npm has 0.2.0
  bumped 0.2.0: crates.io has 0.1.0`,
    )
    const plan = planText(report)
    assert.match(plan, /^Plan\n\n1\. npm: .*\n.*@osdlc\/new[^]*\n2\. npm: [^]*@osdlc\/behind/)
    assert.match(
      plan,
      /3\. crates\.io: .*\n {2}fresh .*\n {2}held .*\n {2}unfinished .*\n {2}both .*\n\nLeft/,
    )
  },
)

test('says so when nothing needs a first release', () => {
  assert.equal(unpublishedText({ npm: [], crates: [] }), 'No library needs a first release.')
})

test('the plan is empty when nothing is unpublished', () => {
  assert.equal(planText({ npm: [], crates: [] }), 'Nothing to publish.')
})

test('an npm failure is an error, not a missing package', async () => {
  globalThis.fetch = (async () => new Response(null, { status: 503 })) as typeof fetch
  await assert.rejects(npmVersions('@osdlc/x'), /npm returned 503 for @osdlc\/x/)
})
