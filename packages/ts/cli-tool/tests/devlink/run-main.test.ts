/**
 * `runMain` with `devlinkHook`: `dev` is answered, a selected checkout runs in
 * place of this code, a process that was handed off runs its own main, and
 * `--where` says which layer chose the process that answers it.
 */

import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { devlinkHook, homePath } from '../../src/devlink/index.ts'
import { captureContext, runMain } from '../../src/index.ts'
import { SPEC, sandbox, seedCheckout, type Sandbox } from './support.ts'

let sb: Sandbox
let before: typeof process.exitCode
beforeEach(() => {
  sb = sandbox()
  before = process.exitCode
})
afterEach(() => {
  process.exitCode = before ?? 0
  sb.dispose()
})

/** A PATH directory holding a `bun` that records its layer and arguments, then exits 5. */
function fakeBunDir(report: string): string {
  const dir = join(sb.root, 'path-bin')
  mkdirSync(dir)
  writeFileSync(
    join(dir, 'bun'),
    `#!/bin/sh\nprintf '%s %s' "$TOOLY_LAUNCH_LAYER" "$*" > "${report}"\nexit 5\n`,
  )
  chmodSync(join(dir, 'bun'), 0o755)
  return dir
}

function run(env: Record<string, string>, argv: string[], script?: string) {
  const context = captureContext({ cwd: sb.root, env: { HOME: sb.home, ...env } })
  let called = false
  const main = () => {
    called = true
    return 0
  }
  return {
    context,
    called: () => called,
    done: runMain(main, {
      name: 'tooly',
      context,
      argv,
      version: '1.2.3',
      // The hook's script is the one --where reports; runMain is given none.
      devlink: devlinkHook(SPEC, {
        execve: undefined,
        ...(script === undefined ? {} : { script }),
      }),
    }),
  }
}

describe('runMain with devlink', () => {
  test('TOOLY_HOME hands off to that checkout, which is told the layer', async () => {
    const other = seedCheckout(join(sb.root, 'other'))
    const report = join(sb.root, 'report')
    const r = run({ TOOLY_HOME: other, PATH: fakeBunDir(report) }, ['list', '-x'])
    await r.done
    expect(process.exitCode).toBe(5)
    expect(r.called()).toBe(false)
    expect(readFileSync(report, 'utf-8')).toBe(
      `env --no-env-file --config=/dev/null run ${join(other, 'src/cli.ts')} list -x`,
    )
    expect(r.context.io.err).toContain(`tooly: running ${join(other, 'src/cli.ts')}`)
  })

  test('a handed-off process runs its own main and answers --version', async () => {
    const other = seedCheckout(join(sb.root, 'other'))
    process.env['TOOLY_LAUNCH_LAYER'] = 'env'
    const r = run({ TOOLY_HOME: other, TOOLY_LAUNCH_LAYER: 'env' }, ['--version'])
    await r.done
    expect(r.context.io.out).toBe('tooly 1.2.3\n')
    expect(process.exitCode).toBe(0)
    // Removed once read, so a process this run starts resolves for itself.
    expect(r.context.env['TOOLY_LAUNCH_LAYER']).toBeUndefined()
    expect(process.env['TOOLY_LAUNCH_LAYER']).toBeUndefined()
  })

  test('nothing selected runs main', async () => {
    const r = run({}, ['list'])
    await r.done
    expect(r.called()).toBe(true)
  })

  test('the checkout the script runs from is not handed off to', async () => {
    const self = seedCheckout(join(sb.root, 'self'))
    const r = run({ TOOLY_HOME: self }, ['list'], join(self, 'bin', 'tooly'))
    await r.done
    expect(r.called()).toBe(true)
  })

  test('dev is answered by devlink, not main', async () => {
    const r = run({}, ['dev', 'nope'])
    await r.done
    expect(r.called()).toBe(false)
    expect(process.exitCode).toBe(2)
    expect(r.context.io.err).toContain('tooly dev')
  })

  test('dev --version is the version of the package the script is in', async () => {
    const self = seedCheckout(join(sb.root, 'self'))
    writeFileSync(join(self, 'package.json'), '{"name":"tooly","version":"4.5.6"}\n')
    const r = run({}, ['dev', '--version'], join(self, 'bin', 'tooly'))
    await r.done
    expect(process.exitCode).toBe(0)
    expect(r.context.io.out).toContain('4.5.6')
  })

  test('a script under node_modules has no checkout of its own', async () => {
    const installed = seedCheckout(join(sb.root, 'node_modules', 'tooly'))
    const path = fakeBunDir(join(sb.root, 'report'))
    const r = run({ TOOLY_HOME: installed, PATH: path }, ['list'], join(installed, 'bin', 'tooly'))
    await r.done
    // Not recognised as its own checkout, so TOOLY_HOME naming it hands off.
    expect(process.exitCode).toBe(5)
  })
})

describe('runMain --where with devlink', () => {
  test('a process handed off by TOOLY_HOME names its checkout and the env layer', async () => {
    const other = seedCheckout(join(sb.root, 'other'))
    const script = join(other, 'src', 'cli.ts')
    const r = run({ TOOLY_HOME: other, TOOLY_LAUNCH_LAYER: 'env' }, ['--where'], script)
    await r.done
    expect(r.called()).toBe(false)
    expect(process.exitCode).toBe(0)
    expect(r.context.io.out).toBe(
      `tooly 1.2.3\nfile      ${script}\nfrom      checkout ${other}\nchosen by env ($TOOLY_HOME)\n`,
    )
  })

  test('a process handed off by the link names the link file', async () => {
    const other = seedCheckout(join(sb.root, 'other'))
    const script = join(other, 'src', 'cli.ts')
    const r = run({ TOOLY_LAUNCH_LAYER: 'link' }, ['--where', '--json'], script)
    await r.done
    expect(r.called()).toBe(false)
    expect(JSON.parse(r.context.io.out)).toEqual({
      name: 'tooly',
      version: '1.2.3',
      file: script,
      compiled: false,
      from: { kind: 'checkout', path: other },
      chosenBy: {
        checkout: other,
        layer: 'link',
        text: `link (${homePath(SPEC)})`,
        linkFile: homePath(SPEC),
      },
    })
  })

  test('an install that nothing handed off says no layer selected another', async () => {
    const installed = seedCheckout(join(sb.root, 'node_modules', 'tooly'))
    const script = join(installed, 'bin', 'tooly')
    const r = run({}, ['--where'], script)
    await r.done
    expect(r.called()).toBe(false)
    expect(r.context.io.out).toBe(
      `tooly 1.2.3\nfile      ${script}\nfrom      install ${installed}\n` +
        'chosen by this install (no devlink layer selected another)\n',
    )
  })

  test('a layer that names this checkout is reported, with no hand-off', async () => {
    const self = seedCheckout(join(sb.root, 'self'))
    const r = run({ TOOLY_HOME: self }, ['--where'], join(self, 'bin', 'tooly'))
    await r.done
    expect(r.context.io.out).toContain(`from      checkout ${self}\n`)
    expect(r.context.io.out).toContain('chosen by this checkout (TOOLY_HOME, which is this one)\n')
  })

  test.each([
    ['cwd', 'cwd (a checkout above the working directory)'],
    ['local', "local (the launcher's own checkout; no devlink layer selected another)"],
    ['custom', 'custom (as $TOOLY_LAUNCH_LAYER says)'],
  ])('a process handed off by the %s layer says so', async (layer, text) => {
    const other = seedCheckout(join(sb.root, 'other'))
    const r = run({ TOOLY_LAUNCH_LAYER: layer }, ['--where'], join(other, 'src', 'cli.ts'))
    await r.done
    expect(r.called()).toBe(false)
    expect(r.context.io.out).toContain(`from      checkout ${other}\n`)
    expect(r.context.io.out).toContain(`chosen by ${text}\n`)
  })

  test('a runMain script that disagrees with the hook does not split the answer', async () => {
    const other = seedCheckout(join(sb.root, 'other'))
    const script = join(other, 'src', 'cli.ts')
    const context = captureContext({
      cwd: sb.root,
      env: { HOME: sb.home, TOOLY_LAUNCH_LAYER: 'env' },
    })
    await runMain(() => 0, {
      name: 'tooly',
      context,
      argv: ['--where'],
      script: join(sb.root, 'node_modules', 'tooly', 'bin', 'tooly'),
      devlink: devlinkHook(SPEC, { script }),
    })
    expect(context.io.out).toContain(`file      ${script}\n`)
    expect(context.io.out).toContain(`from      checkout ${other}\n`)
  })

  test('the process that hands off does not answer --where itself', async () => {
    const other = seedCheckout(join(sb.root, 'other'))
    const report = join(sb.root, 'report')
    const r = run({ TOOLY_HOME: other, PATH: fakeBunDir(report) }, ['--where'])
    await r.done
    expect(r.context.io.out).toBe('')
    expect(readFileSync(report, 'utf-8')).toContain(`${join(other, 'src/cli.ts')} --where`)
  })
})

describe('runMain when the devlink hook throws', () => {
  test('the error is one line on stderr and exit 1, and main does not run', async () => {
    const context = captureContext({ cwd: sb.root, env: {} })
    let called = false
    await runMain(
      () => {
        called = true
        return 0
      },
      {
        name: 'tooly',
        context,
        argv: ['dev', 'link'],
        devlink: () => {
          throw new Error('TOOLY_CONFIG_DIR must be absolute')
        },
      },
    )
    expect([process.exitCode, called]).toEqual([1, false])
    expect(context.io.err).toBe('tooly: TOOLY_CONFIG_DIR must be absolute\n')
  })

  test('so is one its promise rejects with', async () => {
    const context = captureContext({ cwd: sb.root, env: {} })
    let called = false
    await runMain(
      () => {
        called = true
        return 0
      },
      {
        name: 'tooly',
        context,
        argv: ['dev', 'link'],
        devlink: () => Promise.reject(new Error('no such module')),
      },
    )
    expect([process.exitCode, called]).toEqual([1, false])
    expect(context.io.err).toBe('tooly: no such module\n')
  })

  test('so is one thrown by its describe, which --where asks', async () => {
    const context = captureContext({ cwd: sb.root, env: {} })
    const devlink = Object.assign(() => null, {
      describe: () => {
        throw new Error('no link file')
      },
    })
    await runMain(() => 0, { name: 'tooly', context, argv: ['--where'], devlink })
    expect(process.exitCode).toBe(1)
    expect([context.io.out, context.io.err]).toEqual(['', 'tooly: no link file\n'])
  })
})
