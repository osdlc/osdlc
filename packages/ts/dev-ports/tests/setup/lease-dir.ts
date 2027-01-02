/**
 * One lease directory per test run, so two runs at once (two worktrees, say)
 * do not take each other's ports, and a run never touches the real leases.
 * Workers, and the processes the tests spawn, inherit it.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export default function setup(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'dev-ports-leases-'))
  process.env.DEV_PORTS_LEASE_DIR = dir
  return () => rmSync(dir, { recursive: true, force: true })
}
