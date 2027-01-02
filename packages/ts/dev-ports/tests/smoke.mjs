// Runs the BUILT package under Node. The unit tests run the TypeScript source
// (vitest.config.ts aliases the package name to it), so dist/ is compiled but
// never run anywhere else.
//
// It imports the package by name, so Node resolves it through `exports` as a
// consumer would. `package-checks ts` copies it into a clean project that
// installed the tarball, so it must not import other repo files.
//
// Also runs the installed command.

import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveDevPort } from '@osdlc/dev-ports'

const root = mkdtempSync(join(tmpdir(), 'dev-ports-smoke-'))
process.env.DEV_PORTS_LEASE_DIR = join(root, 'leases')
try {
  writeFileSync(
    join(root, 'dev-ports.yaml'),
    'bands:\n  a:\n    range: [29490, 29499]\n    owner: .\nports:\n  web:\n    port: 29490\n    band: a\n    project: .\n',
  )
  const web = await resolveDevPort('web', { cwd: root })
  assert.equal(web.declared, 29490)
  web.release()

  // The command sits beside dist/ in the package, installed or not.
  const pkg = join(dirname(fileURLToPath(import.meta.resolve('@osdlc/dev-ports'))), '..')
  const devPorts = (...args) => {
    const r = spawnSync(process.execPath, [join(pkg, 'bin', 'dev-ports.js'), ...args], {
      cwd: root,
      encoding: 'utf8',
    })
    assert.equal(r.status, 0, `dev-ports ${args.join(' ')} exited ${r.status}: ${r.stderr}`)
    return r.stdout.trim()
  }
  assert.equal(devPorts('get', 'web'), '29490')
  const { version } = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
  assert.ok(devPorts('--version').includes(version))
  const print = 'process.stdout.write(process.env.DEV_PORT_WEB)'
  assert.match(devPorts('run', 'web', '--', process.execPath, '-e', print), /^294\d\d$/)
} finally {
  rmSync(root, { recursive: true, force: true })
}

process.stdout.write('dev-ports smoke: OK\n')
