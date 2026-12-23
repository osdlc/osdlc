/** A fake `tart` over the command seam's fakes, with Tart's VM list held in memory. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  fakeNeverExited,
  fakeProcess,
  fakeRunner,
  type FakeProcess,
} from '@osdlc/command-seam/testing'
import type { CommandResult } from '@osdlc/command-seam'

import type { TartRunners } from '../src/index.ts'

type Answer = Partial<CommandResult>

export interface FakeTart {
  tart: TartRunners
  /** Name to state, as `tart list` reports them. */
  vms: Map<string, string>
  /** Every `tart` argv, commands and `tart run` both, in order. */
  calls: string[][]
  /** The env of each command, in command order; a `tart run` is in `calls` but not here. */
  envs: (Record<string, string | undefined> | undefined)[]
  /** The handle every `tart run` returns; its `calls` has each run's argv and options. */
  process: FakeProcess
  /** Answers `tart exec <vm> <argv...>` with the guest argv (after the VM name). */
  onExec: (argv: string[]) => Answer
  /**
   * An answer that replaces the usual one for a verb (`clone`, `delete`...), after the verb's
   * effect on `vms`: a clone that times out having made the VM, a delete that fails.
   */
  fail: Partial<Record<string, Answer>>
  /** Called with each command's argv before it is answered. */
  onCall: (argv: string[]) => void
  stateDir: string
}

export function fakeTart(vms: Record<string, string> = {}): FakeTart {
  const state = new Map(Object.entries(vms))
  const process = fakeProcess({ pid: 777 })
  const fake: FakeTart = {
    tart: undefined as unknown as TartRunners,
    vms: state,
    calls: [],
    envs: [],
    process,
    onExec: () => ({}),
    fail: {},
    onCall: () => {},
    stateDir: mkdtempSync(join(tmpdir(), 'mac-vm-test-')),
  }
  const answer = (verb: string | undefined, rest: string[]): Answer | undefined => {
    switch (verb) {
      case 'list':
        return {
          stdout: JSON.stringify(
            [...state].map(([Name, State]) => ({ Name, State, Source: 'local', Running: false })),
          ),
        }
      case 'clone':
        state.set(rest[1] as string, 'stopped')
        return {}
      case 'pull':
        state.set(rest[0] as string, 'stopped')
        return {}
      case 'stop':
        state.set(rest[0] as string, 'stopped')
        return {}
      case 'delete':
        state.delete(rest[0] as string)
        return {}
      case 'exec': {
        const args = rest[0] === '-i' ? rest.slice(1) : rest
        if (state.get(args[0] as string) !== 'running') {
          return fakeNeverExited('spawn', { error: 'VM is not running' })
        }
        return fake.onExec(args.slice(1))
      }
      default:
        return undefined
    }
  }
  const commands = fakeRunner((argv, opts) => {
    fake.calls.push(argv)
    fake.envs.push(opts.env)
    fake.onCall(argv)
    const [verb, ...rest] = argv
    const usual = answer(verb, rest)
    return (verb === undefined ? undefined : fake.fail[verb]) ?? usual
  })
  const runProcess = {
    run(argv: string[], opts: Parameters<typeof process.runner.run>[1]) {
      fake.calls.push(argv)
      state.set(argv[argv.length - 1] as string, 'running')
      return process.runner.run(argv, opts)
    },
  }
  fake.tart = { command: commands.asyncRunner, process: runProcess }
  return fake
}
