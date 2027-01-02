/** `dev-ports tauri` with a stand-in Tauri CLI that prints what it was given. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { spawnRunner } from '@osdlc/command-seam'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { leaseDir } from '../src/resolve.ts'
import { withDevUrl } from '../src/tauri.ts'

const CLI = join(import.meta.dirname, '..', 'src', 'bin.ts')

// Its own band: vitest runs the files in parallel.
const TABLE = `
bands:
  testing:
    range: [29470, 29480]
    owner: app
ports:
  notes:
    port: 29470
    band: testing
    project: app
  notes-mcp:
    port: 29471
    band: testing
    project: app
`

const FAKE_TAURI = `
const fs = require('node:fs')
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.endsWith('_PORT')))
const leases = fs.readdirSync(process.env.DEV_PORTS_LEASE_DIR).filter((f) => f.startsWith('2947'))
fs.writeFileSync('seen.json', JSON.stringify({ args: process.argv.slice(2), env, leases }))
process.exit(4)
`

let app: string

beforeAll(() => {
  app = mkdtempSync(join(tmpdir(), 'dev-ports-tauri-'))
  writeFileSync(join(app, 'dev-ports.yaml'), TABLE)
  writeFileSync(join(app, 'package.json'), '{}')
  const cli = join(app, 'node_modules', '@tauri-apps', 'cli')
  mkdirSync(cli, { recursive: true })
  writeFileSync(join(cli, 'package.json'), '{ "name": "@tauri-apps/cli" }')
  writeFileSync(join(cli, 'tauri.js'), FAKE_TAURI)
})

afterAll(() => rmSync(app, { recursive: true, force: true }))

function tauri(args: string[], env: Record<string, string> = {}) {
  rmSync(join(app, 'seen.json'), { force: true })
  const run = spawnRunner(process.execPath).run([CLI, 'tauri', ...args], {
    cwd: app,
    env: { TAURI_DEV_PORT: undefined, MCP_PORT: undefined, ...env },
    timeoutMs: 20_000,
  })
  const seen = existsSync(join(app, 'seen.json'))
    ? (JSON.parse(readFileSync(join(app, 'seen.json'), 'utf8')) as {
        args: string[]
        env: Record<string, string>
        leases: string[]
      })
    : null
  return { run, seen }
}

test('dev gets its ports, a matching devUrl and leases that end with it', () => {
  const { run, seen } = tauri(['--app', 'notes', 'dev', '--verbose'])
  expect(run.exitCode).toBe(4)
  expect(seen?.args).toEqual([
    'dev',
    '--config',
    '{"build":{"devUrl":"http://localhost:29470"}}',
    '--verbose',
  ])
  expect(seen?.env).toMatchObject({ TAURI_DEV_PORT: '29470', MCP_PORT: '29471' })
  expect(seen?.env).not.toHaveProperty('HTTP_PORT')
  expect(seen?.leases.sort()).toEqual(['29470.lease', '29471.lease'])
  expect(existsSync(join(leaseDir(), '29470.lease'))).toBe(false)
}, 30_000)

test('a pinned port is used as is', () => {
  const { seen } = tauri(['--app', 'notes', 'dev'], { DEV_PORT_NOTES: '16555' })
  expect(seen?.env['TAURI_DEV_PORT']).toBe('16555')
}, 30_000)

test('a TAURI_DEV_PORT the caller set is kept, and nothing is leased', () => {
  const { seen } = tauri(['--app', 'notes', 'dev'], { TAURI_DEV_PORT: '16556' })
  expect(seen?.args[2]).toContain(':16556')
  expect(seen?.leases).toEqual([])
}, 30_000)

test('any other command passes through with no ports', () => {
  const { seen } = tauri(['--app', 'notes', 'build', '--debug'])
  expect(seen?.args).toEqual(['build', '--debug'])
  expect(seen?.env).not.toHaveProperty('TAURI_DEV_PORT')
}, 30_000)

test('--app is required, and must be in the table', () => {
  expect(tauri(['dev']).run.exitCode).toBe(1)
  const unknown = tauri(['--app', 'nope', 'dev'])
  expect(unknown.run.exitCode).not.toBe(0)
  expect(unknown.run.stderr).toContain("'nope' is not declared")
  expect(unknown.seen).toBeNull()
}, 30_000)

describe('withDevUrl', () => {
  test('goes after the inner dev of a mobile command', () => {
    expect(withDevUrl(['ios', 'dev', '--open'], '1')?.slice(0, 3)).toEqual([
      'ios',
      'dev',
      '--config',
    ])
    expect(withDevUrl(['android', 'build'], '1')).toBeNull()
    expect(withDevUrl([], '1')).toBeNull()
  })
})
