/**
 * `devlinkHook`: devlink as a {@link DevlinkHook} for `runMain`, so a tool
 * gets `<name> dev …` and the hand-off to a linked checkout from one option.
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { processIo } from '../io.ts'
import type { DevlinkHook, DevlinkWhere } from '../run-main.ts'
import { installDir, realPath } from '../where.ts'
import { runDevCli } from './cli.ts'
import { missingDependency, missingDependencyLine } from './deps.ts'
import { execSelection, type ExecOptions } from './exec.ts'
import { cwdCheckout, resolve, type Selection } from './resolve.ts'
import { homeVar, launchLayerVar, quietVar, runtimeOf, type ToolSpec } from './spec.ts'
import { homePath } from './state.ts'

/**
 * Options for {@link devlinkHook}.
 * @experimental
 */
export interface DevlinkHookOptions {
  /** The script that is running, for finding its own checkout. Defaults to `process.argv[1]`. */
  script?: string
  /** What replaces the process on a hand-off, as {@link ExecOptions.execve} takes it. */
  execve?: ExecOptions['execve']
  /** The runtime versions, for telling Deno apart. Defaults to `process.versions`. */
  versions?: Record<string, string | undefined>
}

/**
 * The hook `runMain` runs first. `<name> dev …` is answered by
 * {@link runDevCli}, whose exit code comes as a promise. Otherwise the selected checkout runs through
 * {@link execSelection}, unless this process was itself started that way
 * (`<NAME>_LAUNCH_LAYER` is set), so a hand-off never hands off again. The
 * hook deletes that variable from `ctx.env` and from `process.env` once it has
 * read it, so a process this run starts (a git hook, a shell, a nested run of
 * the tool) resolves for itself. It keeps the value for its `describe`, which
 * `runMain` asks when it answers `--where`. A checkout chosen by the env, cwd
 * or link layer whose `node_modules` is incomplete is refused with exit 1 and
 * the line from {@link missingDependencyLine}.
 * @experimental
 */
export function devlinkHook(spec: ToolSpec, opts: DevlinkHookOptions = {}): DevlinkHook {
  let described: DevlinkWhere | null = null
  const hook: DevlinkHook = (argv, ctx) => {
    described = null
    const script = opts.script ?? process.argv[1]
    const self = script === undefined ? null : ownCheckout(spec, script)
    const selfInstall = script === undefined ? null : ownInstall(script)
    if (argv[0] === 'dev') {
      return runDevCli(spec, argv.slice(1), {
        io: ctx.io,
        env: ctx.env,
        cwd: ctx.cwd,
        self,
        selfInstall,
        ...(ctx.terminal === undefined ? {} : { terminal: ctx.terminal }),
        version: packageVersion(self ?? selfInstall) ?? undefined,
      })
    }
    const layerVar = launchLayerVar(spec)
    const layer = ctx.env[layerVar]
    delete ctx.env[layerVar]
    if (ctx.env !== process.env) delete process.env[layerVar]
    if (layer !== undefined) {
      described = {
        ...handedOff(spec, self ?? selfInstall, layer),
        ...(script === undefined ? {} : { script }),
      }
      return null
    }
    // Deno runs npm bins in its own way, so a hand-off is not supported there.
    if ((opts.versions ?? process.versions)['deno'] !== undefined) {
      described = {
        ...notHandedOff(self, { source: 'local', checkout: null, entry: null, reason: 'deno' }),
        ...(script === undefined ? {} : { script }),
      }
      return null
    }
    const selection = resolve(spec, { env: ctx.env, cwd: ctx.cwd, self, selfInstall })
    if (selection.source === 'local') {
      if (selection.hint !== undefined && ctx.env[quietVar(spec)] !== '1') {
        ctx.io.stderr(`${spec.name}: ${selection.hint}\n`)
      }
      described = { ...notHandedOff(self, selection), ...(script === undefined ? {} : { script }) }
    } else if (selection.source !== 'project') {
      // A checkout runs from source, so its node_modules must be complete. A
      // project copy is an install, which its package manager completed.
      const missing = missingDependency(selection.checkout, selection.entry)
      if (missing !== null) {
        const line = missingDependencyLine(spec.name, selection.checkout, missing, runtimeOf(spec))
        ctx.io.stderr(`${line}\n`)
        return 1
      }
    }
    return execSelection(spec, selection, argv, {
      env: ctx.env,
      // The default writes to fd 2 synchronously, which a replaced process needs.
      ...(ctx.io === processIo ? {} : { announce: (line: string) => ctx.io.stderr(`${line}\n`) }),
      version: packageVersion(self ?? selfInstall),
      ...('execve' in opts ? { execve: opts.execve } : {}),
    })
  }
  hook.describe = () => described
  return hook
}

/** `--where` in a process a launcher started, told the layer that chose it. */
function handedOff(spec: ToolSpec, checkout: string | null, layer: string): DevlinkWhere {
  switch (layer) {
    case 'env':
      return { checkout, layer, text: `env ($${homeVar(spec)})` }
    case 'cwd':
      return { checkout, layer, text: 'cwd (a checkout above the working directory)' }
    case 'link': {
      const linkFile = homePath(spec)
      return { checkout, layer, text: `link (${linkFile})`, linkFile }
    }
    case 'project':
      return {
        checkout,
        layer,
        text: `project install (${checkout ?? "the project's node_modules"})`,
      }
    case 'local':
      return {
        checkout,
        layer,
        text: "local (the launcher's own checkout; no devlink layer selected another)",
      }
    default:
      return { checkout, layer, text: `${layer} (as $${launchLayerVar(spec)} says)` }
  }
}

/** `--where` in a process that resolved to itself and ran its own code. */
function notHandedOff(checkout: string | null, selection: Selection): DevlinkWhere {
  const what = checkout === null ? 'this install' : 'this checkout'
  // `local` when no layer matched; otherwise `<why>: this checkout`, from a
  // layer that named the checkout this script runs from.
  const why =
    selection.reason === 'local'
      ? 'no devlink layer selected another'
      : selection.reason === 'deno'
        ? 'Deno: devlink does not hand off'
        : `${selection.reason.replace(/: this checkout$/, '')}, which is this one`
  return { checkout, layer: 'self', text: `${what} (${why})` }
}

/** The installed package directory `script` runs from, or null outside `node_modules`. */
function ownInstall(script: string): string | null {
  const real = realPath(script)
  return real === null ? null : installDir(real)
}

/** The `version` in `dir/package.json`, or null. */
function packageVersion(dir: string | null): string | null {
  if (dir === null) return null
  try {
    const v = (
      JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')) as { version?: unknown }
    ).version
    return typeof v === 'string' ? v : null
  } catch {
    return null
  }
}

/**
 * The checkout `script` belongs to, found by walking up from its directory,
 * or null for an installed package. A path through `node_modules` is an
 * install, so the walk never reaches a checkout around it.
 */
function ownCheckout(spec: ToolSpec, script: string): string | null {
  const real = realPath(script)
  if (real === null || installDir(real) !== null) return null
  return cwdCheckout(spec, dirname(real))
}
