/**
 * `dev-ports tauri`: run an app's own Tauri CLI on ports from the table.
 *
 * Tauri needs its `devUrl` and the frontend dev server to agree on a port, and asks neither. So this
 * resolves the app's ports, puts them in the child's environment, and passes the matching `devUrl`.
 * Only `dev`, `ios dev` and `android dev` need that; every other command passes through untouched.
 */
import { createRequire } from 'node:module'
import { join } from 'node:path'

import { loadRegistry } from './registry.ts'
import { resolveDevPorts } from './resolve.ts'
import { runHolding } from './run.ts'
import { warn } from './output.ts'

/** The variable each entry of an app's block is exported as, by the suffix of its name. */
const BLOCK = {
  '': 'TAURI_DEV_PORT',
  '-storybook': 'STORYBOOK_PORT',
  '-mcp': 'MCP_PORT',
  '-http': 'HTTP_PORT',
} as const

/** `args` with a `--config` that sets `devUrl`, or null when the command starts no dev server. */
export function withDevUrl(args: readonly string[], port: string): string[] | null {
  const words = args[0] === 'ios' || args[0] === 'android' ? 2 : 1
  if (args[words - 1] !== 'dev') return null
  const config = JSON.stringify({ build: { devUrl: `http://localhost:${port}` } })
  return [...args.slice(0, words), '--config', config, ...args.slice(words)]
}

/** Lease the app's entry and whichever of its `-storybook`, `-mcp` and `-http` entries exist. */
async function leaseBlock(app: string, cwd: string) {
  const registry = loadRegistry(cwd)
  const names = Object.entries(BLOCK)
    .map(([suffix, variable]) => ({ name: `${app}${suffix}`, variable }))
    .filter(({ name }) => name === app || registry.ports[name] !== undefined)
  const resolved = await resolveDevPorts(
    names.map(({ name }) => name),
    { registry, honourOverrides: true },
  )
  const all = Object.values(resolved)
  for (const r of all.filter((r) => r.fellForward)) {
    warn(`dev-ports: ${r.name} fell forward ${r.declared} -> ${r.port} (declared busy)`)
  }
  return {
    env: Object.fromEntries(
      names.map(({ name, variable }) => [variable, String(resolved[name]!.port)]),
    ),
    release: () => all.forEach((r) => r.release()),
    addHolder: (pid: number) => all.forEach((r) => r.addHolder(pid)),
  }
}

/**
 * Run the Tauri CLI of the app in `cwd` with `args`, and return its exit code. The leases last until
 * it exits. A `TAURI_DEV_PORT` already in the environment is used as is: its caller chose the ports.
 */
export async function runTauri(
  app: string,
  args: readonly string[],
  cwd: string = process.cwd(),
): Promise<number> {
  // From the app's own dependencies, so it runs the version the app installed.
  const tauri = createRequire(join(cwd, 'package.json')).resolve('@tauri-apps/cli/tauri.js')
  const run = (argv: readonly string[], block: Partial<Awaited<ReturnType<typeof leaseBlock>>>) =>
    runHolding(process.execPath, [tauri, ...argv], {
      cwd,
      env: block.env ?? {},
      release: block.release ?? (() => {}),
      ...(block.addHolder && { onSpawn: block.addHolder }),
    })

  if (withDevUrl(args, '') === null) return run(args, {})
  const chosen = process.env['TAURI_DEV_PORT']
  const block = chosen ? { env: { TAURI_DEV_PORT: chosen } } : await leaseBlock(app, cwd)
  const summary = Object.entries(block.env).map(([name, port]) => `${name}=${port}`)
  warn(`dev-ports: ${app}: ${summary.join(' ')}`)
  return run(withDevUrl(args, block.env['TAURI_DEV_PORT']!)!, block)
}
