// semverCheck over a small repository. cargo is a stand-in on the PATH and
// fetch is stubbed, so nothing reaches crates.io.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { test } from 'vitest'

import { semverCheck } from '@osdlc/package-checks'

// The stand-in has a `#!` line, which Windows does not run.
test.skipIf(process.platform === 'win32')(
  'a crate with no version to compare with is skipped, and the row says why',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'semver-check-')))
    const path = process.env['PATH']
    const realFetch = globalThis.fetch
    try {
      const names = ['new', 'yanked']
      for (const name of names) mkdirSync(join(root, name))
      const git = (...argv: string[]) =>
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...argv], {
          cwd: root,
          stdio: 'ignore',
        })
      git('init', '-q')
      git('commit', '-q', '--allow-empty', '-m', 'base')
      for (const name of names) writeFileSync(join(root, name, 'Cargo.toml'), '')
      git('add', '.')
      git('commit', '-q', '-m', 'add')

      const bin = join(root, '.git', 'bin')
      mkdirSync(bin)
      const metadata = {
        workspace_root: root,
        workspace_members: names,
        packages: names.map((name) => ({
          id: name,
          name,
          version: '0.1.0',
          publish: null,
          manifest_path: join(root, name, 'Cargo.toml'),
        })),
      }
      const cargo = join(bin, 'cargo')
      writeFileSync(
        cargo,
        `#!${process.execPath}\nconsole.log(${JSON.stringify(JSON.stringify(metadata))})\n`,
      )
      chmodSync(cargo, 0o755)
      process.env['PATH'] = `${bin}${delimiter}${path}`
      globalThis.fetch = (async (url: string) =>
        url.endsWith('/yanked')
          ? new Response('{"vers":"0.1.0","yanked":true}\n{"vers":"0.2.0-rc.1"}\n')
          : new Response(null, { status: 404 })) as typeof fetch

      const { rows, problems } = await semverCheck('Cargo.toml', 'HEAD^1', root)
      assert.deepEqual(problems, [])
      assert.deepEqual(
        rows.map((r) => r.result),
        [
          'skipped: not on crates.io',
          'skipped: crates.io has only yanked versions and pre-releases',
        ],
      )
    } finally {
      globalThis.fetch = realFetch
      process.env['PATH'] = path
      rmSync(root, { recursive: true, force: true })
    }
  },
)
