/**
 * `dev-ports` — the command line over the registry, for callers that are not
 * TypeScript: a package.json script, a justfile recipe, a shell. The commands,
 * and why `run` holds a port where `resolve` does not, are in `USAGE` below.
 */
import {
  candidatesFor,
  declaredPorts,
  loadRegistry,
  portFor,
  registryProblems,
  type Registry,
} from './registry.ts'
import { overrideKey, portOverride, resolveDevPorts } from './resolve.ts'
import { runHolding } from './run.ts'
import { runTauri } from './tauri.ts'
import { print, warn } from './output.ts'

const USAGE = `dev-ports — the dev-port registry

  dev-ports get <name>...                 print each name's declared port
  dev-ports resolve <name>...             pick bindable ports, print NAME=PORT
  dev-ports run <name>... -- <cmd> [args...]
                                          pick bindable ports, run <cmd> with
                                          them in its env, hold them until it exits
  dev-ports tauri --app <name> [args...]  run this app's tauri CLI on its ports
  dev-ports list [band]                   the allocation table
  dev-ports check                         verify the registry is self-consistent
  dev-ports free [band]                   unallocated numbers in a band

resolve's lease ends when resolve exits, so a second resolve right after can
print the same port. Use run for anything that must hold the port.

run sets DEV_PORT_<NAME>=PORT in the child's env, and NAME=PORT as well when
NAME is a valid shell identifier. It forwards SIGTERM to the child. SIGINT and
SIGHUP reach the child from the terminal, so run does not forward them; it
ignores them and waits. run exits with the child's exit code (128+n if signal
n killed it).

Env: a name's port may be overridden with DEV_PORT_<NAME>, upper-cased with
dashes as underscores (web-docs -> DEV_PORT_WEB_DOCS).`

const SHELL_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Lease a port for each name, in order. A pinned name (`DEV_PORT_<NAME>`)
 * takes no lease (`honourOverrides`; see `resolveDevPort` in resolve.ts).
 */
async function leasePorts(
  names: readonly string[],
  reg: Registry,
): Promise<{
  ports: [string, number][]
  release: () => void
  addHolder: (pid: number) => void
}> {
  const resolved = await resolveDevPorts([...names], { registry: reg, honourOverrides: true })
  const ports: [string, number][] = []
  for (const name of names) {
    const r = resolved[name]
    if (!r) throw new Error(`'${name}' did not resolve`)
    ports.push([name, r.port])
    if (r.fellForward) {
      warn(`dev-ports: ${name} fell forward ${r.declared} -> ${r.port} (declared busy)`)
    }
  }
  return {
    ports,
    release: () => Object.values(resolved).forEach((r) => r.release()),
    addHolder: (pid) => Object.values(resolved).forEach((r) => r.addHolder(pid)),
  }
}

/** Only `tauri dev` needs a port, so the table is not read for any other tauri command. */
function tauriCommand(args: readonly string[]): Promise<number> {
  const flag = args.indexOf('--app')
  const app = flag === -1 ? undefined : args[flag + 1]
  if (!app) {
    warn('dev-ports tauri: usage: dev-ports tauri --app <name> [tauri args...]')
    return Promise.resolve(1)
  }
  return runTauri(app, [...args.slice(0, flag), ...args.slice(flag + 2)])
}

export async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv
  if (!command || command === '--help' || command === '-h') {
    print(USAGE)
    return command ? 0 : 1
  }

  if (command === 'tauri') return tauriCommand(rest)

  const reg = loadRegistry()

  switch (command) {
    case 'get': {
      if (rest.length === 0) {
        warn('dev-ports get: name required')
        return 1
      }
      for (const name of rest) print(portOverride(name) ?? portFor(name, reg))
      return 0
    }

    case 'resolve': {
      if (rest.length === 0) {
        warn('dev-ports resolve: name required')
        return 1
      }
      // TODO: these leases are stale on arrival, as USAGE warns. Print without leasing.
      const { ports } = await leasePorts(rest, reg)
      for (const [name, port] of ports) print(`${name}=${port}`)
      return 0
    }

    case 'run': {
      const sep = rest.indexOf('--')
      const names = sep === -1 ? [] : rest.slice(0, sep)
      const [cmd, ...args] = sep === -1 ? [] : rest.slice(sep + 1)
      if (names.length === 0 || !cmd) {
        warn('dev-ports run: usage: dev-ports run <name>... -- <cmd> [args...]')
        return 1
      }
      const { ports, release, addHolder } = await leasePorts(names, reg)
      const env: Record<string, string> = {}
      for (const [name, port] of ports) {
        // Also the override, so a nested dev-ports call in the child reuses
        // this port instead of racing it.
        env[overrideKey(name)] = String(port)
        // Some shells (zsh, dash) drop env names that are not identifiers.
        if (SHELL_IDENTIFIER.test(name)) env[name] = String(port)
      }
      return runHolding(cmd, args, { env, release, onSpawn: addHolder })
    }

    case 'list': {
      const band = rest[0]
      const rows = Object.entries(reg.ports)
        .filter(([, e]) => !band || e.band === band)
        .sort((a, b) => a[1].port - b[1].port)
      if (rows.length === 0) {
        warn(`dev-ports list: no ports${band ? ` in band '${band}'` : ''}`)
        return 1
      }
      const width = Math.max(...rows.map(([n]) => n.length))
      for (const [name, e] of rows) {
        print(`${String(e.port)}  ${name.padEnd(width)}  ${e.project}`)
      }
      return 0
    }

    case 'check': {
      const problems = registryProblems(reg)
      if (problems.length) {
        for (const p of problems) warn(p)
        return 1
      }
      print(`dev-ports: ${declaredPorts(reg).size} ports, registry consistent.`)
      return 0
    }

    case 'free': {
      const band = rest[0]
      if (!band || !reg.bands[band]) {
        warn(`dev-ports free: band required — one of ${Object.keys(reg.bands).join(', ')}`)
        return 1
      }
      // The free list is any band member's fall-forward candidates minus its own
      // declared port.
      const any = Object.entries(reg.ports).find(([, e]) => e.band === band)
      if (!any) {
        const [lo, hi] = reg.bands[band].range
        print(`${lo}-${hi} (band entirely free)`)
        return 0
      }
      const free = candidatesFor(any[0], reg).slice(1)
      print(`band ${band}: ${free.length} free`)
      print(`first ten: ${free.slice(0, 10).join(', ')}`)
      return 0
    }

    default:
      warn(`dev-ports: unknown command '${command}'\n\n${USAGE}`)
      return 1
  }
}
